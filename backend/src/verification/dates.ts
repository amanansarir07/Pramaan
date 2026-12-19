import { ad2bs, bs2ad } from 'ad-bs-converter'
import type { EvidenceValue } from './types.js'

export function latinDigits(value: string) {
  return value.replace(/[०-९]/gu, (digit) => String(digit.charCodeAt(0) - 0x0966))
}

const bsMarker = /^(?:B\.?\s*S\.?|Bikram Sambat|विक्रम संवत्?|वि\.?\s*सं\.?)$/iu
const adMarker = /^(?:A\.?\s*D\.?|Gregorian|ई\.?\s*सं\.?)$/iu
const datePattern = /(?:^|\s|\()(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?=$|\s|\))/u

interface DateParts { year: number; month: number; day: number }

function iso({ year, month, day }: DateParts) {
  return [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-')
}

function validGregorian({ year, month, day }: DateParts) {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return year > 0 && date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
}

export function comparableDate(evidence: EvidenceValue): { iso: string } | { reason: string } {
  const raw = latinDigits(evidence.value.normalize('NFKC')).trim()
  const match = datePattern.exec(raw)
  if (!match) return { reason: 'Use an unambiguous year-month-day date.' }

  const remainder = (raw.slice(0, match.index) + raw.slice(match.index + match[0].length)).trim()
    .replace(/^\(\s*|\s*\)$/gu, '').trim()
  const marker = bsMarker.test(remainder) ? 'BS' : adMarker.test(remainder) ? 'AD' : undefined
  if (remainder && !marker) return { reason: 'The date contains an unreadable calendar marker or extra text.' }

  const declared = evidence.calendar === 'Unknown' ? undefined : evidence.calendar
  if (marker && declared && marker !== declared) return { reason: 'The written and recorded calendars conflict.' }
  const calendar = marker ?? declared
  if (!calendar) return { reason: 'The date does not specify a calendar.' }

  const parts = { year: Number(match[1]), month: Number(match[3]), day: Number(match[4]) }
  if (calendar === 'AD') {
    return validGregorian(parts) ? { iso: iso(parts) } : { reason: 'The Gregorian date is invalid.' }
  }
  if (parts.year < 1975 || parts.year > 2083) {
    return { reason: 'This Bikram Sambat year is outside the conversion range used by Pramaan.' }
  }
  try {
    const converted = bs2ad(parts)
    if (iso(ad2bs(converted).en) === iso(parts)) return { iso: iso(converted) }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
  return { reason: 'The Bikram Sambat date is invalid or cannot be converted reliably.' }
}
