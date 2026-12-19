import dotenv from 'dotenv'
import { openDatabase } from './database.js'

dotenv.config({ quiet: true })

try {
  const { database, path } = openDatabase()
  database.close()
  console.log(`SQLite schema is up to date at ${path}`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
