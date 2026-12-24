// The requester side of AidFlow in a browser: does what the iOS app does, so
// the whole flow can be tried without an iPhone. A person asks for help (with
// their location and a photo), then watches the request move through the
// stages as a coordinator works it on the dashboard.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { MapContainer, Marker, useMap, useMapEvents } from 'react-leaflet'
import { Camera, CircleHelp, HeartPulse, House, LocateFixed, Phone, TreeDeciduous, Utensils, Waves } from 'lucide-react'
import { BaseMap } from '../components/RequestMap'
import { Confirm, Logo, Shield } from '../components/ui'
import type { Level } from '../api'
import { pinIcon } from '../map'

const TOKEN_KEY = 'aidflow.requester-token'

const NEEDS = [
  { id: 'water_rescue', label: 'Water rescue', icon: Waves },
  { id: 'medical', label: 'Medical help', icon: HeartPulse },
  { id: 'shelter', label: 'A place to stay', icon: House },
  { id: 'food_and_water', label: 'Food and water', icon: Utensils },
  { id: 'debris', label: 'Debris cleanup', icon: TreeDeciduous },
  { id: 'other', label: 'Something else', icon: CircleHelp },
] as const

const STAGES = [
  { id: 'received', label: 'Request received', text: 'A coordinator will look at it soon.' },
  { id: 'assigned', label: 'Team assigned', text: 'A volunteer team has your request.' },
  { id: 'help_on_the_way', label: 'Help on the way', text: 'The team is heading to you.' },
  { id: 'done', label: 'Done', text: 'Your request is closed.' },
]

const SEVERITY_TEXT: Record<number, string> = {
  1: 'Critical, top of the list',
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
    if (!res.ok) {
      const detail = res.status === 429 ? ((await res.json().catch(() => null)) as { detail?: string } | null)?.detail : null
      throw new Error(detail ?? "Couldn't reach AidFlow. Check your connection and try again.")
    }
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

// Phone photos can be 10 MB and HEIC. Sends a JPEG of at most 2048 px, which
// uploads on a weak signal and is a format the photo model can read.
async function shrink(file: File): Promise<Blob> {
  try {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85))
    return blob ?? file
  } catch {
    return file
  }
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
    <div className="mini-map" style={{ height: 240 }}>
      <MapContainer center={at ?? center} zoom={at ? 15 : 10} style={{ height: '100%' }} scrollWheelZoom={false}>
        <BaseMap />
        <ClickToPin onPick={onPick} />
        <FollowPin at={at} />
        {at && (
          <Marker
            position={at}
            icon={pinIcon()}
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
    <div className="stack">
      {!request.is_cancelled && (request.severity ? (
        <div className="row" style={{ flexWrap: 'nowrap', color: 'var(--text-ink)', fontWeight: 600 }}>
          <Shield level={request.severity as Level} size={40} />
          {SEVERITY_TEXT[request.severity]}
        </div>
      ) : (
        <p style={{ margin: 0 }}>A coordinator hasn’t rated your request yet. This page updates by itself.</p>
      ))}

      {!request.is_cancelled && (
        <ol className="progress">
          {STAGES.map((s, i) => (
            <li key={s.id} className={i < current ? 'past' : i === current ? 'now' : undefined} aria-current={i === current ? 'step' : undefined}>
              <b>{s.label}</b>
              {i <= current && request.stage_timestamps[s.id] && <> <span className="meta">{when(request.stage_timestamps[s.id])}</span></>}
            </li>
          ))}
        </ol>
      )}

      <div className="sent">
        <h2 className="h3">What you sent</h2>
        <span style={{ color: 'var(--text-ink)' }}>
          <b>{NEEDS.find((n) => n.id === request.need)?.label ?? request.need}</b>, {request.people_count}{' '}
          {request.people_count === 1 ? 'person' : 'people'}
        </span>
        <span>{[request.address.street, request.address.locality].filter(Boolean).join(', ') || 'Location from map'}</span>
        {request.details && <span style={{ color: 'var(--text-body)' }}>“{request.details}”</span>}
        {request.photos.length > 0 && (
          <span className="meta">{request.photos.length} {request.photos.length === 1 ? 'photo' : 'photos'}</span>
        )}
      </div>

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

// The sign at the top says where things stand: what this page is for, or what
// is happening with the request you sent.
function HelpSign({ request, operation }: { request?: MyRequest; operation: { name: string; area: string } | null }) {
  const stage = request ? STAGES.find((s) => s.id === request.stage) : undefined
  const near = request && (request.stage === 'assigned' || request.stage === 'help_on_the_way') && request.team_distance_miles != null
  return (
    <header className="sign help-sign">
      <Logo onDark markSize={28} />
      <div role={request ? 'status' : undefined}>
        {!request ? (
          <>
            <h1>Get help</h1>
            <p>Tell volunteers what you need and where you are.</p>
          </>
        ) : request.is_cancelled ? (
          <>
            <h1>Request cancelled</h1>
            <p>You cancelled <b>{request.reference}</b>. Nobody is working on it.</p>
          </>
        ) : (
          <>
            <h1>{stage?.label ?? 'Sending…'}</h1>
            <p>{stage?.text}{near ? ` They are about ${request.team_distance_miles!.toFixed(1)} miles away.` : ''}</p>
            <p>Your request number is <b>{request.reference}</b>.</p>
          </>
        )}
      </div>
      <p className="where">{operation ? <><b>{operation.name}</b><br />{operation.area}</> : 'Disaster relief'}</p>
    </header>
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
  const [cancelling, setCancelling] = useState<string | null>(null)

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
    if (!window.isSecureContext) {
      setLocating('Phones only share location with secure (https) sites, and this test address isn’t one. Tap the map where you are instead.')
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
          await requester('POST', `/v1/requests/${created.id}/photos`, undefined, await shrink(photo))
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
    setCancelling(null)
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
    <div className="help">
      <HelpSign request={showing === 'new' ? undefined : current} operation={operation} />
      <main>
        {mine && mine.length > 1 && showing !== 'new' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
            {mine.map((r) => (
              <button key={r.id} className="chip" aria-pressed={r.id === showing} onClick={() => setShowing(r.id)}>
                {r.reference}
              </button>
            ))}
          </div>
        )}

        {showing === null && <p className="meta">Loading…</p>}

        {current && (
          <StatusView request={current} onCancel={() => setCancelling(current.id)} onNew={resetForm} />
        )}

        {showing === 'new' && (
          <form onSubmit={submit}>
            <a className="btn danger full big" href="tel:911">
              <Phone size={20} aria-hidden="true" />In danger right now? Call 911
            </a>

            <fieldset>
              <legend className="q" style={{ marginBottom: 10 }}>What do you need?</legend>
              <div className="needs">
                {NEEDS.map(({ id, label, icon: Icon }) => (
                  <button key={id} type="button" className="need" aria-pressed={need === id} onClick={() => setNeed(id)}>
                    <span className="plaque"><Icon size={30} aria-hidden="true" /></span>{label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="q" style={{ marginBottom: 10 }}>How many people need help?</legend>
              <div className="stepper">
                <button type="button" className="btn secondary" aria-label="One fewer" disabled={people <= 1} onClick={() => setPeople((n) => Math.max(1, n - 1))}>−</button>
                <input type="number" min={1} max={500} inputMode="numeric" aria-label="People" value={people}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setPeople(Math.min(500, Math.max(1, Number(e.target.value) || 1)))} />
                <button type="button" className="btn secondary" aria-label="One more" onClick={() => setPeople((n) => Math.min(500, n + 1))}>+</button>
              </div>
            </fieldset>

            <fieldset>
              <legend className="q" style={{ marginBottom: 10 }}>Where are you?</legend>
              <button type="button" className="btn secondary" onClick={useMyLocation}>
                <LocateFixed size={20} aria-hidden="true" />Use my current location
              </button>
              {locating && <p style={{ margin: 0, color: 'var(--text-ink)' }} role="status">{locating}</p>}
              <LocationPicker at={at} onPick={setAt} center={area} />
              <p className="meta" style={{ margin: 0 }}>
                {at ? 'Pin set. Drag it or tap the map to move it.' : 'Or tap the map to drop a pin where you are.'}
              </p>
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
            </fieldset>

            <label className="sq" style={{ gap: 10 }}>
              <span className="q">What’s happening?</span>
              <textarea rows={4} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={4000}
                placeholder="Water is rising, someone is hurt, we have kids or older people with us" />
            </label>

            <fieldset>
              <legend className="q" style={{ marginBottom: 10 }}>Add a photo if it’s safe</legend>
              <input ref={fileInput} type="file" accept="image/*" hidden aria-label="Photo of the damage"
                onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              {preview ? (
                <>
                  <img src={preview} alt="The photo you chose" style={{ width: '100%', maxHeight: 280, objectFit: 'cover', display: 'block', borderRadius: 10 }} />
                  <button type="button" className="btn quiet" onClick={() => { setPhoto(null); if (fileInput.current) fileInput.current.value = '' }}>Remove photo</button>
                </>
              ) : (
                <button type="button" className="btn secondary" onClick={() => fileInput.current?.click()}>
                  <Camera size={20} aria-hidden="true" />Take or choose a photo
                </button>
              )}
            </fieldset>

            <label className="sq" style={{ gap: 10 }}>
              <span className="q">Phone number</span>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
              <span className="meta" style={{ fontWeight: 400 }}>So the team can call you.</span>
            </label>

            {mine && mine.length > 0 && (
              <button type="button" className="text-link" onClick={() => setShowing(mine[0].id)}>Back to my request</button>
            )}
            <div className="send">
              {error && <p className="error-text" role="alert">{error}</p>}
              <button className="btn big full" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        )}

        {showing !== 'new' && error && <p className="error-text" role="alert" style={{ marginTop: 16 }}>{error}</p>}

        <p style={{ margin: '24px 0 0' }}>
          <Link className="text-link" to="/">Coordinator sign in</Link>
        </p>
      </main>
      {cancelling && (
        <Confirm title="Cancel this request?" text="Volunteers will stop working on it." action="Cancel my request"
          onYes={() => void cancel(cancelling)} onClose={() => setCancelling(null)} />
      )}
    </div>
  )
}
