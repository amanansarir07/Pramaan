import dotenv from 'dotenv'
import { createApp } from './app.js'
import { sessionConfiguration } from './auth/session.js'
import { openDatabase } from './database/database.js'
import { loadDocumentCategories } from './documents/categories.js'
import { SqliteDocumentRepository } from './documents/repository.js'
import { OcrRepository } from './ocr/repository.js'
import { startOcrService } from './ocr/service.js'
import { followUpWorker, startFollowUpWorker } from './registrations/follow-up-worker.js'
import { smsProvider } from './registrations/student-review.js'
import { SqliteRegistrationRepository } from './registrations/sqlite-repository.js'
import { ReviewService } from './review/service.js'
import { createVerificationAi } from './verification/ai.js'
import { VerificationRepository } from './verification/repository.js'

dotenv.config({ quiet: true })

const portValue = process.env.PORT?.trim() ?? '4000'
const port = Number(portValue)

if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer between 1 and 65535.')
  process.exit(1)
}

function startServer() {
  const categories = loadDocumentCategories()
  const auth = sessionConfiguration()
  const { database } = openDatabase()
  try {
    const ocr = new OcrRepository(database)
    const verification = new VerificationRepository(database)
    const records = new SqliteRegistrationRepository(database)
    const review = new ReviewService(database, verification)
    const app = createApp(records, new SqliteDocumentRepository(database),
      categories, ocr, database, auth, verification, review, createVerificationAi())
    const server = app.listen(port, '127.0.0.1', (error) => {
      if (error) {
        database.close()
        console.error(`Failed to listen on port ${port}.`)
        process.exitCode = 1
        return
      }

      console.log(`Pramaan backend listening on port ${port}`)
      const stopOcr = startOcrService(ocr)
      const stopFollowUp = startFollowUpWorker(followUpWorker(database, records, verification, review, smsProvider(auth.origin)))
      function stopServer() {
        process.removeListener('SIGINT', stopServer)
        process.removeListener('SIGTERM', stopServer)
        server.close(() => { void Promise.all([stopOcr(), stopFollowUp()]).finally(() => database.close()) })
      }
      process.once('SIGINT', stopServer)
      process.once('SIGTERM', stopServer)
    })
  } catch (error) {
    database.close()
    throw error
  }
}

try {
  startServer()
} catch {
  console.error('Failed to start Pramaan backend. Check the local database and authentication configuration.')
  process.exitCode = 1
}
