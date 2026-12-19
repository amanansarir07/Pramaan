import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import Dialog from '../components/Dialog'
import { Field } from '../components/Field'
import { Alert } from '../components/Feedback'
import { api } from '../lib/api'
import { documentError } from './documentUploads'
import {
  getServerFieldErrors,
  registrationFields, requiredField,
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
      if (input instanceof HTMLElement) input.focus()
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return

    const data = new FormData(event.currentTarget)
    const input = Object.fromEntries(registrationFields.map(({ name }) =>
      [name, String(data.get(name) ?? '').trim()])) as RegistrationInput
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
      description={registration?.importSource ? 'School, year and student ID identify the imported row. Required fields are marked *.' : 'Required fields are marked *. Enter dates with their calendar.'}
      onDismiss={onCancel} busy={saving}>
      <form ref={formRef} className="registration-dialog-form" onSubmit={submit} noValidate aria-busy={saving}>
        {message && <Alert>{message}</Alert>}
        <fieldset className="registration-fields" disabled={saving}>
          {registrationFields.map(({ name, label, maxLength, hint }) => {
            const describedBy = [hint && `${name}-hint`, errors[name] && `${name}-error`]
              .filter(Boolean).join(' ') || undefined
            return (
              <Field htmlFor={name} label={requiredField(name) ? label + ' *' : label} hint={hint || undefined} error={errors[name]} key={name}>
                {name === 'dateCalendar' ? (
                  <select id={name} name={name} defaultValue={registration?.dateCalendar ?? ''}
                    aria-invalid={!!errors[name]} aria-describedby={describedBy}>
                    <option value="">Select calendar</option>
                    <option value="AD">AD / Gregorian</option>
                    <option value="BS">BS / Bikram Sambat</option>
                  </select>
                ) : <input
                  id={name}
                  name={name}
                  defaultValue={registration?.[name]}
                  required={requiredField(name)}
                  readOnly={!!registration?.importSource && ['schoolName', 'academicYear', 'studentId'].includes(name)}
                  maxLength={maxLength}
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={describedBy}
                />}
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
