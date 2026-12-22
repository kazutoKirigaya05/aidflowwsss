import type { Level, QueueRow, Stage } from './api'

export const SEVERITY_NAMES: Record<Level, string> = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low' }
export const STAGE_NAMES: Record<Stage, string> = {
  received: 'New',
  assigned: 'Assigned',
  help_on_the_way: 'In Progress',
  done: 'Resolved',
}
export const NEEDS: { value: string; label: string }[] = [
  { value: 'medical', label: 'Medical' },
  { value: 'water_rescue', label: 'Water Rescue' },
  { value: 'shelter', label: 'Shelter' },
  { value: 'food_and_water', label: 'Food and Water' },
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

export function severityNote(r: QueueRow): { text: string; strong: boolean } {
  if (r.severity != null) {
    if (r.severity_source === 'override' && r.overridden_from)
      return { text: `${r.rated_by ?? 'Coordinator'} override from S${r.overridden_from}`, strong: false }
    return { text: '', strong: false }
  }
  if (r.suggested_severity != null && r.suggestion_strength != null)
    return {
      text: r.suggestion_source === 'model' ? `Confidence ${r.suggestion_strength.toFixed(2)}` : `Match ${r.suggestion_strength.toFixed(2)}`,
      strong: false,
    }
  return { text: 'Needs your rating', strong: true }
}

export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`
}
