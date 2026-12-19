import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateDatabase } from './migrations.js'

export function openDatabase() {
  const path = resolve(__dirname, '../..', process.env.DATABASE_PATH?.trim() || 'data/pramaan.sqlite')
  let database: DatabaseSync | undefined

  try {
    mkdirSync(dirname(path), { recursive: true })
    database = new DatabaseSync(path)
    database.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;')
    migrateDatabase(database)
    return { database, path }
  } catch (error) {
    database?.close()
    throw new Error(`Could not initialize SQLite database at ${path}.`, { cause: error })
  }
}
