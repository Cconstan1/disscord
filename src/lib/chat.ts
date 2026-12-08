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
  type Unsubscribe,
} from 'firebase/firestore'
import {
  deleteObject,
  ref,
  uploadBytesResumable,
} from 'firebase/storage'
import { db, storage } from './firebase.ts'

export const MAX_CHAT_MESSAGES = 100
export const MAX_CHAT_TEXT_LENGTH = 4000
export const MAX_CHAT_IMAGE_BYTES = 2 * 1024 * 1024

const allowedImageTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

export type ChatMessage = {
  id: string
  authorUid: string
  authorName: string
  text: string
  createdAt: Timestamp | null
  attachmentPath?: string
  attachmentBytes?: number
}

export function subscribeToChatMessages(
  onMessages: (messages: ChatMessage[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const recentMessages = query(
    collection(db, 'messages'),
    orderBy('createdAt', 'asc'),
    limitToLast(MAX_CHAT_MESSAGES),
  )

  return onSnapshot(
    recentMessages,
    (snapshot) => {
      try {
        onMessages(snapshot.docs.map((message) => parseChatMessage(message.id, message.data())))
      } catch (error) {
        onError(asError(error, 'A chat message has an invalid format.'))
      }
    },
    onError,
  )
}

export function validateChatImage(file: File): void {
  if (!allowedImageTypes.has(file.type)) {
    throw new Error('Choose a JPEG, PNG, WebP, or GIF image.')
  }

  if (file.size === 0 || file.size > MAX_CHAT_IMAGE_BYTES) {
    throw new Error('Images must be greater than 0 bytes and no larger than 2 MiB.')
  }
}

export async function sendChatMessage(
  user: User,
  text: string,
  image?: File,
  onUploadProgress?: (percent: number) => void,
  preferredDisplayName?: string,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  if (!storage) {
    throw new Error('Firebase Storage is not configured.')
  }
  if (text.length > MAX_CHAT_TEXT_LENGTH) {
    throw new Error(`Messages must be ${MAX_CHAT_TEXT_LENGTH} characters or fewer.`)
  }
  if (!text.trim() && !image) {
    throw new Error('Write a message or attach an image before sending.')
  }
  if (image) {
    validateChatImage(image)
  }

  const authorName = (
    preferredDisplayName || user.displayName || user.email || 'Member'
  ).slice(0, 80)
  const attachmentPath = image
    ? `chat/${user.uid}/${Date.now()}-${crypto.randomUUID()}-${sanitizeFileName(image.name)}`
    : undefined

  if (image && attachmentPath) {
    try {
      await uploadChatImage(image, attachmentPath, onUploadProgress)
    } catch (uploadError) {
      try {
        await removeChatImage(attachmentPath)
      } catch (cleanupError) {
        throw new AggregateError(
          [uploadError, cleanupError],
          'The image upload failed and its partial file could not be cleaned up.',
        )
      }
      throw uploadError
    }
  }

  const message = {
    authorUid: user.uid,
    authorName,
    text,
    createdAt: serverTimestamp(),
    ...(image && attachmentPath
      ? { attachmentPath, attachmentBytes: image.size }
      : {}),
  }

  try {
    await addDoc(collection(db, 'messages'), message)
  } catch (writeError) {
    if (attachmentPath) {
      try {
        await removeChatImage(attachmentPath)
      } catch (cleanupError) {
        throw new AggregateError(
          [writeError, cleanupError],
          'The message could not be saved and its uploaded image could not be cleaned up.',
        )
      }
    }
    throw writeError
  }
}

export async function deleteChatMessage(
  user: User,
  message: ChatMessage,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }
  if (message.authorUid !== user.uid) {
    throw new Error('You can only delete your own messages.')
  }

  if (message.attachmentPath) {
    if (!storage) {
      throw new Error('Firebase Storage is not configured.')
    }
    await removeChatImage(message.attachmentPath)
  }

  await deleteDoc(doc(db, 'messages', message.id))
}

async function uploadChatImage(
  file: File,
  path: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const chatStorage = storage
  if (!chatStorage) {
    throw new Error('Firebase Storage is not configured.')
  }

  await new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(ref(chatStorage, path), file, {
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

async function removeChatImage(path: string): Promise<void> {
  const chatStorage = storage
  if (!chatStorage) {
    throw new Error('Firebase Storage is not configured.')
  }

  try {
    await deleteObject(ref(chatStorage, path))
  } catch (error) {
    if (error instanceof FirebaseError && error.code === 'storage/object-not-found') {
      return
    }
    throw error
  }
}

function parseChatMessage(
  id: string,
  data: Record<string, unknown>,
): ChatMessage {
  if (
    typeof data.authorUid !== 'string'
    || typeof data.authorName !== 'string'
    || typeof data.text !== 'string'
  ) {
    throw new Error(`Chat message ${id} is missing required text or author fields.`)
  }
  if (data.createdAt !== null && !(data.createdAt instanceof Timestamp)) {
    throw new Error(`Chat message ${id} has an invalid timestamp.`)
  }
  if (data.attachmentPath !== undefined && typeof data.attachmentPath !== 'string') {
    throw new Error(`Chat message ${id} has an invalid attachment path.`)
  }
  if (
    data.attachmentBytes !== undefined
    && (typeof data.attachmentBytes !== 'number' || !Number.isInteger(data.attachmentBytes))
  ) {
    throw new Error(`Chat message ${id} has an invalid attachment size.`)
  }

  return {
    id,
    authorUid: data.authorUid,
    authorName: data.authorName,
    text: data.text,
    createdAt: data.createdAt,
    ...(typeof data.attachmentPath === 'string'
      ? { attachmentPath: data.attachmentPath }
      : {}),
    ...(typeof data.attachmentBytes === 'number'
      ? { attachmentBytes: data.attachmentBytes }
      : {}),
  }
}

function sanitizeFileName(fileName: string): string {
  const sanitized = fileName
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)

  return sanitized || 'image'
}

function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback)
}
