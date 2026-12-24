import { Camera, Images } from 'lucide-react-native'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { AidRequest } from './api'
import { NEEDS } from './HelpForm'
import { Button, C, ErrorText, F, Sheet, Shield, T } from './ui'

export const STAGES = [
  { id: 'received', label: 'Request received', text: 'A coordinator will look at it soon.' },
  { id: 'assigned', label: 'Team assigned', text: 'A volunteer team has your request.' },
  { id: 'help_on_the_way', label: 'Help on the way', text: 'The team is heading to you.' },
  { id: 'done', label: 'Done', text: 'Your request is closed.' },
]

const SEVERITY_TEXT: Record<number, string> = {
  1: 'Critical, top of the list', 2: 'High priority', 3: 'Moderate priority', 4: 'Lower priority',
}

const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '')

export function Status({ request, waitingPhoto, busy, error, onRetryPhoto, onPhoto, onCancel, onNew }: {
  request: AidRequest; waitingPhoto: boolean; busy: boolean; error: string | null
  onRetryPhoto: () => void; onPhoto: (from: 'camera' | 'library') => void; onCancel: () => void; onNew: () => void
}) {
  const [asking, setAsking] = useState(false)
  const open = !request.is_cancelled && request.stage !== 'done'
  const current = STAGES.findIndex((s) => s.id === request.stage)
  const count = request.photos.length
  return (
    <View style={{ gap: 28 }}>
      {error && <ErrorText>{error}</ErrorText>}
      {waitingPhoto && open && <Button label={busy ? 'Sending photo…' : 'Send the photo again'} disabled={busy} onPress={onRetryPhoto} />}

      {!request.is_cancelled && (request.severity ? (
        <View style={styles.row}>
          <Shield level={request.severity} />
          <T as="strong" style={{ flex: 1 }}>{SEVERITY_TEXT[request.severity]}</T>
        </View>
      ) : open && <T>A coordinator hasn’t rated your request yet. This page updates by itself.</T>)}

      {!request.is_cancelled && (
        <View accessibilityRole="list">
          {STAGES.map((s, i) => (
            <View key={s.id} style={styles.stage} accessible accessibilityLabel={`${s.label}${i < current ? ', done' : i === current ? ', current step' : ''}`}>
              <View style={styles.rail}>
                <View style={[styles.dot, i <= current && styles.dotOn, i === current && styles.dotNow]} />
                {i < STAGES.length - 1 && <View style={[styles.bar, i < current && { backgroundColor: C.blue600 }]} />}
              </View>
              <View style={styles.stageText}>
                <T as="strong" style={[{ fontFamily: F.displayBold, fontSize: 18 }, i > current && { color: C.muted }]}>{s.label}</T>
                {i <= current && <T as="meta">{time(request.stage_timestamps[s.id])}</T>}
              </View>
            </View>
          ))}
        </View>
      )}

      <View style={styles.sent}>
        <T as="heading" accessibilityRole="header">What you sent</T>
        <T as="strong">
          {NEEDS.find((n) => n.id === request.need)?.label ?? request.need}, {request.people_count} {request.people_count === 1 ? 'person' : 'people'}
        </T>
        <T>{[request.address.street, request.address.locality].filter(Boolean).join(', ') || 'Location from your phone'}</T>
        {request.details !== '' && <T>“{request.details}”</T>}
        {count > 0 && <T as="meta">{count} {count === 1 ? 'photo' : 'photos'}</T>}
      </View>

      {open && !waitingPhoto && count < 10 && (
        <View style={{ gap: 12 }}>
          <T as="heading" accessibilityRole="header">{busy ? 'Sending photo…' : 'Send another photo'}</T>
          <View style={styles.pair}>
            <Button tone="secondary" icon={Camera} label="Take a photo" disabled={busy} onPress={() => onPhoto('camera')} style={styles.half} />
            <Button tone="secondary" icon={Images} label="My photos" disabled={busy} onPress={() => onPhoto('library')} style={styles.half} />
          </View>
        </View>
      )}

      <View style={{ gap: 10 }}>
        <Button tone={open ? 'secondary' : 'primary'} label="Ask for help again" onPress={onNew} />
        {open && <Button tone="secondary" label="I don’t need help anymore" onPress={() => setAsking(true)} />}
      </View>

      {asking && (
        <Sheet title="Cancel this request?" onClose={() => setAsking(false)}>
          <T>Volunteers will stop working on it.</T>
          <Button tone="danger" label="Cancel my request" onPress={() => { setAsking(false); onCancel() }} />
          <Button tone="secondary" label="Keep my request" onPress={() => setAsking(false)} />
        </Sheet>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stage: { flexDirection: 'row', gap: 16 },
  rail: { width: 24, alignItems: 'center' },
  dot: { width: 24, height: 24, borderRadius: 12, borderWidth: 2.5, borderColor: C.lineStrong, backgroundColor: C.white },
  dotOn: { backgroundColor: C.blue600, borderColor: C.blue600 },
  dotNow: { borderWidth: 5, borderColor: C.blue100 },
  bar: { flex: 1, width: 3, backgroundColor: C.lineStrong },
  stageText: { flex: 1, paddingBottom: 22 },
  sent: { gap: 6, paddingTop: 22, borderTopWidth: 1, borderTopColor: C.line },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  half: { flexGrow: 1, flexBasis: 150 },
})
