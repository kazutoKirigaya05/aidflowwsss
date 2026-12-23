import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { MapContainer, Marker } from 'react-leaflet'
import { Image as ImageIcon, Maximize2 } from 'lucide-react'
import { api, type Level, type RequestDetail, type Stage, type Team } from '../api'
import { BaseMap } from '../components/RequestMap'
import { Shell } from '../components/Shell'
import { AuthImage, Field, Lightbox, Modal, SeverityBadge, Shield, Tag, Toast } from '../components/ui'
import { STAGE_NAMES, SEVERITY_NAMES, needIn, people, ref, telHref, waiting } from '../format'
import { pinIcon } from '../map'
import { recalledQueue } from '../queueMemory'
import { usePolling } from '../session'

const STAGES: Stage[] = ['received', 'assigned', 'help_on_the_way', 'done']

const DAMAGE_NAMES = { little_or_none: 'little or no damage', mild: 'mild damage', severe: 'severe damage' } as const

export function ReviewNext() {
  const navigate = useNavigate()
  const [empty, setEmpty] = useState(false)
  useEffect(() => {
    api
      .queue({ tab: 'severity' })
      .then((q) => (q.items[0] ? navigate(`/review/${q.items[0].id}`, { replace: true }) : setEmpty(true)))
      .catch(() => setEmpty(true))
  }, [navigate])
  return (
    <Shell title="Review next">
      <h1 className="h1">Review next</h1>
      {empty ? (
        <div className="box empty">
          <p>Nothing is waiting for review. New requests appear in the queue on their own.</p>
          <button className="btn secondary" onClick={() => navigate('/queue')}>Open the queue</button>
        </div>
      ) : (
        <p className="meta">Finding the next request…</p>
      )}
    </Shell>
  )
}

function Steps({ stage }: { stage: Stage }) {
  const at = STAGES.indexOf(stage)
  return (
    <ol className="steps" aria-label="Status">
      {STAGES.map((s, i) => (
        <li key={s} className={i < at ? 'done' : undefined} aria-current={i === at ? 'step' : undefined}>
          <div className="dl">
            <span className="dot" />
            <span className="line" />
          </div>
          <span className="label">{STAGE_NAMES[s]}</span>
        </li>
      ))}
    </ol>
  )
}

function AssignModal({
  request,
  severity,
  reason,
  onClose,
  onDone,
}: {
  request: RequestDetail
  severity: Level
  reason: string
  onClose: () => void
  onDone: (r: RequestDetail, message: string) => void
}) {
  const [availableOnly, setAvailableOnly] = useState(true)
  const [nearest, setNearest] = useState(true)
  const [teams, setTeams] = useState<Team[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    api
      .teams(request.id, ctrl.signal)
      .then(setTeams)
      .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
    return () => ctrl.abort()
  }, [request.id])

  const shown = useMemo(() => {
    let list = (teams ?? []).filter((t) => t.is_active)
    if (availableOnly) list = list.filter((t) => t.free > 0)
    if (!nearest) list = [...list].sort((a, b) => a.name.localeCompare(b.name))
    return list
  }, [teams, availableOnly, nearest])
  const recommended = shown.find((t) => t.free > 0)

  const pick = useCallback(
    async (team: Team | null) => {
      setBusy(team?.id ?? 'none')
      setError(null)
      try {
        const r = await api.triage(request.id, { severity, reason, team_id: team?.id ?? null })
        onDone(r, team ? `${ref(r)} assigned to ${team.name}.` : `${ref(r)} rated S${severity}.`)
      } catch (e) {
        setError((e as Error).message)
        setBusy(null)
      }
    },
    [request.id, severity, reason, onDone],
  )

  return (
    <Modal
      label={`Assign ${ref(request)}`}
      onClose={onClose}
      head={
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-body)' }}>
            <SeverityBadge level={severity} small />
            <span>
              {[needIn(request.need_label, ''), people(request.people), request.street].filter(Boolean).join(', ')}
            </span>
          </div>
          <Steps stage={request.stage} />
        </>
      }
      foot={
        <>
          <span />
          <button className="btn quiet" onClick={onClose}>Cancel</button>
        </>
      }
    >
      <div className="modal-pad">
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="chip" aria-pressed={availableOnly} onClick={() => setAvailableOnly((v) => !v)}>Available now</button>
          <button className="chip" aria-pressed={nearest} onClick={() => setNearest((v) => !v)}>Nearest first</button>
        </div>
      </div>
      <div className="modal-pad">
        {!teams && !error && <p className="meta">Loading teams…</p>}
        {teams && shown.length === 0 && (
          <div style={{ padding: '16px 0', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
            <span style={{ color: 'var(--text-ink)' }}>
              {teams.length === 0 ? 'No teams yet. Add the field teams you can send on the Teams page.' : 'Every team is booked or off duty right now.'}
            </span>
            <span style={{ display: 'flex', gap: 16 }}>
              <Link className="text-link" to="/teams">Open Teams</Link>
              <button className="text-link" disabled={busy !== null} onClick={() => void pick(null)}>
                {busy === 'none' ? 'Saving…' : `Save S${severity} without a team`}
              </button>
            </span>
          </div>
        )}
        {shown.map((t) => {
          const booked = t.free <= 0
          const ink = booked ? 'var(--disabled-text)' : 'var(--text-ink)'
          const meta = [booked ? 'Booked' : `${t.free} free`, t.distance_miles != null ? `${t.distance_miles} mi` : t.town].filter(Boolean).join(', ')
          return (
            <div key={t.id} className="team-row">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div className="row" style={{ gap: '4px 8px' }}>
                  <span style={{ font: '700 17px var(--font-display)', color: ink }}>{t.name}</span>
                  {t === recommended && nearest && t.distance_miles != null && <Tag>Nearest available</Tag>}
                </div>
                <span className="tabular" style={{ color: ink }}>{meta}</span>
                <span className="meta">
                  {t.lead_name ? `Lead: ${t.lead_name}` : 'No lead on file'}
                  {booked ? ', all members on calls' : ''}
                </span>
              </div>
              <button
                className={`btn full${t === recommended ? '' : ' secondary'}`}
                disabled={booked || busy !== null}
                onClick={() => void pick(t)}
              >
                {booked ? 'Booked' : busy === t.id ? 'Assigning…' : 'Pick'}
              </button>
            </div>
          )
        })}
        {error && <p className="error-text" style={{ padding: '12px 0' }}>{error}</p>}
      </div>
    </Modal>
  )
}

function DuplicateModal({ request, onClose, onDone }: { request: RequestDetail; onClose: () => void; onDone: (r: RequestDetail) => void }) {
  const [of, setOf] = useState(request.possible_duplicate_of ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      onDone(await api.markDuplicate(request.id, of, reason))
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      label={`Mark ${ref(request)} as a duplicate`}
      onClose={onClose}
      foot={
        <>
          <button className="btn quiet" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !of.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Mark as duplicate'}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <Field label="Duplicate of">
          <input value={of} onChange={(e) => setOf(e.target.value)} placeholder="AF-0048" />
        </Field>
        <Field label="Reason (optional)">
          <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Same address and phone number." />
        </Field>
        {error && <p className="error-text">{error}</p>}
      </div>
    </Modal>
  )
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="kv">
      <span className="caption">{k}</span>
      {children}
    </div>
  )
}

export function Review() {
  const { id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { data: polled, error, reload } = usePolling((signal) => api.request(id, signal), [id], 8000)
  const [local, setLocal] = useState<RequestDetail | null>(null)
  const [photoIndex, setPhotoIndex] = useState(0)
  const [chosen, setChosen] = useState<Level | null>(null)
  const [reason, setReason] = useState('')
  const [modal, setModal] = useState<'assign' | 'duplicate' | null>(null)
  const [fullSize, setFullSize] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const request = local ?? (polled?.id === id || polled?.reference === id ? polled : null)
  useEffect(() => setLocal(null), [polled])

  const [modelNote, setModelNote] = useState<string | null>(null)
  useEffect(() => {
    api
      .model()
      .then((m) => setModelNote(m.loaded ? (request?.photos.some((p) => !p.damage_label) ? 'Scoring the photo…' : null) : 'Photo model not loaded, so this uses the text rules only. See BACKEND.md.'))
      .catch(() => setModelNote(null))
  }, [request?.id, request?.photos])

  useEffect(() => {
    setLocal(null)
    setChosen(null)
    setReason('')
    setPhotoIndex(0)
    setActionError(null)
    void api.markOpened(id).catch(() => {})
  }, [id])

  const queue = recalledQueue()
  const backTo = `/queue${queue?.search ? `?${queue.search}` : ''}`

  const suggested = request?.suggested_severity ?? null
  const fromModel = request?.suggestion_source === 'model'
  const selected: Level | null = chosen ?? request?.severity ?? suggested
  const closed = !request || request.is_cancelled || request.stage === 'done' || request.duplicate_of != null
  const needsTeam = request?.stage === 'received'
  const severityChanged = selected != null && selected !== request?.severity
  const isOverride = suggested != null && selected != null && selected !== suggested && (needsTeam || severityChanged)
  const canAct = !closed && (needsTeam || severityChanged)
  const primaryDisabled = selected == null || (isOverride && !reason.trim()) || busy

  const done = useCallback(
    (r: RequestDetail, message: string) => {
      setLocal(r)
      setModal(null)
      setChosen(null)
      setReason('')
      setToast(message)
      reload()
    },
    [reload],
  )

  const runPrimary = useCallback(async () => {
    if (!request || selected == null || primaryDisabled) return
    if (needsTeam) return setModal('assign')
    setBusy(true)
    setActionError(null)
    try {
      done(await api.triage(request.id, { severity: selected, reason: reason.trim(), team_id: null }), `${ref(request)} saved as S${selected}.`)
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [request, selected, primaryDisabled, needsTeam, reason, done])

  useEffect(() => {
    if (params.get('assign') && request && needsTeam && !primaryDisabled) {
      setModal('assign')
      setParams({}, { replace: true })
    }
  }, [params, request, needsTeam, primaryDisabled, setParams])

  if (!request) {
    return (
      <Shell title="Review">
        <div className="crumbs"><Link to={backTo}>Back to the queue</Link></div>
        {error ? <div className="banner warn">{error}</div> : <p className="meta">Loading the request…</p>}
      </Shell>
    )
  }

  const moveTo = async (stage: Stage) => {
    setBusy(true)
    setActionError(null)
    try {
      done(await api.setStage(request.id, stage), `${ref(request)} moved to ${STAGE_NAMES[stage]}.`)
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const undoDuplicate = async () => {
    setBusy(true)
    try {
      done(await api.notDuplicate(request.id), `${ref(request)} is back in the queue.`)
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  let primary = ''
  if (selected != null) {
    if (isOverride) primary = `Change to S${selected}`
    else if (suggested != null && selected === suggested) primary = `Confirm S${selected}`
    else primary = `Rate S${selected}`
    if (needsTeam) primary += ' and assign'
  }

  const photo = request.photos[photoIndex] ?? request.photos[0]
  const address = [request.street, request.town].filter(Boolean).join(', ')

  return (
    <Shell title={ref(request)} hasAction={canAct}>
      <div className="review-sev" style={{ display: 'contents' }}>
      <div className="page-head">
        <div className="titles" style={{ gap: 6 }}>
          <div className="crumbs">
            <Link to={backTo}>Back to the queue</Link>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px 18px', flexWrap: 'wrap' }}>
            <h1 className="h1">{needIn(request.need_label, request.town)}</h1>
            <SeverityBadge level={request.severity ?? request.suggested_severity} suggested={request.severity == null} />
          </div>
        </div>
      </div>

      {request.duplicate_of && (
        <div className="banner">
          <span style={{ flex: 1 }}>
            Duplicate of <Link to={`/review/${request.duplicate_of_id}`}>{request.duplicate_of}</Link>. The requester follows that request's progress.
          </span>
          <button className="text-link" disabled={busy} onClick={() => void undoDuplicate()}>Not a duplicate</button>
        </div>
      )}
      {request.is_cancelled && <div className="banner">The requester cancelled this request.</div>}

      <div className="review-grid">
        <div className="review-left">
          <div className="box pad detail-grid">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <p className="said">
                {request.details ? `“${request.details}”` : <span className="muted">They didn't write a description.</span>}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 24px' }}>
                <KV k="Request"><span>{ref(request)}</span></KV>
                <KV k="People"><span>{request.people}</span></KV>
                <KV k="Submitted"><span>{waiting(request.submitted_at) === 'Just now' ? 'Just now' : `${waiting(request.submitted_at)} ago`}</span></KV>
                <KV k="Contact">
                  {request.contact_phone ? <a href={telHref(request.contact_phone)}>{request.contact_phone}</a> : <span>Not given</span>}
                </KV>
                <KV k="Requester">
                  <span>{request.requester_name || (request.unverified ? 'No account, unverified' : 'No name given')}</span>
                </KV>
                <KV k="Status">
                  <span>
                    {request.is_cancelled ? 'Cancelled' : STAGE_NAMES[request.stage]}
                    {request.assigned_team ? `, ${request.assigned_team}` : ''}
                    {request.team_distance_miles != null ? `, ${request.team_distance_miles} mi` : ''}
                  </span>
                </KV>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <KV k="Address"><span>{address || 'Location only'}</span></KV>
              {request.latitude != null && request.longitude != null ? (
                <div className="mini-map" role="img" aria-label={`Map of ${address || 'the requester location'}`}>
                  <MapContainer center={[request.latitude, request.longitude]} zoom={16} style={{ height: '100%' }} zoomControl={false}
                    attributionControl={false} dragging={false} scrollWheelZoom={false} doubleClickZoom={false}>
                    <BaseMap />
                    <Marker position={[request.latitude, request.longitude]} icon={pinIcon()} />
                  </MapContainer>
                </div>
              ) : (
                <span className="meta">No map: the requester typed an address instead of sharing their location.</span>
              )}
            </div>
          </div>

          <div className={`photo-panel${photo ? '' : ' none'}`}>
            {photo ? (
              <AuthImage id={photo.id} alt={`Requester photo ${photoIndex + 1}`} />
            ) : (
              <div className="row">
                <ImageIcon size={24} aria-hidden="true" />
                <span>No photo sent</span>
              </div>
            )}
            {photo && (
              <>
                <div className="corner">
                  {request.photos.length > 1 && (
                    <>
                      <button className="btn secondary" disabled={photoIndex === 0} onClick={() => setPhotoIndex((i) => i - 1)}>Previous</button>
                      <button className="btn secondary" disabled={photoIndex >= request.photos.length - 1} onClick={() => setPhotoIndex((i) => i + 1)}>Next</button>
                    </>
                  )}
                  <button className="btn secondary" onClick={() => setFullSize(photo.id)}>
                    <Maximize2 size={18} aria-hidden="true" />
                    View full size
                  </button>
                </div>
              </>
            )}
          </div>

          {request.timeline.length > 0 && (
            <div className="box pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2 className="h3">History</h2>
              <ol className="timeline">
                {request.timeline.map((t, i) => (
                  <li key={`${t.at}-${i}`}>
                    <span className="meta tabular">{new Date(t.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                    <span>{t.summary}{t.by ? `, by ${t.by}` : ''}{t.reason ? <span className="meta" style={{ display: 'block' }}>{t.reason}</span> : null}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>

        <aside className="box pad decide">
          <h2 className="h2">How urgent is this?</h2>
          <div className="tiles" role="radiogroup" aria-label="Severity">
            {([1, 2, 3, 4] as Level[]).map((l) => (
              <button key={l} className="tile" role="radio" aria-checked={selected === l} disabled={closed} onClick={() => setChosen(l)}
                aria-label={`S${l} ${SEVERITY_NAMES[l]}${l === suggested ? ', suggested' : ''}`}>
                <Shield level={l} size={38} />
                <span><b>{SEVERITY_NAMES[l]}</b>{l === suggested && <small>Suggested</small>}</span>
              </button>
            ))}
          </div>
          {suggested != null && request.suggestion_strength != null && (
            <span className="meta tabular" style={{ color: 'var(--text-ink)' }}>
              {fromModel
                ? `Suggested from the photo${request.damage_label ? `: ${DAMAGE_NAMES[request.damage_label]}` : ''}, confidence ${request.suggestion_strength.toFixed(2)}.`
                : `Suggested from the description, match strength ${request.suggestion_strength.toFixed(2)}.`}
            </span>
          )}
          {!fromModel && request.damage_label != null && (
            <span className="meta">
              The photo shows {DAMAGE_NAMES[request.damage_label]}
              {request.damage_confidence != null ? `, confidence ${request.damage_confidence.toFixed(2)}` : ''}. The description is more urgent, so it sets the level.
            </span>
          )}
          {!fromModel && request.damage_label == null && request.photos.length > 0 && modelNote && (
            <span className="meta" style={{ color: 'var(--warn-text)' }}>{modelNote}</span>
          )}

          {isOverride && !closed && (
            <Field label="Why change it? (required)" hint={`Logged with your name. Suggested S${suggested} ${SEVERITY_NAMES[suggested!]}.`}>
              <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          )}

          {!closed && request.stage !== 'received' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
              <span className="caption">Status</span>
              <Steps stage={request.stage} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {request.stage === 'assigned' && (
                  <button className="btn" disabled={busy} onClick={() => void moveTo('help_on_the_way')}>Mark in progress</button>
                )}
                <button className="btn secondary" disabled={busy} onClick={() => void moveTo('done')}>Mark resolved</button>
                <button className="text-link" disabled={busy} onClick={() => void moveTo('received')}>Unassign</button>
              </div>
            </div>
          )}

          {actionError && <p className="error-text">{actionError}</p>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {canAct && (
              <div className="action-bar">
                <button className="btn full big" disabled={primaryDisabled} onClick={() => void runPrimary()}>
                  {busy ? 'Saving…' : primary || 'Choose a severity'}
                </button>
              </div>
            )}
            {!closed && (
              <button className="btn secondary full" onClick={() => setModal('duplicate')}>Mark as duplicate</button>
            )}
            {request.stage === 'done' && !request.is_cancelled && !request.duplicate_of && (
              <button className="btn secondary full" disabled={busy} onClick={() => void moveTo('help_on_the_way')}>Reopen</button>
            )}
          </div>
        </aside>
      </div>

      {modal === 'assign' && selected != null && (
        <AssignModal request={request} severity={selected} reason={reason.trim()} onClose={() => setModal(null)} onDone={done} />
      )}
      {modal === 'duplicate' && (
        <DuplicateModal request={request} onClose={() => setModal(null)} onDone={(r) => done(r, `${ref(r)} marked as a duplicate.`)} />
      )}
      {fullSize && <Lightbox id={fullSize} onClose={() => setFullSize(null)} />}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      </div>
    </Shell>
  )
}
