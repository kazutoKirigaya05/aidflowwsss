// The same look as the website: white pages with one blue road sign on top.
import type { LucideIcon } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, Text, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native'
import Svg, { Path, Text as SvgText } from 'react-native-svg'

export const C = {
  blue700: '#00458c', blue600: '#0b57b7', blue100: '#dbe8f8', ground: '#eef1f4', line: '#d9dfe6', lineStrong: '#aebaca',
  ink: '#0b1b33', body: '#35445b', muted: '#56657c', red: '#c81e1e', white: '#fff', signText: '#e2eefb', disabledText: '#56657c', disabled: '#e3e8ef',
}
const SEVERITY: Record<number, string> = { 1: '#c81e1e', 2: '#f07810', 3: '#fbd22b', 4: '#3f9d4b' }

export const F = { display: 'Overpass_800ExtraBold', displayBold: 'Overpass_700Bold', body: 'PublicSans_400Regular', strong: 'PublicSans_600SemiBold' }

const text = StyleSheet.create({
  sign: { fontFamily: F.display, fontSize: 36, lineHeight: 40, letterSpacing: -0.7, color: C.white },
  signBody: { fontFamily: F.body, fontSize: 17, lineHeight: 25, color: C.signText },
  heading: { fontFamily: F.displayBold, fontSize: 21, lineHeight: 27, color: C.ink },
  body: { fontFamily: F.body, fontSize: 16, lineHeight: 24, color: C.body },
  strong: { fontFamily: F.strong, fontSize: 16, lineHeight: 24, color: C.ink },
  meta: { fontFamily: F.body, fontSize: 14, lineHeight: 20, color: C.muted },
  error: { fontFamily: F.strong, fontSize: 16, lineHeight: 23, color: C.red },
})

export function T({ as = 'body', style, ...rest }: TextProps & { as?: keyof typeof text }) {
  return <Text style={[text[as], style]} {...rest} />
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <T as="error" accessibilityRole="alert" accessibilityLiveRegion="assertive">{children}</T>
}

type Tone = 'primary' | 'secondary' | 'danger'

export function Button({ label, onPress, icon: Icon, tone = 'primary', disabled = false, big = false, style, accessibilityLabel }: {
  label: string; onPress: () => void; icon?: LucideIcon; tone?: Tone; disabled?: boolean; big?: boolean; style?: StyleProp<ViewStyle>; accessibilityLabel?: string
}) {
  const color = disabled ? C.disabledText : tone === 'secondary' ? C.blue700 : C.white
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [
        styles.button, big && styles.big,
        { backgroundColor: disabled ? C.disabled : tone === 'secondary' ? C.white : tone === 'danger' ? C.red : C.blue600 },
        tone === 'secondary' && !disabled && styles.outline, pressed && styles.pressed, style,
      ]}
    >
      {Icon && <Icon size={20} color={color} />}
      {label !== '' && <Text style={[styles.buttonText, big && { fontSize: 18, lineHeight: 24 }, { color }]}>{label}</Text>}
    </Pressable>
  )
}

export function Logo() {
  return (
    <View style={styles.logo} accessible accessibilityLabel="AidFlow">
      <Svg width={30} height={28} viewBox="0 0 1766 1648">
        <Path d="M410 1512 L882 133 L1355 1512" fill="none" stroke="#F3F1EE" strokeWidth={216} strokeLinecap="round" strokeLinejoin="round" />
        <Path
          d="M165 958 C330 1052 470 1060 610 1030 C720 1005 800 960 880 910 C1010 830 1130 760 1290 756 C1400 752 1500 790 1600 835"
          fill="none" stroke="#DE7248" strokeWidth={226} strokeLinecap="round"
        />
      </Svg>
      <Text style={styles.word}>AidFlow</Text>
    </View>
  )
}

export function Shield({ level }: { level: number }) {
  return (
    <Svg width={44} height={44} viewBox="0 0 40 40">
      <Path d="M20 3.5 36.5 15.6 30.3 35.5H9.7L3.5 15.6Z" fill={SEVERITY[level]} stroke={SEVERITY[level]} strokeWidth={4} strokeLinejoin="round" />
      <SvgText x={20} y={26} textAnchor="middle" fontFamily={F.display} fontSize={15} fill={level === 1 ? C.white : C.ink}>{`S${level}`}</SvgText>
    </Svg>
  )
}

export function Sheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.scrim}>
        <View style={styles.sheet} accessibilityViewIsModal>
          <T as="heading" accessibilityRole="header">{title}</T>
          {children}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  button: { minHeight: 50, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  big: { minHeight: 58 },
  outline: { borderWidth: 1.5, borderColor: C.lineStrong },
  pressed: { opacity: 0.75 },
  buttonText: { fontFamily: F.strong, fontSize: 16, lineHeight: 22, flexShrink: 1, textAlign: 'center' },
  logo: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  word: { fontFamily: F.displayBold, fontSize: 21, lineHeight: 28, color: C.white },
  scrim: { flex: 1, backgroundColor: 'rgba(0,24,52,.55)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  sheet: { width: '100%', maxWidth: 420, backgroundColor: C.white, borderRadius: 14, padding: 22, gap: 14 },
})
