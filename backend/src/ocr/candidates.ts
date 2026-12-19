export const fieldNames = ['studentName', 'dateOfBirth', 'guardianNames', 'schoolName', 'referenceNumber'] as const
export type FieldName = (typeof fieldNames)[number]
export type Calendar = 'BS' | 'AD' | 'Unknown'
export type ReviewFields = Record<FieldName, string> & { dateCalendar: Calendar }

export interface Candidate {
  value: string
  page: number
  calendar?: Calendar
  source?: 'Embedded PDF text' | 'OCR'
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
  standalone: new RegExp(`^\\s*(?:${labels[field]})\\s*(?:\\(([^)]+)\\)\\s*)?[:\uff1a]\\s*$`, 'iu'),
  pattern: new RegExp(`^\\s*(?:${labels[field]})\\s*(?:\\(([^)]+)\\)\\s*)?(?:[:\uff1a]\\s*|\\t+| {3,})(\\S.*?)\\s*$`, 'iu'),
}))

function getCalendar(value: string): Calendar {
  const bs = /\bB\.?\s*S\b|Bikram Sambat|विक्रम संवत|वि\.?\s*सं/iu.test(value)
  const ad = /\bA\.?\s*D\b|Gregorian|ई\.?\s*सं/iu.test(value)
  if (bs === ad) return 'Unknown'
  return bs ? 'BS' : 'AD'
}

export function extractCandidates(pages: readonly { page: number; text: string; source?: Candidate['source']; embeddedText?: string }[]): Candidates {
  const candidates: Candidates = {}
  for (const page of pages) {
    const readings = page.embeddedText
      ? [{ text: page.embeddedText, source: 'Embedded PDF text' as const }, page] : [page]
    for (const { text, source } of readings) {
      const lines = text.split(/\r?\n/u)
      for (const [index, line] of lines.entries()) {
        for (const { field, pattern, standalone } of patterns) {
          const direct = pattern.exec(line)
          const wrapped = !direct && standalone.exec(line)
          const next = lines[index + 1]?.trim() ?? ''
          const value = direct?.[2] ?? (wrapped && !/[:：]/u.test(next) && !patterns.some(item => item.pattern.test(next) || item.standalone.test(next)) ? next : '')
          const marker = direct?.[1] ?? (wrapped ? wrapped[1] : '')
          if (!/[\p{L}\p{N}]/u.test(value) || value.length > 500 || /^(?:n\/?a|unknown|unreadable|not available|not provided)$/iu.test(value)) continue
          if (field === 'dateOfBirth' && (value.match(/\p{Nd}+/gu)?.length ?? 0) < 2) continue
          const candidate: Candidate = { value, page: page.page }
          if (source) candidate.source = source
          if (field === 'dateOfBirth') candidate.calendar = getCalendar((marker ?? '') + ' ' + value)
          const matches = candidates[field] ??= []
          if (!matches.some(item => item.value === candidate.value && item.calendar === candidate.calendar) && matches.length < 12) {
            matches.push(candidate)
          }
          break
        }
      }
    }
  }
  return candidates
}
