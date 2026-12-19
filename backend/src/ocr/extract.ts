import { copyFile, mkdtemp, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { imageSize } from 'image-size'
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'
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

export async function extractDocument(content: Uint8Array, mediaType: string): Promise<PageExtraction[]> {
  let worker: Worker | undefined
  let modelDirectory: string | undefined
  const pages: PageExtraction[] = []
  let totalLength = 0

  function savePage(page: PageExtraction) {
    totalLength += page.text.length
    if (totalLength > maxTextLength) throw new ExtractionFailure('The document exceeds the extraction text limit.')
    pages.push(page)
  }

  async function recognize(page: number, image: Buffer) {
    if (!worker) {
      modelDirectory = await mkdtemp(join(tmpdir(), 'pramaan-ocr-'))
      worker = await startWorker(modelDirectory)
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
    }
    const { data } = await worker.recognize(image)
    const confidence = Number.isFinite(data.confidence) && data.confidence >= 0 && data.confidence <= 100
      && /[\p{L}\p{N}]/u.test(data.text) ? data.confidence : null
    savePage({ page, source: 'OCR', confidence, text: data.text })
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

    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json')).replaceAll('\\', '/')
    const task = getDocument({
      data: content,
      standardFontDataUrl: pdfRoot + '/standard_fonts/',
      cMapUrl: pdfRoot + '/cmaps/',
      wasmUrl: pdfRoot + '/wasm/',
      useWorkerFetch: false,
      useSystemFonts: false,
      maxImageSize: maxImagePixels,
    })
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
          const text = items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('')
          if (/[\p{L}\p{N}]/u.test(text)) {
            savePage({ page, source: 'Embedded PDF text', confidence: null, text })
            continue
          }

          const size = pdfPage.getViewport({ scale: 1 })
          const scale = Math.min(2.5, 3000 / Math.max(size.width, size.height))
          const viewport = pdfPage.getViewport({ scale })
          const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
          await pdfPage.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise
          await recognize(page, canvas.toBuffer('image/png'))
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
