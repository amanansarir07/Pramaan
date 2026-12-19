import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import {
  getServerFieldErrors,
  registrationFields,
  validateRegistration,
  type FieldErrors,
  type Registration,
  type RegistrationInput,
} from './registrations'

interface RegistrationFormProps {
  onCreated: (registration: Registration) => void
  onCancel: () => void
}

export default function RegistrationForm({ onCreated, onCancel }: RegistrationFormProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const submitting = useRef(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')

  useEffect(() => {
    const firstInput = formRef.current?.elements.namedItem('studentFullName')
    if (firstInput instanceof HTMLInputElement) firstInput.focus()
  }, [])

  function showErrors(fieldErrors: FieldErrors, failure: string) {
    setErrors(fieldErrors)
    setMessage(failure)
    requestAnimationFrame(() => {
      const firstError = registrationFields.find(({ name }) => fieldErrors[name])
      if (!firstError) return
      const input = formRef.current?.elements.namedItem(firstError.name)
      if (input instanceof HTMLInputElement) input.focus()
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return

    const data = new FormData(event.currentTarget)
    const input: RegistrationInput = {
      studentFullName: String(data.get('studentFullName') ?? '').trim(),
      schoolName: String(data.get('schoolName') ?? '').trim(),
      grade: String(data.get('grade') ?? '').trim(),
      academicYear: String(data.get('academicYear') ?? '').trim(),
    }
    const fieldErrors = validateRegistration(input)

    if (Object.keys(fieldErrors).length > 0) {
      showErrors(fieldErrors, 'Check the highlighted fields.')
      return
    }

    setErrors({})
    setMessage('')
    submitting.current = true
    setSaving(true)
    try {
      onCreated(await api.post<Registration>('/registrations', input))
    } catch (error) {
      const serverErrors = getServerFieldErrors(error)
      showErrors(serverErrors, Object.keys(serverErrors).length > 0
        ? 'Check the highlighted fields.'
        : 'Could not confirm the save. Check the registration list before trying again.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <section className="panel registration-panel" id="new-registration" aria-labelledby="registration-form-title">
      <div className="registration-panel-heading">
        <h2 id="registration-form-title">New Registration</h2>
        <p className="muted">All fields are required. The registration will be saved as a draft.</p>
      </div>
      <form ref={formRef} onSubmit={submit} noValidate aria-busy={saving}>
        {message && <p className="registration-form-error" role="alert">{message}</p>}
        <fieldset className="registration-fields" disabled={saving}>
          {registrationFields.map(({ name, label, maxLength, hint }) => {
            const describedBy = [hint && `${name}-hint`, errors[name] && `${name}-error`]
              .filter(Boolean).join(' ') || undefined
            return (
              <div className="registration-field" key={name}>
                <label htmlFor={name}>{label}</label>
                <input
                  id={name}
                  name={name}
                  required
                  maxLength={maxLength}
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={describedBy}
                />
                {hint && <p id={`${name}-hint`} className="registration-hint">{hint}</p>}
                {errors[name] && <p id={`${name}-error`} className="registration-input-error">{errors[name]}</p>}
              </div>
            )
          })}
        </fieldset>
        <div className="registration-form-actions">
          <button className="refresh-button registration-button" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
          <button className="registration-button registration-primary" disabled={saving}>
            {saving ? 'Saving draft…' : 'Save draft'}
          </button>
        </div>
      </form>
    </section>
  )
}
