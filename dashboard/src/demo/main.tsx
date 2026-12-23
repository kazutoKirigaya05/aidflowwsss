import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { CircleMarker, Polygon, Tooltip } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import '@fontsource-variable/overpass/wght.css'
import '@fontsource-variable/public-sans/wght.css'
import '../index.css'
import App from '../App'
import { tokenStore } from '../api'
import { setOfflineBase } from '../components/RequestMap'
import { SessionProvider } from '../session'
import counties from './counties.json'
import { install } from './server'

const TOWNS: [string, number, number][] = [
  ['Noblesville', 40.0456, -86.0086], ['Fishers', 39.9568, -86.0134], ['Carmel', 39.9784, -86.118], ['Westfield', 40.0428, -86.1275],
  ['Cicero', 40.1239, -86.0133], ['Arcadia', 40.1759, -86.0216], ['Sheridan', 40.135, -86.2205],
]

function CountyMap() {
  return (
    <>
      {counties.map((c) => (
        <Polygon key={c.name} positions={c.rings as [number, number][][]} interactive={false}
          pathOptions={c.name === 'Hamilton' ? { color: '#5a7ba6', weight: 3, fillColor: '#fff', fillOpacity: 1 } : { color: '#b9c6d8', weight: 1.5, fillColor: '#eef2f7', fillOpacity: 1 }} />
      ))}
      {TOWNS.map(([name, lat, lon]) => (
        <CircleMarker key={name} center={[lat, lon]} radius={3} interactive={false} pathOptions={{ color: '#4c5d76', fillColor: '#4c5d76', fillOpacity: 1, weight: 1 }}>
          <Tooltip permanent direction="bottom" offset={[0, 12]} className="town">{name}</Tooltip>
        </CircleMarker>
      ))}
    </>
  )
}

function Preview() {
  const navigate = useNavigate()
  const asking = useLocation().pathname === '/get-help'
  return (
    <div className="demo">
      <div className="demo-bar">
        <div role="group" aria-label="Which side to try">
          <button aria-pressed={asking} onClick={() => navigate('/get-help')}>Asking for help</button>
          <button aria-pressed={!asking} onClick={() => navigate('/queue')}>Coordinator</button>
        </div>
        <p>Preview with made-up requests. Nothing is sent to anyone.</p>
      </div>
      <div className="demo-body"><App /></div>
    </div>
  )
}

void install().then(() => {
  tokenStore.set('demo', true)
  setOfflineBase(CountyMap)
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/get-help']}>
      <SessionProvider>
        <Preview />
      </SessionProvider>
    </MemoryRouter>,
  )
})
