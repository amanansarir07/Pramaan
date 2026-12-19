import { ApiError } from '../lib/api'

export const registrationFields = [
  { name: 'studentFullName', label: 'Student full name', maxLength: 120, hint: '' },
  { name: 'schoolName', label: 'School name', maxLength: 160, hint: '' },
  { name: 'grade', label: 'Class / Grade', maxLength: 40, hint: '' },
  { name: 'academicYear', label: 'Academic year', maxLength: 9, hint: 'Use 2026 or 2026-2027.' },
] as const

type RegistrationField = (typeof registrationFields)[number]['name']
export type RegistrationInput = Record<RegistrationField, string>
export type FieldErrors = Partial<RegistrationInput>

export interface Registration extends RegistrationInput {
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
    if (!input[name]) {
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
