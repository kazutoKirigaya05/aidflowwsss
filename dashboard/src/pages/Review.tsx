import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { MapContainer, Marker, TileLayer } from 'react-leaflet'
import { Image as ImageIcon, Maximize2 } from 'lucide-react'
import { api, type Level, type RequestDetail, type Stage, type Team } from '../api'
import { Shell } from '../components/Shell'
import { AuthImage, Field, Lightbox, Modal, SeverityBadge, Tag, Toast } from '../components/ui'
import { STAGE_NAMES, SEVERITY_NAMES, people, ref, telHref, waiting } from '../format'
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
    <Shell title="Request Review">
      <h1 className="h1">Request Review</h1>
      {empty ? (
        <div className="box" style={{ padding: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24 }}>
          <p style={{ margin: 0, color: 'var(--text-ink)' }}>Nothing is waiting for review. New requests appear in the Sorting Queue on their own.</p>
          <button className="btn secondary" onClick={() => navigate('/queue')}>Sorting Queue</button>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, font: '400 14px var(--font-body)', color: 'var(--text-body)' }}>
            <SeverityBadge level={severity} small />
            <span>
              {[request.need_label, people(request.people), request.street].filter(Boolean).join(', ')}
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
      <div style={{ padding: '16px 24px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="chip small" aria-pressed={availableOnly} onClick={() => setAvailableOnly((v) => !v)}>Available Now</button>
          <button className="chip small" aria-pressed={nearest} onClick={() => setNearest((v) => !v)}>Nearest First</button>
        </div>
      </div>
      <div style={{ padding: '0 24px', display: 'flex', flexDirection: 'column' }}>
        {!teams && !error && <p className="meta">Loading teams…</p>}
        {teams && shown.length === 0 && (
          <div style={{ padding: '16px 0', boxShadow: 'inset 0 -1px 0 #000', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
            <span style={{ color: 'var(--text-ink)' }}>
              {teams.length === 0 ? 'No teams yet. Add the field teams you can send on Assign Teams.' : 'Every team is booked or off duty right now.'}
            </span>
            <span style={{ display: 'flex', gap: 16 }}>
              <Link className="text-link" to="/teams">Assign Teams</Link>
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ font: '600 15px var(--font-body)', color: ink }}>{t.name}</span>
                  {t === recommended && nearest && t.distance_miles != null && <Tag>Nearest available</Tag>}
                </div>
                <span className="meta">
                  {t.lead_name ? `Lead: ${t.lead_name}` : 'No lead on file'}
                  {booked ? ', all members on calls' : ''}
                </span>
              </div>
              <span className="tabular" style={{ font: '400 14px var(--font-body)', color: ink, textAlign: 'right' }}>{meta}</span>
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
      label={`Mark ${ref(request)} as Duplicate`}
      onClose={onClose}
      foot={
        <>
          <button className="btn quiet" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !of.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Mark as Duplicate'}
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
      <Shell title="Request Review">
        <div className="crumbs"><Link to={backTo}>Sorting Queue</Link></div>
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
    if (isOverride) primary = `Override to S${selected}`
    else if (suggested != null && selected === suggested) primary = `Confirm S${selected}`
    else primary = `Rate S${selected}`
    if (needsTeam) primary += ' and Assign'
  }

  const photo = request.photos[photoIndex] ?? request.photos[0]
  const address = [request.street, request.town].filter(Boolean).join(', ')

  return (
    <Shell title={ref(request)}>
      <div className="review-sev" style={{ display: 'contents' }}>
      <div className="page-head">
        <div className="titles" style={{ gap: 6 }}>
          <div className="crumbs">
            <Link to={backTo}>Sorting Queue</Link>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <h1 className="h1">{ref(request)}</h1>
            <SeverityBadge level={request.severity ?? request.suggested_severity} />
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <div className="photo-panel">
            {photo ? (
              <AuthImage id={photo.id} alt={`Requester photo ${photoIndex + 1}`} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                <ImageIcon size={32} aria-hidden="true" />
                <span className="caption" style={{ color: 'var(--text-muted)' }}>No photo sent</span>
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

          <div className="box pad detail-grid">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="caption">Description</span>
                <p style={{ margin: 0, font: '400 15px/1.45 var(--font-body)', color: 'var(--text-ink)', textWrap: 'pretty' }}>
                  {request.details ? `“${request.details}”` : <span className="muted">They didn't write a description.</span>}
                </p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 24px' }}>
                <KV k="Need type"><span>{request.need_label}</span></KV>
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
                    <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                    <Marker position={[request.latitude, request.longitude]} icon={pinIcon('#D9572B')} />
                  </MapContainer>
                </div>
              ) : (
                <span className="meta">No map: the requester typed an address instead of sharing their location.</span>
              )}
            </div>
          </div>
        </div>

        <aside className="box pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
            <h2 className="h2">{fromModel ? 'Model suggests' : suggested != null ? 'Rules suggest' : 'Severity'}</h2>
          </div>
          <div className="tiles" role="radiogroup" aria-label="Severity">
            {([1, 2, 3, 4] as Level[]).map((l) => (
              <button
                key={l}
                className={`tile s${l}`}
                role="radio"
                aria-checked={selected === l}
                aria-label={`S${l} ${SEVERITY_NAMES[l]}${l === suggested ? ', suggested' : ''}`}
                disabled={closed}
                onClick={() => setChosen(l)}
              >
                <span>
                  <b>S{l}</b>
                  {SEVERITY_NAMES[l]}
                </span>
                <small>{l === suggested ? (fromModel ? 'Model pick' : 'Suggested') : ''}</small>
              </button>
            ))}
          </div>
          {suggested != null && request.suggestion_strength != null ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="tabular" style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>
                {fromModel ? 'Confidence' : 'Match strength'}: {request.suggestion_strength.toFixed(2)}
              </span>
            </div>
          ) : null}
          {!fromModel && request.damage_label != null && (
            <span className="meta">
              Photo model: {DAMAGE_NAMES[request.damage_label]}
              {request.damage_confidence != null ? `, confidence ${request.damage_confidence.toFixed(2)}` : ''}. The description is more urgent, so it sets the level.
            </span>
          )}
          {!fromModel && request.damage_label == null && request.photos.length > 0 && modelNote && (
            <span className="meta" style={{ color: 'var(--warn-text)' }}>{modelNote}</span>
          )}

          {isOverride && !closed && (
            <Field label="Override reason (required)" hint={`Logged with your name. Suggested S${suggested} ${SEVERITY_NAMES[suggested!]}.`}>
              <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          )}

          {!closed && request.stage !== 'received' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
              <span className="caption">Status</span>
              <Steps stage={request.stage} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {request.stage === 'assigned' && (
                  <button className="btn secondary" disabled={busy} onClick={() => void moveTo('help_on_the_way')}>Mark In Progress</button>
                )}
                <button className="btn secondary" disabled={busy} onClick={() => void moveTo('done')}>Mark Resolved</button>
                <button className="text-link" disabled={busy} onClick={() => void moveTo('received')}>Unassign</button>
              </div>
            </div>
          )}

          {actionError && <p className="error-text">{actionError}</p>}

          <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8 }}>
            {canAct && (
              <button className="btn full" disabled={primaryDisabled} onClick={() => void runPrimary()}>
                {busy ? 'Saving…' : primary || 'Choose a severity'}
              </button>
            )}
            {!closed && (
              <button className="btn secondary full" onClick={() => setModal('duplicate')}>Mark as Duplicate</button>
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
