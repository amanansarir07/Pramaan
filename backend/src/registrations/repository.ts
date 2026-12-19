export interface RegistrationInput {
  studentFullName: string
  schoolName: string
  grade: string
  academicYear: string
}

export interface Registration extends RegistrationInput {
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
