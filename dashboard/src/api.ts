export type Level = 1 | 2 | 3 | 4
export type Stage = 'received' | 'assigned' | 'help_on_the_way' | 'done'
export type Need = 'medical' | 'water_rescue' | 'shelter' | 'food_and_water' | 'debris' | 'other'

export interface Coordinator {
  id: string
  email: string
  full_name: string
  initials: string
}

export interface Session {
  token: string
  expires_at: string
  coordinator: Coordinator
}

export interface Event {
  name: string
  area: string
  is_active: boolean
  request_link: string
  started_at: string | null
}

export interface QueueRow {
  id: string
  reference: string | null
  town: string
  need: Need
  need_label: string
  people: number
  details: string
  stage: Stage
  severity: Level | null
  severity_source: 'confirmed' | 'override' | 'rated' | null
  rated_by: string | null
  overridden_from: Level | null
  suggested_severity: Level | null
  suggestion_strength: number | null
  suggestion_source: 'model' | 'rules' | null
  damage_label: DamageLabel | null
  damage_confidence: number | null
  flags: string[]
  possible_duplicate_of: string | null
  possible_duplicate_id: string | null
  unverified: boolean
  photo_count: number
  first_photo_id: string | null
  assigned_team: string | null
  submitted_at: string
  opened: boolean
}

export interface Arrival {
  id: string
  reference: string | null
  need_label: string
  town: string
  level: Level | null
}

export interface Queue {
  items: QueueRow[]
  total_open: number
  in_progress: number
  resolved: number
  towns: string[]
  updated_at: string
}

export type DamageLabel = 'little_or_none' | 'mild' | 'severe'

export interface Photo {
  id: string
  uploaded_at: string
  warning: string | null
  damage_label: DamageLabel | null
  damage_confidence: number | null
  damage_probabilities: Partial<Record<DamageLabel, number>>
}

export interface ModelStatus {
  loaded: boolean
  version: string | null
  path: string
  error: string | null
}

export interface TimelineEntry {
  at: string
  actor: string
  by: string | null
  kind: string
  summary: string
  reason: string
}

export interface RequestDetail extends QueueRow {
  street: string
  locality: string
  latitude: number | null
  longitude: number | null
  contact_phone: string
  requester_name: string
  requester_phone: string
  wants_text_updates: boolean
  suggestion_reasons: string
  team_id: string | null
  team_distance_miles: number | null
  is_cancelled: boolean
  duplicate_of: string | null
  duplicate_of_id: string | null
  stage_timestamps: Partial<Record<Stage, string>>
  photos: Photo[]
  timeline: TimelineEntry[]
}

export interface Team {
  id: string
  name: string
  lead_name: string
  lead_phone: string
  town: string
  latitude: number | null
  longitude: number | null
  members: number
  is_active: boolean
  active_calls: number
  free: number
  distance_miles: number | null
  current: string[]
}

export type TeamInput = Pick<Team, 'name' | 'lead_name' | 'lead_phone' | 'town' | 'latitude' | 'longitude' | 'members' | 'is_active'>

export interface Town {
  name: string
  open: number
  in_progress: number
  volunteers: number
  status: 'worked' | 'silent' | 'gap'
}

export interface Coverage {
  area: string
  updated_at: string
  open: number
  in_progress: number
  zones_idle: number
  towns: Town[]
  gap: Town | null
  points: { id: string; reference: string | null; latitude: number; longitude: number; severity: Level | null; suggested_severity?: Level | null; stage: Stage; town: string; need_label: string }[]
  teams: { name: string; latitude: number; longitude: number; free: number }[]
}

export interface Operations {
  since: string | null
  total: number
  updated_at: string
  new: number
  assigned: number
  in_progress: number
  resolved: number
  open: number
  by_severity: Record<'1' | '2' | '3' | '4' | 'unscored', number>
  by_town: Town[]
  oldest: { id: string; reference: string | null; need_label: string; town: string; severity: Level | null; rated: boolean; submitted_at: string }[]
  log: { at: string; request_id: string; reference: string | null; decision: string; by: string; reason: string }[]
}

export interface Shelter {
  id: string
  name: string
  county: string
  address: string
  town: string
  beds: number
  open_from: string | null
  offers: string[]
  contact_name: string
  contact_phone: string
  contact_email: string
  status: 'pending' | 'approved' | 'declined'
  created_at: string
}

export type ShelterInput = Omit<Shelter, 'id' | 'status' | 'created_at'>

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const TOKEN_KEY = 'aidflow.coordinator.token'

export const tokenStore = {
  get(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY)
    } catch {
      return null
    }
  },
  set(token: string, remember: boolean) {
    try {
      this.clear()
      ;(remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token)
    } catch {
    }
  },
  clear() {
    try {
      localStorage.removeItem(TOKEN_KEY)
      sessionStorage.removeItem(TOKEN_KEY)
    } catch {
    }
  },
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = tokenStore.get()
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(0, "Can't reach the AidFlow server. Check that it's running and you're online.")
  }
  if (res.status === 401 && token && !path.includes('/auth/')) onUnauthorized()
  if (!res.ok) {
    let message = 'Something went wrong. Try again in a moment.'
    try {
      const data = await res.json()
      if (typeof data.detail === 'string') message = data.detail
    } catch {
    }
    throw new ApiError(res.status, message)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export async function photoUrl(id: string, signal?: AbortSignal): Promise<string> {
  const token = tokenStore.get()
  const res = await fetch(`/v1/dashboard/photos/${id}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  })
  if (!res.ok) throw new ApiError(res.status, 'Photo unavailable.')
  return URL.createObjectURL(await res.blob())
}

const D = '/v1/dashboard'
const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) s.set(k, v)
  const str = s.toString()
  return str ? `?${str}` : ''
}

export const api = {
  setupState: () => call<{ needs_setup: boolean; setup_allowed_here: boolean; setup_needs_code: boolean; event: Event | null }>('GET', `${D}/setup`),
  setup: (b: { full_name: string; email: string; password: string; setup_code: string }) =>
    call<Session>('POST', `${D}/auth/setup`, b),
  login: (b: { email: string; password: string; remember: boolean }) => call<Session>('POST', `${D}/auth/login`, b),
  logout: () => call<void>('POST', `${D}/auth/logout`),
  forgot: (email: string) => call<{ sent: boolean; email_set_up: boolean }>('POST', `${D}/auth/forgot`, { email }),
  reset: (b: { email: string; code: string; password: string }) => call<Session>('POST', `${D}/auth/reset`, b),
  me: () => call<Coordinator>('GET', `${D}/me`),
  coordinators: () => call<Coordinator[]>('GET', `${D}/coordinators`),
  addCoordinator: (b: { full_name: string; email: string; password: string }) =>
    call<Coordinator>('POST', `${D}/coordinators`, b),

  arrivals: (after: number | null) =>
    call<{ latest: number; items: Arrival[] }>('GET', `${D}/arrivals${q({ after: after?.toString() })}`),
  phoneLink: () => call<{ url: string | null }>('GET', `${D}/phone-link`),

  event: () => call<{ event: Event | null; coordinators: string[] }>('GET', `${D}/event`),
  saveEvent: (b: { name: string; area: string; request_link: string; is_active: boolean }) =>
    call<Event>('PUT', `${D}/event`, b),

  queue: (p: { tab: string; town?: string; need?: string; q?: string }, signal?: AbortSignal) =>
    call<Queue>('GET', `${D}/queue${q(p)}`, undefined, signal),
  request: (ref: string, signal?: AbortSignal) =>
    call<RequestDetail>('GET', `${D}/requests/${encodeURIComponent(ref)}`, undefined, signal),
  markOpened: (ref: string) => call<void>('POST', `${D}/requests/${encodeURIComponent(ref)}/open`),
  triage: (ref: string, b: { severity: Level; reason: string; team_id: string | null }) =>
    call<RequestDetail>('POST', `${D}/requests/${encodeURIComponent(ref)}/triage`, b),
  setStage: (ref: string, stage: Stage) =>
    call<RequestDetail>('POST', `${D}/requests/${encodeURIComponent(ref)}/stage`, { stage }),
  markDuplicate: (ref: string, of: string, reason: string) =>
    call<RequestDetail>('POST', `${D}/requests/${encodeURIComponent(ref)}/duplicate`, { of, reason }),
  notDuplicate: (ref: string) => call<RequestDetail>('POST', `${D}/requests/${encodeURIComponent(ref)}/not-duplicate`),

  teams: (request?: string, signal?: AbortSignal) => call<Team[]>('GET', `${D}/teams${q({ request })}`, undefined, signal),
  createTeam: (b: TeamInput) => call<Team>('POST', `${D}/teams`, b),
  updateTeam: (id: string, b: TeamInput) => call<Team>('PUT', `${D}/teams/${id}`, b),
  deleteTeam: (id: string) => call<void>('DELETE', `${D}/teams/${id}`),

  model: () => call<ModelStatus>('GET', `${D}/model`),
  coverage: (signal?: AbortSignal) => call<Coverage>('GET', `${D}/coverage`, undefined, signal),
  operations: (signal?: AbortSignal) => call<Operations>('GET', `${D}/operations`, undefined, signal),

  shelters: (signal?: AbortSignal) => call<Shelter[]>('GET', `${D}/shelters`, undefined, signal),
  setShelterStatus: (id: string, status: Shelter['status']) =>
    call<Shelter>('PUT', `${D}/shelters/${id}/status`, { status }),
  registerShelter: (b: ShelterInput) => call<Shelter>('POST', `${D}/shelters`, b),
}
