import { FirebaseError } from 'firebase/app'
import type { User } from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore'
import {
  deleteObject,
  ref,
  uploadBytesResumable,
} from 'firebase/storage'
import { db, storage } from './firebase.ts'

export const MAX_SOUND_BYTES = 512 * 1024
export const MAX_SOUND_DURATION_MS = 5000
export const MAX_SOUND_NAME_LENGTH = 60
export const MAX_SOUND_EMOJI_LENGTH = 16
const MAX_PLAYBACK_EVENTS = 100

const allowedAudioTypes = new Set([
  'audio/mpeg',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
])

export type SoundClip = {
  id: string
  createdBy: string
  name: string
  emoji: string
  fileName: string
  bytes: number
  durationMs: number
  createdAt: Timestamp | null
  updatedAt?: Timestamp | null
}

export type SoundPlaybackEvent = {
  id: string
  soundId: string
  createdBy: string
  clientId: string
  createdAt: Timestamp | null
}

export function subscribeToSoundboard(
  onClips: (clips: SoundClip[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const clipsQuery = query(
    collection(db, 'soundboard'),
    orderBy('createdAt', 'asc'),
  )

  return onSnapshot(
    clipsQuery,
    (snapshot) => {
      try {
        onClips(snapshot.docs.map((clip) => parseSoundClip(clip.id, clip.data())))
      } catch (error) {
        onError(asError(error, 'A soundboard clip has an invalid format.'))
      }
    },
    onError,
  )
}

export function subscribeToPlaybackEvents(
  onEvent: (event: SoundPlaybackEvent) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const eventsQuery = query(
    collection(db, 'soundboardPlayback'),
    orderBy('createdAt', 'asc'),
    limitToLast(MAX_PLAYBACK_EVENTS),
  )
  let initialSnapshotReceived = false

  return onSnapshot(
    eventsQuery,
    (snapshot) => {
      if (!initialSnapshotReceived) {
        initialSnapshotReceived = true
        return
      }

      for (const change of snapshot.docChanges()) {
        if (change.type !== 'added') {
          continue
        }

        try {
          onEvent(parsePlaybackEvent(change.doc.id, change.doc.data()))
        } catch (error) {
          onError(asError(error, 'A soundboard playback event is invalid.'))
        }
      }
    },
    onError,
  )
}

export function validateSoundFile(file: File, durationMs: number): void {
  if (!allowedAudioTypes.has(file.type)) {
    throw new Error('Choose an MP3, OGG, WebM, MP4, WAV, or AAC audio file.')
  }
  if (file.size === 0 || file.size > MAX_SOUND_BYTES) {
    throw new Error('Audio clips must be greater than 0 bytes and no larger than 512 KiB.')
  }
  if (
    !Number.isInteger(durationMs)
    || durationMs <= 0
    || durationMs > MAX_SOUND_DURATION_MS
  ) {
    throw new Error('Audio clips must be longer than 0 and no more than 5 seconds.')
  }
}

export async function uploadSoundClip(
  user: User,
  name: string,
  emoji: string,
  file: File,
  durationMs: number,
  onUploadProgress?: (percent: number) => void,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  if (!storage) {
    throw new Error('Firebase Storage is not configured.')
  }

  const normalizedName = name.trim()
  if (!normalizedName || normalizedName.length > MAX_SOUND_NAME_LENGTH) {
    throw new Error(`Choose a name between 1 and ${MAX_SOUND_NAME_LENGTH} characters.`)
  }
  if (emoji.length > MAX_SOUND_EMOJI_LENGTH) {
    throw new Error(`Emoji must be ${MAX_SOUND_EMOJI_LENGTH} characters or fewer.`)
  }
  validateSoundFile(file, durationMs)

  const fileName = createStorageFileName(file.name)
  const storagePath = `soundboard/${user.uid}/${fileName}`

  try {
    await uploadAudio(file, storagePath, onUploadProgress)
  } catch (uploadError) {
    try {
      await removeAudio(storagePath)
    } catch (cleanupError) {
      throw new AggregateError(
        [uploadError, cleanupError],
        'The audio upload failed and its partial file could not be cleaned up.',
      )
    }
    throw uploadError
  }

  const clip = {
    createdBy: user.uid,
    name: normalizedName,
    emoji,
    fileName,
    bytes: file.size,
    durationMs,
    createdAt: serverTimestamp(),
  }

  try {
    await addDoc(collection(db, 'soundboard'), clip)
  } catch (writeError) {
    try {
      await removeAudio(storagePath)
    } catch (cleanupError) {
      throw new AggregateError(
        [writeError, cleanupError],
        'The clip could not be saved and its uploaded audio could not be cleaned up.',
      )
    }
    throw writeError
  }
}

export async function deleteSoundClip(clip: SoundClip): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  if (!storage) {
    throw new Error('Firebase Storage is not configured.')
  }

  await removeAudio(`soundboard/${clip.createdBy}/${clip.fileName}`)
  await deleteDoc(doc(db, 'soundboard', clip.id))
}

export async function editSoundClip(
  clip: SoundClip,
  name: string,
  emoji: string,
  replacement?: { file: File; durationMs: number },
  onUploadProgress?: (percent: number) => void,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  if (!storage) {
    throw new Error('Firebase Storage is not configured.')
  }

  const normalizedName = name.trim()
  if (!normalizedName || normalizedName.length > MAX_SOUND_NAME_LENGTH) {
    throw new Error(`Choose a name between 1 and ${MAX_SOUND_NAME_LENGTH} characters.`)
  }
  if (emoji.length > MAX_SOUND_EMOJI_LENGTH) {
    throw new Error(`Emoji must be ${MAX_SOUND_EMOJI_LENGTH} characters or fewer.`)
  }
  if (replacement) {
    validateSoundFile(replacement.file, replacement.durationMs)
    await uploadAudio(
      replacement.file,
      `soundboard/${clip.createdBy}/${clip.fileName}`,
      onUploadProgress,
    )
  }

  try {
    await updateDoc(doc(db, 'soundboard', clip.id), {
      name: normalizedName,
      emoji,
      bytes: replacement?.file.size ?? clip.bytes,
      durationMs: replacement?.durationMs ?? clip.durationMs,
      updatedAt: serverTimestamp(),
    })
  } catch (writeError) {
    if (replacement) {
      throw new AggregateError(
        [writeError],
        'The audio file was replaced, but the soundboard metadata could not be updated. Retry saving the edit.',
      )
    }
    throw writeError
  }
}

export async function publishSoundPlayback(
  user: User,
  soundId: string,
  clientId: string,
): Promise<string> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const event = await addDoc(collection(db, 'soundboardPlayback'), {
    soundId,
    createdBy: user.uid,
    clientId,
    createdAt: serverTimestamp(),
  })
  return event.id
}

export async function deleteSoundPlaybackEvent(eventId: string): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  await deleteDoc(doc(db, 'soundboardPlayback', eventId))
}

async function uploadAudio(
  file: File,
  path: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const soundStorage = storage
  if (!soundStorage) {
    throw new Error('Firebase Storage is not configured.')
  }

  await new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(ref(soundStorage, path), file, {
      contentType: file.type,
    })

    task.on(
      'state_changed',
      (snapshot) => {
        const percent = Math.round(
          (snapshot.bytesTransferred / snapshot.totalBytes) * 100,
        )
        onProgress?.(percent)
      },
      reject,
      resolve,
    )
  })
}

async function removeAudio(path: string): Promise<void> {
  const soundStorage = storage
  if (!soundStorage) {
    throw new Error('Firebase Storage is not configured.')
  }

  try {
    await deleteObject(ref(soundStorage, path))
  } catch (error) {
    if (error instanceof FirebaseError && error.code === 'storage/object-not-found') {
      return
    }
    throw error
  }
}

function parseSoundClip(id: string, data: Record<string, unknown>): SoundClip {
  if (
    typeof data.createdBy !== 'string'
    || typeof data.name !== 'string'
    || typeof data.emoji !== 'string'
    || typeof data.fileName !== 'string'
    || typeof data.bytes !== 'number'
    || !Number.isInteger(data.bytes)
    || typeof data.durationMs !== 'number'
    || !Number.isInteger(data.durationMs)
    || (data.createdAt !== null && !(data.createdAt instanceof Timestamp))
    || (
      data.updatedAt !== undefined
      && data.updatedAt !== null
      && !(data.updatedAt instanceof Timestamp)
    )
  ) {
    throw new Error(`Soundboard clip ${id} is missing required fields.`)
  }

  return {
    id,
    createdBy: data.createdBy,
    name: data.name,
    emoji: data.emoji,
    fileName: data.fileName,
    bytes: data.bytes,
    durationMs: data.durationMs,
    createdAt: data.createdAt,
    ...(data.updatedAt === null || data.updatedAt instanceof Timestamp
      ? { updatedAt: data.updatedAt }
      : {}),
  }
}

function parsePlaybackEvent(
  id: string,
  data: Record<string, unknown>,
): SoundPlaybackEvent {
  if (
    typeof data.soundId !== 'string'
    || typeof data.createdBy !== 'string'
    || typeof data.clientId !== 'string'
    || (data.createdAt !== null && !(data.createdAt instanceof Timestamp))
  ) {
    throw new Error(`Soundboard playback event ${id} is missing required fields.`)
  }

  return {
    id,
    soundId: data.soundId,
    createdBy: data.createdBy,
    clientId: data.clientId,
    createdAt: data.createdAt,
  }
}

function createStorageFileName(originalName: string): string {
  const prefix = `${Date.now()}-${crypto.randomUUID()}-`
  const safeName = originalName
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120 - prefix.length)

  return `${prefix}${safeName || 'clip'}`
}

function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback)
}
