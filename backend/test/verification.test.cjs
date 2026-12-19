const assert = require('node:assert/strict')
const { test } = require('node:test')
const { comparableDate } = require('../dist/verification/dates.js')
const { verify } = require('../dist/verification/compare.js')
const { addAdvisoryFindings } = require('../dist/verification/ai.js')

function value(text, calendar) {
  return { value: text, calendar, pageConfidence: null }
}

function source(text, { calendar, categoryId } = {}) {
  return { name: 'Synthetic source', origin: 'Extracted document', values: [value(text, calendar)], categoryId }
}

function compare(field, left, right) {
  return verify({
    studentName: [], dateOfBirth: [], guardianNames: [], schoolName: [], referenceNumber: [],
    [field]: [left, right],
  }).find((finding) => finding.field === field)
}

test('Bikram Sambat conversions match published Nepal Rastra Bank and Nepal Bank dates', () => {
  for (const [bs, ad] of [
    ['2080-01-01', '2023-04-14'],
    ['2080-04-01', '2023-07-17'],
    ['2081-01-01', '2024-04-13'],
    ['2081-03-31', '2024-07-15'],
  ]) {
    assert.deepEqual(comparableDate(value(bs, 'BS')), { iso: ad })
  }
  assert.deepEqual(comparableDate(value('२०८१/०१/०१ (B.S.)', 'Unknown')), { iso: '2024-04-13' })
})

test('calendar ambiguity and invalid dates stay unresolved', () => {
  for (const [date, calendar] of [
    ['2023-02-29', 'AD'], ['2083-07-31', 'BS'], ['2091-01-01', 'BS'],
    ['2081-01-01', 'Unknown'], ['03/04/2024', 'AD'], ['2081-01-01 (B.S.)', 'AD'],
  ]) {
    assert.ok('reason' in comparableDate(value(date, calendar)))
  }
  assert.equal(compare('dateOfBirth', source('2081-01-01', { calendar: 'BS' }),
    source('2024-04-13', { calendar: 'AD' })).status, 'Match')
  assert.equal(compare('dateOfBirth', source('2081-01-01', { calendar: 'BS' }),
    source('2024-04-14', { calendar: 'AD' })).status, 'Mismatch')
})

test('name differences and transliteration produce conservative outcomes', () => {
  for (const [left, right, status] of [
    ['  MIRA   SAMPLE ', 'Mira Sample', 'Match'],
    ['Mira Sample', 'Mria Sample', 'Possible mismatch'],
    ['Mira Sample', 'Sample Mira', 'Possible mismatch'],
    ['सीता शर्मा', 'Sita Sharma', 'Possible mismatch'],
    ['Mira Sample', 'Rohan Distinct', 'Mismatch'],
  ]) {
    assert.equal(compare('studentName', source(left), source(right)).status, status)
  }
  assert.match(compare('studentName', source('सीता शर्मा'), source('Sita Sharma')).reason, /similar after deterministic transliteration/)
})

test('references from unrelated categories are not treated as conflicting records', () => {
  const certificate = source('CERT-001', { categoryId: 'birth-certificate' })
  const academic = source('ACAD-007', { categoryId: 'previous-academic-record' })
  const otherCertificate = source('CERT-002', { categoryId: 'birth-certificate' })
  assert.equal(compare('referenceNumber', certificate, academic).status, 'Insufficient information')
  assert.equal(compare('referenceNumber', certificate, otherCertificate).status, 'Possible mismatch')
})

test('optional provider advice never promotes a deterministic finding to Match', async () => {
  const finding = compare('studentName', source('Mira Sample'), source('Mria Sample'))
  assert.equal(await addAdvisoryFindings([finding]), 'Unavailable')
  const provider = {
    async compare(input) {
      assert.deepEqual(input, { field: 'studentName', values: ['Mira Sample', 'Mria Sample'] })
      return 'possible_variant'
    },
  }
  assert.equal(await addAdvisoryFindings([finding], provider), 'Completed')
  assert.equal(finding.ai, 'possible_variant')
  assert.equal(finding.status, 'Possible mismatch')
  assert.equal(await addAdvisoryFindings([compare('studentName', source('Mira Sample'), source('Mria Sample'))], {
    async compare() { throw new Error('Synthetic provider failure') },
  }), 'Failed')
})

test('matching sources do not hide a missing value on another document', () => {
  const empty = { name: 'Synthetic incomplete scan', origin: 'Extracted document', values: [] }
  const findings = verify({
    studentName: [source('Mira Sample'), source('Mira Sample'), empty],
    dateOfBirth: [], guardianNames: [], schoolName: [], referenceNumber: [],
  })
  assert.equal(findings[0].status, 'Match')
  const gap = findings.at(-1)
  assert.equal(gap.field, 'studentName')
  assert.equal(gap.status, 'Insufficient information')
  assert.deepEqual(gap.sources, [empty])
})
