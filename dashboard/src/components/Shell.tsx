import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { Activity, Bell, BellRing, ClipboardCheck, ListOrdered, Map as MapIcon, Smartphone, Users } from 'lucide-react'
import { PhoneLink } from './PhoneLink'
import { useAlerts } from '../alerts'
import { api } from '../api'
import { useSession } from '../session'
import { day } from '../format'
import { Field, Logo, Modal } from './ui'

const NAV = [
  { to: '/queue', label: 'Sorting queue', short: 'Queue', icon: ListOrdered, count: true },
  { to: '/review', label: 'Review next', short: 'Review', icon: ClipboardCheck },
  { to: '/teams', label: 'Teams and shelters', short: 'Teams', icon: Users },
  { to: '/coverage', label: 'Coverage map', short: 'Map', icon: MapIcon },
  { to: '/operations', label: 'Operations', short: 'Ops', icon: Activity },
]

function MainNav() {
  const { openCount, setOpenCount } = useSession()
  useEffect(() => {
    if (openCount != null) return
    const ctrl = new AbortController()
    api.queue({ tab: 'severity' }, ctrl.signal).then((q) => setOpenCount(q.total_open)).catch(() => {})
    return () => ctrl.abort()
  }, [openCount, setOpenCount])
  const { pathname } = useLocation()
  return (
    <nav className="nav" aria-label="Main">
      {NAV.map(({ to, label, short, icon: Icon, count }) => (
        <NavLink key={to} to={to} title={label} aria-label={label} aria-current={pathname.startsWith(to) ? 'page' : undefined}>
          <Icon size={22} aria-hidden="true" />
          <span className="long">{label}</span>
          <span className="short">{short}</span>
          {count && openCount != null && <span className="count">{openCount}</span>}
        </NavLink>
      ))}
    </nav>
  )
}

function EventEditor({ onClose }: { onClose: () => void }) {
  const { event, refreshEvent } = useSession()
  const [name, setName] = useState(event?.name ?? '')
  const [area, setArea] = useState(event?.area ?? '')
  const [link, setLink] = useState(event?.request_link ?? '')
  const [active, setActive] = useState(event?.is_active ?? true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.saveEvent({ name, area, request_link: link, is_active: active })
      await refreshEvent()
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal label="Event" onClose={onClose}>
      <form onSubmit={save} className="modal-body" style={{ gap: 16 }}>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Flood Response" required />
        </Field>
        <Field label="Area">
          <input value={area} onChange={(e) => setArea(e.target.value)} placeholder="Johnson County, IN" />
        </Field>
        <Field label="Request link for requesters" hint="Optional. Shown on the coordinator sign-in screen.">
          <input value={link} onChange={(e) => setLink(e.target.value)} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="btn full" type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Saving…' : 'Save event'}
        </button>
      </form>
    </Modal>
  )
}

function AddCoordinator({ onClose }: { onClose: () => void }) {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const c = await api.addCoordinator({ full_name: fullName, email, password })
      setDone(`${c.full_name} can now sign in with ${c.email}. Give them the password yourself, in person or by phone.`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal label="Add a coordinator" onClose={onClose}>
      {done ? (
        <div className="modal-body">
          <p style={{ margin: 0, color: 'var(--text-ink)' }}>{done}</p>
          <button className="btn full" onClick={onClose}>
            Done
          </button>
        </div>
      ) : (
        <form onSubmit={save} className="modal-body" style={{ gap: 16 }}>
          <Field label="Full name">
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} required autoComplete="off" />
          </Field>
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
          </Field>
          <Field label="Temporary password" hint="At least 10 characters.">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} required autoComplete="new-password" />
          </Field>
          {error && <p className="error-text">{error}</p>}
          <button className="btn full" type="submit" disabled={busy}>
            {busy ? 'Adding…' : 'Add coordinator'}
          </button>
        </form>
      )}
    </Modal>
  )
}

function TopBar({ onEditEvent, onPhone }: { onEditEvent: () => void; onPhone: () => void }) {
  const { coordinator, event, onDuty, signOut } = useSession()
  const alerts = useAlerts()
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  return (
    <header className="topbar">
      <span className="brand"><Logo markSize={30} /></span>
      <MainNav />
      <button
        className="event-title"
        title={[
          event ? `${event.is_active ? 'Active' : 'Ended'}${event.started_at ? `, started ${day(event.started_at)}` : ''}` : '',
          onDuty.length ? `Coordinators on duty: ${onDuty.join(', ')}` : '',
          'Click to edit the event',
        ].filter(Boolean).join('. ')}
        onClick={onEditEvent}
      >
        <b>{event ? event.name : 'Set up the event'}</b>
        {event?.area && <span>{event.area}{event.is_active ? '' : ', ended'}</span>}
      </button>
      <button className={`btn quiet bell${alerts.on ? ' icon' : ''}`} aria-pressed={alerts.on} onClick={alerts.toggle}
        title={alerts.on ? 'Alerts for new requests are on. Click to turn them off.' : 'Play a sound and show a notification when a request comes in'}
        aria-label={alerts.on ? 'Alerts for new requests' : undefined}>
        {alerts.on ? <BellRing size={20} aria-hidden="true" /> : <><Bell size={20} aria-hidden="true" /><span>Turn on alerts</span></>}
      </button>
      <button className="btn quiet icon phone-btn" onClick={onPhone} title="Open on a phone" aria-label="Open on a phone">
        <Smartphone size={20} aria-hidden="true" />
      </button>
      {coordinator && (
        <div ref={ref}>
          <button className="who" aria-expanded={open} aria-label={`${coordinator.full_name}, account`} onClick={() => setOpen((o) => !o)}>
            <span>{coordinator.full_name}</span>
            <span className="avatar">{coordinator.initials}</span>
          </button>
          {open && (
            <div className="menu-pop" role="menu">
              <div>
                <div style={{ fontWeight: 600 }}>{coordinator.full_name}</div>
                <div className="meta">{coordinator.email}</div>
              </div>
              <button
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  setAdding(true)
                }}
              >
                Add a coordinator
              </button>
              <button role="menuitem" style={{ color: 'var(--warn-text)' }} onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      )}
      {adding && <AddCoordinator onClose={() => setAdding(false)} />}
    </header>
  )
}

// A page with a side map passes it as `map`: it runs to the edge of the
// window beside the scrolling column, instead of sitting in a box.
export function Shell({ title, children, map, mapFirst = false, hasAction = false }: {
  title: string
  children: ReactNode
  map?: ReactNode
  mapFirst?: boolean
  hasAction?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    document.title = `${title} - AidFlow`
  }, [title])

  return (
    <div className="shell">
      <TopBar onEditEvent={() => setEditing(true)} onPhone={() => setPhone(true)} />
      <div className={`body${map ? ' with-map' : ''}${mapFirst ? ' map-first' : ''}`}>
        <main className={`main${hasAction ? ' has-action' : ''}`}>{children}</main>
        {map}
      </div>
      {editing && <EventEditor onClose={() => setEditing(false)} />}
      {phone && <PhoneLink onClose={() => setPhone(false)} />}
    </div>
  )
}
