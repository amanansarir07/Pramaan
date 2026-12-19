export interface DocumentCategory {
  id: string
  label: string
}

const defaultCategories: DocumentCategory[] = [
  { id: 'birth-certificate', label: 'Birth certificate' },
  { id: 'previous-academic-record', label: 'Previous academic record' },
  { id: 'student-photograph', label: 'Student photograph' },
  { id: 'other', label: 'Other supporting document' },
]

export function loadDocumentCategories(value = process.env.DOCUMENT_CATEGORIES): readonly DocumentCategory[] {
  if (!value?.trim()) return defaultCategories

  const message = 'DOCUMENT_CATEGORIES must be a non-empty JSON array with unique category IDs and a label for each category.'
  let config: unknown
  try {
    config = JSON.parse(value)
  } catch {
    throw new Error(message)
  }
  if (!Array.isArray(config) || config.length === 0) throw new Error(message)

  const categories: DocumentCategory[] = []
  const seen = new Set<string>()
  for (const entry of config) {
    const { id, label } = (entry ?? {}) as Partial<DocumentCategory>
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || seen.has(id)
      || typeof label !== 'string' || !label.trim() || label.trim().length > 100) {
      throw new Error(message)
    }
    seen.add(id)
    categories.push({ id, label: label.trim() })
  }
  return categories
}
