import { extractDocument, ExtractionFailure } from './extract.js'

process.once('message', async ({ content, mediaType }: { content: Uint8Array; mediaType: string }) => {
  try {
    const pages = await extractDocument(content, mediaType)
    process.send?.({ pages })
  } catch (error) {
    const message = error instanceof ExtractionFailure ? error.message : 'Text extraction failed for this file.'
    process.send?.({ error: message })
  }
})
