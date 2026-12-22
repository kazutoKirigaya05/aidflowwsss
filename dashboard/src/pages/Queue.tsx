import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Activity, Map as MapIcon } from 'lucide-react'
import { api, type QueueRow } from '../api'
import { Shell } from '../components/Shell'
import { AuthImage, SeverityBadge } from '../components/ui'
import { NEEDS, ref, severityNote, waiting } from '../format'
import { rememberQueue } from '../queueMemory'
import { usePolling, useSession } from '../session'

const TABS = [
  { id: 'severity', label: 'Severity', note: 'Sorted by severity, then time waiting' },
  { id: 'new', label: 'New', note: 'Not opened yet, newest first' },
  { id: 'unassigned', label: 'Unassigned', note: 'No team yet, sorted by severity' },
] as const

function Row({ r, selected, onOpen }: { r: QueueRow; selected: boolean; onOpen: () => void }) {
  const sub = severityNote(r)
  return (
    <div
      className="qrow qgrid"
      role="link"
      tabIndex={-1}
      aria-current={selected ? 'true' : undefined}
      onClick={onOpen}
      data-id={r.id}
    >
      <div className="c-sev">
        <SeverityBadge level={r.severity ?? r.suggested_severity} small />
        <span className="tabular" style={{ font: `${sub.strong ? 600 : 400} 12px var(--font-body)`, color: sub.strong ? 'var(--warn-text)' : 'var(--text-muted)' }}>
          {sub.text}
        </span>
      </div>
      <div className="c-id">
        <b>{ref(r)}</b>
      </div>
      <div className="c-desc">
        <b>{r.need_label}</b>
        <span>{r.details || 'No description given.'}</span>
      </div>
      <span className="c-num">{r.people}</span>
      <div className="c-wait">
        <b>{waiting(r.submitted_at)}</b>
      </div>
      {r.first_photo_id ? (
        <div className="photo-box">
          <AuthImage id={r.first_photo_id} alt={`Requester photo for ${ref(r)}`} />
        </div>
      ) : (
        <div className="photo-box none">No photo</div>
      )}
    </div>
  )
}

export function Queue() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { setOpenCount } = useSession()
  const tab = (params.get('tab') ?? 'severity') as (typeof TABS)[number]['id']
  const town = params.get('town') ?? ''
  const need = params.get('need') ?? ''
  const q = params.get('q') ?? ''
  const [selected, setSelected] = useState(0)

  const { data, error } = usePolling((signal) => api.queue({ tab, town, need, q }, signal), [tab, town, need, q])

  useEffect(() => {
    if (!data) return
    setOpenCount(data.total_open)
    rememberQueue(data.items.map((i) => i.id), params.toString())
    setSelected((s) => Math.min(s, Math.max(0, data.items.length - 1)))
  }, [data, setOpenCount, params])

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
    setSelected(0)
  }

  const items = data?.items ?? []
  const current = items[selected]

  const filtered = Boolean(town || need || q)
  const title = data ? `All Requests: ${data.total_open} open` : 'All Requests'
  const showEmptyFrame = data && data.total_open === 0 && !filtered

  return (
    <Shell title={title}>
      {showEmptyFrame ? (
        <>
          <div className="page-head">
            <div className="titles">
              <h1 className="h1">{title}</h1>
            </div>
          </div>
          <div className="box" style={{ padding: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap' }}>
            <p style={{ margin: 0, font: '400 15px/1.45 var(--font-body)', color: 'var(--text-ink)' }}>
              Every request has been assigned or resolved. New requests appear here on their own.
            </p>
            <div style={{ display: 'flex', gap: 10, flex: 'none' }}>
              <button className="btn secondary" onClick={() => navigate('/coverage')}>
                <MapIcon size={18} aria-hidden="true" />
                Coverage map
              </button>
              <button className="btn secondary" onClick={() => navigate('/operations')}>
                <Activity size={18} aria-hidden="true" />
                Operations
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="page-head">
            <div className="titles">
              <h1 className="h1">{title}</h1>
              {error && data && <span className="meta">Reconnecting…</span>}
            </div>
            {current && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button className="btn" onClick={() => navigate(`/review/${current.id}`)}>
                  Review {ref(current)}
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {TABS.map((t) => (
              <button key={t.id} className="chip" aria-pressed={tab === t.id} onClick={() => set('tab', t.id === 'severity' ? '' : t.id)}>
                {t.label}
              </button>
            ))}
            {filtered && (
              <button className="text-link" style={{ marginLeft: 8 }} onClick={() => setParams(tab === 'severity' ? {} : { tab }, { replace: true })}>
                Showing {[town, NEEDS.find((n) => n.value === need)?.label, q && `“${q}”`].filter(Boolean).join(', ')} only. Show all
              </button>
            )}
          </div>

          {error && !data && <div className="banner warn">{error}</div>}
          {!data && !error && <p className="meta">Loading requests…</p>}

          {data && (
            <div className="table" role="table" aria-label="Requests">
              <div className="thead qgrid" role="row">
                <span>Severity</span>
                <span>Request</span>
                <span>Description</span>
                <span style={{ textAlign: 'right' }}>People</span>
                <span style={{ textAlign: 'right' }}>Waiting</span>
                <span>Photo</span>
              </div>
              {items.map((r, i) => (
                <Row key={r.id} r={r} selected={i === selected} onOpen={() => navigate(`/review/${r.id}`)} />
              ))}
              {items.length === 0 && (
                <div style={{ padding: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                  <span style={{ color: 'var(--text-ink)' }}>
                    {filtered
                      ? 'Nothing matches these filters.'
                      : tab === 'new'
                        ? 'Every open request has been opened by a coordinator.'
                        : 'Every open request has a team.'}
                  </span>
                  {filtered && (
                    <button
                      className="btn secondary"
                      onClick={() => {
                        setParams(tab === 'severity' ? {} : { tab }, { replace: true })
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </Shell>
  )
}
