import Excel from 'exceljs'
import { fromBuffer } from 'yauzl'

export class InvalidWorkbook extends Error {}

// Bound compressed and expanded sizes before handing the archive to ExcelJS.
export async function readWorkbook(bytes: Buffer) {
  try {
    await new Promise<void>((resolve, reject) => {
      fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
        if (error || !zip || zip.entryCount > 200) return reject()
        let size = 0
        zip.on('error', reject)
        zip.on('end', resolve)
        zip.on('entry', entry => {
          size += entry.uncompressedSize
          if (entry.isEncrypted() || size > 8_388_608 || /\.bin$/i.test(entry.fileName)) return reject()
          // Drain through yauzl's size validator to reject incorrect size declarations.
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError) return reject(streamError)
            stream.on('error', reject)
            stream.on('end', () => zip.readEntry())
            stream.resume()
          })
        })
        zip.readEntry()
      })
    })
    const book = new Excel.Workbook()
    await book.xlsx.load(Uint8Array.from(bytes).buffer, {
      ignoreNodes: ['mergeCells', 'dataValidations', 'conditionalFormatting', 'drawing', 'hyperlinks'],
    })
    if (!book.worksheets.length || book.worksheets.length > 10) throw new Error()
    return book
  } catch {
    throw new InvalidWorkbook('Use a small, unencrypted .xlsx workbook with up to 10 sheets and no macros.')
  }
}
