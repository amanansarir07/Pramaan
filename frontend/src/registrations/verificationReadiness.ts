import { useEffect } from 'react'
import { api } from '../lib/api'
import type { RegistrationStatus } from './registrations'

export interface EvidenceProgress {
  total: number
  completed: number
  failed: { documentId: string; name: string }[]
  class10?: 'matched' | 'unmatched'
}

export function hasEvidence(evidence: EvidenceProgress) {
  return evidence.total > 0 || evidence.class10 === 'matched'
}

export function evidenceReady(evidence: EvidenceProgress) {
  return hasEvidence(evidence) && evidence.total === evidence.completed
}

export function verificationSubmitted(status: RegistrationStatus) {
  return status === 'Verification pending' || status === 'Under review'
}

export function useExtractionProgress<T>(path: string, polling: boolean, update: (state: T) => void) {
  useEffect(() => {
    if (!polling) return
    const controller = new AbortController()
    let timer: number
    async function check() {
      try {
        const state = await api.get<T>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
        if (!controller.signal.aborted) update(state)
      } catch {
        // The existing page state remains available while polling retries.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void check(), 2000)
    }
    timer = window.setTimeout(() => void check(), 2000)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, polling, update])
}
