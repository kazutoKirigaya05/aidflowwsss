import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, type Shelter, type Team, type TeamInput } from '../api'
import { Shell } from '../components/Shell'
import { Confirm, Field, Modal, Tag, Toast } from '../components/ui'
import { day } from '../format'
import { usePolling } from '../session'

function TeamEditor({ team, town, onClose, onSaved }: { team: Team | null; town?: string; onClose: () => void; onSaved: (m: string) => void }) {
  const [form, setForm] = useState<TeamInput>({
    name: team?.name ?? '',
    lead_name: team?.lead_name ?? '',
    lead_phone: team?.lead_phone ?? '',
    town: team?.town ?? town ?? '',
    latitude: team?.latitude ?? null,
    longitude: team?.longitude ?? null,
    members: team?.members ?? 2,
    is_active: team?.is_active ?? true,
  })
  const [lat, setLat] = useState(team?.latitude?.toString() ?? '')
  const [lon, setLon] = useState(team?.longitude?.toString() ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [locating, setLocating] = useState(false)
  const [asking, setAsking] = useState(false)
  const set = <K extends keyof TeamInput>(k: K, v: TeamInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    const latitude = lat.trim() === '' ? null : Number(lat)
    const longitude = lon.trim() === '' ? null : Number(lon)
    if (Number.isNaN(latitude) || Number.isNaN(longitude) || (latitude == null) !== (longitude == null)) {
      setError('Enter both coordinates as numbers, like 40.05 and -86.02, or leave both empty.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const body = { ...form, latitude, longitude }
      if (team) await api.updateTeam(team.id, body)
      else await api.createTeam(body)
      onSaved(team ? `${form.name} saved.` : `${form.name} added.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!team) return
    setAsking(false)
    setBusy(true)
    try {
      await api.deleteTeam(team.id)
      onSaved(`${team.name} removed.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const here = () => {
    if (!navigator.geolocation) return setError("This browser can't share its location.")
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLat(p.coords.latitude.toFixed(5))
        setLon(p.coords.longitude.toFixed(5))
        setLocating(false)
      },
      () => {
        setError("Couldn't get this device's location. Type the coordinates instead.")
        setLocating(false)
      },
    )
  }

  if (team && asking)
    return (
      <Confirm title={`Remove ${team.name}?`} text="This can't be undone. Requests the team already handled keep their history." action="Remove team"
        onYes={() => void remove()} onClose={() => setAsking(false)} />
    )
  return (
    <Modal
      label={team ? team.name : 'Add a team'}
      onClose={onClose}
      foot={
        <>
          {team ? (
            <button type="button" className="text-link" style={{ color: 'var(--sev-1)' }} onClick={() => setAsking(true)} disabled={busy}>
              Remove team
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn quiet" onClick={onClose}>Cancel</button>
            <button className="btn" type="submit" form="team-form" disabled={busy}>
              {busy ? 'Saving…' : team ? 'Save team' : 'Add team'}
            </button>
          </div>
        </>
      }
    >
      <form id="team-form" onSubmit={save} className="modal-body" style={{ gap: 16 }}>
        <Field label="Team name">
          <input value={form.name} onChange={(e) => set('name', e.target.value)} required />
        </Field>
        <div className="grid2">
          <Field label="Lead">
            <input value={form.lead_name} onChange={(e) => set('lead_name', e.target.value)} />
          </Field>
          <Field label="Lead's phone">
            <input type="tel" value={form.lead_phone} onChange={(e) => set('lead_phone', e.target.value)} />
          </Field>
          <Field label="Home town">
            <input value={form.town} onChange={(e) => set('town', e.target.value)} required />
          </Field>
          <Field label="Volunteers on the team">
            <input type="number" min={1} max={500} value={form.members} onChange={(e) => set('members', Math.max(1, Number(e.target.value) || 1))} />
          </Field>
          <Field label="Base latitude" hint="Optional">
            <input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
          </Field>
          <Field label="Base longitude" hint="Optional">
            <input inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} />
          </Field>
        </div>
        <span>
          <button type="button" className="text-link" onClick={here} disabled={locating}>
            {locating ? 'Finding…' : 'Use this device’s location'}
          </button>
        </span>
        <label className="check">
          <input type="checkbox" checked={form.is_active} onChange={(e) => set('is_active', e.target.checked)} />
          On duty, offered for assignments
        </label>
        {error && <p className="error-text">{error}</p>}
      </form>
    </Modal>
  )
}

const SHELTER_STATUS = { pending: 'Waiting for approval', approved: 'Approved', declined: 'Declined' }

export function Teams() {
  const [params] = useSearchParams()
  const staffTown = params.get('town') ?? undefined
  const teams = usePolling((signal) => api.teams(undefined, signal), [], 10000)
  const shelters = usePolling((signal) => api.shelters(signal), [], 15000)
  const [editing, setEditing] = useState<Team | 'new' | null>(staffTown ? 'new' : null)
  const [toast, setToast] = useState<string | null>(null)

  const setStatus = async (s: Shelter, status: Shelter['status']) => {
    try {
      await api.setShelterStatus(s.id, status)
      setToast(`${s.name}: ${SHELTER_STATUS[status].toLowerCase()}.`)
      shelters.reload()
    } catch (e) {
      setToast((e as Error).message)
    }
  }

  return (
    <Shell title="Teams and shelters">
      <div className="page-head">
        <h1 className="h1">Field teams</h1>
        <button className="btn" onClick={() => setEditing('new')}>Add team</button>
      </div>

      <div className="box list">
        {teams.error && !teams.data && <div className="error-text">{teams.error}</div>}
        {teams.data?.length === 0 && (
          <div className="empty">
            <p>Add the field teams you can send, with their lead’s phone so assignments reach them by text.</p>
            <button className="btn secondary" onClick={() => setEditing('new')}>Add the first team</button>
          </div>
        )}
        {teams.data?.map((t) => (
          <button key={t.id} className="item" onClick={() => setEditing(t)}>
            <span className="grow">
              <b>{t.name}</b>
              <span>{t.town}{t.lead_name ? `, led by ${t.lead_name}` : ', no lead on file'}</span>
              {t.current.length > 0 && <span className="meta">Out on {t.current.join(', ')}</span>}
            </span>
            <span className="num">
              {!t.is_active ? <Tag>Off duty</Tag> : t.free > 0 ? <Tag tone="info">{t.free} free</Tag> : <Tag tone="alert">Booked</Tag>}
              <br /><span className="meta">{t.members} on the team</span>
            </span>
          </button>
        ))}
      </div>

      <div className="page-head" style={{ marginTop: 10 }}>
        <h2 className="h2">Volunteer shelters</h2>
        <Link className="text-link" to="/register-shelter">Open the registration form</Link>
      </div>
      <div className="box list">
        {shelters.data?.length === 0 && (
          <div>No shelters registered yet. Share the registration form with churches, schools and community centers.</div>
        )}
        {shelters.data?.map((s) => (
          <div key={s.id} className="item shelter" style={{ alignItems: 'flex-start' }}>
            <div className="grow" style={{ gap: 5 }}>
              <b>{s.name}, {s.town}</b>
              <span>{s.address}. {s.beds} beds{s.open_from ? `, open from ${day(s.open_from)}` : ''}</span>
              <span>
                {s.contact_name}, <a href={`tel:${s.contact_phone}`}>{s.contact_phone}</a>
                {s.contact_email ? `, ${s.contact_email}` : ''}
              </span>
              {s.offers.length > 0 && <span className="row" style={{ gap: 6 }}>{s.offers.map((o) => <Tag key={o}>{o}</Tag>)}</span>}
            </div>
            <div className="row">
              <Tag tone={s.status === 'pending' ? 'alert' : s.status === 'approved' ? 'info' : 'neutral'}>{SHELTER_STATUS[s.status]}</Tag>
              {s.status !== 'approved' && <button className="btn secondary" onClick={() => void setStatus(s, 'approved')}>Approve</button>}
              {s.status !== 'declined' && <button className="btn quiet" onClick={() => void setStatus(s, 'declined')}>Decline</button>}
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <TeamEditor
          team={editing === 'new' ? null : editing}
          town={staffTown}
          onClose={() => setEditing(null)}
          onSaved={(m) => {
            setEditing(null)
            setToast(m)
            teams.reload()
          }}
        />
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </Shell>
  )
}
