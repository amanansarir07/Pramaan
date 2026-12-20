const { backend } = require('./demo-fixtures.cjs')
const { grade12Rows } = require('./class10-fixtures.cjs')

async function buildGrade12Workbook() {
  const Excel = backend('exceljs')
  const { fields } = backend('./dist/registrations/router.js')
  const book = new Excel.Workbook()
  book.title = 'Grade 12 registration | fictional cohort'
  const sheet = book.addWorksheet('Grade 12', { views: [{ state: 'frozen', ySplit: 1 }] })
  const widths = [15,25,25,16,17,21,27,22,17,17,26]
  sheet.columns = Object.keys(grade12Rows[0]).map((key, index) => ({
    key, header: fields[key].label, width: widths[index], style: { numFmt: '@' },
  }))
  const header = sheet.getRow(1)
  header.height = 25
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF202020' } }
  header.alignment = { vertical: 'middle' }
  for (const row of grade12Rows) sheet.addRow(row)
  return Buffer.from(await book.xlsx.writeBuffer())
}

module.exports = { buildGrade12Workbook }
