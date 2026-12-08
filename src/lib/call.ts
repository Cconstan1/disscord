import type { User } from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore'
import { db } from './firebase.ts'

const CALL_ROOM_ID = 'philosophy-night'
const participantCollection = () =>
  collection(db!, 'calls', CALL_ROOM_ID, 'participants')
const signalCollection = () =>
  collection(db!, 'calls', CALL_ROOM_ID, 'signals')

export type CallParticipant = {
  uid: string
  sessionId: string
  displayName: string
  cameraOn: boolean
  screenSharing: boolean
  lastSeenAt: number
}

export type CallSignal =
  | {
      id: string
      fromUid: string
      toUid: string
      fromSessionId: string
      toSessionId: string
      kind: 'description'
      payload: {
        type: 'offer' | 'answer'
        sdp: string
      }
    }
  | {
      id: string
      fromUid: string
      toUid: string
      fromSessionId: string
      toSessionId: string
      kind: 'candidate'
      payload: {
        candidate: string
        sdpMid: string | null
        sdpMLineIndex: number | null
      }
    }
  | {
      id: string
      fromUid: string
      toUid: string
      fromSessionId: string
      toSessionId: string
      kind: 'renegotiate'
      payload: Record<string, never>
    }

export function subscribeToCallParticipants(
  onParticipants: (participants: CallParticipant[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  return onSnapshot(
    participantCollection(),
    (snapshot) => {
      try {
        onParticipants(
          snapshot.docs.map((participant) =>
            parseParticipant(
              participant.id,
              participant.data({ serverTimestamps: 'estimate' }),
            ),
          ),
        )
      } catch (error) {
        onError(asError(error, 'A call participant has invalid data.'))
      }
    },
    onError,
  )
}

export function subscribeToCallSignals(
  uid: string,
  onSignal: (signal: CallSignal) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  return onSnapshot(
    query(signalCollection(), where('toUid', '==', uid)),
    (snapshot) => {
      for (const change of snapshot.docChanges()) {
        if (change.type !== 'added') {
          continue
        }

        try {
          onSignal(parseSignal(change.doc.id, change.doc.data()))
        } catch (error) {
          onError(asError(error, 'A call signaling message has invalid data.'))
        }
      }
    },
    onError,
  )
}

export async function getCallParticipant(uid: string): Promise<CallParticipant | null> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const participant = await getDoc(
    doc(db, 'calls', CALL_ROOM_ID, 'participants', uid),
  )
  return participant.exists()
    ? parseParticipant(
      participant.id,
      participant.data({ serverTimestamps: 'estimate' }),
    )
    : null
}

export async function publishCallParticipant(
  user: User,
  sessionId: string,
  displayName: string,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  await setDoc(doc(db, 'calls', CALL_ROOM_ID, 'participants', user.uid), {
    uid: user.uid,
    sessionId,
    displayName: displayName.slice(0, 80),
    cameraOn: false,
    screenSharing: false,
    joinedAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
  })
}

export async function updateCallParticipant(
  uid: string,
  sessionId: string,
  fields: Partial<Pick<CallParticipant, 'cameraOn' | 'screenSharing' | 'displayName'>>,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const participantRef = doc(db, 'calls', CALL_ROOM_ID, 'participants', uid)
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(participantRef)
    if (!snapshot.exists() || snapshot.data().sessionId !== sessionId) {
      throw new Error('This call session is no longer active.')
    }

    transaction.update(participantRef, {
      ...fields,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  })
}

export async function publishCallSignal(
  fromUid: string,
  fromSessionId: string,
  toUid: string,
  toSessionId: string,
  kind: CallSignal['kind'],
  payload: CallSignal['payload'],
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  await addDoc(signalCollection(), {
    fromUid,
    toUid,
    fromSessionId,
    toSessionId,
    kind,
    payload,
    createdAt: serverTimestamp(),
  })
}

export async function deleteCallSignal(signalId: string): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  await deleteDoc(doc(db, 'calls', CALL_ROOM_ID, 'signals', signalId))
}

export async function removeCallParticipant(
  uid: string,
  sessionId: string,
): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const participantRef = doc(db, 'calls', CALL_ROOM_ID, 'participants', uid)
  const participantSnapshot = await getDoc(participantRef)
  if (participantSnapshot.exists() && participantSnapshot.data().sessionId === sessionId) {
    await deleteDoc(participantRef)
  }
}

export async function removeCallSignals(uid: string, sessionId: string): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured.')
  }

  const signals = signalCollection()
  const [outgoing, incoming] = await Promise.all([
    getDocs(query(signals, where('fromUid', '==', uid))),
    getDocs(query(signals, where('toUid', '==', uid))),
  ])
  const references = new Map<string, (typeof outgoing.docs)[number]['ref']>()
  for (const signal of outgoing.docs) {
    if (signal.data().fromSessionId === sessionId) {
      references.set(signal.id, signal.ref)
    }
  }
  for (const signal of incoming.docs) {
    if (signal.data().toSessionId === sessionId) {
      references.set(signal.id, signal.ref)
    }
  }
  const refs = [...references.values()]

  for (let offset = 0; offset < refs.length; offset += 400) {
    const batch = writeBatch(db)
    for (const reference of refs.slice(offset, offset + 400)) {
      batch.delete(reference)
    }
    await batch.commit()
  }
}

function parseParticipant(id: string, value: Record<string, unknown>): CallParticipant {
  if (
    value.uid !== id
    || typeof value.sessionId !== 'string'
    || typeof value.displayName !== 'string'
    || typeof value.cameraOn !== 'boolean'
    || typeof value.screenSharing !== 'boolean'
    || !(value.lastSeenAt instanceof Timestamp)
  ) {
    throw new Error('Invalid participant document.')
  }

  return {
    uid: value.uid,
    sessionId: value.sessionId,
    displayName: value.displayName,
    cameraOn: value.cameraOn,
    screenSharing: value.screenSharing,
    lastSeenAt: value.lastSeenAt.toMillis(),
  }
}

function parseSignal(id: string, value: Record<string, unknown>): CallSignal {
  if (
    typeof value.fromUid !== 'string'
    || typeof value.toUid !== 'string'
    || typeof value.fromSessionId !== 'string'
    || typeof value.toSessionId !== 'string'
    || !value.payload
    || typeof value.payload !== 'object'
  ) {
    throw new Error('Invalid signal document.')
  }

  const payload = value.payload as Record<string, unknown>
  const common = {
    id,
    fromUid: value.fromUid,
    toUid: value.toUid,
    fromSessionId: value.fromSessionId,
    toSessionId: value.toSessionId,
  }

  if (
    value.kind === 'description'
    && (payload.type === 'offer' || payload.type === 'answer')
    && typeof payload.sdp === 'string'
  ) {
    return {
      ...common,
      kind: 'description',
      payload: { type: payload.type, sdp: payload.sdp },
    }
  }

  if (
    value.kind === 'candidate'
    && typeof payload.candidate === 'string'
    && (typeof payload.sdpMid === 'string' || payload.sdpMid === null)
    && (
      typeof payload.sdpMLineIndex === 'number'
      || payload.sdpMLineIndex === null
    )
  ) {
    return {
      ...common,
      kind: 'candidate',
      payload: {
        candidate: payload.candidate,
        sdpMid: payload.sdpMid,
        sdpMLineIndex: payload.sdpMLineIndex,
      },
    }
  }

  if (value.kind === 'renegotiate' && Object.keys(payload).length === 0) {
    return {
      ...common,
      kind: 'renegotiate',
      payload: {},
    }
  }

  throw new Error('Invalid signal payload.')
}

function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback)
}
