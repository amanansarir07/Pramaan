import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'

export function demoResetRouter(database: DatabaseSync) {
  const router = Router()
  router.get('/', (_request, response) => {
    response.json({ available: true })
  })
  router.post('/', (request, response) => {
    if (request.body?.confirm !== true) {
      response.status(400).json({ error: 'Confirm that you want to clear the demo registrations.' })
      return
    }
    database.exec('BEGIN IMMEDIATE')
    let removed: number
    try {
      // Imports are the registration reference without a cascading delete. Workflow locks apply to ordinary edits.
      database.exec('DELETE FROM registration_imports; DELETE FROM registration_workflow;')
      removed = Number(database.prepare('DELETE FROM registrations').run().changes)
      database.exec('DELETE FROM document_inbox; DELETE FROM submission_checks; COMMIT;')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    response.json({ removed })
  })
  return router
}
