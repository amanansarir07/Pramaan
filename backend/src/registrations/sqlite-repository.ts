import type { DatabaseSync } from 'node:sqlite'
import type { Registration, RegistrationInput, RegistrationRepository } from './repository.js'

import { latinDigits } from '../verification/dates.js'

export class StudentConflict extends Error {}

export function studentKey(input: RegistrationInput) {
  if (!input.studentId) return null
  return JSON.stringify([input.schoolName, input.academicYear.slice(0, 4), input.studentId].map(
    value => latinDigits(value.normalize('NFKC')).trim().replace(/\s+/gu, ' ').toLowerCase()))
}

function profile(input: RegistrationInput) {
  const { studentId, symbolNumber, nepaliName, previousSchool, dateOfBirth, dateCalendar, guardianNames, phone } = input
  return JSON.stringify({ studentId, symbolNumber, nepaliName, previousSchool, dateOfBirth, dateCalendar, guardianNames, phone })
}

function decode(row: Record<string, unknown>): Registration {
  const { profile, batchId, sheet, rowNumber, ...base } = row
  return { ...base, ...JSON.parse(String(profile)), ...(batchId ? { importSource: { batchId, sheet, row: rowNumber } } : {}) }
}

const registrationColumns = `
  id,
  student_full_name AS studentFullName,
  school_name AS schoolName,
  grade,
  academic_year AS academicYear,
  profile, batch_id AS batchId, sheet, row_number AS rowNumber, registration_workflow.status
`

export class SqliteRegistrationRepository implements RegistrationRepository {
  private readonly listRegistrations
  private readonly findRegistration
  private readonly insertRegistration
  private readonly updateRegistration

  constructor(private readonly database: DatabaseSync) {
    const select = `SELECT ${registrationColumns} FROM registrations
      JOIN registration_workflow ON registration_workflow.registration_id = registrations.id
      LEFT JOIN registration_imports ON registration_imports.registration_id = registrations.id`
    this.listRegistrations = database.prepare(`${select} ORDER BY sequence DESC`)
    this.findRegistration = database.prepare(`${select} WHERE id = ?`)
    this.insertRegistration = database.prepare(`
      INSERT INTO registrations (id, student_full_name, school_name, grade, academic_year, status, created_at, updated_at, profile, student_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    this.updateRegistration = database.prepare(`
      UPDATE registrations SET student_full_name = ?, school_name = ?, grade = ?, academic_year = ?, profile = ?, student_key = ?, updated_at = ?
      WHERE id = ? AND EXISTS (
        SELECT 1 FROM registration_workflow WHERE registration_id = ?
        AND (status IN ('Draft', 'Documents uploaded', 'Corrections required')
          OR (? = 1 AND status IN ('Verification pending', 'Under review')))
      )
    `)
  }

  async list() {
    return this.listRegistrations.all().map(decode)
  }

  async findById(id: string) {
    return this.findRecord(id)
  }

  findRecord(id: string) {
    const row = this.findRegistration.get(id)
    return row && decode(row)
  }

  hasStudent(key: string, exceptId = '') {
    return !!this.database.prepare('SELECT 1 FROM registrations WHERE student_key = ? AND id <> ?').get(key, exceptId)
  }

  async create(registration: Registration) {
    this.insert(registration)
  }

  insert(registration: Registration) {
    const key = studentKey(registration)
    if (key && this.hasStudent(key)) throw new StudentConflict('This student ID already exists at this school for this year.')
    const now = new Date().toISOString()
    this.insertRegistration.run(
      registration.id,
      registration.studentFullName,
      registration.schoolName,
      registration.grade,
      registration.academicYear,
      registration.status,
      now,
      now, profile(registration), key,
    )
  }

  async update(id: string, input: RegistrationInput) {
    return this.updateFields(id, input)
  }

  updateFields(id: string, input: RegistrationInput, reviewerDecision = false) {
    const key = studentKey(input)
    const source = this.database.prepare('SELECT student_key FROM registration_imports WHERE registration_id = ?').get(id)
    if (source && source.student_key !== key) throw new StudentConflict('Imported school, year and student ID identify this row and cannot be reassigned.')
    if (key && this.hasStudent(key, id)) throw new StudentConflict('This student ID already exists at this school for this year.')
    return Number(this.updateRegistration.run(input.studentFullName, input.schoolName, input.grade, input.academicYear, profile(input), key,
      new Date().toISOString(), id, id, Number(reviewerDecision)).changes) === 1
  }
}
