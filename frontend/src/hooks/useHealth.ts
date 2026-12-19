import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'

type Health = {
  status: 'checking' | 'connected' | 'disconnected'
  message: string
  checkedAt?: Date
}

export function useHealth() {
  const [health, setHealth] = useState<Health>({
    status: 'checking',
    message: 'Checking backend connection...',
  })

  const check = useCallback(async () => {
    setHealth({
      status: 'checking',
      message: 'Checking backend connection...',
    })

    try {
      const result = await api.get<unknown>('/health')

      if (result && typeof result === 'object' && 'status' in result) {
        const status = String(result.status).toLowerCase()

        if (['error', 'down', 'unhealthy', 'failed'].includes(status)) {
          throw new Error(`Backend reported status: ${status}.`)
        }
      }

      setHealth({
        status: 'connected',
        message: 'The backend health endpoint responded successfully.',
        checkedAt: new Date(),
      })
    } catch (error) {
      setHealth({
        status: 'disconnected',
        message: error instanceof Error ? error.message : 'Connection failed.',
        checkedAt: new Date(),
      })
    }
  }, [])

  useEffect(() => {
    const initialCheck = window.setTimeout(() => void check(), 0)
    const timer = window.setInterval(() => void check(), 30000)

    return () => {
      window.clearTimeout(initialCheck)
      window.clearInterval(timer)
    }
  }, [check])

  return { ...health, check }
}
