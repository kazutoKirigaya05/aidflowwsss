import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, type Event } from '../api'
import { useSession } from '../session'
import { CommunityPhoto, Field, Logo } from '../components/ui'

type Mode = 'signin' | 'setup' | 'setup-elsewhere' | 'forgot' | 'reset'

export function SignIn() {
  const { begin } = useSession()
  const [mode, setMode] = useState<Mode>('signin')
  const [event, setEvent] = useState<Event | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [fullName, setFullName] = useState('')
  const [code, setCode] = useState('')
  const [devCode, setDevCode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.title = 'Sign in - AidFlow'
    api
      .setupState()
      .then((s) => {
        setEvent(s.event)
        if (s.needs_setup) setMode(s.setup_allowed_here ? 'setup' : 'setup-elsewhere')
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  const go = (next: Mode) => {
    setMode(next)
    setError(null)
    setNote(null)
    setPassword('')
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (mode === 'signin') {
        begin(await api.login({ email, password, remember }), remember)
      } else if (mode === 'setup') {
        begin(await api.setup({ full_name: fullName, email, password }), true)
      } else if (mode === 'forgot') {
        const r = await api.forgot(email)
        setDevCode(r.dev_code)
        go('reset')
        setNote('If that email belongs to a coordinator, a code is on its way. It expires in 30 minutes.')
      } else {
        begin(await api.reset({ email, code, password }), false)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const heading = { signin: 'Sign in', setup: 'Set up the dashboard', 'setup-elsewhere': 'Set up the dashboard', forgot: 'Reset password', reset: 'Choose a new password' }[mode]
  const action = {
    signin: busy ? 'Signing in…' : 'Sign in',
    setup: busy ? 'Setting up…' : 'Create coordinator account',
    'setup-elsewhere': '',
    forgot: busy ? 'Sending…' : 'Send reset code',
    reset: busy ? 'Saving…' : 'Save password and sign in',
  }[mode]

  return (
    <div className="auth">
      <div className="scene">
        <CommunityPhoto />
        <div className="sign">
          <p className="line">{event?.name || 'Disaster relief coordination'}</p>
          <p>{event?.area || 'Every request sorted, staffed and tracked in one place.'}</p>
        </div>
      </div>
      <div className="light">
        <form onSubmit={submit} noValidate>
          <Logo markSize={36} />
          <h1 className="h1">{heading}</h1>

          {mode === 'setup' && (
            <p className="meta" style={{ margin: 0, fontSize: 14 }}>
              No coordinators yet. Create the first account. Once it exists, coordinators add each other from the
              menu under their name.
            </p>
          )}
          {mode === 'setup-elsewhere' && (
            <p style={{ margin: 0, font: '400 15px/1.45 var(--font-body)', color: 'var(--text-ink)' }}>
              No coordinators yet. For safety, the first account can only be created on the computer running AidFlow:
              open http://localhost:8000 there, or run{' '}
              <code style={{ font: '13px var(--font-mono)' }}>python -m app.manage create-coordinator</code> in the
              backend folder.
            </p>
          )}
          {note && <p className="meta" style={{ margin: 0, fontSize: 14 }}>{note}</p>}

          {mode === 'setup' && (
            <Field label="Full name">
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" required />
            </Field>
          )}
          {mode !== 'reset' && mode !== 'setup-elsewhere' && (
            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
            </Field>
          )}
          {mode === 'reset' && (
            <Field label="Code from the email">
              <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required />
            </Field>
          )}
          {mode !== 'forgot' && mode !== 'setup-elsewhere' && (
            <Field label={mode === 'signin' ? 'Password' : 'New password'} hint={mode === 'signin' ? undefined : 'At least 10 characters.'}>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                required
              />
            </Field>
          )}
          {mode === 'signin' && (
            <label className="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Keep me signed in on this device
            </label>
          )}

          {devCode && mode === 'reset' && (
            <p className="meta" style={{ margin: 0 }}>Development server, no email set up. Your code is {devCode}.</p>
          )}
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}

          {mode !== 'setup-elsewhere' && (
            <button className="btn full big" type="submit" disabled={busy}>
              {action}
            </button>
          )}
          {mode === 'signin' && (
            <button type="button" className="text-link" style={{ alignSelf: 'flex-start' }} onClick={() => go('forgot')}>
              Forgot password
            </button>
          )}
          {(mode === 'forgot' || mode === 'reset') && (
            <button type="button" className="text-link" style={{ alignSelf: 'flex-start' }} onClick={() => go('signin')}>
              Back to sign in
            </button>
          )}
          {mode === 'signin' && (
            <span style={{ display: 'flex', gap: '4px 24px', flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 16 }}>
              <Link className="text-link" to="/get-help">
                Need help? Send a request
              </Link>
              <Link className="text-link" to="/register-shelter">
                Register a volunteer shelter
              </Link>
            </span>
          )}
        </form>
      </div>
    </div>
  )
}
