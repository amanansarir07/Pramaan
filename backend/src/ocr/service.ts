import { fork } from 'node:child_process'
import { join } from 'node:path'
import { extractCandidates } from './candidates.js'
import type { OcrRepository, PageExtraction } from './repository.js'

function runExtraction(input: { content: Uint8Array; mediaType: string }): Promise<PageExtraction[]> {
  const sourceMode = __filename.endsWith('.ts')
  const child = fork(join(__dirname, sourceMode ? 'worker.ts' : 'worker.js'), [], {
    execArgv: sourceMode ? ['--import', 'tsx'] : [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  let timer: ReturnType<typeof setTimeout>
  return new Promise<PageExtraction[]>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Text extraction timed out. Try a shorter PDF or a smaller image.')), 120_000)
    const unavailable = () => reject(new Error('The local OCR worker could not complete this extraction.'))
    child.once('error', unavailable)
    child.once('exit', unavailable)
    child.once('message', (message: { pages?: PageExtraction[]; error?: string }) => {
      if (message.pages) resolve(message.pages)
      else reject(new Error(message.error ?? 'Text extraction failed for this file.'))
    })
    child.send(input, (error) => { if (error) unavailable() })
  }).finally(() => {
    clearTimeout(timer)
    child.kill()
  })
}

export function startOcrService(repository: OcrRepository) {
  let running: Promise<void> | undefined

  async function processNext() {
    const job = repository.claim()
    if (!job) return
    const { documentId, attemptId } = job
    const input = repository.readInput(documentId)
    if (!input) return
    let pages: PageExtraction[]
    try {
      pages = await runExtraction(input)
    } catch (error) {
      repository.fail(documentId, attemptId, error instanceof Error ? error.message : 'Text extraction failed.')
      return
    }
    repository.complete(documentId, attemptId, pages, extractCandidates(pages))
  }

  function tick() {
    if (running) return
    running = processNext()
      .catch((error: unknown) => console.error('Could not update the OCR queue:', error))
      .finally(() => { running = undefined })
  }

  tick()
  const timer = setInterval(tick, 1000)
  return async () => {
    clearInterval(timer)
    await running
  }
}
