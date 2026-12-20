import type { Calendar, Candidate, FieldName } from '../ocr/candidates.js'

export interface EvidenceValue {
  value: string
  calendar?: Calendar
  page?: number
  pageConfidence: number | null
  source?: Candidate['source']
  confidence?: number
  quote?: string
}

export interface EvidenceSource {
  name: string
  documentId?: string
  categoryId?: string
  origin: 'Registration form' | 'Class 10 record' | 'Student proposal' | 'Extracted document' | 'Reviewer correction' | 'Extraction unavailable'
  values: EvidenceValue[]
}

export type VerificationStatus = 'Match' | 'Possible mismatch' | 'Mismatch' | 'Insufficient information'
export type AiObservation = 'possible_variant' | 'possibly_distinct' | 'unclear'

export interface Finding {
  field: FieldName
  status: VerificationStatus
  reason: string
  action: string
  sources: EvidenceSource[]
  ai?: AiObservation
}

export interface VerificationReport {
  checkedAt: string
  documents: { total: number; completed: number }
  findings: Finding[]
  ai: 'Unavailable' | 'Not needed' | 'Completed' | 'Partial' | 'Failed'
}
