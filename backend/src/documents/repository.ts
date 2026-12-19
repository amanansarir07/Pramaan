import type { DatabaseSync } from 'node:sqlite'

type MediaType = 'application/pdf' | 'image/jpeg' | 'image/png'

export interface RegistrationDocument {
  id: string
  categoryId: string
  categoryLabel: string
  originalName: string
  mediaType: MediaType
  sizeBytes: number
  uploadedAt: string
}

interface DocumentPreview {
  storedName: string
  mediaType: MediaType
  content: Uint8Array
}

const metadataColumns = `
  id, category_id AS categoryId, category_label AS categoryLabel, original_name AS originalName,
  media_type AS mediaType, size_bytes AS sizeBytes, uploaded_at AS uploadedAt
`

export class SqliteDocumentRepository {
  private readonly listDocuments
  private readonly insertDocument
  private readonly previewDocument
  private readonly deleteDocument

  constructor(database: DatabaseSync) {
    this.listDocuments = database.prepare(`
      SELECT ${metadataColumns} FROM registration_documents WHERE registration_id = ? ORDER BY sequence DESC
    `)
    this.insertDocument = database.prepare(`
      INSERT INTO registration_documents (
        id, registration_id, category_id, category_label, original_name, stored_name,
        media_type, size_bytes, uploaded_at, content
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    this.previewDocument = database.prepare(`
      SELECT stored_name AS storedName, media_type AS mediaType, content
      FROM registration_documents WHERE registration_id = ? AND id = ?
    `)
    this.deleteDocument = database.prepare('DELETE FROM registration_documents WHERE registration_id = ? AND id = ?')
  }

  list(registrationId: string) {
    return this.listDocuments.all(registrationId) as unknown as RegistrationDocument[]
  }

  create(registrationId: string, metadata: RegistrationDocument, storedName: string, content: Buffer) {
    const { id, categoryId, categoryLabel, originalName, mediaType, sizeBytes, uploadedAt } = metadata
    this.insertDocument.run(id, registrationId, categoryId, categoryLabel, originalName, storedName,
      mediaType, sizeBytes, uploadedAt, content)
  }

  preview(registrationId: string, documentId: string) {
    return this.previewDocument.get(registrationId, documentId) as unknown as DocumentPreview | undefined
  }

  delete(registrationId: string, documentId: string) {
    return Number(this.deleteDocument.run(registrationId, documentId).changes) === 1
  }
}
