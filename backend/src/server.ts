import dotenv from 'dotenv'
import { createApp } from './app.js'
import { openDatabase } from './database/database.js'
import { loadDocumentCategories } from './documents/categories.js'
import { SqliteDocumentRepository } from './documents/repository.js'
import { OcrRepository } from './ocr/repository.js'
import { startOcrService } from './ocr/service.js'
import { SqliteRegistrationRepository } from './registrations/sqlite-repository.js'

dotenv.config({ quiet: true })

const portValue = process.env.PORT?.trim() ?? '4000'
const port = Number(portValue)

if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer between 1 and 65535.')
  process.exit(1)
}

function startServer() {
  const categories = loadDocumentCategories()
  const reviewerKey = process.env.OCR_REVIEWER_KEY?.trim() || undefined
  if (reviewerKey && (reviewerKey.length < 24 || /\s/u.test(reviewerKey))) {
    throw new Error('OCR_REVIEWER_KEY must contain at least 24 characters and no whitespace.')
  }
  const { database } = openDatabase()
  try {
    const ocr = new OcrRepository(database)
    const app = createApp(new SqliteRegistrationRepository(database), new SqliteDocumentRepository(database),
      categories, ocr, reviewerKey)
    const server = app.listen(port, '127.0.0.1', (error) => {
      if (error) {
        database.close()
        console.error(`Failed to start Pramaan backend on port ${port}:`, error.message)
        process.exitCode = 1
        return
      }

      console.log(`Pramaan backend listening on port ${port}`)
      const stopOcr = startOcrService(ocr)
      function stopServer() {
        process.removeListener('SIGINT', stopServer)
        process.removeListener('SIGTERM', stopServer)
        server.close(() => { void stopOcr().finally(() => database.close()) })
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
} catch (error) {
  console.error('Failed to start Pramaan backend:', error)
  process.exitCode = 1
}
