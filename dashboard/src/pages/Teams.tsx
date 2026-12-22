import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, type Shelter, type Team, type TeamInput } from '../api'
import { Shell } from '../components/Shell'
import { Field, Modal, Tag, Toast } from '../components/ui'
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
    if (!team || !window.confirm(`Remove ${team.name}? This can't be undone.`)) return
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

  return (
    <Modal
      label={team ? team.name : 'Add a Team'}
      onClose={onClose}
      foot={
        <>
          {team ? (
            <button type="button" className="text-link" style={{ color: 'var(--warn-text)' }} onClick={() => void remove()} disabled={busy}>
              Remove Team
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn quiet" onClick={onClose}>Cancel</button>
            <button className="btn" type="submit" form="team-form" disabled={busy}>
              {busy ? 'Saving…' : team ? 'Save Team' : 'Add Team'}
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
          <button type="button" className="text-link" style={{ fontSize: 13 }} onClick={here} disabled={locating}>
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

  const teamCols = { gridTemplateColumns: 'minmax(0,1fr) 180px 140px 96px 140px' }
  return (
    <Shell title="Assign Teams">
      <div className="page-head">
        <div className="titles">
          <h1 className="h1">Assign Teams</h1>
        </div>
        <button className="btn" onClick={() => setEditing('new')}>Add Team</button>
      </div>

      <div className="box ttable">
        <div className="tr head" style={teamCols}>
          <span>Team</span><span>Lead</span><span>Town</span><span style={{ textAlign: 'right' }}>Volunteers</span><span>Status</span>
        </div>
        {teams.error && !teams.data && <div className="tr"><span className="error-text">{teams.error}</span></div>}
        {teams.data?.length === 0 && (
          <div style={{ padding: '14px 16px', color: 'var(--text-ink)' }}>
            No teams yet. Add the field teams you can send, with their lead's phone so assignments reach them by text.
          </div>
        )}
        {teams.data?.map((t) => (
          <button key={t.id} className="tr" style={{ ...teamCols, width: '100%', border: 0, background: '#fff', textAlign: 'left', cursor: 'pointer', height: 'auto', minHeight: 40, padding: '8px 16px' }} onClick={() => setEditing(t)}>
            <span style={{ fontWeight: 600 }}>
              {t.name}
              {t.current.length > 0 && <span className="meta" style={{ fontWeight: 400 }}>, on {t.current.join(', ')}</span>}
            </span>
            <span>{t.lead_name || <span className="muted">No lead on file</span>}</span>
            <span>{t.town}</span>
            <span style={{ textAlign: 'right' }}>{t.members}</span>
            <span style={{ color: !t.is_active ? 'var(--disabled-text)' : t.free > 0 ? 'var(--text-ink)' : 'var(--warn-text)' }}>
              {!t.is_active ? 'Off duty' : t.free > 0 ? `${t.free} free` : 'Booked'}
            </span>
          </button>
        ))}
      </div>

      <div className="page-head" style={{ marginTop: 8 }}>
        <h2 className="h3">Volunteer shelters</h2>
        <a className="text-link" href="/register-shelter" target="_blank" rel="noreferrer">Open the registration form</a>
      </div>
      <div className="box">
        {shelters.data?.length === 0 && (
          <div style={{ padding: '14px 16px', color: 'var(--text-ink)' }}>
            No shelters registered yet. Share the registration form with churches, schools and community centers.
          </div>
        )}
        {shelters.data?.map((s, i) => (
          <div key={s.id} style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', gap: 16, boxShadow: i ? 'inset 0 1px 0 #000' : undefined }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>{s.name}, {s.town}</span>
              <span className="meta">
                {s.address}, {s.beds} beds{s.open_from ? `, Open from ${day(s.open_from)}` : ''}
              </span>
              <span className="meta">
                {s.contact_name}, <a href={`tel:${s.contact_phone}`}>{s.contact_phone}</a>
                {s.contact_email ? `, ${s.contact_email}` : ''}
              </span>
              {s.offers.length > 0 && (
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {s.offers.map((o) => <Tag key={o}>{o}</Tag>)}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8, flex: 'none' }}>
              <span style={{ font: '600 13px var(--font-body)', color: s.status === 'pending' ? 'var(--warn-text)' : 'var(--text-ink)' }}>
                {SHELTER_STATUS[s.status]}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {s.status !== 'approved' && <button className="btn secondary" onClick={() => void setStatus(s, 'approved')}>Approve</button>}
                {s.status !== 'declined' && <button className="btn quiet" onClick={() => void setStatus(s, 'declined')}>Decline</button>}
              </div>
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
