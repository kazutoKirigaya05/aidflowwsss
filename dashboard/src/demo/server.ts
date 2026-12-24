// A stand-in for the AidFlow server, for the phone preview only. It keeps
// everything in memory, starts from made-up requests, and forgets on reload.
// The text rules are a shortened copy of backend/app/triage.py. The photo
// model does not run here.
import type { Coverage, Event, Level, Operations, RequestDetail, Shelter, Stage, Team, Town } from '../api'
import photo from '../assets/community-volunteers.jpg'

type Row = RequestDetail & { mine: boolean }

const ME = { id: 'c1', email: 'maya@example.org', full_name: 'Maya Torres', initials: 'MT' }
const LABELS = { medical: 'Medical', water_rescue: 'Water Rescue', shelter: 'Shelter', food_and_water: 'Food and Water', debris: 'Debris', other: 'Other' }
const BASE: Record<string, number | null> = { water_rescue: 2, medical: 2, shelter: 3, food_and_water: 3, debris: 4, other: null }
const THREAT = [/chest pain/i, /not breathing/i, /can'?t breathe/i, /unconscious/i, /bleeding/i, /stroke/i, /seizure/i, /heart attack/i, /drowning/i, /trapped/i, /on (the|our|a) roof/i, /water (is )?(still )?rising/i, /insulin/i, /oxygen/i, /monoxide/i, /\bco (alarm|detector)/i, /gas (leak|smell)/i, /smells? (of |like )?gas\b/i, /(downed|live|fallen) (power )?(line|wire)/i, /power ?lines? (is |are )?down/i]
const URGENT = [/\b(no|without) heat\b/i, /(furnace|heater|boiler).{0,20}(dead|out|broke|died|stopped|won.?t start)/i, /\b[0-5]?\d ?(degrees|°)/i, /\bfreezing\b/i, /(car|truck|van).{0,30}(stuck|off the road|ditch)/i]
const VULNERABLE = [/elderly/i, /\bgrand(mother|father|ma|pa)\b/i, /\bbab(y|ies)\b/i, /\bkids?\b/i, /\bchild(ren)?\b/i, /wheelchair/i, /pregnan/i]

let event: Event = { name: 'White River flood response', area: 'Hamilton County, IN', is_active: true, request_link: '', started_at: ago(300) }
let next = 1
const blobs = new Map<string, Blob>()
const newId = () => Math.random().toString(36).slice(2, 10)

function ago(minutes: number) {
  return new Date(Date.now() - minutes * 60000).toISOString()
}

function suggest(need: string, details: string, count: number) {
  let level = BASE[need] ?? null
  let hits = THREAT.filter((r) => r.test(details)).length
  if (hits) level = 1
  const urgent = URGENT.filter((r) => r.test(details)).length
  if (urgent) level = Math.min(level ?? 2, 2)
  hits += urgent
  const weak = VULNERABLE.filter((r) => r.test(details)).length
  if (weak) level = Math.max(1, (level ?? 3) - 1)
  hits += weak
  if (count >= 5 && level != null) {
    level = Math.max(1, level - 1)
    hits++
  }
  if (level == null) return { level: null, strength: null }
  const strength = 0.45 + 0.1 * Math.min(hits, 4) - (details.trim().length < 20 ? 0.15 : 0)
  return { level: level as Level, strength: Math.round(strength * 100) / 100 }
}

function make(need: string, people: number, street: string, town: string, at: [number, number] | null, details: string, phone: string, minutes: number, mine = false): Row {
  const s = suggest(need, details, people)
  const reference = `AF-${String(next++).padStart(4, '0')}`
  const sent = ago(minutes)
  return {
    id: newId(), reference, town, need: need as Row['need'], need_label: LABELS[need as keyof typeof LABELS], people, details, stage: 'received',
    severity: null, severity_source: null, rated_by: null, overridden_from: null, suggested_severity: s.level, suggestion_strength: s.strength,
    suggestion_source: s.level ? 'rules' : null, damage_label: null, damage_confidence: null, flags: [], possible_duplicate_of: null, possible_duplicate_id: null,
    unverified: true, photo_count: 0, first_photo_id: null, assigned_team: null, submitted_at: sent, opened: false, street, locality: town,
    latitude: at?.[0] ?? null, longitude: at?.[1] ?? null, contact_phone: phone, requester_name: '', requester_phone: '', wants_text_updates: false,
    suggestion_reasons: '', team_id: null, team_distance_miles: null, is_cancelled: false, duplicate_of: null, duplicate_of_id: null,
    stage_timestamps: { received: sent }, photos: [], timeline: [{ at: sent, actor: 'requester', by: null, kind: 'created', summary: 'Request received', reason: '' }], mine,
  }
}

const rows: Row[] = [
  make('water_rescue', 4, '812 Riverwood Ave', 'Noblesville', [40.0702, -85.9966], 'Water is rising fast and we are trapped upstairs with two kids.', '317-555-0200', 18),
  make('medical', 1, '44 Lantern Rd', 'Fishers', [39.9466, -86.0251], 'My dad has chest pain and the road out is flooded.', '317-555-0201', 9),
  make('shelter', 3, '210 Jackson St', 'Cicero', [40.1239, -86.0133], 'Roof is gone over the bedroom. We need somewhere to sleep tonight.', '317-555-0202', 47),
  make('food_and_water', 6, '1305 Main St', 'Arcadia', [40.1759, -86.0216], 'No clean water since yesterday. We have a baby and need formula.', '317-555-0203', 95),
  make('debris', 2, '77 Union St', 'Westfield', [40.0391, -86.1389], "Tree is down across the driveway and we can't get the car out.", '317-555-0204', 130),
  make('shelter', 2, '9 Park Ln', 'Carmel', [39.9812, -86.1034], 'Basement flooded and the power is out.', '317-555-0205', 62),
  make('other', 1, '318 Ohio St', 'Sheridan', [40.135, -86.2205], 'Checking whether the bridge on 236th is open.', '317-555-0206', 150),
]

const team = (name: string, lead_name: string, lead_phone: string, town: string, latitude: number, longitude: number, members: number): Team =>
  ({ id: newId(), name, lead_name, lead_phone, town, latitude, longitude, members, is_active: true, active_calls: 0, free: members, distance_miles: null, current: [] })
let teams: Team[] = [
  team('Noblesville Boat Team', 'Dana Ruiz', '317-555-0141', 'Noblesville', 40.0456, -86.0086, 6),
  team('Fishers Medical', 'Omar Haddad', '317-555-0152', 'Fishers', 39.9568, -86.0134, 4),
  team('Carmel Cleanup Crew', 'Priya Nair', '317-555-0163', 'Carmel', 39.9784, -86.118, 9),
  team('Westfield Supply', 'Joel Kemp', '317-555-0174', 'Westfield', 40.0428, -86.1275, 5),
]
const shelters: Shelter[] = [
  { id: newId(), name: 'Grace Church gym', county: 'Hamilton', address: '50 Elm St', town: 'Noblesville', beds: 40, open_from: null, offers: ['Overnight beds', 'Meals'], contact_name: 'Ann Lee', contact_phone: '317-555-0188', contact_email: '', status: 'pending', created_at: ago(60) },
]
const log: Operations['log'] = []

const isOpen = (r: Row) => !r.is_cancelled && r.stage !== 'done' && !r.duplicate_of
const active = (r: Row) => isOpen(r) && r.stage !== 'received'
const level = (r: Row) => r.severity ?? r.suggested_severity ?? 2.5
const now = () => new Date().toISOString()

function miles(aLat: number | null, aLon: number | null, bLat: number | null, bLon: number | null) {
  if (aLat == null || aLon == null || bLat == null || bLon == null) return null
  const rad = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * rad) / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLon - aLon) * rad) / 2) ** 2
  return Math.round(2 * 3958.8 * Math.asin(Math.sqrt(h)) * 10) / 10
}

const teamView = (t: Team, r?: Row): Team => {
  const on = rows.filter((x) => active(x) && x.team_id === t.id)
  return { ...t, active_calls: on.length, free: Math.max(0, t.members - on.length), current: on.map((x) => x.reference!), distance_miles: r ? miles(t.latitude, t.longitude, r.latitude, r.longitude) : null }
}

function towns(): Town[] {
  const names = [...new Set([...rows.filter(isOpen).map((r) => r.town), ...teams.map((t) => t.town)])].filter(Boolean).sort()
  return names.map((name) => {
    const open = rows.filter((r) => isOpen(r) && r.town === name)
    const volunteers = teams.filter((t) => t.is_active && t.town === name).reduce((a, t) => a + t.members, 0)
    const helped = open.some((r) => r.team_id)
    return { name, open: open.length, in_progress: open.filter((r) => r.stage === 'help_on_the_way').length, volunteers, status: !open.length ? 'silent' : volunteers || helped ? 'worked' : 'gap' }
  })
}

function note(r: Row, summary: string, reason = '') {
  r.timeline.unshift({ at: now(), actor: 'coordinator', by: ME.initials, kind: 'triage', summary, reason })
  log.unshift({ at: now(), request_id: r.id, reference: r.reference, decision: summary, by: ME.initials, reason })
}

function move(r: Row, stage: Stage) {
  r.stage = stage
  const order: Stage[] = ['received', 'assigned', 'help_on_the_way', 'done']
  for (const s of order.slice(order.indexOf(stage) + 1)) delete r.stage_timestamps[s]
  r.stage_timestamps[stage] ??= now()
}

const mineView = (r: Row) => ({ ...r, people_count: r.people, address: { street: r.street, locality: r.locality } })

class Fail extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function dashboard(method: string, path: string, params: URLSearchParams, b: any): unknown { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [head, id, action] = path.split('/')
  if (head === 'setup') return { needs_setup: false, setup_allowed_here: false, setup_needs_code: false, event }
  if (head === 'auth') {
    if (id === 'forgot') return { sent: true, email_set_up: true }
    return id === 'logout' ? null : { token: 'demo', expires_at: ago(-600), coordinator: ME }
  }
  if (head === 'arrivals') {
    const after = params.get('after')
    return { latest: next - 1, items: after == null ? [] : rows.filter((r) => isOpen(r) && Number(r.reference!.slice(3)) > Number(after)).map((r) => ({ id: r.id, reference: r.reference, need_label: r.need_label, town: r.town, level: r.severity ?? r.suggested_severity })) }
  }
  if (head === 'me') return ME
  if (head === 'phone-link') throw new Fail(400, "This is the preview. In the real app, a code to scan appears here.")
  if (head === 'coordinators') return { id: newId(), initials: 'NC', ...b }
  if (head === 'model') return { loaded: false, version: null, path: '', error: null }
  if (head === 'event') {
    if (method === 'PUT') event = { ...event, ...b }
    return method === 'PUT' ? event : { event, coordinators: [ME.full_name] }
  }
  if (head === 'queue') {
    const tab = params.get('tab')
    const q = (params.get('q') ?? '').toLowerCase()
    const all = rows.filter(isOpen)
    const items = all
      .filter((r) => !params.get('town') || r.town === params.get('town'))
      .filter((r) => !q || [r.reference, r.street, r.town, r.details, r.contact_phone].join(' ').toLowerCase().includes(q))
      .filter((r) => (tab === 'new' ? !r.opened : tab === 'unassigned' ? r.stage === 'received' : true))
      .sort((x, y) => (tab === 'new' ? y.submitted_at.localeCompare(x.submitted_at) : level(x) - level(y) || x.submitted_at.localeCompare(y.submitted_at)))
    return { items, total_open: all.length, in_progress: 0, resolved: 0, towns: [], updated_at: now() }
  }
  if (head === 'requests') {
    const r = rows.find((x) => x.id === id || x.reference === id)
    if (!r) throw new Fail(404, 'No such request.')
    if (action === 'open') r.opened = true
    else if (action === 'stage') {
      if (b.stage === 'received') Object.assign(r, { team_id: null, assigned_team: null, team_distance_miles: null })
      move(r, b.stage)
      note(r, `Moved to ${{ received: 'New', assigned: 'Assigned', help_on_the_way: 'In progress', done: 'Resolved' }[b.stage as Stage]}`)
    } else if (action === 'triage') {
      const changed = r.suggested_severity != null && b.severity !== r.suggested_severity
      if (changed && !b.reason) throw new Fail(422, "Say why you're overriding the suggestion. It's logged with your name.")
      Object.assign(r, { severity: b.severity, rated_by: ME.initials, severity_source: changed ? 'override' : r.suggested_severity ? 'confirmed' : 'rated', overridden_from: changed ? r.suggested_severity : null })
      const t = teams.find((x) => x.id === b.team_id)
      if (t) {
        Object.assign(r, { team_id: t.id, assigned_team: t.name, team_distance_miles: miles(t.latitude, t.longitude, r.latitude, r.longitude) })
        if (r.stage === 'received') move(r, 'assigned')
      }
      note(r, `${changed ? `Changed S${r.suggested_severity} to S${b.severity}` : `Confirmed S${b.severity}`}${t ? `, assigned ${t.name}` : ''}`, b.reason)
    } else if (action === 'duplicate') {
      const o = rows.find((x) => x.reference === String(b.of).trim().toUpperCase())
      if (!o || o === r) throw new Fail(422, 'Enter the number of another request, like AF-0002.')
      Object.assign(r, { duplicate_of: o.reference, duplicate_of_id: o.id })
      note(r, `Marked duplicate of ${o.reference}`, b.reason)
    } else if (action === 'not-duplicate') Object.assign(r, { duplicate_of: null, duplicate_of_id: null })
    return structuredClone(r)
  }
  if (head === 'teams') {
    if (method === 'GET') {
      const r = rows.find((x) => x.id === params.get('request'))
      return teams.map((t) => teamView(t, r)).sort((x, y) => (r ? (x.distance_miles ?? 999) - (y.distance_miles ?? 999) : x.name.localeCompare(y.name)))
    }
    if (method === 'DELETE') teams = teams.filter((t) => t.id !== id)
    else if (method === 'PUT') Object.assign(teams.find((t) => t.id === id)!, b)
    else teams.push({ ...team('', '', '', '', 0, 0, 1), ...b })
    return {}
  }
  if (head === 'shelters') {
    if (method === 'GET') return structuredClone(shelters)
    if (method === 'PUT') return Object.assign(shelters.find((s) => s.id === id)!, b)
    const s = { ...b, id: newId(), status: 'pending', created_at: now() }
    shelters.push(s)
    return s
  }
  const open = rows.filter(isOpen)
  if (head === 'coverage') {
    const t = towns()
    return {
      area: event.area, updated_at: now(), open: open.length, in_progress: open.filter((r) => r.stage === 'help_on_the_way').length,
      zones_idle: t.filter((x) => x.status === 'silent').length, towns: t, gap: t.filter((x) => x.status === 'gap').sort((x, y) => y.open - x.open)[0] ?? null,
      points: open.filter((r) => r.latitude != null).map((r) => ({ ...r, latitude: r.latitude!, longitude: r.longitude! })),
      teams: teams.filter((x) => x.latitude != null && x.is_active).map((x) => ({ name: x.name, latitude: x.latitude!, longitude: x.longitude!, free: teamView(x).free })),
    } satisfies Coverage
  }
  if (head === 'operations') {
    const by = (n: number | null) => open.filter((r) => r.severity === n).length
    const at = (s: Stage) => rows.filter((r) => r.stage === s && !r.is_cancelled && !r.duplicate_of).length
    return {
      since: event.started_at, total: rows.length, updated_at: now(), new: at('received'), assigned: at('assigned'), in_progress: at('help_on_the_way'), resolved: at('done'),
      open: open.length, by_severity: { 1: by(1), 2: by(2), 3: by(3), 4: by(4), unscored: by(null) }, by_town: towns(),
      oldest: open.filter((r) => r.stage === 'received').sort((x, y) => x.submitted_at.localeCompare(y.submitted_at)).slice(0, 4)
        .map((r) => ({ id: r.id, reference: r.reference, need_label: r.need_label, town: r.town, severity: r.severity ?? r.suggested_severity, rated: r.severity != null, submitted_at: r.submitted_at })),
      log: log.slice(0, 20),
    } satisfies Operations
  }
  throw new Fail(404, 'Not found.')
}

function requester(method: string, path: string, b: any, raw: Blob | null): unknown { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (path === 'operation') return event
  if (path === 'auth/guest') return { token: 'demo' }
  const [, id, action] = path.split('/')
  if (!id) {
    if (method === 'GET') return rows.filter((r) => r.mine).reverse().map(mineView)
    const at: [number, number] | null = b.latitude != null ? [b.latitude, b.longitude] : null
    const r = make(b.need, b.people_count, b.address.street, b.address.locality, at, b.details, b.contact_phone, 0, true)
    rows.push(r)
    return mineView(r)
  }
  const r = rows.find((x) => x.id === id)
  if (!r) throw new Fail(404, 'No such request.')
  if (action === 'cancel') r.is_cancelled = true
  if (action === 'photos' && raw) addPhoto(r, raw)
  return mineView(r)
}

function addPhoto(r: Row, blob: Blob) {
  const id = newId()
  blobs.set(id, blob)
  r.photos.push({ id, uploaded_at: now(), warning: null, damage_label: null, damage_confidence: null, damage_probabilities: {} })
  r.photo_count++
  r.first_photo_id ??= id
}

export async function install() {
  const real = window.fetch.bind(window)
  const bytes = Uint8Array.from(atob(photo.split(',')[1]), (c) => c.charCodeAt(0))
  addPhoto(rows[0], new Blob([bytes], { type: 'image/jpeg' }))
  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('/v1/')) return real(input, init)
    const u = new URL(url, 'http://demo')
    const method = init.method ?? 'GET'
    const raw = init.body instanceof Blob ? init.body : null
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
    await new Promise((done) => setTimeout(done, method === 'GET' ? 30 : 250))
    const path = decodeURIComponent(u.pathname.slice(4))
    try {
      if (path.startsWith('dashboard/photos/')) return new Response(blobs.get(path.split('/')[2]))
      const out = path.startsWith('dashboard/') ? dashboard(method, path.slice(10), u.searchParams, body) : requester(method, path, body, raw)
      return new Response(JSON.stringify(out ?? null), { status: 200, headers: { 'Content-Type': 'application/json' } })
    } catch (e) {
      const status = e instanceof Fail ? e.status : 500
      return new Response(JSON.stringify({ detail: (e as Error).message }), { status, headers: { 'Content-Type': 'application/json' } })
    }
  }
}
