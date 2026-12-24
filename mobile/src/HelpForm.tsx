import { Camera, CircleHelp, HeartPulse, House, Images, LocateFixed, Minus, Phone, Plus, TreeDeciduous, Utensils, Waves } from 'lucide-react-native'
import { useState, type ReactNode } from 'react'
import { Image, Linking, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native'
import type { Draft } from './api'
import { addressAt, findMe, pickPhoto } from './device'
import { Button, C, ErrorText, F, T } from './ui'

export const NEEDS = [
  { id: 'water_rescue', label: 'Water rescue', icon: Waves },
  { id: 'medical', label: 'Medical help', icon: HeartPulse },
  { id: 'shelter', label: 'A place to stay', icon: House },
  { id: 'food_and_water', label: 'Food and water', icon: Utensils },
  { id: 'debris', label: 'Debris cleanup', icon: TreeDeciduous },
  { id: 'other', label: 'Something else', icon: CircleHelp },
]

function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 12 }}>
      <T as="heading" accessibilityRole="header">{title}</T>
      {children}
    </View>
  )
}

function Field({ label, hideLabel, style, ...rest }: TextInputProps & { label: string; hideLabel?: boolean }) {
  const [focused, setFocused] = useState(false)
  return (
    <View style={{ gap: 6 }}>
      {!hideLabel && <T as="strong">{label}</T>}
      <TextInput
        accessibilityLabel={label} placeholderTextColor="#6e7c92" style={[styles.input, focused && styles.focused, style]}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} {...rest}
      />
    </View>
  )
}

export function HelpForm({ draft, change, busy, error, onSend, onBack }: {
  draft: Draft; change: (update: (d: Draft) => Draft) => void; busy: boolean; error: string | null; onSend: () => void; onBack?: () => void
}) {
  const [locating, setLocating] = useState(false)
  const [placeError, setPlaceError] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const set = (fields: Partial<Draft>) => change((d) => ({ ...d, ...fields }))

  const locate = async () => {
    setLocating(true)
    setPlaceError(null)
    try {
      const at = await findMe()
      set({ at })
      const place = await addressAt(at)
      // Never replaces what the person typed.
      if (place) change((d) => (d.street || d.town ? d : { ...d, street: place.street, town: place.town }))
    } catch (e) {
      setPlaceError((e as Error).message)
    } finally {
      setLocating(false)
    }
  }

  const photo = async (from: 'camera' | 'library') => {
    setPhotoError(null)
    try {
      const uri = await pickPhoto(from)
      if (uri) set({ photo: uri })
    } catch (e) {
      setPhotoError((e as Error).message)
    }
  }

  const call911 = () => Linking.openURL('tel:911').catch(() => setPlaceError("This device can't make calls. Call 911 from a phone."))

  return (
    <View style={{ gap: 32 }}>
      <Button big tone="danger" icon={Phone} label="In danger right now? Call 911" onPress={call911} />

      <Question title="What do you need?">
        <View style={styles.needs} accessibilityRole="radiogroup">
          {NEEDS.map(({ id, label, icon: Icon }) => {
            const on = draft.need === id
            return (
              <Pressable
                key={id} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => set({ need: id })}
                style={({ pressed }) => [styles.need, on && { backgroundColor: C.blue700 }, pressed && { opacity: 0.8 }]}
              >
                <View style={[styles.plaque, on && { backgroundColor: C.white }]}>
                  <Icon size={28} color={on ? C.blue700 : C.white} />
                </View>
                <Text style={[styles.needText, on && { color: C.white }]}>{label}</Text>
              </Pressable>
            )
          })}
        </View>
      </Question>

      <Question title="How many people need help?">
        <View style={styles.stepper}>
          <Button tone="secondary" label="" icon={Minus} disabled={draft.people <= 1} onPress={() => change((d) => ({ ...d, people: Math.max(1, d.people - 1) }))} style={styles.step} accessibilityLabel="One fewer" />
          <TextInput
            accessibilityLabel="People" keyboardType="number-pad" maxLength={3} selectTextOnFocus style={[styles.input, styles.count]}
            value={draft.people ? String(draft.people) : ''}
            onChangeText={(v) => set({ people: Math.min(500, Number(v.replace(/\D/g, '')) || 0) })}
            onBlur={() => change((d) => ({ ...d, people: Math.max(1, d.people) }))}
          />
          <Button tone="secondary" label="" icon={Plus} disabled={draft.people >= 500} onPress={() => change((d) => ({ ...d, people: Math.min(500, d.people + 1) }))} style={styles.step} accessibilityLabel="One more" />
        </View>
      </Question>

      <Question title="Where are you?">
        <Button tone="secondary" icon={LocateFixed} label={locating ? 'Finding you…' : draft.at ? 'Update my location' : 'Use my current location'} disabled={locating} onPress={() => void locate()} />
        {placeError && <ErrorText>{placeError}</ErrorText>}
        {draft.at && !locating && (
          <View style={styles.found} accessibilityLiveRegion="polite">
            <T as="strong" style={{ flex: 1 }}>Your location will be sent with your request.</T>
            <Pressable accessibilityRole="button" onPress={() => set({ at: null })} hitSlop={12}><Text style={styles.link}>Remove</Text></Pressable>
          </View>
        )}
        <Field label="Street address" value={draft.street} onChangeText={(street) => set({ street })} autoComplete="street-address" textContentType="fullStreetAddress" maxLength={300} />
        <Field label="Town" value={draft.town} onChangeText={(town) => set({ town })} textContentType="addressCity" maxLength={300} />
      </Question>

      <Question title="What’s happening?">
        <Field
          label="What’s happening?" hideLabel multiline maxLength={4000} value={draft.details} onChangeText={(details) => set({ details })}
          placeholder="Water is rising, someone is hurt, we have kids or older people with us" style={styles.area} textAlignVertical="top"
        />
      </Question>

      <Question title="Add a photo if it’s safe">
        {draft.photo ? (
          <>
            <Image source={{ uri: draft.photo }} style={styles.photo} accessibilityLabel="The photo you chose" />
            <Button tone="secondary" label="Remove photo" onPress={() => set({ photo: null })} />
          </>
        ) : (
          <View style={styles.pair}>
            <Button tone="secondary" icon={Camera} label="Take a photo" onPress={() => void photo('camera')} style={styles.half} />
            <Button tone="secondary" icon={Images} label="My photos" onPress={() => void photo('library')} style={styles.half} />
          </View>
        )}
        {photoError && <ErrorText>{photoError}</ErrorText>}
      </Question>

      <Question title="Phone number">
        <Field label="Phone number" hideLabel value={draft.phone} onChangeText={(phone) => set({ phone })} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" maxLength={32} />
        <T as="meta">So the team can call you.</T>
      </Question>

      <View style={{ gap: 14 }}>
        {error && <ErrorText>{error}</ErrorText>}
        <Button big label={busy ? 'Sending…' : 'Send request'} disabled={busy} onPress={onSend} />
        {onBack && <Button tone="secondary" label="Back to my request" onPress={onBack} />}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  needs: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  need: { flexGrow: 1, flexBasis: 150, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 76, padding: 8, borderRadius: 12, backgroundColor: C.ground },
  plaque: { width: 56, height: 56, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: C.blue700 },
  needText: { flex: 1, fontFamily: F.displayBold, fontSize: 17, lineHeight: 21, color: C.ink },
  stepper: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  step: { width: 58, paddingHorizontal: 0, gap: 0 },
  input: { minHeight: 50, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1.5, borderColor: C.lineStrong, borderRadius: 6, backgroundColor: C.white, fontFamily: F.body, fontSize: 17, color: C.ink },
  focused: { borderColor: C.blue600 },
  count: { width: 84, textAlign: 'center', fontFamily: F.strong, fontSize: 20 },
  area: { minHeight: 120 },
  found: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 8, backgroundColor: C.blue100 },
  link: { fontFamily: F.strong, fontSize: 16, color: C.blue600 },
  photo: { width: '100%', height: 240, borderRadius: 10, backgroundColor: C.ground },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  half: { flexGrow: 1, flexBasis: 150 },
})
