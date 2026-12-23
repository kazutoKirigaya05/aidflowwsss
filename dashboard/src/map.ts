import L from 'leaflet'

const COLORS: Record<number, string> = { 1: '#c81e1e', 2: '#f07810', 3: '#fbd22b', 4: '#3f9d4b' }

export function pinIcon(color = '#0b57b7'): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [30, 40],
    iconAnchor: [15, 38],
    html: `<svg width="30" height="40" viewBox="0 0 24 32" aria-hidden="true"><path d="M12 31s10-10.2 10-18A10 10 0 0 0 2 13c0 7.8 10 18 10 18z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="12" cy="13" r="3.5" fill="#fff"/></svg>`,
  })
}

// The same route marker as the queue. A level a coordinator set is filled; a
// suggestion is only outlined, so the map never looks surer than the queue.
export function severityPin(severity: number | null | undefined, suggested: number | null | undefined): L.DivIcon {
  const level = severity ?? suggested ?? null
  const color = level ? COLORS[level] : '#7d8ba0'
  const solid = severity != null
  return L.divIcon({
    className: '',
    iconSize: [38, 38],
    iconAnchor: [19, 19],
    popupAnchor: [0, -16],
    tooltipAnchor: [0, -18],
    html: `<svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3.5 36.5 15.6 30.3 35.5H9.7L3.5 15.6Z" fill="none" stroke="#fff" stroke-width="7" stroke-linejoin="round"/><path d="M20 3.5 36.5 15.6 30.3 35.5H9.7L3.5 15.6Z" fill="${solid ? color : '#fff'}" stroke="${color}" stroke-width="3.5" stroke-linejoin="round"/><text x="20" y="26" text-anchor="middle" font-family="Overpass Variable,Arial,sans-serif" font-size="13" font-weight="800" fill="${solid && level === 1 ? '#fff' : '#0b1b33'}">${level ? `S${level}` : '?'}</text></svg>`,
  })
}

export function teamIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    tooltipAnchor: [0, -14],
    html: `<span style="display:grid;place-items:center;width:30px;height:30px;border-radius:7px;background:#00458c;box-shadow:0 0 0 2.5px #fff"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2c2.4-.3 4.4 1.2 5 4.8"/></svg></span>`,
  })
}
