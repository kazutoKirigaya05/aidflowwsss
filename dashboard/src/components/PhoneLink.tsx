import { useEffect, useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { api } from '../api'
import { Modal } from './ui'

function Qr({ text }: { text: string }) {
  const { n, d } = useMemo(() => {
    const code = qrcode(0, 'M')
    code.addData(text)
    code.make()
    const n = code.getModuleCount()
    let d = ''
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`
    return { n: n + 8, d }
  }, [text])
  return (
    <svg viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={`QR code for ${text}`}>
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#00264f" />
    </svg>
  )
}

export function PhoneLink({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api.phoneLink().then((r) => (r.url ? setUrl(r.url) : setError("This computer isn't on a network. Connect it to Wi-Fi, then open this again."))).catch((e: Error) => setError(e.message))
  }, [])
  return (
    <Modal label="Open on a phone" onClose={onClose}>
      <div className="modal-body">
        {error && <p className="error-text">{error}</p>}
        {!url && !error && <p className="meta">Finding this computer’s address…</p>}
        {url && (
          <>
            <p style={{ margin: 0, color: 'var(--text-ink)' }}>
              Put the phone on the same Wi-Fi as this computer, then scan a code with its camera.
            </p>
            <div className="qr">
              <figure>
                <Qr text={`${url}/get-help`} />
                <figcaption>Ask for help<code>{url}/get-help</code></figcaption>
              </figure>
              <figure>
                <Qr text={url} />
                <figcaption>Coordinator dashboard<code>{url}</code></figcaption>
              </figure>
            </div>
            <p className="meta" style={{ margin: 0 }}>
              Not loading? Allow Python in this computer’s firewall. School and public Wi-Fi often stop devices from reaching each other; a phone hotspot works.
            </p>
          </>
        )}
      </div>
    </Modal>
  )
}
