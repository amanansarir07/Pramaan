const { mkdir, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { backend, pdf } = require('./demo-fixtures.cjs')
const { class10Records, grade12Rows } = require('./class10-fixtures.cjs')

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
  for (const row of grade12Rows) {
    sheet.addRow(Object.fromEntries(Object.entries(row).filter(([, value]) => value !== '')))
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}

module.exports = { buildGrade12Workbook }

async function writeDemoFiles() {
  const directory = resolve(__dirname, '../outputs/pramaan-grade12-registrations')
  const evidence = join(directory, 'Evidence')
  await mkdir(evidence, { recursive: true })
  await writeFile(join(directory, 'Grade-12-Registration.xlsx'), await buildGrade12Workbook())
  for (const { studentId, schoolScope, fields } of class10Records) {
    await writeFile(join(evidence, `${studentId}-class10-record.pdf`), pdf([
      'FICTIONAL RECORD / FOR DEMONSTRATION', 'Grade 10 academic reference record',
      `Student name: ${fields.studentName}`, `Student ID: ${studentId}`, `School name: ${schoolScope}`,
      `SEE symbol number: ${fields.symbolNumber}`, `Date of birth: ${fields.dateOfBirth} (${fields.dateCalendar})`,
      `Guardian name: ${fields.guardianNames}`,
    ]))
  }
}

if (require.main === module) {
  writeDemoFiles().catch(error => { console.error(error.message); process.exitCode = 1 })
}
