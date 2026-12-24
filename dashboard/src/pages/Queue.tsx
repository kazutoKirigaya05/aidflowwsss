import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api, type Level, type QueueRow } from '../api'
import { RequestMap } from '../components/RequestMap'
import { Shell } from '../components/Shell'
import { AuthImage, Shield, Tag } from '../components/ui'
import { NEEDS, SEVERITY_NAMES, STAGE_NAMES, needIn, people, ref, severityNote, waiting } from '../format'
import { rememberQueue } from '../queueMemory'
import { usePolling, useSession } from '../session'

const TABS = [
  { id: 'severity', label: 'All open' },
  { id: 'new', label: 'Not opened' },
  { id: 'unassigned', label: 'No team' },
] as const

const LEVELS: Level[] = [1, 2, 3, 4]
const levelOf = (r: QueueRow) => r.severity ?? r.suggested_severity

function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1100px)')
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

function SideMap() {
  const { data } = usePolling((signal) => api.coverage(signal), [], 10000)
  if (!data) return <div className="map-pane" />
  return (
    <div className="map-pane" role="region" aria-label="Map of open requests">
      {data.points.length + data.teams.length > 0 ? (
        <RequestMap data={data} />
      ) : (
        <div className="empty"><p>Requests appear on this map once people share where they are.</p></div>
      )}
    </div>
  )
}

function Row({ r }: { r: QueueRow }) {
  const note = severityNote(r)
  const level = levelOf(r)
  return (
    <Link className={`qrow${level === 1 ? ' first' : ''}`} to={`/review/${r.id}`} data-id={r.id}>
      <Shield level={level} size={44} suggested={r.severity == null} />
      <div className="what">
        <b>{needIn(r.need_label, r.town)}</b>
        <p>{r.details || 'No description given.'}</p>
        <div className="tags">
          <span className="meta">
            {ref(r)}, {level ? `${r.severity == null ? 'suggested ' : ''}${SEVERITY_NAMES[level].toLowerCase()}` : 'not rated'}{note.override ? `, ${note.override}` : ''}
          </span>
          {r.assigned_team && <Tag tone="info">{r.assigned_team}{r.stage === 'help_on_the_way' ? `, ${STAGE_NAMES[r.stage].toLowerCase()}` : ''}</Tag>}
          {r.possible_duplicate_of && <Tag tone="alert">May be a duplicate of {r.possible_duplicate_of}</Tag>}
        </div>
      </div>
      <div className="wait">
        <b>{waiting(r.submitted_at)}</b>
        <span className="meta">{people(r.people)}</span>
      </div>
      {r.first_photo_id ? (
        <span className="photo-box"><AuthImage id={r.first_photo_id} alt={`Photo sent with ${ref(r)}`} /></span>
      ) : (
        <span className="no-photo" />
      )}
    </Link>
  )
}

export function Queue() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { setOpenCount } = useSession()
  const wide = useWide()
  const tab = (params.get('tab') ?? 'severity') as (typeof TABS)[number]['id']
  const town = params.get('town') ?? ''
  const need = params.get('need') ?? ''
  const q = params.get('q') ?? ''
  const level = Number(params.get('level')) as Level | 0
  const [typed, setTyped] = useState(q)

  const { data, error } = usePolling((signal) => api.queue({ tab, town, need, q }, signal), [tab, town, need, q])

  const items = useMemo(() => (data?.items ?? []).filter((r) => !level || levelOf(r) === level), [data, level])

  useEffect(() => {
    if (!data) return
    setOpenCount(data.total_open)
    rememberQueue(items.map((i) => i.id), params.toString())
  }, [data, items, setOpenCount, params])

  // In the server's order: a request nobody could read yet comes after High,
  // because it might be anything. "Not opened" is sorted newest first, so it stays one list.
  const groups = tab === 'new' ? [{ name: 'Newest first', rows: items }] : ([1, 2, null, 3, 4] as const).map((l) => ({
    name: l ? SEVERITY_NAMES[l] : 'Not rated',
    rows: items.filter((r) => (levelOf(r) ?? null) === l),
  }))
  const shownGroups = groups.filter((g) => g.rows.length)

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  // Search a moment after typing stops.
  useEffect(() => {
    if (typed === q) return
    const t = setTimeout(() => set('q', typed.trim()), 300)
    return () => clearTimeout(t)
  }, [typed]) // eslint-disable-line react-hooks/exhaustive-deps

  const clear = () => {
    setTyped('')
    setParams(tab === 'severity' ? {} : { tab }, { replace: true })
  }
  const filtered = Boolean(town || need || q || level)
  const allClear = data && data.total_open === 0 && !filtered

  return (
    <Shell title="Sorting queue" map={wide ? <SideMap /> : undefined}>
          {(!data || allClear) && <h1 className="h1">Open requests</h1>}
          {error && data && <span className="meta" role="status">Reconnecting…</span>}
          {error && !data && <div className="banner warn">{error}</div>}
          {!data && !error && <p className="meta">Loading requests…</p>}

          {allClear ? (
            <div className="empty">
              <h2 className="h2">Nobody is waiting</h2>
              <p>New requests appear here on their own. To try it, send one from the Get help page.</p>
              <div className="row" style={{ justifyContent: 'center' }}>
                <Link className="btn" to="/get-help">Open Get help</Link>
                <Link className="btn secondary" to="/operations">See operations</Link>
              </div>
            </div>
          ) : (
            data && (
              <>
                <div className="sign queue-sign">
                  <div className="queue-sign-top">
                    <h1>{data.total_open} open {data.total_open === 1 ? 'request' : 'requests'}</h1>
                    {items[0] && <button className="btn on-sign" onClick={() => navigate(`/review/${items[0].id}`)}>Review {ref(items[0])}</button>}
                  </div>
                <div className="lanes" role="group" aria-label="Filter by severity">
                  {LEVELS.map((l) => {
                    const n = data.items.filter((r) => levelOf(r) === l).length
                    return (
                      <button key={l} className={`lane${n ? '' : ' zero'}`} aria-pressed={level === l} onClick={() => set('level', level === l ? '' : String(l))}>
                        <Shield level={l} size={40} />
                        <div><b>{n}</b><span>{SEVERITY_NAMES[l]}</span></div>
                      </button>
                    )
                  })}
                </div>
                </div>

                <div className="row tools">
                  <label className="search">
                    <Search size={18} aria-hidden="true" />
                    <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, street or AF number" aria-label="Search requests" />
                  </label>
                  <div className="seg" role="group" aria-label="Which requests to show">
                    {TABS.map((t) => (
                      <button key={t.id} aria-pressed={tab === t.id} onClick={() => set('tab', t.id === 'severity' ? '' : t.id)}>{t.label}</button>
                    ))}
                  </div>
                </div>
                {filtered && (
                  <div className="row">
                    <span className="meta">
                      Showing {[level && `S${level}`, town, NEEDS.find((n) => n.value === need)?.label, q && `“${q}”`].filter(Boolean).join(', ')} only.
                    </span>
                    <button className="text-link" onClick={clear}>Show all</button>
                  </div>
                )}

                <div className="qlist">
                  {shownGroups.map((g) => (
                    <section key={g.name} aria-label={g.name}>
                      <h2>{g.name}</h2>
                      {g.rows.map((r) => <Row key={r.id} r={r} />)}
                    </section>
                  ))}
                  {items.length === 0 && (
                    <div className="empty">
                      <p>
                        {filtered ? 'Nothing matches these filters.' : tab === 'new' ? 'Every open request has been opened by a coordinator.' : 'Every open request has a team.'}
                      </p>
                      {filtered && <button className="btn secondary" onClick={clear}>Show all</button>}
                    </div>
                  )}
                </div>
              </>
            )
          )}
    </Shell>
  )
}
