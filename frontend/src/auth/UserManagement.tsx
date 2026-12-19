import { useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import DataTable from '../components/DataTable'
import Dialog from '../components/Dialog'
import { Alert, EmptyState, LoadingState, LoadError, StatusBadge } from '../components/Feedback'
import { Field } from '../components/Field'
import { api } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import { authMessage, roles, type User } from './session'

type ManagedUser = User & { active: boolean }

function AccountForm({ account, onSaved, onCancel }: {
  account?: ManagedUser
  onSaved: () => void
  onCancel: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = new FormData(event.currentTarget)
    const password = String(input.get('password') ?? '')
    const fields = { displayName: input.get('displayName'), role: input.get('role'), password: password || undefined }
    setBusy(true)
    setProblem('')
    try {
      if (account) await api.put<void>(`/users/${encodeURIComponent(account.id)}`, { ...fields, active: input.has('active') })
      else await api.post('/users', { ...fields, username: input.get('username') })
      onSaved()
    } catch (error) {
      setProblem(authMessage(error, 'Could not save this account. Check the details and try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={account ? `Edit ${account.username}` : 'Create staff account'} onDismiss={onCancel} busy={busy}>
      <form className="account-form" onSubmit={submit}>
        {problem && <Alert>{problem}</Alert>}
        <fieldset disabled={busy}>
          {!account && <Field htmlFor="account-username" label="Username">
            <input id="account-username" name="username" required minLength={3} maxLength={40} autoComplete="off" autoCapitalize="none" />
          </Field>}
          <Field htmlFor="account-name" label="Display name">
            <input id="account-name" name="displayName" required maxLength={100} defaultValue={account?.displayName} />
          </Field>
          <Field htmlFor="account-role" label="Role">
            <select id="account-role" name="role" defaultValue={account?.role ?? 'Registration Officer'}>
              {roles.map((role) => <option key={role}>{role}</option>)}
            </select>
          </Field>
          <Field htmlFor="account-password" label={account ? 'New password (optional)' : 'Initial password'} hint="Use at least 12 characters.">
            <input id="account-password" name="password" type="password" autoComplete="new-password"
              minLength={12} maxLength={256} required={!account} aria-describedby="account-password-hint" />
          </Field>
          {account && <label className="account-checkbox">
            <input name="active" type="checkbox" defaultChecked={account.active} /> Active account
          </label>}
          <div className="ui-dialog-actions">
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy}>{busy ? 'Saving account' : 'Save account'}</Button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  )
}

export default function UserManagement() {
  const { query, reload } = useApiQuery<ManagedUser[]>('/users')
  const [edit, setEdit] = useState<ManagedUser | 'new'>()
  const [notice, setNotice] = useState('')

  function openForm(account: ManagedUser | 'new') {
    setNotice('')
    setEdit(account)
  }

  return (
    <>
      <div className="page-heading registration-page-heading">
        <h1 id="staff-accounts">User management</h1>
        <Button variant="primary" aria-haspopup="dialog" onClick={() => openForm('new')}>New account</Button>
      </div>
      {edit && <AccountForm key={typeof edit === 'string' ? edit : edit.id} account={typeof edit === 'string' ? undefined : edit}
        onCancel={() => setEdit(undefined)} onSaved={() => {
          setEdit(undefined)
          setNotice('Account saved.')
          reload()
        }} />}
      {notice && <Alert tone="success">{notice}</Alert>}
      <section className="panel registration-list" aria-labelledby="staff-accounts">
        {query.status === 'loading' && <LoadingState>Loading accounts…</LoadingState>}
        {query.status === 'error' && <LoadError message={authMessage(query.error, 'Could not load staff accounts.')} onRetry={reload} />}
        {query.status === 'ready' && query.data.length === 0 && <EmptyState title="No staff accounts" />}
        {query.status === 'ready' && query.data.length > 0 && <DataTable titleId="staff-accounts" regionLabel="Staff accounts" className="account-table">
          <thead><tr><th scope="col">Staff account</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody>
            {query.data.map((user) => <tr key={user.id}>
              <td><strong>{user.displayName}</strong><span className="muted account-username">{user.username}</span></td>
              <td>{user.role}</td>
              <td><StatusBadge value={user.active ? 'Active' : 'Inactive'} /></td>
              <td><Button variant="quiet" aria-label={`Edit ${user.username}`} aria-haspopup="dialog" onClick={() => openForm(user)}>Edit</Button></td>
            </tr>)}
          </tbody>
        </DataTable>}
      </section>
    </>
  )
}
