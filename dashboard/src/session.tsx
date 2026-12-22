import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, setUnauthorizedHandler, tokenStore, type Coordinator, type Event, type Session } from './api'

interface SessionState {
  coordinator: Coordinator | null
  loading: boolean
  event: Event | null
  onDuty: string[]
  begin: (session: Session, remember: boolean) => void
  signOut: () => Promise<void>
  refreshEvent: () => Promise<void>
  openCount: number | null
  setOpenCount: (n: number) => void
}

const Ctx = createContext<SessionState | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [coordinator, setCoordinator] = useState<Coordinator | null>(null)
  const [loading, setLoading] = useState(() => tokenStore.get() !== null)
  const [event, setEvent] = useState<Event | null>(null)
  const [onDuty, setOnDuty] = useState<string[]>([])
  const [openCount, setOpenCount] = useState<number | null>(null)

  const end = useCallback(() => {
    tokenStore.clear()
    setCoordinator(null)
    setOpenCount(null)
  }, [])

  useEffect(() => setUnauthorizedHandler(end), [end])

  const refreshEvent = useCallback(async () => {
    try {
      const e = await api.event()
      setEvent(e.event)
      setOnDuty(e.coordinators)
    } catch {
    }
  }, [])

  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!tokenStore.get()) return
    api
      .me()
      .then((c) => {
        setCoordinator(c)
        return refreshEvent()
      })
      .catch(() => end())
      .finally(() => setLoading(false))
  }, [end, refreshEvent])

  const begin = useCallback(
    (session: Session, remember: boolean) => {
      tokenStore.set(session.token, remember)
      setCoordinator(session.coordinator)
      void refreshEvent()
    },
    [refreshEvent],
  )

  const signOut = useCallback(async () => {
    try {
      await api.logout()
    } catch {
    }
    end()
  }, [end])

  return (
    <Ctx.Provider
      value={{ coordinator, loading, event, onDuty, begin, signOut, refreshEvent, openCount, setOpenCount }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useSession(): SessionState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}

export function usePolling<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
  ms = 5000,
): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  })

  useEffect(() => {
    setData(null)
    setError(null)
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let alive = true
    const run = async () => {
      ctrl = new AbortController()
      try {
        const d = await loadRef.current(ctrl.signal)
        if (alive) {
          setData(d)
          setError(null)
        }
      } catch (e) {
        if (alive && (e as Error).name !== 'AbortError') setError((e as Error).message)
      }
      if (alive) timer = setTimeout(schedule, ms)
    }
    const schedule = () => {
      if (document.visibilityState === 'visible') void run()
      else timer = setTimeout(schedule, ms)
    }
    void run()
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer)
        void run()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      ctrl.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [...deps, tick, ms]) // eslint-disable-line react-hooks/exhaustive-deps

  return { data, error, reload: () => setTick((t) => t + 1) }
}
