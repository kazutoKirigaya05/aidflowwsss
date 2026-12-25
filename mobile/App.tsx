import { Overpass_700Bold } from '@expo-google-fonts/overpass/700Bold'
import { Overpass_800ExtraBold } from '@expo-google-fonts/overpass/800ExtraBold'
import { PublicSans_400Regular } from '@expo-google-fonts/public-sans/400Regular'
import { PublicSans_600SemiBold } from '@expo-google-fonts/public-sans/600SemiBold'
import { useFonts } from 'expo-font'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import * as api from './src/api'
import type { AidRequest, Draft, Operation } from './src/api'
import { photoFromLastTime, pickPhoto, readyToSend } from './src/device'
import { HelpForm } from './src/HelpForm'
import { STAGES, Status } from './src/Status'
import { C, F, Logo, T } from './src/ui'

SplashScreen.preventAutoHideAsync().catch(() => {})

const REFRESH_MS = 10000

export default function App() {
  const [fontsLoaded, fontError] = useFonts({ Overpass_700Bold, Overpass_800ExtraBold, PublicSans_400Regular, PublicSans_600SemiBold })
  if (!fontsLoaded && !fontError) return null
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <Home />
    </SafeAreaProvider>
  )
}

function Home() {
  const insets = useSafeAreaInsets()
  const scroll = useRef<ScrollViewInstance>(null)
  const [ready, setReady] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [mine, setMine] = useState<AidRequest[]>([])
  const [showing, setShowing] = useState<string>('new')
  const [draft, setDraft] = useState<Draft>(api.EMPTY_DRAFT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  // A photo that didn't go through, and the request it belongs to.
  const [waiting, setWaiting] = useState<{ id: string; uri: string } | null>(null)
  // Set after a send whose reply was lost: the requests known before it.
  const unsure = useRef<string[] | null>(null)

  const refresh = useCallback(async () => {
    try {
      const rows = await api.listRequests()
      setMine(rows)
      setStale(false)
      return rows
    } catch {
      setStale(true)
      return null
    }
  }, [])

  useEffect(() => {
    void (async () => {
      const [rows, saved, late] = await Promise.all([api.savedRequests(), api.loadDraft(), photoFromLastTime()])
      const started = late ? { ...saved, photo: late } : saved
      setMine(rows)
      setDraft(started)
      // Someone halfway through asking comes back to their form.
      if (rows.length && !started.need && !late) setShowing(rows[0].id)
      setReady(true)
      SplashScreen.hideAsync().catch(() => {})
      api.getOperation().then(setOperation).catch(() => {})
      if (rows.length) void refresh()
    })()
  }, [refresh])

  useEffect(() => {
    if (ready) api.saveDraft(draft)
  }, [draft, ready])

  // Only while the app is on screen, to spare the battery and the signal.
  const following = mine.some((r) => !r.is_cancelled && r.stage !== 'done')
  useEffect(() => {
    if (!following) return
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh()
    }, REFRESH_MS)
    const back = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh()
    })
    return () => {
      clearInterval(timer)
      back.remove()
    }
  }, [following, refresh])

  const show = (id: string) => {
    setError(null)
    setShowing(id)
    scroll.current?.scrollTo({ y: 0, animated: false })
  }

  const uploadPhoto = async (id: string, uri: string) => {
    try {
      await api.sendPhoto(id, await readyToSend(uri))
      setWaiting(null)
      setError(null)
    } catch (e) {
      setWaiting({ id, uri })
      setError(`Your request was sent, but the photo wasn’t. ${(e as Error).message}`)
    }
    await refresh()
  }

  const send = async () => {
    if (!draft.need) return setError('Choose what kind of help you need.')
    if (!draft.at && !draft.street.trim() && !draft.town.trim()) return setError('Tell us where you are so volunteers can find you.')
    const complete = { ...draft, people: Math.max(1, draft.people) }
    setBusy(true)
    setError(null)
    try {
      let sent: AidRequest | undefined
      if (unsure.current) sent = api.alreadySent(await api.listRequests(), unsure.current, complete)
      if (!sent) {
        const known = unsure.current ?? mine.map((r) => r.id)
        try {
          sent = await api.createRequest(complete)
        } catch (e) {
          if (e instanceof api.Offline) unsure.current = known
          throw e
        }
      }
      const created = sent
      unsure.current = null
      setMine((rows) => [created, ...rows.filter((r) => r.id !== created.id)])
      // The next request is likely from the same person in the same place.
      setDraft({ ...api.EMPTY_DRAFT, street: complete.street, town: complete.town, at: complete.at, phone: complete.phone })
      show(created.id)
      if (complete.photo) await uploadPhoto(created.id, complete.photo)
      else void refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const addPhoto = async (id: string, uri?: string, from: 'camera' | 'library' = 'library') => {
    setError(null)
    try {
      const chosen = uri ?? (await pickPhoto(from))
      if (!chosen) return
      setBusy(true)
      await uploadPhoto(id, chosen)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (id: string) => {
    setError(null)
    try {
      const gone = await api.cancelRequest(id)
      setMine((rows) => rows.map((r) => (r.id === id ? gone : r)))
      scroll.current?.scrollTo({ y: 0, animated: true })
    } catch (e) {
      setError((e as Error).message)
      scroll.current?.scrollTo({ y: 0, animated: true })
    }
  }

  if (!ready) return null
  const current = mine.find((r) => r.id === showing)

  return (
    // The clock and the phone's own buttons stay on plain white, not on top of the form.
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, backgroundColor: C.white, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}
    >
      <ScrollView
        ref={scroll} keyboardShouldPersistTaps="handled" style={{ marginBottom: insets.bottom }}
        contentContainerStyle={{ paddingTop: 10, paddingBottom: 32 }}
      >
        <View style={styles.page}>
          <Sign request={current} operation={operation} />
          <View style={styles.main}>
            {current && stale && <T as="meta" accessibilityLiveRegion="polite">No connection. This is the last update we got.</T>}
            {current && mine.length > 1 && (
              <View style={styles.chips}>
                {mine.map((r) => (
                  <Pressable key={r.id} accessibilityRole="button" accessibilityState={{ selected: r.id === showing }} onPress={() => show(r.id)}
                    style={[styles.chip, r.id === showing && { backgroundColor: C.blue700, borderColor: C.blue700 }]}>
                    <Text style={[styles.chipText, r.id === showing && { color: C.white }]}>{r.reference}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {current ? (
              <Status
                key={current.id} request={current} busy={busy} error={error} waitingPhoto={waiting?.id === current.id}
                onRetryPhoto={() => void addPhoto(current.id, waiting?.uri)} onPhoto={(from) => void addPhoto(current.id, undefined, from)}
                onCancel={() => void cancel(current.id)} onNew={() => show('new')}
              />
            ) : (
              <HelpForm draft={draft} change={(update) => { setError(null); setDraft(update) }} busy={busy} error={error} onSend={() => void send()}
                onBack={mine.length ? () => show(mine[0].id) : undefined} />
            )}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

// Says where things stand: what this screen is for, or what is happening with
// the request that was sent.
function Sign({ request, operation }: { request?: AidRequest; operation: Operation | null }) {
  const stage = STAGES.find((s) => s.id === request?.stage)
  const near = request && ['assigned', 'help_on_the_way'].includes(request.stage) ? request.team_distance_miles : null
  const title = !request ? 'Get help' : request.is_cancelled ? 'Request cancelled' : (stage?.label ?? 'Request received')
  const line = !request ? 'Tell volunteers what you need and where you are.'
    : request.is_cancelled ? 'Nobody is working on it.'
    : `${stage?.text ?? ''}${near != null ? ` They are about ${near.toFixed(1)} miles away.` : ''}`
  return (
    <View style={styles.sign}>
      <Logo />
      <View style={{ gap: 8 }} accessibilityLiveRegion="polite">
        <T as="sign" accessibilityRole="header">{title}</T>
        <T as="signBody">{line}</T>
        {request?.reference && <T as="signBody">Your request number is <Text style={{ fontFamily: F.strong, color: C.white }}>{request.reference}</Text>.</T>}
      </View>
      {operation && <T as="signBody" style={{ fontSize: 15, lineHeight: 21 }}><Text style={{ fontFamily: F.strong, color: C.white }}>{operation.name}</Text>{'\n'}{operation.area}</T>}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  sign: { marginHorizontal: 10, padding: 22, gap: 24, borderRadius: 18, backgroundColor: C.blue700 },
  main: { paddingHorizontal: 18, paddingTop: 26, gap: 24 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 15, borderWidth: 1.5, borderColor: C.lineStrong, borderRadius: 6 },
  chipText: { fontFamily: F.strong, fontSize: 15, color: C.ink },
})
