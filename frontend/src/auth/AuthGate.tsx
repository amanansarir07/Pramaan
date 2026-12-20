import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, setCsrfToken } from '../lib/api'
import Brand from '../components/Brand'
import { Button } from '../components/Button'
import { Field } from '../components/Field'
import { Alert, LoadingState, LoadError } from '../components/Feedback'
import { AuthContext, authMessage, type Session } from './session'
import './auth.css'

let pendingSession: Promise<Session> | undefined

function loadSession() {
  pendingSession ??= api.get<Session>('/auth/session').finally(() => { pendingSession = undefined })
  return pendingSession
}

function Login({ signIn, expired }: {
  signIn: (username: string, password: string) => Promise<void>
  expired: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [showPassword, setShowPassword] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setProblem('')
    setBusy(true)
    try {
      await signIn(String(data.get('username') ?? ''), String(data.get('password') ?? ''))
    } catch (error) {
      setProblem(authMessage(error, 'Could not sign in. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login-screen">
      <section className="login-brand-panel" aria-label="Pramaan">
        <Brand />
        <div className="login-identity">
          <p className="login-kicker">Grade 12 registration</p>
          <p className="login-statement">Review records before submission.</p>
          <p className="login-caption">Student details, supporting documents, and approval in one workspace.</p>
        </div>
        <span className="login-event">Catalyst 2026</span>
      </section>
      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-content">
          <h1 id="login-title">Staff sign-in</h1>
          <p className="muted">Use your staff account to continue.</p>
          {expired && !problem && <Alert tone="info">Your session ended. Sign in again to continue.</Alert>}
          {problem && <Alert>{problem}</Alert>}
          <form className="login-form" onSubmit={submit}>
            <fieldset disabled={busy}>
              <Field htmlFor="login-username" label="Username">
                <input autoComplete="username" autoCapitalize="none" spellCheck={false} id="login-username" name="username" maxLength={40} required />
              </Field>
              <Field htmlFor="login-password" label="Password">
                <div className="login-password-control">
                  <input autoComplete="current-password" id="login-password" name="password" type={showPassword ? 'text' : 'password'} required />
                  <Button variant="quiet" aria-controls="login-password" onClick={() => setShowPassword(!showPassword)}>
                    {showPassword ? 'Hide password' : 'Show password'}
                  </Button>
                </div>
              </Field>
              <Button variant="primary" type="submit" busy={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
            </fieldset>
          </form>
          <p className="muted login-support">Contact your administrator for account access.</p>
        </div>
      </section>
    </main>
  )
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>()
  const [attempt, setAttempt] = useState(0)
  const [problem, setProblem] = useState('')
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    let active = true
    void loadSession().then((result) => {
      if (!active) return
      setCsrfToken(result.csrfToken)
      setSession(result)
      setProblem('')
    }).catch(() => { if (active) setProblem('Could not connect to sign-in services.') })
    return () => { active = false }
  }, [attempt])

  useEffect(() => {
    function expire() {
      setCsrfToken()
      setExpired(true)
      setSession(undefined)
      setAttempt((value) => value + 1)
    }
    window.addEventListener('pramaan:session-expired', expire)
    return () => window.removeEventListener('pramaan:session-expired', expire)
  }, [])

  useEffect(() => {
    if (!session?.user || !session.expiresAt) return
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('pramaan:session-expired')),
      Math.max(0, session.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [session])

  async function signIn(username: string, password: string) {
    const result = await api.post<Session>('/auth/login', { username, password })
    setCsrfToken(result.csrfToken)
    setSession(result)
    setExpired(false)
  }

  async function logout() {
    await api.post<void>('/auth/logout', {})
    setCsrfToken()
    setExpired(false)
    setSession(undefined)
    setAttempt((value) => value + 1)
  }

  if (session?.user) return <AuthContext.Provider value={{ user: session.user, logout }}>{children}</AuthContext.Provider>
  if (session) return <Login signIn={signIn} expired={expired} />
  return (
    <main className="login-loading">
      {problem ? <LoadError message={problem} onRetry={() => {
          setProblem('')
          setAttempt((value) => value + 1)
        }} /> : <LoadingState>Preparing sign-in…</LoadingState>}
    </main>
  )
}
