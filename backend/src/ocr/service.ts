import { fork } from 'node:child_process'
import { join } from 'node:path'
import type { Candidates } from './candidates.js'
import type { VisionStatus } from './vision-pipeline.js'
import type { OcrRepository, PageExtraction } from './repository.js'

type WorkerExtraction = { phase?: 'local'; pages?: PageExtraction[]; candidates?: Candidates; error?: string; visionStatus?: VisionStatus }

function runExtraction(input: { content: Uint8Array; mediaType: string; categoryId?: string }): Promise<WorkerExtraction> {
  const sourceMode = __filename.endsWith('.ts')
  const child = fork(join(__dirname, sourceMode ? 'worker.ts' : 'worker.js'), [], {
    execArgv: sourceMode ? ['--import', 'tsx'] : [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  let timer: ReturnType<typeof setTimeout>
  return new Promise<WorkerExtraction>((resolve, reject) => {
    let local: WorkerExtraction | undefined
    function interrupted(reason: string) {
      if (local) {
        resolve({ ...local, visionStatus: { state: 'Fallback', note: 'Vision did not finish. Showing local extraction.' } })
      } else reject(new Error(reason))
    }
    timer = setTimeout(() => interrupted('Text extraction timed out. Try a shorter PDF or a smaller image.'), 150_000)
    const unavailable = () => interrupted('The extraction worker could not complete this document.')
    child.once('error', unavailable)
    child.once('exit', unavailable)
    child.on('message', (message: WorkerExtraction) => {
      if (message.phase === 'local') local = message
      else resolve(message)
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
    try {
      const result = await runExtraction(input)
      if (!result.pages || !result.candidates) {
        repository.fail(documentId, attemptId, result.error ?? 'Text extraction failed.', result.visionStatus)
        return
      }
      repository.complete(documentId, attemptId, result.pages, result.candidates, result.visionStatus)
    } catch (error) {
      repository.fail(documentId, attemptId, error instanceof Error ? error.message : 'Text extraction failed.')
    }
  }

  function tick() {
    if (running) return
    running = processNext()
      .catch(() => console.error('Could not update the OCR queue.'))
      .finally(() => { running = undefined })
  }

  tick()
  const timer = setInterval(tick, 1000)
  return async () => {
    clearInterval(timer)
    await running
  }
}
