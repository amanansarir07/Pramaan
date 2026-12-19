import type { DatabaseSync } from 'node:sqlite'
import type { Registration, RegistrationInput, RegistrationRepository } from './repository.js'

const registrationColumns = `
  id,
  student_full_name AS studentFullName,
  school_name AS schoolName,
  grade,
  academic_year AS academicYear,
  registration_workflow.status
`

export class SqliteRegistrationRepository implements RegistrationRepository {
  private readonly listRegistrations
  private readonly findRegistration
  private readonly insertRegistration
  private readonly updateRegistration

  constructor(database: DatabaseSync) {
    const select = `SELECT ${registrationColumns} FROM registrations
      JOIN registration_workflow ON registration_workflow.registration_id = registrations.id`
    this.listRegistrations = database.prepare(`${select} ORDER BY sequence DESC`)
    this.findRegistration = database.prepare(`${select} WHERE id = ?`)
    this.insertRegistration = database.prepare(`
      INSERT INTO registrations (id, student_full_name, school_name, grade, academic_year, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    this.updateRegistration = database.prepare(`
      UPDATE registrations SET student_full_name = ?, school_name = ?, grade = ?, academic_year = ?, updated_at = ?
      WHERE id = ? AND EXISTS (
        SELECT 1 FROM registration_workflow WHERE registration_id = ?
        AND status IN ('Draft', 'Documents uploaded', 'Corrections required')
      )
    `)
  }

  async list() {
    return this.listRegistrations.all() as unknown as Registration[]
  }

  async findById(id: string) {
    return this.findRegistration.get(id) as unknown as Registration | undefined
  }

  async create(registration: Registration) {
    const now = new Date().toISOString()
    this.insertRegistration.run(
      registration.id,
      registration.studentFullName,
      registration.schoolName,
      registration.grade,
      registration.academicYear,
      registration.status,
      now,
      now,
    )
  }

  async update(id: string, input: RegistrationInput) {
    return Number(this.updateRegistration.run(input.studentFullName, input.schoolName, input.grade, input.academicYear,
      new Date().toISOString(), id, id).changes) === 1
  }
}
