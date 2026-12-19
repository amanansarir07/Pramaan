export interface RegistrationInput {
  studentFullName: string
  schoolName: string
  grade: string
  academicYear: string
}

export interface Registration extends RegistrationInput {
  id: string
  status: 'Draft'
}

export interface RegistrationRepository {
  list(): Promise<readonly Registration[]>
  findById(id: string): Promise<Registration | undefined>
  create(registration: Registration): Promise<void>
}
