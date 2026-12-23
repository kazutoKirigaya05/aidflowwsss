import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, type ShelterInput } from '../api'
import { CommunityPhoto, Logo } from '../components/ui'

const OFFERS = ['Overnight beds', 'Meals', 'Wheelchair accessible', 'Pets allowed', 'Medical staff on site']

export function RegisterShelter() {
  const [form, setForm] = useState<ShelterInput>({
    name: '', county: '', address: '', town: '', beds: 0, open_from: null, offers: [],
    contact_name: '', contact_phone: '', contact_email: '',
  })
  const [openFrom, setOpenFrom] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const set = <K extends keyof ShelterInput>(k: K, v: ShelterInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  useEffect(() => {
    document.title = 'Register a shelter - AidFlow'
    api
      .setupState()
      .then((s) => {
        const area = s.event?.area
        if (area) setForm((f) => (f.county ? f : { ...f, county: area }))
      })
      .catch(() => {})
  }, [])

  const toggle = (o: string) =>
    set('offers', form.offers.includes(o) ? form.offers.filter((x) => x !== o) : [...form.offers, o])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const s = await api.registerShelter({ ...form, open_from: openFrom ? new Date(openFrom).toISOString() : null })
      setDone(s.name)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth wide">
      <div className="scene">
        <CommunityPhoto />
        <div className="sign">
          <p className="line">Open your doors</p>
          <p>Churches, schools and community centers can offer beds, meals and space.</p>
        </div>
      </div>
      <div className="light">
        {done ? (
          <div className="done">
            <Logo markSize={36} />
            <h1 className="h1">Thank you</h1>
            <p style={{ margin: 0, color: 'var(--text-ink)' }}>
              We have {done}. A coordinator will call the contact number to confirm before sending anyone.
            </p>
            <Link className="text-link" to="/">Back to sign in</Link>
          </div>
        ) : (
          <form onSubmit={submit}>
            <Logo markSize={36} />
            <h1 className="h1">Register a volunteer shelter</h1>
            <div className="grid2">
              <label className="sq span">
                <span>Shelter name</span>
                <input value={form.name} onChange={(e) => set('name', e.target.value)} required />
              </label>
              <label className="sq">
                <span>County</span>
                <input value={form.county} onChange={(e) => set('county', e.target.value)} />
              </label>
              <label className="sq">
                <span>Address</span>
                <input value={form.address} onChange={(e) => set('address', e.target.value)} autoComplete="street-address" required />
              </label>
              <label className="sq">
                <span>Town</span>
                <input value={form.town} onChange={(e) => set('town', e.target.value)} required />
              </label>
              <label className="sq">
                <span>Beds available</span>
                <input type="number" min={0} inputMode="numeric" value={form.beds || ''}
                  onChange={(e) => set('beds', Math.max(0, Number(e.target.value) || 0))} required />
              </label>
              <label className="sq">
                <span>Open from</span>
                <input type="datetime-local" value={openFrom} onChange={(e) => setOpenFrom(e.target.value)} />
              </label>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="q">What you can offer</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {OFFERS.map((o) => (
                  <button key={o} type="button" className="offer" aria-pressed={form.offers.includes(o)} onClick={() => toggle(o)}>
                    {o}
                  </button>
                ))}
              </div>
            </div>

            <h2 className="h3">Who should we call?</h2>
            <div className="grid2">
              <label className="sq">
                <span>Contact name</span>
                <input value={form.contact_name} onChange={(e) => set('contact_name', e.target.value)} autoComplete="name" required />
              </label>
              <label className="sq">
                <span>Phone</span>
                <input type="tel" value={form.contact_phone} onChange={(e) => set('contact_phone', e.target.value)} autoComplete="tel" required />
              </label>
              <label className="sq span">
                <span>Email</span>
                <input type="email" value={form.contact_email} onChange={(e) => set('contact_email', e.target.value)} autoComplete="email" />
              </label>
            </div>

            {error && <p className="error-text" role="alert">{error}</p>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginTop: 4 }}>
              <button className="btn" type="submit" disabled={busy}>
                {busy ? 'Sending…' : 'Register shelter'}
              </button>
              <Link className="text-link" to="/">Back to sign in</Link>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
