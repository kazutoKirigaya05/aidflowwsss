import { useEffect, type ComponentType } from 'react'
import { useNavigate } from 'react-router-dom'
import { Circle, MapContainer, Marker, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import L from 'leaflet'
import type { Coverage as CoverageData, Level } from '../api'
import { SEVERITY_NAMES, STAGE_NAMES, needIn } from '../format'
import { severityPin, teamIcon } from '../map'

// The phone preview can't load street tiles, so it swaps in its own base map.
let offline: ComponentType | null = null
export function setOfflineBase(c: ComponentType) {
  offline = c
}
export function BaseMap() {
  const Offline = offline
  if (Offline) return <Offline />
  return (
    <TileLayer
      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
    />
  )
}

function FitToPoints({ data }: { data: CoverageData }) {
  const map = useMap()
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(map.getContainer())
    return () => observer.disconnect()
  }, [map])
  const key = data.points.map((p) => p.id).join() + data.teams.map((t) => t.name).join()
  useEffect(() => {
    const coords: [number, number][] = [
      ...data.points.map((p) => [p.latitude, p.longitude] as [number, number]),
      ...data.teams.map((t) => [t.latitude, t.longitude] as [number, number]),
    ]
    map.invalidateSize()
    if (coords.length === 1) map.setView(coords[0], 13)
    else if (coords.length > 1) map.fitBounds(L.latLngBounds(coords), { padding: [36, 36], maxZoom: 14 })
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// Each coverage-gap town gets a dashed ring around its open requests.
function gapAreas(data: CoverageData) {
  const gaps = new Set(data.towns.filter((t) => t.status === 'gap').map((t) => t.name.toLowerCase()))
  const byTown = new Map<string, [number, number][]>()
  for (const p of data.points) {
    const key = p.town.toLowerCase()
    if (!gaps.has(key)) continue
    byTown.set(key, [...(byTown.get(key) ?? []), [p.latitude, p.longitude]])
  }
  return [...byTown.entries()].map(([town, coords]) => {
    const center: [number, number] = [
      coords.reduce((a, c) => a + c[0], 0) / coords.length,
      coords.reduce((a, c) => a + c[1], 0) / coords.length,
    ]
    return { town, center, radius: Math.max(2200, ...coords.map((c) => L.latLng(center).distanceTo(c) + 1200)) }
  })
}

export function RequestMap({ data }: { data: CoverageData }) {
  const navigate = useNavigate()
  return (
    <MapContainer center={[39.77, -86.16]} zoom={10} scrollWheelZoom>
      <BaseMap />
      <FitToPoints data={data} />
      {gapAreas(data).map((g) => (
        <Circle key={g.town} center={g.center} radius={g.radius}
          pathOptions={{ color: '#d9480f', weight: 2.5, dashArray: '8 6', fillColor: '#d9480f', fillOpacity: 0.1 }}>
          <Tooltip sticky>Coverage gap: no volunteers in {g.town.replace(/\b\w/g, (c) => c.toUpperCase())}</Tooltip>
        </Circle>
      ))}
      {data.teams.map((t) => (
        <Marker key={t.name} position={[t.latitude, t.longitude]} icon={teamIcon()} alt={t.name}>
          <Tooltip><b>{t.name}</b>, {t.free} free</Tooltip>
        </Marker>
      ))}
      {data.points.map((p) => {
        const level = (p.severity ?? p.suggested_severity ?? null) as Level | null
        return (
          <Marker key={p.id} position={[p.latitude, p.longitude]} icon={severityPin(p.severity, p.suggested_severity)}
            alt={`${p.reference}, ${p.need_label}`} zIndexOffset={1000 - (level ?? 5) * 100}>
            <Popup>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 190, font: '400 15px/1.4 var(--font-body)' }}>
                <b style={{ font: '720 18px/1.2 var(--font-display)' }}>{needIn(p.need_label, p.town)}</b>
                <span>{p.reference}, {STAGE_NAMES[p.stage].toLowerCase()}</span>
                <span>{level ? `S${level} ${SEVERITY_NAMES[level]}${p.severity ? '' : ', suggested'}` : 'Not rated'}</span>
                <button className="btn" style={{ marginTop: 8 }} onClick={() => navigate(`/review/${p.id}`)}>Open request</button>
              </div>
            </Popup>
          </Marker>
        )
      })}
    </MapContainer>
  )
}
