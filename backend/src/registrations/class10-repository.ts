import type { DatabaseSync } from 'node:sqlite'
import { latinDigits } from '../verification/dates.js'

export interface Class10Record {
  schoolScope: string
  studentId: string
  source: string
  academicYear: string
  fields: {
    studentName: string
    studentNameNepali?: string
    dateOfBirth?: string
    dateCalendar?: 'AD' | 'BS'
    guardianNames?: string
    symbolNumber?: string
  }
}

export function class10Key(value: unknown) {
  if (typeof value !== 'string') return ''
  return latinDigits(value.normalize('NFKC')).trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function isClass12(grade: string) {
  return /^(?:(?:class|grade)\s*)?12$/iu.test(latinDigits(grade.trim()))
}

export class Class10Repository {
  private readonly select
  private readonly insert

  constructor(database: DatabaseSync) {
    this.select = database.prepare(`SELECT source, academic_year AS academicYear, fields_json AS fieldsJson
      FROM class10_records WHERE school_key = ? AND student_key = ?`)
    this.insert = database.prepare(`INSERT INTO class10_records(school_key, student_key, source, academic_year, fields_json)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(school_key, student_key) DO NOTHING`)
  }

  find(schoolScope: string, studentId: string) {
    const row = this.select.get(class10Key(schoolScope), class10Key(studentId)) as
      { source: string; academicYear: string; fieldsJson: string } | undefined
    return row && { source: row.source, academicYear: row.academicYear,
      fields: JSON.parse(row.fieldsJson) as Class10Record['fields'] }
  }

  insertIfMissing(record: Class10Record) {
    return this.insert.run(class10Key(record.schoolScope), class10Key(record.studentId), record.source, record.academicYear,
      JSON.stringify(record.fields)).changes === 1
  }
}
