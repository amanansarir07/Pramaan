import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import Dialog from '../components/Dialog'
import { Field } from '../components/Field'
import { Alert } from '../components/Feedback'
import { api } from '../lib/api'
import { documentError } from './documentUploads'
import {
  getServerFieldErrors,
  registrationFields,
  validateRegistration,
  type FieldErrors,
  type Registration,
  type RegistrationInput,
} from './registrations'

interface RegistrationFormProps {
  onSaved: (registration: Registration) => void
  onCancel: () => void
  registration?: Registration
}

export default function RegistrationForm({ onSaved, onCancel, registration }: RegistrationFormProps) {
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
      const saved = registration ? await api.put<Registration>(`/registrations/${encodeURIComponent(registration.id)}`, input)
        : await api.post<Registration>('/registrations', input)
      onSaved(saved)
    } catch (error) {
      const serverErrors = getServerFieldErrors(error)
      showErrors(serverErrors, Object.keys(serverErrors).length > 0
        ? 'Check the highlighted fields.'
        : documentError(error, 'Could not confirm the save. Refresh the registration before trying again.'))
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog title={registration ? 'Edit student information' : 'New registration'}
      description={registration ? 'All fields are required.' : 'All fields are required. This registration will be saved as a draft.'}
      onDismiss={onCancel} busy={saving}>
      <form ref={formRef} className="registration-dialog-form" onSubmit={submit} noValidate aria-busy={saving}>
        {message && <Alert>{message}</Alert>}
        <fieldset className="registration-fields" disabled={saving}>
          {registrationFields.map(({ name, label, maxLength, hint }) => {
            const describedBy = [hint && `${name}-hint`, errors[name] && `${name}-error`]
              .filter(Boolean).join(' ') || undefined
            return (
              <Field htmlFor={name} label={label} hint={hint || undefined} error={errors[name]} key={name}>
                <input
                  id={name}
                  name={name}
                  defaultValue={registration?.[name]}
                  required
                  maxLength={maxLength}
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={describedBy}
                />
              </Field>
            )
          })}
        </fieldset>
        <div className="ui-dialog-actions">
          <Button onClick={onCancel} disabled={saving}>Cancel</Button>
          <Button variant="primary" type="submit" busy={saving}>
            {saving ? 'Saving…' : registration ? 'Save changes' : 'Save draft'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
