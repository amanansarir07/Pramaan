import type { FieldName } from '../ocr/candidates.js'
import { comparableDate, latinDigits } from './dates.js'
import type { EvidenceValue } from './types.js'

export const minimumVisionConfidence = 0.75

export function evidenceKey(field: FieldName, evidence: EvidenceValue) {
  if (field === 'dateOfBirth') {
    const date = comparableDate(evidence)
    if ('iso' in date) return date.iso
    return [evidence.calendar ?? 'Unknown', evidence.value].join(' ')
  }
  return latinDigits(evidence.value.normalize('NFKC')).replace(/[\u200b-\u200d\ufeff]/gu, '')
    .trim().toLowerCase().replace(/\s+/gu, ' ')
}

export function evidenceConcerns(field: FieldName, values: EvidenceValue[]) {
  const vision = values.filter(value => value.source === 'Vision')
  const local = values.filter(value => value.source === 'OCR' || value.source === 'Embedded PDF text')
  const reasons: string[] = []
  if (vision.some(value => (value.confidence ?? 0) < minimumVisionConfidence)) {
    reasons.push('Vision confidence is below 75%')
  }
  if (vision.length && local.length) {
    const visionKeys = new Set(vision.map(value => evidenceKey(field, value)))
    const localKeys = new Set(local.map(value => evidenceKey(field, value)))
    if (visionKeys.size !== localKeys.size || [...visionKeys].some(key => !localKeys.has(key))) {
      reasons.push('Vision and local extraction disagree')
    }
  }
  return reasons
}
