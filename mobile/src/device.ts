// The camera, photo library and GPS.
import { File } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import * as Location from 'expo-location'
import { Platform } from 'react-native'
import type { Draft } from './api'

/** Null when the person backs out. Throws, in plain words, when it can't open. */
export async function pickPhoto(from: 'camera' | 'library'): Promise<string | null> {
  if (from === 'camera') {
    const { granted } = await ImagePicker.requestCameraPermissionsAsync()
    if (!granted) throw new Error("AidFlow isn't allowed to use the camera. Choose a photo instead, or allow it in your phone's settings.")
  }
  const open = from === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync
  try {
    const result = await open({ mediaTypes: ['images'], quality: 0.8, exif: false })
    return result.canceled ? null : result.assets[0].uri
  } catch {
    throw new Error(from === 'camera' ? "The camera didn't open. Choose a photo instead." : "Your photos didn't open. Try again.")
  }
}

/** Android can close the app while the camera is open. The photo is then
 *  handed over the next time the app starts. */
export async function photoFromLastTime(): Promise<string | null> {
  if (Platform.OS !== 'android') return null
  try {
    const result = await ImagePicker.getPendingResultAsync()
    return result && 'assets' in result && result.assets?.length ? result.assets[0].uri : null
  } catch {
    return null
  }
}

/** A JPEG of at most 2048 px: quick on a weak signal, under the server's
 *  upload limit, and without the location hidden in the original file. */
export async function readyToSend(uri: string): Promise<Blob> {
  const original = await ImageManipulator.manipulate(uri).renderAsync()
  let image = original
  if (Math.max(original.width, original.height) > 2048) {
    const size = original.width >= original.height ? { width: 2048 } : { height: 2048 }
    image = await ImageManipulator.manipulate(original).resize(size).renderAsync()
  }
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 })
  if (Platform.OS === 'web') return (await fetch(saved.uri)).blob()
  return new File(saved.uri)
}

const PATIENCE = 20000

export async function findMe(): Promise<NonNullable<Draft['at']>> {
  const { granted } = await Location.requestForegroundPermissionsAsync()
  if (!granted) throw new Error("AidFlow isn't allowed to see your location. Type your address below instead.")
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const { coords } = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error('slow')), PATIENCE)
      }),
    ])
    return { latitude: coords.latitude, longitude: coords.longitude }
  } catch {
    // Indoors, GPS can take minutes. Where the phone was just now will do.
    const last = await Location.getLastKnownPositionAsync({ maxAge: 10 * 60 * 1000, requiredAccuracy: 500 }).catch(() => null)
    if (last) return { latitude: last.coords.latitude, longitude: last.coords.longitude }
    throw new Error("Couldn't get your location. Check that location is turned on, or type your address below.")
  } finally {
    clearTimeout(timer)
  }
}

/** The street and town at a spot, when the phone can tell. */
export async function addressAt(at: NonNullable<Draft['at']>): Promise<{ street: string; town: string } | null> {
  if (Platform.OS === 'web') return null
  try {
    const [place] = await Location.reverseGeocodeAsync(at)
    if (!place) return null
    return {
      street: [place.streetNumber, place.street].filter(Boolean).join(' '),
      town: [place.city ?? place.subregion, place.region].filter(Boolean).join(', '),
    }
  } catch {
    return null
  }
}
