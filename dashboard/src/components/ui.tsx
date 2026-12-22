import { useEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { Level } from '../api'
import { photoUrl } from '../api'
import communityPhoto from '../assets/community-volunteers.jpg'
import { SEVERITY_NAMES } from '../format'

export function Logo({ markSize = 32, onDark = false }: { markSize?: number; onDark?: boolean }) {
  const wordSize = Math.round(markSize * 0.75)
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: Math.round(markSize * 0.375) }}>
      <svg width={Math.round((markSize * 1766) / 1648)} height={markSize} viewBox="0 0 1766 1648" aria-hidden="true">
        <path d="M410 1512 L882 133 L1355 1512" fill="none" stroke={onDark ? '#F3F1EE' : '#182338'} strokeWidth="216" strokeLinecap="round" strokeLinejoin="round" />
        <path
          d="M165 958 C330 1052 470 1060 610 1030 C720 1005 800 960 880 910 C1010 830 1130 760 1290 756 C1400 752 1500 790 1600 835"
          fill="none"
          stroke="#DE7248"
          strokeWidth="226"
          strokeLinecap="round"
        />
      </svg>
      <span
        style={{
          font: `600 ${wordSize}px/1 var(--font-display)`,
          letterSpacing: '.02em',
          color: onDark ? 'var(--ground)' : 'var(--text-ink)',
        }}
      >
        AidFlow
      </span>
    </span>
  )
}

export function SeverityBadge({ level, small = false }: { level: Level | null | undefined; small?: boolean }) {
  if (!level) return <span className={`sev un${small ? ' small' : ''}`}>Unscored</span>
  return (
    <span className={`sev s${level}${small ? ' small' : ''}`}>
      <b>S{level}</b>
      {SEVERITY_NAMES[level]}
    </span>
  )
}

export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'alert' | 'flag' }) {
  return <span className={`tag${tone === 'neutral' ? '' : ` ${tone}`}`}>{children}</span>
}

export function AuthImage({ id, alt }: { id: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    let url: string | null = null
    photoUrl(id, ctrl.signal)
      .then((u) => {
        url = u
        setSrc(u)
        setFailed(false)
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setFailed(true)
      })
    return () => {
      ctrl.abort()
      if (url) URL.revokeObjectURL(url)
      setSrc(null)
    }
  }, [id])
  if (failed) return <span className="meta">Photo unavailable</span>
  if (!src) return <span role="img" aria-label={alt} />
  return <img src={src} alt={alt} />
}

export function Modal({
  label,
  head,
  children,
  foot,
  onClose,
}: {
  label: string
  head?: ReactNode
  children: ReactNode
  foot?: ReactNode
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label}>
        <div className="modal-head">
          <div className="top">
            <h2 className="h2">{label}</h2>
            <button className="btn quiet icon" aria-label="Close" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
          {head}
        </div>
        {children}
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>
  )
}

export function Lightbox({ id, onClose }: { id: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Photo, full size" onClick={onClose}>
      <button className="btn quiet icon" aria-label="Close" onClick={onClose}>
        <X size={22} />
      </button>
      <AuthImage id={id} alt="Requester photo, full size" />
    </div>
  )
}

export function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 3500)
    return () => clearTimeout(t)
  }, [message, onDone])
  return (
    <div className="toast" role="status">
      {message}
    </div>
  )
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: string
  error?: string | null
  children: ReactNode
}) {
  return (
    <label className={`tf${error ? ' error' : ''}`}>
      <span className="label">{label}</span>
      {children}
      {(error || hint) && (
        <span className="hint-text" style={error ? { color: 'var(--warn-text)' } : undefined}>
          {error || hint}
        </span>
      )}
    </label>
  )
}

export function CommunityPhoto() {
  return (
    <figure className="auth-photo">
      <img
        src={communityPhoto}
        alt="Volunteers passing sandbags hand to hand to clear them after a flood in St. Clair, Minnesota"
      />
    </figure>
  )
}
