import dotenv from 'dotenv'
import { openDatabase } from './database.js'

dotenv.config({ quiet: true })

try {
  const { database } = openDatabase()
  database.close()
  console.log('The SQLite schema is up to date.')
} catch {
  console.error('Could not migrate the local SQLite database.')
  process.exitCode = 1
}
