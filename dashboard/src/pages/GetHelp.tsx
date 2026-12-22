// The requester side of AidFlow in a browser: does what the iOS app does, so
// the whole flow can be tried without an iPhone. A person asks for help (with
// their location and a photo), then watches the request move through the
// stages as a coordinator works it on the dashboard.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import { Logo } from '../components/ui'
import { pinIcon } from '../map'

const TOKEN_KEY = 'aidflow.requester-token'

const NEEDS = [
  { id: 'water_rescue', label: 'Water rescue' },
  { id: 'medical', label: 'Medical' },
  { id: 'shelter', label: 'Shelter' },
  { id: 'food_and_water', label: 'Food and water' },
  { id: 'debris', label: 'Debris cleanup' },
  { id: 'other', label: 'Something else' },
] as const

const STAGES = [
  { id: 'received', label: 'Request received', text: 'A coordinator will look at it soon.' },
  { id: 'assigned', label: 'Team assigned', text: 'A volunteer team has your request.' },
  { id: 'help_on_the_way', label: 'Help on the way', text: 'The team is heading to you.' },
  { id: 'done', label: 'Done', text: 'Your request is closed.' },
]

const SEVERITY_TEXT: Record<number, string> = {
  1: 'Critical: you are at the top of the list',
  2: 'High priority',
  3: 'Moderate priority',
  4: 'Lower priority',
}

type MyRequest = {
  id: string
  reference: string | null
  need: string
  people_count: number
  address: { street: string; locality: string }
  latitude: number | null
  longitude: number | null
  details: string
  severity: number | null
  stage: string
  stage_timestamps: Record<string, string>
  team_distance_miles: number | null
  is_cancelled: boolean
  submitted_at: string
  photos: { id: string }[]
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

function saveToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Private browsing: the session lasts until the tab closes.
  }
}

let memoryToken: string | null = null

async function requester<T>(method: string, path: string, body?: unknown, raw?: Blob): Promise<T> {
  if (!memoryToken) memoryToken = readToken()
  if (!memoryToken) {
    const res = await fetch('/v1/auth/guest', { method: 'POST' })
    if (!res.ok) throw new Error("Couldn't reach AidFlow. Check your connection and try again.")
    memoryToken = ((await res.json()) as { token: string }).token
    saveToken(memoryToken)
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${memoryToken}` }
  if (raw) headers['Content-Type'] = raw.type || 'application/octet-stream'
  else if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(path, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) })
  if (res.status === 401) {
    // The guest session expired: start a new one once.
    memoryToken = null
    saveToken(null)
    if (path !== '/v1/requests' || method !== 'GET') throw new Error('Your session expired. Please send your request again.')
    return requester<T>(method, path, body, raw)
  }
  if (!res.ok) {
    let message = `Something went wrong (${res.status}).`
    try {
      const data = await res.json()
      if (typeof data.detail === 'string') message = data.detail
      else if (Array.isArray(data.detail)) message = data.detail.map((d: { msg: string }) => d.msg).join(' ')
    } catch {
      // Not JSON.
    }
    throw new Error(message)
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}

// Moves the map when the pin is set from outside it (GPS or address search).
function FollowPin({ at }: { at: [number, number] | null }) {
  const map = useMap()
  const key = at ? at.join() : ''
  useEffect(() => {
    if (at) map.setView(at, Math.max(map.getZoom(), 15))
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

function ClickToPin({ onPick }: { onPick: (at: [number, number]) => void }) {
  useMapEvents({ click: (e) => onPick([e.latlng.lat, e.latlng.lng]) })
  return null
}

function LocationPicker({
  at,
  onPick,
  center,
}: {
  at: [number, number] | null
  onPick: (at: [number, number]) => void
  center: [number, number]
}) {
  return (
    <div className="mini-map" style={{ height: 240, boxShadow: '0 0 0 1.5px var(--slate-900)' }}>
      <MapContainer center={at ?? center} zoom={at ? 15 : 10} style={{ height: '100%' }} scrollWheelZoom={false}>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <ClickToPin onPick={onPick} />
        <FollowPin at={at} />
        {at && (
          <Marker
            position={at}
            icon={pinIcon('#D9572B')}
            draggable
            eventHandlers={{
              dragend: (e) => {
                const p = e.target.getLatLng()
                onPick([p.lat, p.lng])
              },
            }}
          />
        )}
      </MapContainer>
    </div>
  )
}

function StatusView({ request, onCancel, onNew }: { request: MyRequest; onCancel: () => void; onNew: () => void }) {
  const current = request.is_cancelled ? -1 : STAGES.findIndex((s) => s.id === request.stage)
  const when = (iso?: string) =>
    iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
  const open = !request.is_cancelled && request.stage !== 'done'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <span className="caption">Your request</span>
        <h1 className="h1" style={{ margin: '4px 0 0' }}>{request.reference ?? 'Sending…'}</h1>
      </div>

      {request.is_cancelled ? (
        <div className="banner warn">You cancelled this request.</div>
      ) : request.severity ? (
        <div className={`sev s${request.severity}`} style={{ alignSelf: 'flex-start', height: 36, padding: '0 14px', fontSize: 14 }}>
          <b>S{request.severity}</b>&nbsp;{SEVERITY_TEXT[request.severity]}
        </div>
      ) : (
        <p style={{ margin: 0, color: 'var(--text-body)' }}>A coordinator hasn’t rated your request yet. This page updates by itself.</p>
      )}

      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
        {STAGES.map((s, i) => {
          const reached = i <= current
          const now = i === current
          return (
            <li key={s.id} style={{ display: 'flex', gap: 14, minHeight: 64 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <span
                  style={{
                    width: 22, height: 22, flex: 'none', borderRadius: '50%',
                    background: reached ? (now ? 'var(--accent)' : 'var(--slate-900)') : '#fff',
                    boxShadow: reached ? 'none' : 'inset 0 0 0 2px var(--line-strong)',
                  }}
                />
                {i < STAGES.length - 1 && (
                  <span style={{ width: 2, flex: 1, background: i < current ? 'var(--slate-900)' : 'var(--line-strong)' }} />
                )}
              </div>
              <div style={{ paddingBottom: 16 }}>
                <div style={{ font: `${now ? 700 : 600} 16px var(--font-body)`, color: reached ? 'var(--text-ink)' : 'var(--text-muted)' }}>
                  {s.label}
                  {reached && request.stage_timestamps[s.id] && (
                    <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: 8 }}>{when(request.stage_timestamps[s.id])}</span>
                  )}
                </div>
                {now && <div style={{ color: 'var(--text-body)', marginTop: 2 }}>{s.text}</div>}
                {now && s.id !== 'received' && request.team_distance_miles != null && (
                  <div style={{ color: 'var(--text-body)', marginTop: 2 }}>
                    The team is about {request.team_distance_miles.toFixed(1)} miles away.
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ol>

      <div className="box" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span>
          <b>{NEEDS.find((n) => n.id === request.need)?.label ?? request.need}</b>, {request.people_count}{' '}
          {request.people_count === 1 ? 'person' : 'people'}
        </span>
        <span>{[request.address.street, request.address.locality].filter(Boolean).join(', ') || 'Location from map'}</span>
        {request.details && <span style={{ color: 'var(--text-body)' }}>“{request.details}”</span>}
        <span style={{ color: 'var(--text-muted)' }}>
          {request.photos.length} {request.photos.length === 1 ? 'photo' : 'photos'}
        </span>
      </div>

      <p style={{ margin: 0, color: 'var(--text-body)' }}>If anyone is in immediate danger, call 911.</p>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {open && (
          <button className="btn secondary" onClick={onCancel}>
            I don’t need help anymore
          </button>
        )}
        <button className={open ? 'btn quiet' : 'btn'} onClick={onNew}>
          Ask for help again
        </button>
      </div>
    </div>
  )
}

export function GetHelp() {
  const [operation, setOperation] = useState<{ name: string; area: string } | null>(null)
  const [mine, setMine] = useState<MyRequest[] | null>(null)
  const [showing, setShowing] = useState<string | 'new' | null>(null)
  const [need, setNeed] = useState<string>('')
  const [people, setPeople] = useState(1)
  const [street, setStreet] = useState('')
  const [town, setTown] = useState('')
  const [at, setAt] = useState<[number, number] | null>(null)
  const [details, setDetails] = useState('')
  const [phone, setPhone] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [locating, setLocating] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const rows = await requester<MyRequest[]>('GET', '/v1/requests')
      setMine(rows)
      setShowing((s) => s ?? (rows.length ? rows[0].id : 'new'))
    } catch (err) {
      setError((err as Error).message)
      setShowing((s) => s ?? 'new')
    }
  }, [])

  useEffect(() => {
    document.title = 'Get help - AidFlow'
    fetch('/v1/operation')
      .then((r) => (r.ok ? r.json() : null))
      .then((op) => setOperation(op))
      .catch(() => {})
    void load()
    const timer = window.setInterval(() => void load(), 5000)
    return () => window.clearInterval(timer)
  }, [load])

  useEffect(() => {
    if (!photo) {
      setPreview(null)
      return
    }
    const url = URL.createObjectURL(photo)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [photo])

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      setLocating('This browser can’t share its location. Tap the map where you are instead.')
      return
    }
    setLocating('Finding you…')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setAt([pos.coords.latitude, pos.coords.longitude])
        setLocating(null)
      },
      () => setLocating('Couldn’t get your location. Type your address, or tap the map where you are.'),
      { enableHighAccuracy: true, timeout: 15000 },
    )
  }

  const findAddress = async () => {
    const q = [street, town, operation?.area].filter(Boolean).join(', ')
    if (!street && !town) {
      setLocating('Type your street and town first.')
      return
    }
    setLocating('Looking up that address…')
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`)
      const hits = (await res.json()) as { lat: string; lon: string }[]
      if (hits.length) {
        setAt([Number(hits[0].lat), Number(hits[0].lon)])
        setLocating(null)
      } else setLocating('Couldn’t find that address on the map. Tap the map where you are instead.')
    } catch {
      setLocating('Couldn’t look up the address. Tap the map where you are instead.')
    }
  }

  const resetForm = () => {
    setNeed('')
    setPeople(1)
    setDetails('')
    setPhoto(null)
    setError(null)
    setShowing('new')
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!need) {
      setError('Choose what kind of help you need.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await requester<MyRequest>('POST', '/v1/requests', {
        need, people_count: people, address: { street, locality: town },
        latitude: at?.[0] ?? null, longitude: at?.[1] ?? null, details, contact_phone: phone,
      })
      if (photo) {
        try {
          await requester('POST', `/v1/requests/${created.id}/photos`, undefined, photo)
        } catch (err) {
          setError(`Your request was sent, but the photo wasn’t: ${(err as Error).message}`)
        }
      }
      setShowing(created.id)
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (id: string) => {
    if (!window.confirm('Cancel this request? Volunteers will stop working on it.')) return
    try {
      await requester('POST', `/v1/requests/${id}/cancel`)
      await load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const current = mine?.find((r) => r.id === showing)
  const area = [39.97, -86.06] as [number, number]

  return (
    <div style={{ minHeight: '100%', background: 'var(--ground)' }}>
      <header style={{ background: 'var(--slate-900)', padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Logo onDark markSize={26} />
        <span style={{ color: 'var(--text-on-dark-muted)', font: '400 13px var(--font-body)', textAlign: 'right' }}>
          {operation ? `${operation.name}${operation.area ? `, ${operation.area}` : ''}` : ''}
        </span>
      </header>
      <main style={{ maxWidth: 520, margin: '0 auto', padding: '28px 20px 64px', background: '#fff', minHeight: 'calc(100vh - 58px)' }}>
        {mine && mine.length > 1 && showing !== 'new' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
            {mine.map((r) => (
              <button key={r.id} className="chip small" aria-pressed={r.id === showing} onClick={() => setShowing(r.id)}>
                {r.reference}
              </button>
            ))}
          </div>
        )}

        {showing === null && <p className="meta">Loading…</p>}

        {current && (
          <StatusView request={current} onCancel={() => void cancel(current.id)} onNew={resetForm} />
        )}

        {showing === 'new' && (
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
            <div>
              <h1 className="h1" style={{ margin: 0 }}>Get help</h1>
              <p style={{ margin: '6px 0 0', color: 'var(--text-body)' }}>
                Tell volunteers what you need and where you are. If anyone is in immediate danger, call 911 first.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>What do you need?</span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {NEEDS.map((n) => (
                  <button key={n.id} type="button" className="offer" aria-pressed={need === n.id} onClick={() => setNeed(n.id)}>
                    {n.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="sq">
              <span>How many people need help?</span>
              <input type="number" min={1} max={500} inputMode="numeric" value={people}
                onChange={(e) => setPeople(Math.min(500, Math.max(1, Number(e.target.value) || 1)))} />
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>Where are you?</span>
              <button type="button" className="btn secondary" onClick={useMyLocation}>
                Use my current location
              </button>
              <div className="grid2">
                <label className="sq">
                  <span>Street address</span>
                  <input value={street} onChange={(e) => setStreet(e.target.value)} autoComplete="street-address" />
                </label>
                <label className="sq">
                  <span>Town</span>
                  <input value={town} onChange={(e) => setTown(e.target.value)} autoComplete="address-level2" />
                </label>
              </div>
              <button type="button" className="text-link" style={{ alignSelf: 'flex-start' }} onClick={() => void findAddress()}>
                Find this address on the map
              </button>
              {locating && <p className="meta" style={{ margin: 0 }}>{locating}</p>}
              <LocationPicker at={at} onPick={setAt} center={area} />
              <p className="meta" style={{ margin: 0 }}>
                {at ? 'Pin set. Drag it or tap the map to move it.' : 'Tap the map where you are to drop a pin.'}
              </p>
            </div>

            <label className="sq">
              <span>What’s happening?</span>
              <textarea rows={4} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={4000}
                placeholder="For example: water is rising, someone is hurt, we have kids or older people with us." />
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>Photo of the damage (optional)</span>
              <input ref={fileInput} type="file" accept="image/*" capture="environment" hidden
                onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              {preview ? (
                <div style={{ position: 'relative' }}>
                  <img src={preview} alt="Your photo" style={{ width: '100%', maxHeight: 260, objectFit: 'cover', display: 'block' }} />
                  <button type="button" className="btn quiet" style={{ marginTop: 8 }} onClick={() => setPhoto(null)}>
                    Remove photo
                  </button>
                </div>
              ) : (
                <button type="button" className="btn secondary" onClick={() => fileInput.current?.click()}>
                  Add a photo
                </button>
              )}
              <p className="meta" style={{ margin: 0 }}>A photo helps volunteers see how bad the damage is.</p>
            </div>

            <label className="sq">
              <span>Phone number</span>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
            </label>

            {error && <p className="error-text" role="alert">{error}</p>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <button className="btn" type="submit" disabled={busy} style={{ flex: 1 }}>
                {busy ? 'Sending…' : 'Send request'}
              </button>
              {mine && mine.length > 0 && (
                <button type="button" className="text-link" onClick={() => setShowing(mine[0].id)}>
                  Back to my request
                </button>
              )}
            </div>
          </form>
        )}

        {showing !== 'new' && error && <p className="error-text" role="alert" style={{ marginTop: 16 }}>{error}</p>}

        <p className="meta" style={{ marginTop: 40 }}>
          <Link className="text-link" to="/">Coordinator sign in</Link>
        </p>
      </main>
    </div>
  )
}
