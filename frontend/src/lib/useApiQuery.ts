import { useEffect, useState } from 'react'
import { api } from './api'

type Query<T> = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T }

export function useApiQuery<T>(path: string) {
  const [query, setQuery] = useState<Query<T>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    api.get<T>(path).then(
      (data) => { if (active) setQuery({ status: 'ready', data }) },
      (error: unknown) => { if (active) setQuery({ status: 'error', error }) },
    )
    return () => { active = false }
  }, [path, attempt])

  function reload() {
    setQuery({ status: 'loading' })
    setAttempt((current) => current + 1)
  }

  return { query, reload }
}
