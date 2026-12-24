// Sound and notifications for new requests, on every coordinator screen, so
// nobody has to watch the queue. Off until the coordinator turns them on:
// browsers only allow either one after a click.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { X } from 'lucide-react'
import { api, ApiError, type Arrival } from './api'
import { Shield } from './components/ui'
import { SEVERITY_NAMES, needIn } from './format'

const KEY = 'aidflow.alerts'
const EVERY = 10_000

interface AlertState {
  on: boolean
  toggle: () => void
}

const Ctx = createContext<AlertState>({ on: false, toggle: () => {} })
export const useAlerts = () => useContext(Ctx)

function saved(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

let audio: AudioContext | null = null
function wakeAudio() {
  try {
    audio ??= new AudioContext()
    if (audio.state === 'suspended') void audio.resume()
  } catch {
    // No sound on this device; notifications and the banner still work.
  }
}

// Two soft notes for a new request; a repeated, higher pattern for a critical one.
function chime(critical: boolean) {
  if (!audio || audio.state !== 'running') return
  const notes = critical ? [880, 1175, 880, 1175, 880, 1175] : [587, 784]
  notes.forEach((hz, i) => {
    const at = audio!.currentTime + i * 0.2
    const tone = audio!.createOscillator()
    const volume = audio!.createGain()
    tone.frequency.value = hz
    volume.gain.setValueAtTime(0.0001, at)
    volume.gain.exponentialRampToValueAtTime(critical ? 0.5 : 0.25, at + 0.02)
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.18)
    tone.connect(volume).connect(audio!.destination)
    tone.start(at)
    tone.stop(at + 0.2)
  })
}

// Browsers slow a hidden tab's timers to one a minute, but not a worker's.
function every(ms: number, run: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }))
    const worker = new Worker(url)
    URL.revokeObjectURL(url)
    worker.onmessage = run
    return () => worker.terminate()
  } catch {
    const t = setInterval(run, ms)
    return () => clearInterval(t)
  }
}

const title = (a: Arrival) => `${a.level ? SEVERITY_NAMES[a.level] : 'New, not rated'}: ${needIn(a.need_label, a.town)}`

export function AlertsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const [on, setOn] = useState(saved)
  const [shown, setShown] = useState<Arrival[]>([])
  const [lost, setLost] = useState(false)
  const latest = useRef<number | null>(null)
  const isOn = useRef(on)
  useEffect(() => {
    isOn.current = on
  }, [on])

  const open = useCallback((a: Arrival) => {
    setShown((s) => s.filter((x) => x.id !== a.id))
    navigate(`/review/${a.id}`)
  }, [navigate])
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    let alive = true
    let busy = false
    let failures = 0
    const check = async () => {
      if (busy) return
      busy = true
      try {
        const r = await api.arrivals(latest.current)
        if (!alive) return
        latest.current = r.latest
        failures = 0
        setLost(false)
        if (!r.items.length || !isOn.current) return
        // The server lists the most urgent first.
        setShown((s) => [...r.items, ...s])
        chime(r.items[0].level === 1)
        if (document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') {
          const first = r.items[0]
          const more = r.items.length - 1
          try {
            const n = new Notification(title(first), {
              body: more ? `${first.reference}, and ${more} more` : `${first.reference} just came in`,
              tag: 'aidflow-new', requireInteraction: first.level === 1,
            })
            n.onclick = () => {
              window.focus()
              openRef.current(first)
              n.close()
            }
          } catch {
            // Android only allows these from a service worker. The sound still plays.
          }
        }
      } catch (e) {
        if (alive && (e as ApiError).status !== 401 && ++failures >= 3) setLost(true)
      } finally {
        busy = false
      }
    }
    void check()
    const stop = every(EVERY, () => void check())
    return () => {
      alive = false
      stop()
    }
  }, [])

  // After a reload the browser keeps sound off until the first click or key.
  useEffect(() => {
    if (!on) return
    const wake = () => wakeAudio()
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    return () => {
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [on])

  const toggle = useCallback(() => {
    const next = !isOn.current
    setOn(next)
    try {
      localStorage.setItem(KEY, next ? 'on' : 'off')
    } catch {
      // Private browsing: remembered until the tab closes.
    }
    if (!next) return setShown([])
    wakeAudio()
    // Plays once, so the coordinator knows what to listen for.
    setTimeout(() => chime(false), 150)
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission()
  }, [])

  const top = shown[0]
  return (
    <Ctx.Provider value={{ on, toggle }}>
      {children}
      <div className="arrivals" role="alert">
        {on && lost && <div className="arrival lost">Alerts have stopped: this screen can’t reach AidFlow. Trying again.</div>}
        {on && top && (
          <div className="arrival">
            <Shield level={top.level} size={44} suggested />
            <div>
              <b>{title(top)}</b>
              <span>{top.reference} just came in{shown.length > 1 ? `, and ${shown.length - 1} more` : ''}.</span>
            </div>
            <button className="btn on-sign" onClick={() => open(top)}>Open</button>
            <button className="close" aria-label="Dismiss" onClick={() => setShown([])}><X size={20} aria-hidden="true" /></button>
          </div>
        )}
      </div>
    </Ctx.Provider>
  )
}
