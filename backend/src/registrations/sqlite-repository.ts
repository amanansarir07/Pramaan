import type { DatabaseSync } from 'node:sqlite'
import type { Registration, RegistrationRepository } from './repository.js'

const registrationColumns = `
  id,
  student_full_name AS studentFullName,
  school_name AS schoolName,
  grade,
  academic_year AS academicYear,
  status
`

export class SqliteRegistrationRepository implements RegistrationRepository {
  private readonly listRegistrations
  private readonly findRegistration
  private readonly insertRegistration

  constructor(database: DatabaseSync) {
    this.listRegistrations = database.prepare(`SELECT ${registrationColumns} FROM registrations ORDER BY sequence DESC`)
    this.findRegistration = database.prepare(`SELECT ${registrationColumns} FROM registrations WHERE id = ?`)
    this.insertRegistration = database.prepare(`
      INSERT INTO registrations (id, student_full_name, school_name, grade, academic_year, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
}
