import { Link } from 'react-router-dom'
import { api, type Level } from '../api'
import { Shell } from '../components/Shell'
import { SEVERITY_FILL, Shield } from '../components/ui'
import { SEVERITY_NAMES, needIn, ref, waiting } from '../format'
import { usePolling } from '../session'

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function Operations() {
  const { data, error } = usePolling((signal) => api.operations(signal), [], 10000)
  const most = data ? Math.max(1, ...([1, 2, 3, 4] as Level[]).map((l) => data.by_severity[l])) : 1

  return (
    <Shell title="Operations">
      {!data && <h1 className="h1">Operations</h1>}
      {error && !data && <div className="banner warn">{error}</div>}
      {!data && !error && <p className="meta">Loading operations…</p>}
      {data && (
        <>
          <div className="sign">
            <h1>Operations</h1>
            <div className="flow">
            {([['New', data.new], ['Assigned', data.assigned], ['In progress', data.in_progress], ['Resolved', data.resolved]] as const).map(([label, n]) => (
              <div key={label}><b>{n}</b><span>{label}</span></div>
            ))}
            </div>
          </div>

          <div className="ops">
            <div className="side">
              <section className="stack">
                <h2 className="h2">Open requests rated so far</h2>
                <div className="bars">
                  {([1, 2, 3, 4] as Level[]).map((l) => (
                    <div key={l}>
                      <Shield level={l} size={30} />
                      <span>{SEVERITY_NAMES[l]}</span>
                      <span className="track"><i style={{ width: `${(data.by_severity[l] / most) * 100}%`, background: SEVERITY_FILL[l] }} /></span>
                      <span className="n">{data.by_severity[l]}</span>
                    </div>
                  ))}
                </div>
                {data.by_severity.unscored > 0 && (
                  <span className="meta">{data.by_severity.unscored} more {data.by_severity.unscored === 1 ? 'is' : 'are'} waiting for a coordinator’s rating.</span>
                )}
              </section>
              <section className="list">
                <h2 className="h2">Waiting longest</h2>
                {data.oldest.length === 0 && <div className="muted">Nobody is waiting.</div>}
                {data.oldest.map((o) => (
                  <Link key={o.id} className="item" to={`/review/${o.id}`}>
                    <Shield level={o.severity} size={36} suggested={!o.rated} />
                    <span className="grow"><b>{needIn(o.need_label, o.town)}</b><span className="meta">{ref(o)}</span></span>
                    <b className="num wait-num">{waiting(o.submitted_at)}</b>
                  </Link>
                ))}
              </section>
            </div>

            <section className="list">
              <h2 className="h2">Decision log</h2>
              {data.log.length === 0 && <div className="muted">Each rating, change and duplicate is logged here with who made it.</div>}
              {data.log.map((l, i) => (
                <Link key={`${l.at}-${i}`} className="item log" to={`/review/${l.request_id}`}>
                  <span className="meta tabular">{time(l.at)}</span>
                  <span className="grow">
                    <b>{l.reference}: {l.decision}</b>
                    {l.reason && <span>{l.reason}</span>}
                    <span className="meta">{l.by ? `By ${l.by}` : ''}</span>
                  </span>
                </Link>
              ))}
            </section>
          </div>
        </>
      )}
    </Shell>
  )
}
