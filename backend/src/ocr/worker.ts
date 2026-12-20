import { extractCandidates, type Candidates } from './candidates.js'
import { extractDocument, ExtractionFailure } from './extract.js'
import { extractVision } from './vision-pipeline.js'

process.once('message', async (input: { content: Uint8Array; mediaType: string; categoryId?: string }) => {
  // Read and release the local PDF before opening it for vision rendering.
  const [local] = await Promise.allSettled([extractDocument(input.content, input.mediaType)])
  const candidates: Candidates = local.status === 'fulfilled' ? extractCandidates(local.value) : {}
  if (local.status === 'fulfilled') process.send?.({ phase: 'local', pages: local.value, candidates })
  const [vision] = await Promise.allSettled([extractVision(input)])
  const automatic = vision.status === 'fulfilled' ? vision.value : undefined
  if (automatic) {
    for (const [field, values] of Object.entries(automatic.candidates) as [keyof Candidates, NonNullable<Candidates[keyof Candidates]>][]) {
      candidates[field] = [...(candidates[field] ?? []), ...values]
    }
  }
  const visionStatus = automatic?.status ?? { state: 'Fallback', note: 'Vision was interrupted. Showing local extraction.' }
  if (local.status === 'rejected' && !Object.keys(candidates).length) {
    const error = local.reason instanceof ExtractionFailure ? local.reason.message : 'Text extraction failed for this file.'
    process.send?.({ error, visionStatus })
    return
  }
  if (local.status === 'rejected') visionStatus.note += ' Local OCR did not complete.'
  process.send?.({ pages: local.status === 'fulfilled' ? local.value : [], candidates, visionStatus })
})
