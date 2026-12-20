import dotenv from 'dotenv'
import { openDatabase } from '../database/database.js'
import type { Role } from './identity.js'
import { hashPassword, validNewPassword } from './passwords.js'
import { AuthRepository } from './repository.js'

dotenv.config({ quiet: true })
dotenv.config({ path: '.env.demo.local', quiet: true })

async function seed() {
  if (process.env.NODE_ENV !== 'development' || process.env.PRAMAAN_DEMO_SEED !== 'true') {
    throw new Error('Demo seeding requires NODE_ENV=development and PRAMAAN_DEMO_SEED=true.')
  }
  const accounts: { username: string; displayName: string; role: Role; password: string | undefined }[] = [
    { username: 'admin', displayName: 'Administrator', role: 'Administrator', password: process.env.DEMO_ADMIN_PASSWORD },
    { username: 'officer', displayName: 'Registration Officer', role: 'Registration Officer', password: process.env.DEMO_OFFICER_PASSWORD },
    { username: 'reviewer', displayName: 'Reviewer', role: 'Reviewer', password: process.env.DEMO_REVIEWER_PASSWORD },
  ]
  if (accounts.some(({ password }) => !validNewPassword(password)) || new Set(accounts.map(({ password }) => password)).size !== accounts.length) {
    throw new Error('Set three distinct demo passwords of at least 12 characters in the local environment.')
  }
  const { database } = openDatabase()
  try {
    const repository = new AuthRepository(database)
    let created = 0
    for (const { username, displayName, role, password } of accounts) {
      if (password && !repository.byUsername(username) && !repository.byUsername('demo-' + username)) {
        if (repository.create({ username, displayName, role }, await hashPassword(password))) created += 1
      }
    }
    console.log(`Created ${created} development demo accounts. Existing accounts were preserved.`)
  } finally {
    database.close()
  }
}

seed().catch(() => {
  console.error('Demo accounts could not be initialized. Check the development opt-in, local database and three distinct passwords.')
  process.exitCode = 1
})
