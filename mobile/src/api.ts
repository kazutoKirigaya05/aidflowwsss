// Talks to the AidFlow server. The person asking for help needs no account:
// the first call starts a guest session, kept in the phone's secure storage.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { fetch } from 'expo/fetch'
import { Platform } from 'react-native'

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://aidflowwsss.vercel.app').replace(/\/+$/, '')

const TOKEN_KEY = 'aidflow.requester-token'
const DRAFT_KEY = 'aidflow.draft'
const REQUESTS_KEY = 'aidflow.requests'

export type AidRequest = {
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

export type Operation = { name: string; area: string }

export type Draft = {
  need: string
  people: number
  street: string
  town: string
  at: { latitude: number; longitude: number } | null
  details: string
  phone: string
  photo: string | null
}

export const EMPTY_DRAFT: Draft = { need: '', people: 1, street: '', town: '', at: null, details: '', phone: '', photo: null }

/** The server couldn't be reached, so it's unknown whether it got the message. */
export class Offline extends Error {}

let token: string | null | undefined

async function readToken(): Promise<string | null> {
  if (token !== undefined) return token
  try {
    token = Platform.OS === 'web' ? await AsyncStorage.getItem(TOKEN_KEY) : await SecureStore.getItemAsync(TOKEN_KEY)
  } catch {
    token = null
  }
  return token
}

async function saveToken(value: string | null) {
  token = value
  try {
    if (Platform.OS === 'web') await (value ? AsyncStorage.setItem(TOKEN_KEY, value) : AsyncStorage.removeItem(TOKEN_KEY))
    else await (value ? SecureStore.setItemAsync(TOKEN_KEY, value) : SecureStore.deleteItemAsync(TOKEN_KEY))
  } catch {
    // The session then lasts until the app closes.
  }
}

async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {}, seconds = 25) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), seconds * 1000)
  try {
    return await fetch(API_URL + path, { ...init, signal: stop.signal })
  } catch {
    throw new Offline("Couldn't reach AidFlow. Check your signal and try again. If you're in danger, call 911.")
  } finally {
    clearTimeout(timer)
  }
}

async function readError(res: { status: number; json(): Promise<unknown> }): Promise<string> {
  try {
    const { detail } = (await res.json()) as { detail?: unknown }
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) return detail.map((d: { msg: string }) => d.msg).join(' ')
  } catch {
    // Not JSON.
  }
  return `Something went wrong (${res.status}). Try again.`
}

// Two calls at first launch must share one guest session, or a request could
// end up under a session the app then forgets.
let starting: Promise<string> | null = null

function session(): Promise<string> {
  starting ??= (async () => {
    const saved = await readToken()
    if (saved) return saved
    const res = await call('/v1/auth/guest', { method: 'POST' })
    if (!res.ok) throw new Error(await readError(res))
    const fresh = ((await res.json()) as { token: string }).token
    await saveToken(fresh)
    return fresh
  })().finally(() => {
    starting = null
  })
  return starting
}

async function authed<T>(method: string, path: string, body?: { json: unknown } | { photo: Blob }, again = true): Promise<T> {
  const current = await session()
  const isPhoto = body !== undefined && 'photo' in body
  const res = await call(path, {
    method,
    headers: {
      Authorization: `Bearer ${current}`,
      ...(body ? { 'Content-Type': isPhoto ? 'image/jpeg' : 'application/json' } : {}),
    },
    body: !body ? undefined : 'photo' in body ? body.photo : JSON.stringify(body.json),
  }, isPhoto ? 90 : 25)
  if (res.status === 401) {
    // The guest session ended. Nothing was saved, so a new one can try again.
    if (token === current) await saveToken(null)
    if (again && path === '/v1/requests') return authed<T>(method, path, body, false)
    throw new Error('Your session ended. Please send a new request.')
  }
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as T
}

export async function getOperation(): Promise<Operation | null> {
  const res = await call('/v1/operation')
  return res.ok ? ((await res.json()) as Operation | null) : null
}

export async function listRequests(): Promise<AidRequest[]> {
  const rows = await authed<AidRequest[]>('GET', '/v1/requests')
  AsyncStorage.setItem(REQUESTS_KEY, JSON.stringify(rows)).catch(() => {})
  return rows
}

/** What the server said last time, to show while there's no signal. */
export async function savedRequests(): Promise<AidRequest[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(REQUESTS_KEY)) ?? '[]') as AidRequest[]
  } catch {
    return []
  }
}

export function requestBody(draft: Draft) {
  return {
    need: draft.need,
    people_count: draft.people,
    address: { street: draft.street.trim(), locality: draft.town.trim() },
    latitude: draft.at?.latitude ?? null,
    longitude: draft.at?.longitude ?? null,
    details: draft.details.trim(),
    contact_phone: draft.phone.trim(),
  }
}

/** On a weak signal a request can arrive while its reply is lost. This finds
 *  the one that got through, so trying again doesn't send it twice. */
export function alreadySent(rows: AidRequest[], known: string[], draft: Draft): AidRequest | undefined {
  const body = requestBody(draft)
  return rows.find((r) =>
    !known.includes(r.id) && !r.is_cancelled && r.need === body.need && r.details === body.details &&
    r.people_count === body.people_count && r.address.street === body.address.street && r.address.locality === body.address.locality)
}

export const createRequest = (draft: Draft) => authed<AidRequest>('POST', '/v1/requests', { json: requestBody(draft) })

export const cancelRequest = (id: string) => authed<AidRequest>('POST', `/v1/requests/${id}/cancel`)

export const sendPhoto = (id: string, photo: Blob) => authed<{ id: string }>('POST', `/v1/requests/${id}/photos`, { photo })

export async function loadDraft(): Promise<Draft> {
  try {
    return { ...EMPTY_DRAFT, ...(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY)) ?? '{}') as Partial<Draft>) }
  } catch {
    return EMPTY_DRAFT
  }
}

export function saveDraft(draft: Draft | null) {
  const write = draft ? AsyncStorage.setItem(DRAFT_KEY, JSON.stringify(draft)) : AsyncStorage.removeItem(DRAFT_KEY)
  write.catch(() => {})
}
