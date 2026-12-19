import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { permit } from '../auth/access.js'
import type { Registration, RegistrationInput, RegistrationRepository } from './repository.js'

import { comparableDate, latinDigits } from '../verification/dates.js'

export const fields = {
  studentId: { label: 'Student ID', max: 64 },
  symbolNumber: { label: 'SEE symbol number', max: 64 },
  nepaliName: { label: 'Student name in Nepali', max: 120 },
  previousSchool: { label: 'Previous school', max: 160 },
  dateOfBirth: { label: 'Date of birth', max: 10 },
  dateCalendar: { label: 'Birth calendar', max: 2 },
  guardianNames: { label: 'Guardian name', max: 120 },
  phone: { label: 'Contact phone', max: 25 },

  studentFullName: { label: 'Student full name', max: 120 },
  schoolName: { label: 'School name', max: 160 },
  grade: { label: 'Class / Grade', max: 40 },
  academicYear: { label: 'Academic year', max: 9 },
} satisfies Record<keyof RegistrationInput, { label: string; max: number }>

export function validateRegistration(body: unknown) {
  const data = body !== null && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {}
  const input: RegistrationInput = { studentFullName: '', schoolName: '', grade: '', academicYear: '' }
  const fieldErrors: Partial<Record<keyof RegistrationInput, string>> = {}

  for (const field of Object.keys(fields) as (keyof RegistrationInput)[]) {
    const raw = data[field]
    const value = typeof raw === 'string' ? raw.trim() : ''
    const { label, max } = fields[field]

    if (!['studentFullName', 'schoolName', 'grade', 'academicYear'].includes(field)) {
      if (raw === undefined || raw === '') continue
      if (typeof raw !== 'string') {
        fieldErrors[field] = label + ' must be text.'
        continue
      }
      if (!value) continue
    }
    if (!value) {
      fieldErrors[field] = `${label} is required.`
    } else if (value.length > max) {
      fieldErrors[field] = `${label} must be ${max} characters or fewer.`
    }

    input[field] = value
  }

  if (!fieldErrors.academicYear) {
    const years = /^[1-9]\d{3}(?:-([1-9]\d{3}))?$/.exec(input.academicYear)
    if (!years || (years[1] && Number(years[1]) !== Number(input.academicYear.slice(0, 4)) + 1)) {
      fieldErrors.academicYear = 'Enter a four-digit year or two consecutive years.'
    }
  }

  const { dateOfBirth, dateCalendar, phone } = input
  if (dateOfBirth || dateCalendar) {
    if (dateCalendar !== 'AD' && dateCalendar !== 'BS') fieldErrors.dateCalendar = 'Choose AD or BS.'
    else if (!dateOfBirth || !/^\d{4}-\d{2}-\d{2}$/.test(latinDigits(dateOfBirth))) fieldErrors.dateOfBirth = 'Use YYYY-MM-DD.'
    else {
      const date = comparableDate({ value: dateOfBirth, calendar: dateCalendar, pageConfidence: null })
      if ('reason' in date) fieldErrors.dateOfBirth = date.reason
      else if (date.iso > new Date().toISOString().slice(0, 10)) fieldErrors.dateOfBirth = 'Birth date cannot be in the future.'
    }
  }
  if (phone && !/^\+?\d{7,15}$/.test(latinDigits(phone).replace(/[ ()-]/g, ''))) {
    fieldErrors.phone = 'Enter a phone number with 7 to 15 digits.'
  }
  return { input, fieldErrors }
}

export function createRegistrationsRouter(repository: RegistrationRepository) {
  const router = Router()

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  router.get('/', async (_request, response) => {
    response.json(await repository.list())
  })

  router.post('/', permit('Registration Officer'), async (request, response) => {
    const { input, fieldErrors } = validateRegistration(request.body)
    if (Object.keys(fieldErrors).length > 0) {
      response.status(400).json({ error: 'Check the registration fields.', fieldErrors })
      return
    }

    const registration: Registration = { ...input, id: randomUUID(), status: 'Draft' }
    await repository.create(registration)
    response.location(`/api/registrations/${registration.id}`).status(201).json(registration)
  })

  router.get('/:id', async (request, response) => {
    const registration = await repository.findById(request.params.id)
    if (!registration) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }

    response.json(registration)
  })

  router.put('/:id', permit('Registration Officer'), async (request, response) => {
    const current = await repository.findById(request.params.id)
    if (!current) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    const body = request.body
    const { input, fieldErrors } = validateRegistration({ ...current, ...body,
      studentFullName: body?.studentFullName, schoolName: body?.schoolName,
      grade: body?.grade, academicYear: body?.academicYear })
    if (Object.keys(fieldErrors).length) {
      response.status(400).json({ error: 'Check the registration fields.', fieldErrors })
      return
    }
    if (!await repository.update(request.params.id, input)) {
      response.status(409).json({ error: 'Registration details can only be edited before submission or during corrections.' })
      return
    }
    response.json(await repository.findById(request.params.id))
  })

  return router
}
