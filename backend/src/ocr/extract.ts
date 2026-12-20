import { copyFile, mkdtemp, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { imageSize } from 'image-size'
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'
import { extractCandidates, baseFields } from './candidates.js'
import type { PageExtraction } from './repository.js'

export class ExtractionFailure extends Error {}

const maxImagePixels = 20_000_000
const maxPdfPages = 20
const maxTextLength = 100_000
const languages = ['eng', 'nep']

async function startWorker(langPath: string) {
  for (const code of languages) {
    const root = dirname(require.resolve(`@tesseract.js-data/${code}/package.json`))
    await copyFile(join(root, '4.0.0_best_int', `${code}.traineddata.gz`), join(langPath, `${code}.traineddata.gz`))
  }
  return createWorker(languages, OEM.LSTM_ONLY, { langPath, cacheMethod: 'none', errorHandler: () => {} })
}

export async function openPdf(content: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json')).replaceAll('\\', '/')
  const task = getDocument({
    data: Uint8Array.from(content),
    standardFontDataUrl: pdfRoot + '/standard_fonts/',
    cMapUrl: pdfRoot + '/cmaps/',
    wasmUrl: pdfRoot + '/wasm/',
    useWorkerFetch: false,
    useSystemFonts: false,
    maxImageSize: maxImagePixels,
  })
  return task
}

export async function extractDocument(content: Uint8Array, mediaType: string): Promise<PageExtraction[]> {
  let worker: Worker | undefined
  let modelDirectory: string | undefined
  const pages: PageExtraction[] = []
  let totalLength = 0

  function savePage(page: PageExtraction) {
    totalLength += page.text.length + (page.embeddedText?.length ?? 0)
    if (totalLength > maxTextLength) throw new ExtractionFailure('The document exceeds the extraction text limit.')
    pages.push(page)
  }

  async function recognize(page: number, image: Buffer, embeddedText?: string) {
    if (!worker) {
      modelDirectory = await mkdtemp(join(tmpdir(), 'pramaan-ocr-'))
      worker = await startWorker(modelDirectory)
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
    }
    const { data } = await worker.recognize(image)
    const confidence = Number.isFinite(data.confidence) && data.confidence >= 0 && data.confidence <= 100
      && /[\p{L}\p{N}]/u.test(data.text) ? data.confidence : null
    savePage({ page, source: 'OCR', confidence, text: data.text, embeddedText })
  }

  try {
    if (mediaType !== 'application/pdf') {
      let size
      try {
        size = imageSize(content)
      } catch {
        throw new ExtractionFailure('The image could not be read. Try a new scan.')
      }
      if (size.width * size.height > maxImagePixels || Math.max(size.width, size.height) > 10_000) {
        throw new ExtractionFailure('The image is too large for OCR. Resize it and upload a smaller copy.')
      }
      await recognize(1, Buffer.from(content))
      return pages
    }

    const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = await openPdf(content)
    try {
      let pdf
      try {
        pdf = await task.promise
      } catch {
        throw new ExtractionFailure('The PDF could not be opened. Check that it is readable and has no password.')
      }
      if (pdf.numPages > maxPdfPages) {
        throw new ExtractionFailure('OCR accepts PDFs of up to 20 pages. Split the document and upload smaller files.')
      }

      for (let page = 1; page <= pdf.numPages; page += 1) {
        const pdfPage = await pdf.getPage(page)
        try {
          const { items } = await pdfPage.getTextContent()
          let text = ''
          let right: number | undefined
          let baseline: number | undefined
          for (const item of items) {
            if (!('str' in item)) continue
            const [, , , , x, y] = item.transform
            if (baseline !== undefined && Math.abs(y - baseline) > Math.max(3, item.height / 2)) text += '\n'
            else if (right !== undefined) text += x - right > Math.max(12, item.height * 1.2) ? '\t' : ' '
            text += item.str
            if (item.hasEOL) text += '\n'
            right = item.hasEOL ? undefined : x + item.width
            baseline = item.hasEOL ? undefined : y
          }
          const embedded = /[\p{L}\p{N}]/u.test(text)
          if (embedded) {
            const fields = extractCandidates([{ page, text }])
            const incomplete = baseFields.some(field => !fields[field]?.length)
            const raster = incomplete && (await pdfPage.getOperatorList()).fnArray.some(op =>
              op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject ||
              op === OPS.paintImageXObjectRepeat || op === OPS.paintInlineImageXObjectGroup)
            if (!raster) {
              savePage({ page, source: 'Embedded PDF text', confidence: null, text })
              continue
            }
          }

          const size = pdfPage.getViewport({ scale: 1 })
          const scale = Math.min(2.5, 3000 / Math.max(size.width, size.height))
          const viewport = pdfPage.getViewport({ scale })
          const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
          await pdfPage.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise
          await recognize(page, canvas.toBuffer('image/png'), embedded ? text : undefined)
        } finally {
          pdfPage.cleanup()
        }
      }
      return pages
    } finally {
      await task.destroy()
    }
  } finally {
    await worker?.terminate()
    if (modelDirectory) {
      for (const code of languages) {
        await unlink(join(modelDirectory, `${code}.traineddata.gz`)).catch(() => {})
      }
      await rmdir(modelDirectory).catch(() => {})
    }
  }
}
