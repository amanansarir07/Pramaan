import Sanscript from '@indic-transliteration/sanscript'
import { fieldNames, type FieldName } from '../ocr/candidates.js'
import { comparableDate, latinDigits } from './dates.js'
import type { EvidenceSource, Finding, VerificationStatus } from './types.js'

type Comparison = Pick<Finding, 'status' | 'reason' | 'action'> & { aiEligible?: true }
export type VerificationInput = Record<FieldName, EvidenceSource[]>
export type DraftFinding = Finding & { aiEligible?: true }

function outcome(status: VerificationStatus, reason: string, action: string, aiEligible?: true): Comparison {
  return { status, reason, action, aiEligible }
}

function normalize(value: string) {
  return latinDigits(value.normalize('NFKC')).replace(/[\u200b-\u200d\ufeff]/gu, '')
    .toLowerCase().trim().replace(/\s+/gu, ' ')
}

function tokenOrder(value: string) {
  return value.split(' ').sort().join(' ')
}

// Adjacent transpositions count as one spelling edit, as do insertions, deletions and substitutions.
function closeSpelling(left: string, right: string) {
  const a = Array.from(left)
  const b = Array.from(right)
  const length = Math.min(a.length, b.length)
  const max = length >= 12 ? 2 : length >= 5 ? 1 : 0
  if (!max || Math.abs(a.length - b.length) > max || a.length > 160 || b.length > 160) return false

  let prior = Array.from({ length: b.length + 1 }, (_, index) => index)
  let beforePrior = prior
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      const edit = a[i - 1] === b[j - 1] ? 0 : 1
      let distance = Math.min(row[j - 1] + 1, prior[j] + 1, prior[j - 1] + edit)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        distance = Math.min(distance, beforePrior[j - 2] + 1)
      }
      row.push(distance)
    }
    beforePrior = prior
    prior = row
  }
  return prior[b.length] <= max
}

function romanize(value: string) {
  return Sanscript.t(value, 'devanagari', 'iast').normalize('NFD').replace(/\p{M}/gu, '')
}

const confirmName = 'Compare the name on both originals and confirm the preferred spelling and order.'
const confirmDate = 'Check the original dates and their calendar labels before recording a correction.'
const align = 'No follow-up for this comparison.'

function compareNames(field: FieldName, left: string, right: string): Comparison {
  if (left === right) return outcome('Match', 'The values agree after case and whitespace normalization.', align)

  const leftDevanagari = /\p{Script=Devanagari}/u.test(left)
  const rightDevanagari = /\p{Script=Devanagari}/u.test(right)
  const other = leftDevanagari ? right : left
  if (leftDevanagari !== rightDevanagari && /\p{Script=Latin}/u.test(other)) {
    const romanized = romanize(leftDevanagari ? left : right)
    const similar = romanized === other || tokenOrder(romanized) === tokenOrder(other) || closeSpelling(romanized, other)
    return outcome('Possible mismatch', similar
      ? 'Devanagari and Latin spellings are similar after deterministic transliteration.'
      : 'The sources use different scripts and the transliteration did not align.', confirmName, true)
  }

  if (field !== 'schoolName' && tokenOrder(left) === tokenOrder(right)) {
    return outcome('Possible mismatch', 'The same name parts appear in a different order.', confirmName, true)
  }
  if (closeSpelling(left, right)) {
    return outcome('Possible mismatch', 'The values differ by a small number of spelling edits.', confirmName, true)
  }
  if (field === 'schoolName') {
    return outcome('Mismatch', 'The school names differ.', 'Check whether one source lists a previous school, an alternate name, or an incorrect school.')
  }
  return outcome('Mismatch', 'The student names differ beyond the spelling tolerance.', confirmName)
}

function compareDates(left: EvidenceSource, right: EvidenceSource): Comparison {
  const dates = [left, right].map(({ values }) => values.map(comparableDate))
  const ambiguous = dates.flat().find((date) => 'reason' in date)
  if (ambiguous && 'reason' in ambiguous) return outcome('Possible mismatch', ambiguous.reason, confirmDate)

  const unique = dates.map((values) => [...new Set(values.flatMap((date) => 'iso' in date ? [date.iso] : []))])
  if (unique.some((values) => values.length !== 1)) {
    return outcome('Possible mismatch', 'At least one source contains multiple distinct dates of birth.', confirmDate)
  }
  if (unique[0][0] !== unique[1][0]) {
    return outcome('Mismatch', 'The dates refer to different days after calendar normalization.', confirmDate)
  }
  return outcome('Match', 'The dates resolve to the same Gregorian day.', align)
}

function compareReferences(left: EvidenceSource, right: EvidenceSource, a: string[], b: string[]): Comparison {
  if (!left.categoryId || left.categoryId !== right.categoryId || left.categoryId === 'other') {
    return outcome('Insufficient information', 'The references are from different or unspecified document categories.',
      'Confirm that both references identify the same record before comparing them.')
  }
  if (a.length === 1 && b.length === 1 && a[0] === b[0]) {
    return outcome('Match', 'The references agree within the same document category.', align)
  }
  return outcome('Possible mismatch', 'The category is shared but the references differ or include multiple values.',
    'Confirm that these documents are meant to cite the same record and check each number on the original.')
}

function comparePair(field: FieldName, left: EvidenceSource, right: EvidenceSource): Comparison {
  if (field === 'dateOfBirth') return compareDates(left, right)

  const values = (source: EvidenceSource) => [...new Set(source.values.map(({ value }) => normalize(value)))].sort()
  const a = values(left)
  const b = values(right)
  if (field === 'referenceNumber') return compareReferences(left, right, a, b)
  if (field === 'guardianNames') {
    if (a.length === b.length && a.every((value, index) => value === b[index])) {
      return outcome('Match', 'The same guardian names appear in both sources.', align)
    }
    if (a.length === 1 && b.length === 1) {
      const comparison = compareNames(field, a[0], b[0])
      if (comparison.status === 'Possible mismatch') return comparison
    }
    return outcome('Possible mismatch', 'The sources list different or incomplete sets of parent or guardian names.',
      'Check which parent or guardian each source identifies and confirm the names against the originals.')
  }
  if (a.length !== 1 || b.length !== 1) {
    return outcome('Possible mismatch', 'At least one source contains multiple distinct candidate values.',
      'Open the source document and select the correct value before rerunning verification.')
  }
  return compareNames(field, a[0], b[0])
}

export function verify(input: VerificationInput): DraftFinding[] {
  const findings: DraftFinding[] = []
  const additionalGaps: DraftFinding[] = []
  for (const field of fieldNames) {
    const sources = input[field]
    const available = sources.filter(({ values }) => values.length > 0)
    if (available.length < 2) {
      findings.push({ field, sources, ...outcome('Insufficient information',
        'Fewer than two sources contain a value for this field.', 'Provide or confirm the value in a second relevant source.') })
      continue
    }

    for (let i = 0; i < available.length - 1; i += 1) {
      for (let j = i + 1; j < available.length; j += 1) {
        const left = available[i]
        const right = available[j]
        findings.push({ field, sources: [left, right], ...comparePair(field, left, right) })
      }
    }
    const missing = sources.filter(({ values }) => values.length === 0)
    if (missing.length > 0) {
      additionalGaps.push({ field, sources: missing, ...outcome('Insufficient information',
        'These sources did not provide a readable value for this field.',
        'Check the marked sources and determine whether the missing field is relevant to the registration.') })
    }
  }
  // Existing resolutions refer to finding positions. Keep comparison positions stable when adding coverage gaps.
  return [...findings, ...additionalGaps]
}
