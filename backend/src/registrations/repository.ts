export interface RegistrationInput {
  studentFullName: string
  schoolName: string
  grade: string
  academicYear: string
  studentId?: string
  symbolNumber?: string
  nepaliName?: string
  previousSchool?: string
  dateOfBirth?: string
  dateCalendar?: string
  guardianNames?: string
  phone?: string
}

export interface Registration extends RegistrationInput {
  importSource?: { batchId: string; sheet: string; row: number }
  id: string
  status: RegistrationStatus
}

export const registrationStatuses = [
  'Draft', 'Documents uploaded', 'Verification pending', 'Under review', 'Corrections required', 'Approved',
] as const

export type RegistrationStatus = (typeof registrationStatuses)[number]

export interface RegistrationRepository {
  list(): Promise<readonly Registration[]>
  findById(id: string): Promise<Registration | undefined>
  create(registration: Registration): Promise<void>
  update(id: string, input: RegistrationInput): Promise<boolean>
}
