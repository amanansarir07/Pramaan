export const fieldNames = ['studentName', 'dateOfBirth', 'guardianNames', 'schoolName', 'referenceNumber'] as const
export type FieldName = (typeof fieldNames)[number]
export type Calendar = 'BS' | 'AD' | 'Unknown'
export type ReviewFields = Record<FieldName, string> & { dateCalendar: Calendar }

export interface Candidate {
  value: string
  page: number
  calendar?: Calendar
}

export type Candidates = Partial<Record<FieldName, Candidate[]>>

const labels: Record<FieldName, string> = {
  studentName: "student(?:'s)? (?:full )?name|pupil(?:'s)? name|विद्यार्थीको (?:पूरा )?नाम|विद्यार्थी नाम|बालकको नाम|बालिकाको नाम",
  dateOfBirth: 'date of birth|birth date|DOB|जन्म मिति|जन्ममिति',
  guardianNames: "parents?(?:'s)?(?:(?: or |\\s*/\\s*)guardian)? names?|(?:father|mother|guardian)(?:'s)? names?|(?:बाबु|बुवा|पिता|आमा|माता|अभिभावक)को नाम",
  schoolName: "school(?:'s)? name|name of school|विद्यालयको नाम|विद्यालय नाम|स्कूलको नाम",
  referenceNumber: 'document (?:reference(?: number)?|number|no\\.?)|reference (?:number|no\\.?)|certificate (?:number|no\\.?)|registration (?:number|no\\.?)|दर्ता (?:नम्बर|नं\\.?)|प्रमाणपत्र (?:नम्बर|नं\\.?)|सन्दर्भ (?:नम्बर|नं\\.?)',
}

const patterns = fieldNames.map((field) => ({
  field,
  pattern: new RegExp(`^\\s*(?:${labels[field]})\\s*(?:\\(([^)]+)\\)\\s*)?[:：]\\s*(\\S.*?)\\s*$`, 'iu'),
}))

function getCalendar(value: string): Calendar {
  const bs = /\bB\.?\s*S\b|Bikram Sambat|विक्रम संवत|वि\.?\s*सं/iu.test(value)
  const ad = /\bA\.?\s*D\b|Gregorian|ई\.?\s*सं/iu.test(value)
  if (bs === ad) return 'Unknown'
  return bs ? 'BS' : 'AD'
}

export function extractCandidates(pages: readonly { page: number; text: string }[]): Candidates {
  const candidates: Candidates = {}
  for (const { page, text } of pages) {
    for (const line of text.split(/\r?\n/u)) {
      const label = patterns.find(({ pattern }) => pattern.test(line))
      if (!label) continue
      const { field, pattern } = label
      const match = pattern.exec(line)
      if (!match) continue
      const [, marker, value] = match
      if (!/[\p{L}\p{N}]/u.test(value) || value.length > 500) continue
      if (field === 'dateOfBirth' && (value.match(/\p{Nd}+/gu)?.length ?? 0) < 2) continue

      const candidate: Candidate = { value, page }
      if (field === 'dateOfBirth') candidate.calendar = getCalendar(`${marker ?? ''} ${value}`)
      const matches = candidates[field] ??= []
      if (!matches.some((item) => item.value === candidate.value && item.calendar === candidate.calendar)) {
        matches.push(candidate)
      }
    }
  }
  return candidates
}
