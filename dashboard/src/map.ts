import L from 'leaflet'

export function pinIcon(color: string): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [24, 32],
    iconAnchor: [12, 30],
    html: `<svg width="24" height="32" viewBox="0 0 24 32" aria-hidden="true"><path d="M12 31s10-10.2 10-18A10 10 0 0 0 2 13c0 7.8 10 18 10 18z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="12" cy="13" r="3.5" fill="#fff"/></svg>`,
  })
}

export function squareIcon(kind: 'worked' | 'gap' | 'team'): L.DivIcon {
  const fill =
    kind === 'worked'
      ? 'background:#2A3B4B'
      : kind === 'gap'
        ? 'background:repeating-linear-gradient(135deg,#D9572B 0 4px,#FBE6DB 4px 7px)'
        : 'background:#F5F3EE'
  return L.divIcon({
    className: '',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: `<span style="display:block;width:18px;height:18px;${fill};box-shadow:0 0 0 1.5px #14202B,0 0 0 3px #fff"></span>`,
  })
}

export const SEVERITY_COLORS: Record<number, string> = { 1: '#C62828', 2: '#EF6C00', 3: '#FDD835', 4: '#43A047' }
const UNRATED_COLOR = '#8A939D'

// A request pin colored by severity. A coordinator-set severity is a solid pin
// with its number; a suggestion only is a hollow pin, so the map never looks
// more certain than the queue.
export function severityPin(severity: number | null | undefined, suggested: number | null | undefined): L.DivIcon {
  const level = severity ?? suggested ?? null
  const color = level ? SEVERITY_COLORS[level] : UNRATED_COLOR
  const confirmed = severity != null
  const darkText = level === 3 || level === 4
  const label = level ? `S${level}` : '?'
  return L.divIcon({
    className: '',
    iconSize: [30, 40],
    iconAnchor: [15, 38],
    popupAnchor: [0, -34],
    tooltipAnchor: [0, -30],
    html: `<svg width="30" height="40" viewBox="0 0 30 40" aria-hidden="true"><path d="M15 39s13-12.8 13-23A13 13 0 0 0 2 16c0 10.2 13 23 13 23z" fill="${confirmed ? color : '#fff'}" stroke="${confirmed ? '#14202B' : color}" stroke-width="${confirmed ? 1.5 : 3}" ${confirmed ? '' : 'stroke-dasharray="4 2.5"'}/><text x="15" y="20.5" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="10.5" font-weight="800" fill="${confirmed ? (darkText ? '#14202B' : '#fff') : '#14202B'}">${label}</text></svg>`,
  })
}

export function teamIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    tooltipAnchor: [0, -14],
    html: `<span style="display:flex;align-items:center;justify-content:center;width:26px;height:26px;background:#14202B;box-shadow:0 0 0 2px #fff,0 1px 4px rgba(0,0,0,.4)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2c2.4-.3 4.4 1.2 5 4.8"/></svg></span>`,
  })
}
