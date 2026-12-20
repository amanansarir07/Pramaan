export const fieldLabels = {
  studentName: 'Student full name',
  dateOfBirth: 'Date of birth',
  guardianNames: 'Parent or guardian names',
  schoolName: 'School name',
  referenceNumber: 'Document reference number',
  studentNameNepali: 'Student name in Nepali',
  symbolNumber: 'SEE symbol number',
  registrationNumber: 'Registration number',
}

export const calendarLabels = { BS: 'Bikram Sambat (B.S.)', AD: 'Gregorian (A.D.)', Unknown: 'Recorded calendar unknown' }

export function extractionLabel(value: { source?: string; confidence?: number; pageConfidence?: number | null }) {
  if (value.source === 'Vision') return value.confidence === undefined
    ? 'Vision' : `Vision ? ${Math.round(value.confidence * 100)}% model confidence`
  if (value.pageConfidence != null) return `Local OCR ? ${Math.round(value.pageConfidence)}% page confidence`
  if (value.source === 'OCR') return 'Local OCR'
  return value.source || ''
}
