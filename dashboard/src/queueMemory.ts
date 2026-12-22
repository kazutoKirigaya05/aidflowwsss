export function rememberQueue(ids: string[], search: string) {
  try {
    sessionStorage.setItem('aidflow.queue', JSON.stringify({ ids, search }))
  } catch {
  }
}

export function recalledQueue(): { ids: string[]; search: string } | null {
  try {
    const raw = sessionStorage.getItem('aidflow.queue')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
