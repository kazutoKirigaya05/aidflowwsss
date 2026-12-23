import type { Level, QueueRow, Stage } from './api'

export const SEVERITY_NAMES: Record<Level, string> = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low' }
export const STAGE_NAMES: Record<Stage, string> = {
  received: 'New',
  assigned: 'Assigned',
  help_on_the_way: 'In progress',
  done: 'Resolved',
}
export const NEEDS: { value: string; label: string }[] = [
  { value: 'medical', label: 'Medical' },
  { value: 'water_rescue', label: 'Water rescue' },
  { value: 'shelter', label: 'Shelter' },
  { value: 'food_and_water', label: 'Food and water' },
  { value: 'debris', label: 'Debris' },
  { value: 'other', label: 'Other' },
]

export function day(iso: string | null | undefined): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function waiting(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`
}

export function people(n: number): string {
  return n === 1 ? '1 person' : `${n} people`
}

export function ref(r: { reference: string | null; id: string }): string {
  return r.reference ?? r.id.slice(0, 8)
}

export function severityNote(r: QueueRow): { override: string } {
  if (r.severity_source === 'override' && r.overridden_from)
    return { override: `changed from S${r.overridden_from} by ${r.rated_by ?? 'a coordinator'}` }
  return { override: '' }
}

export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`
}

// The server's labels are in title case, for texts.
export function needIn(need_label: string, town: string): string {
  const need = need_label === 'Other' ? 'Other request' : need_label.charAt(0) + need_label.slice(1).toLowerCase()
  return town ? `${need} in ${town}` : need
}
