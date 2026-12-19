import { ApiError } from '../lib/api'

export const registrationFields = [
  { name: 'studentFullName', label: 'Student full name', maxLength: 120, hint: '' },
  { name: 'schoolName', label: 'School name', maxLength: 160, hint: '' },
  { name: 'grade', label: 'Class / Grade', maxLength: 40, hint: '' },
  { name: 'academicYear', label: 'Academic year', maxLength: 9, hint: 'Use 2026 or 2026-2027.' },
  { name: 'studentId', label: 'Student ID', maxLength: 64, hint: '' },
  { name: 'symbolNumber', label: 'SEE symbol number', maxLength: 64, hint: '' },
  { name: 'nepaliName', label: 'Student name in Nepali', maxLength: 120, hint: '' },
  { name: 'previousSchool', label: 'Previous school', maxLength: 160, hint: '' },
  { name: 'dateOfBirth', label: 'Date of birth', maxLength: 10, hint: 'YYYY-MM-DD' },
  { name: 'dateCalendar', label: 'Birth calendar', maxLength: 2, hint: '' },
  { name: 'guardianNames', label: 'Guardian name', maxLength: 120, hint: '' },
  { name: 'phone', label: 'Contact phone', maxLength: 25, hint: 'Include the country code if available.' },
] as const

export function requiredField(name: string) {
  return ['studentFullName', 'schoolName', 'grade', 'academicYear'].includes(name)
}

type RegistrationField = (typeof registrationFields)[number]['name']
export type RegistrationInput = Record<RegistrationField, string>
export type FieldErrors = Partial<RegistrationInput>

export interface Registration extends RegistrationInput {
  importSource?: { sheet: string; row: number; batchId: string }
  id: string
  status: RegistrationStatus
}

export const registrationStatuses = [
  'Draft', 'Documents uploaded', 'Verification pending', 'Under review', 'Corrections required', 'Approved',
] as const

export type RegistrationStatus = (typeof registrationStatuses)[number]

export function validateRegistration(input: RegistrationInput): FieldErrors {
  const errors: FieldErrors = {}
  for (const { name, label, maxLength } of registrationFields) {
    if (!input[name] && requiredField(name)) {
      errors[name] = `${label} is required.`
    } else if (input[name].length > maxLength) {
      errors[name] = `${label} must be ${maxLength} characters or fewer.`
    }
  }

  if (!errors.academicYear) {
    const years = /^[1-9]\d{3}(?:-([1-9]\d{3}))?$/.exec(input.academicYear)
    if (!years || (years[1] && Number(years[1]) !== Number(input.academicYear.slice(0, 4)) + 1)) {
      errors.academicYear = 'Enter a four-digit year or two consecutive years.'
    }
  }

  if (input.dateOfBirth || input.dateCalendar) {
    if (!/^[0-9\u0966-\u096f]{4}-[0-9\u0966-\u096f]{2}-[0-9\u0966-\u096f]{2}$/.test(input.dateOfBirth)) errors.dateOfBirth = 'Use YYYY-MM-DD.'
    if (!input.dateCalendar) errors.dateCalendar = 'Choose AD or BS.'
  }
  return errors
}

export function getServerFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiError) || error.status !== 400) return {}
  const { body } = error
  if (!body || typeof body !== 'object' || !('fieldErrors' in body)) return {}
  const { fieldErrors } = body
  if (!fieldErrors || typeof fieldErrors !== 'object') return {}

  const errors: FieldErrors = {}
  for (const { name } of registrationFields) {
    const message = (fieldErrors as Record<string, unknown>)[name]
    if (typeof message === 'string') errors[name] = message
  }

  return errors
}
