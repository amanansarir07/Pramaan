const { createRequire } = require('node:module')
const { join } = require('node:path')

const backend = createRequire(join(__dirname, '../backend/package.json'))
const registration = {
  studentFullName: 'Synthetic Mira Sample',
  schoolName: 'Synthetic Example Academy',
  grade: '12',
  academicYear: '2026',
}

const scenarios = [
  { code: 'A', studentFullName: 'Synthetic Anika Sample', title: 'All fields match', changes: { dateOfBirth: '2067-01-01 (B.S.)' }, expected: ['dateOfBirth', 'Match'] },
  { code: 'B', studentFullName: 'Synthetic Arun Sample', title: 'Birth dates differ', changes: { dateOfBirth: '2010-04-15 (A.D.)' }, expected: ['dateOfBirth', 'Mismatch'] },
  { code: 'C', studentFullName: 'Synthetic Mira Sample', title: 'Name spellings differ', changes: { studentName: 'Synthetic Myra Sample' }, expected: ['studentName', 'Possible mismatch'] },
  { code: 'D', studentFullName: 'Synthetic Nisha Sample', title: 'Missing evidence', scan: true, expected: ['dateOfBirth', 'Insufficient information'] },
  { code: 'E', studentFullName: 'Synthetic Kiran Sample', title: 'Reviewer resolves a discrepancy', changes: { schoolName: 'Synthetic North Academy' }, expected: ['schoolName', 'Mismatch'] },
]

function pdf(lines) {
  const escape = (line) => line.replace(/[\\()]/g, '\\$&')
  const stream = [
    'BT /F1 18 Tf 50 752 Td',
    ...lines.map((line, index) => `${index ? '0 -34 Td ' : ''}(${escape(line)}) Tj`),
    'ET',
  ].join('\n') + '\n'
  return encodePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ])
}

function encodePdf(objects) {
  const chunks = [Buffer.from('%PDF-1.4\n')]
  let length = chunks[0].length
  function append(chunk) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    chunks.push(bytes)
    length += bytes.length
  }
  const offsets = objects.map((object, index) => {
    const offset = length
    append(`${index + 1} 0 obj\n`)
    append(object)
    append('\nendobj\n')
    return offset
  })
  const xref = length
  append(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  for (const offset of offsets) append(`${String(offset).padStart(10, '0')} 00000 n \n`)
  append(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(chunks)
}

function scannedPdf({ mixed = false, skew = 0 } = {}) {
  const { createCanvas } = backend('@napi-rs/canvas')
  const canvas = createCanvas(1200, 600)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#182b3e'
  ctx.font = '42px Arial, sans-serif'
  ctx.rotate(skew)
  ctx.fillText('SYNTHETIC DEMO - NOT AN OFFICIAL RECORD', 60, 120)
  ctx.fillText('Student name: Synthetic Mira Sample', 60, 260)
  ctx.fillText('School name: Synthetic Example Academy', 60, 360)
  const jpeg = canvas.toBuffer('image/jpeg')
  const drawing = 'q 600 0 0 300 0 0 cm /Scan Do Q\n' +
    (mixed ? 'BT /F1 14 Tf 35 24 Td (Document reference number: MIXED-001) Tj ET\n' : '')
  const image = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1200 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
    jpeg, Buffer.from('\nendstream'),
  ])
  return {
    name: 'synthetic-scanned.pdf', type: 'application/pdf', content: encodePdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /XObject << /Scan 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>',
      image, `<< /Length ${Buffer.byteLength(drawing)} >>\nstream\n${drawing}endstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]),
  }
}

function missingScan() {
  const { createCanvas } = backend('@napi-rs/canvas')
  const canvas = createCanvas(1200, 450)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 1200, 450)
  ctx.fillStyle = '#182b3e'
  ctx.font = 'bold 44px Arial, sans-serif'
  ctx.fillText('SYNTHETIC DEMO - NOT AN OFFICIAL RECORD', 52, 105)
  ctx.font = '34px Arial, sans-serif'
  ctx.fillText('Scenario D - incomplete supporting scan', 52, 210)
  ctx.fillText('This page contains no labeled student fields.', 52, 280)
  return canvas.toBuffer('image/png')
}

function documentsFor(scenario) {
  function record(kind, changes = {}) {
    const fields = {
      studentName: scenario.studentFullName ?? registration.studentFullName,
      dateOfBirth: '2010-04-14 (A.D.)',
      guardianNames: 'Synthetic Rupa Sample',
      schoolName: registration.schoolName,
      referenceNumber: `DEMO-${scenario.code}-2026-001`,
      ...changes,
    }
    return {
      name: `synthetic-${scenario.code.toLowerCase()}-${kind}.pdf`,
      type: 'application/pdf',
      content: pdf([
        'SYNTHETIC DEMO - NOT AN OFFICIAL RECORD',
        `Catalyst 2026 / Scenario ${scenario.code} / ${kind} copy`,
        `Student name: ${fields.studentName}`,
        ...(scenario.studentId ? [`Student ID: ${scenario.studentId}`] : []),
        `Date of birth: ${fields.dateOfBirth}`,
        `Guardian name: ${fields.guardianNames}`,
        `School name: ${fields.schoolName}`,
        `Document reference number: ${fields.referenceNumber}`,
        'Fictional evidence generated for Pramaan.',
      ]),
    }
  }

  return [
    record('primary'),
    scenario.scan
      ? { name: 'synthetic-d-incomplete-scan.png', type: 'image/png', content: missingScan() }
      : record('comparison', scenario.changes),
  ]
}

function registrationFor(scenario) {
  return { ...registration, studentFullName: scenario.studentFullName ?? `${registration.studentFullName} ${scenario.code}` }
}

function tablePdf() {
  const stream = 'BT /F1 14 Tf 50 720 Td (Student name) Tj 210 0 Td (Synthetic Table Student) Tj ET\n'
    + 'BT /F1 14 Tf 50 685 Td (School name) Tj 210 0 Td (Synthetic Table Academy) Tj ET\n'
  return encodePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + 'endstream',
  ])
}

function visionFixture() {
  const { createCanvas } = backend('@napi-rs/canvas')
  const canvas = createCanvas(1250, 690)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#f8f6ee'
  ctx.fillRect(0, 0, 1250, 690)
  ctx.fillStyle = '#182b3e'
  ctx.font = 'bold 40px Arial'
  ctx.fillText('SYNTHETIC DEMO / GRADE 12', 64, 92)
  ctx.font = '26px Arial'
  ctx.fillText('Student name', 64, 225)
  ctx.fillText('Date of birth (AD)', 730, 225)
  ctx.fillText('School name', 64, 485)
  ctx.fillText('Document reference number', 730, 485)
  ctx.font = 'bold 36px Arial'
  ctx.fillText('Synthetic Anika Sample', 64, 285)
  ctx.fillText('2010-04-14', 730, 285)
  ctx.fillText('Synthetic Example Academy', 64, 545)
  ctx.fillText('VISION-DEMO-001', 730, 545)
  ctx.strokeStyle = '#818988'
  ctx.strokeRect(45, 165, 1160, 445)
  ctx.beginPath()
  ctx.moveTo(695, 165)
  ctx.lineTo(695, 610)
  ctx.moveTo(45, 382)
  ctx.lineTo(1205, 382)
  ctx.stroke()
  return canvas.toBuffer('image/png')
}

module.exports = { backend, registrationFor, scenarios, documentsFor, scannedPdf, tablePdf, visionFixture, pdf }
