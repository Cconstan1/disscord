import { useEffect, useRef, useState } from 'react'
import type { Unsubscribe } from 'firebase/firestore'
import { useAuth } from '../hooks/useAuth.ts'
import {
  deleteCallSignal,
  getCallParticipant,
  publishCallParticipant,
  publishCallSignal,
  removeCallParticipant,
  removeCallSignals,
  subscribeToCallParticipants,
  subscribeToCallSignals,
  updateCallParticipant,
  type CallParticipant,
  type CallSignal,
} from '../lib/call.ts'
import './CallPanel.css'

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
]
// Fixed transceiver order gives camera, screen video, and screen audio MIDs 1-3.
const CALL_MEDIA_MIDS = {
  camera: '1',
  screenVideo: '2',
  screenAudio: '3',
} as const
const PRESENCE_HEARTBEAT_MS = 60_000
const PRESENCE_EXPIRY_MS = 5 * 60_000

type PeerConnectionRecord = {
  uid: string
  sessionId: string
  connection: RTCPeerConnection
  initiator: boolean
  makingOffer: boolean
  needsOffer: boolean
  pendingCandidates: RTCIceCandidateInit[]
  remoteMedia: MediaStream
  remoteScreen: MediaStream
  cameraTransceiver: RTCRtpTransceiver
  screenVideoTransceiver: RTCRtpTransceiver
  screenAudioTransceiver: RTCRtpTransceiver
}

type CallSession = {
  uid: string
  sessionId: string
  voiceStream: MediaStream
  screenStream: MediaStream
  participantsUnsubscribe: Unsubscribe | null
  signalsUnsubscribe: Unsubscribe | null
  peers: Map<string, PeerConnectionRecord>
  remoteParticipants: CallParticipant[]
  signalQueue: Promise<void>
  pendingWrites: Set<Promise<void>>
  presenceInterval: number | null
  presenceHeartbeat: Promise<void> | null
  participantCreated: boolean
  closed: boolean
  stoppingScreen: boolean
}

type RemoteStreams = {
  media: MediaStream
  screen: MediaStream
}

type ScreenShare = {
  uid: string
  name: string
  local: boolean
  stream: MediaStream
}

type DisplayMediaAudioOptions = DisplayMediaStreamOptions & {
  systemAudio: 'include'
  windowAudio: 'window'
}

export function CallPanel() {
  const { user } = useAuth()
  const [participants, setParticipants] = useState<CallParticipant[]>([])
  const [remoteStreams, setRemoteStreams] = useState<Record<string, RemoteStreams>>({})
  const [participantVolumes, setParticipantVolumes] = useState<Record<string, number>>({})
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null)
  const [joined, setJoined] = useState(false)
  const [joining, setJoining] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [micMuted, setMicMuted] = useState(false)
  const [cameraOn, setCameraOn] = useState(false)
  const [screenSharing, setScreenSharing] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const sessionRef = useRef<CallSession | null>(null)
  const mountedRef = useRef(false)
  const cameraToggleRef = useRef(false)
  const screenToggleRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const session = sessionRef.current
      sessionRef.current = null
      if (session) {
        void disposeSession(session).catch((error: unknown) => {
          console.error('Could not fully clean up the call after leaving the page.', error)
        })
      }
    }
  }, [])

  function showError(error: unknown, fallback: string) {
    if (mountedRef.current) {
      const detail = errorMessageFrom(error, '')
      setErrorMessage(detail ? `${fallback} (${detail})` : fallback)
    }
  }

  function sendSignal(
    session: CallSession,
    peer: PeerConnectionRecord,
    kind: CallSignal['kind'],
    payload: CallSignal['payload'],
  ) {
    if (session.closed) {
      return
    }

    const write = publishCallSignal(
      session.uid,
      session.sessionId,
      peer.uid,
      peer.sessionId,
      kind,
      payload,
    )
    session.pendingWrites.add(write)
    void write
      .catch((error: unknown) => {
        showError(error, 'Could not send call signaling data.')
      })
      .finally(() => session.pendingWrites.delete(write))
  }

  function makeOffer(
    session: CallSession,
    peer: PeerConnectionRecord,
    queueIfBusy = false,
  ) {
    const connection = peer.connection
    if (!peer.initiator || session.closed) {
      return
    }
    if (peer.makingOffer || connection.signalingState !== 'stable') {
      if (queueIfBusy) {
        peer.needsOffer = true
      }
      return
    }

    peer.makingOffer = true
    peer.needsOffer = false
    void (async () => {
      try {
        await connection.setLocalDescription(await connection.createOffer())
        const description = connection.localDescription
        if (!session.closed && description?.type === 'offer') {
          sendSignal(session, peer, 'description', {
            type: 'offer',
            sdp: description.sdp,
          })
        }
      } catch (error) {
        showError(error, `Could not negotiate a connection with ${peer.uid}.`)
      } finally {
        peer.makingOffer = false
        if (peer.needsOffer && !session.closed && connection.signalingState === 'stable') {
          makeOffer(session, peer)
        }
      }
    })()
  }

  function requestRenegotiation(session: CallSession, peer: PeerConnectionRecord) {
    if (session.closed) {
      return
    }
    if (peer.initiator) {
      makeOffer(session, peer, true)
    } else {
      sendSignal(session, peer, 'renegotiate', {})
    }
  }

  function renegotiatePeers(session: CallSession) {
    for (const peer of session.peers.values()) {
      requestRenegotiation(session, peer)
    }
  }

  function ensurePeer(
    session: CallSession,
    participant: CallParticipant,
  ): PeerConnectionRecord {
    const existing = session.peers.get(participant.uid)
    if (existing?.sessionId === participant.sessionId) {
      return existing
    }
    if (existing) {
      closePeer(existing)
    }

    const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const microphoneTrack = session.voiceStream.getAudioTracks()[0]
    if (!microphoneTrack) {
      throw new Error('The microphone track is no longer available.')
    }

    connection.addTrack(microphoneTrack, session.voiceStream)
    const cameraTrack = session.voiceStream.getVideoTracks()[0]
    const screenVideoTrack = session.screenStream.getVideoTracks()[0]
    const screenAudioTrack = session.screenStream.getAudioTracks()[0]
    const cameraTransceiver = connection.addTransceiver(cameraTrack ?? 'video', {
      direction: 'sendrecv',
      streams: [session.voiceStream],
    })
    const screenVideoTransceiver = connection.addTransceiver(screenVideoTrack ?? 'video', {
      direction: 'sendrecv',
      streams: [session.screenStream],
    })
    const screenAudioTransceiver = connection.addTransceiver(screenAudioTrack ?? 'audio', {
      direction: 'sendrecv',
      streams: [session.screenStream],
    })
    const peer: PeerConnectionRecord = {
      uid: participant.uid,
      sessionId: participant.sessionId,
      connection,
      initiator: session.uid < participant.uid,
      makingOffer: false,
      needsOffer: false,
      pendingCandidates: [],
      remoteMedia: new MediaStream(),
      remoteScreen: new MediaStream(),
      cameraTransceiver,
      screenVideoTransceiver,
      screenAudioTransceiver,
    }
    session.peers.set(participant.uid, peer)

    connection.onicecandidate = (event) => {
      if (!event.candidate || session.closed) {
        return
      }

      const candidate = event.candidate.toJSON()
      sendSignal(session, peer, 'candidate', {
        candidate: candidate.candidate ?? '',
        sdpMid: candidate.sdpMid ?? null,
        sdpMLineIndex: candidate.sdpMLineIndex ?? null,
      })
    }

    connection.onnegotiationneeded = () => {
      makeOffer(session, peer)
    }

    connection.ontrack = (event) => {
      if (session.closed) {
        return
      }

      const isCameraTrack = matchesTransceiver(event.transceiver, peer.cameraTransceiver)
        || event.transceiver.mid === CALL_MEDIA_MIDS.camera
      const isScreenTrack = matchesTransceiver(event.transceiver, peer.screenVideoTransceiver)
        || matchesTransceiver(event.transceiver, peer.screenAudioTransceiver)
        || event.transceiver.mid === CALL_MEDIA_MIDS.screenVideo
        || event.transceiver.mid === CALL_MEDIA_MIDS.screenAudio
      const target = isCameraTrack
        ? peer.remoteMedia
        : isScreenTrack
          ? peer.remoteScreen
          : peer.remoteMedia
      if (import.meta.env.DEV && event.track.kind === 'video') {
        console.info('[Disscord] Remote video track routing', {
          mid: event.transceiver.mid,
          cameraMid: peer.cameraTransceiver.mid,
          screenMid: peer.screenVideoTransceiver.mid,
          isCameraTrack,
          isScreenTrack,
          target: target === peer.remoteScreen ? 'screen' : 'media',
          streamIds: event.streams.map((stream) => stream.id),
        })
      }
      if (!target.getTracks().some((track) => track.id === event.track.id)) {
        target.addTrack(event.track)
      }
      if (mountedRef.current) {
        setRemoteStreams((current) => ({
          ...current,
          [participant.uid]: {
            media: peer.remoteMedia,
            screen: peer.remoteScreen,
          },
        }))
      }
    }

    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') {
        showError(
          new Error(`The direct connection to ${participant.displayName} failed.`),
          'A peer connection failed.',
        )
      }
    }

    return peer
  }

  async function processSignal(session: CallSession, signal: CallSignal) {
    if (session.closed) {
      return
    }

    let consumed = false
    try {
      if (
        signal.toUid !== session.uid
        || signal.toSessionId !== session.sessionId
      ) {
        consumed = true
        return
      }

      const knownParticipant = session.remoteParticipants.find(
        (participant) => participant.uid === signal.fromUid,
      )
      const participant = knownParticipant?.sessionId === signal.fromSessionId
        ? knownParticipant
        : await getCallParticipant(signal.fromUid)
      if (
        !participant
        || participant.sessionId !== signal.fromSessionId
        || !isParticipantActive(participant)
      ) {
        consumed = true
        return
      }
      const peer = ensurePeer(session, participant)

      if (signal.kind === 'candidate') {
        if (!peer.connection.remoteDescription) {
          peer.pendingCandidates.push(signal.payload)
        } else {
          await peer.connection.addIceCandidate(signal.payload)
        }
        consumed = true
        return
      }

      if (signal.kind === 'renegotiate') {
        if (peer.initiator) {
          makeOffer(session, peer, true)
        }
        consumed = true
        return
      }

      const description: RTCSessionDescriptionInit = signal.payload
      if (
        (description.type === 'offer' && peer.initiator)
        || (description.type === 'answer' && !peer.initiator)
      ) {
        consumed = true
        return
      }

      await peer.connection.setRemoteDescription(description)
      bindPeerTransceivers(peer)

      for (const candidate of peer.pendingCandidates.splice(0)) {
        await peer.connection.addIceCandidate(candidate)
      }

      if (description.type === 'offer') {
        await peer.connection.setLocalDescription()
        const answer = peer.connection.localDescription
        if (answer?.type === 'answer') {
          sendSignal(session, peer, 'description', {
            type: 'answer',
            sdp: answer.sdp,
          })
        }
      } else if (peer.initiator && peer.needsOffer) {
        makeOffer(session, peer)
      }
      consumed = true
    } finally {
      if (consumed) {
        await deleteCallSignal(signal.id).catch((error: unknown) => {
          showError(error, 'Could not clean up a call signaling message.')
        })
      }
    }
  }

  async function handleJoin() {
    if (!user || joining || joined) {
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMessage('This browser does not support microphone access for calls.')
      return
    }
    if (typeof RTCPeerConnection === 'undefined') {
      setErrorMessage('This browser does not support WebRTC calls.')
      return
    }

    setErrorMessage(null)
    setJoining(true)
    let session: CallSession | null = null
    try {
      const microphoneStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      })
      if (!mountedRef.current) {
        microphoneStream.getTracks().forEach((track) => track.stop())
        return
      }
      const microphoneTrack = microphoneStream.getAudioTracks()[0]
      if (!microphoneTrack) {
        microphoneStream.getTracks().forEach((track) => track.stop())
        throw new Error('No microphone was found. Connect a microphone and try again.')
      }

      const voiceStream = new MediaStream([microphoneTrack])
      const activeSession: CallSession = {
        uid: user.uid,
        sessionId: crypto.randomUUID(),
        voiceStream,
        screenStream: new MediaStream(),
        participantsUnsubscribe: null,
        signalsUnsubscribe: null,
        peers: new Map(),
        remoteParticipants: [],
        signalQueue: Promise.resolve(),
        pendingWrites: new Set(),
        presenceInterval: null,
        presenceHeartbeat: null,
        participantCreated: false,
        closed: false,
        stoppingScreen: false,
      }
      session = activeSession
      sessionRef.current = activeSession
      setLocalStream(voiceStream)
      setMicMuted(false)
      setCameraOn(false)
      setScreenSharing(false)
      await publishCallParticipant(
        user,
        activeSession.sessionId,
        user.displayName || user.email || 'Member',
      )
      activeSession.participantCreated = true
      if (activeSession.closed || sessionRef.current !== activeSession) {
        await removeCallParticipant(activeSession.uid, activeSession.sessionId)
        await removeCallSignals(activeSession.uid, activeSession.sessionId)
        return
      }

      activeSession.presenceInterval = window.setInterval(() => {
        if (activeSession.closed || activeSession.presenceHeartbeat) {
          return
        }
        activeSession.presenceHeartbeat = updateCallParticipant(
          activeSession.uid,
          activeSession.sessionId,
          {},
        )
          .catch((error: unknown) => {
            showError(error, 'Could not refresh call presence.')
          })
          .finally(() => {
            activeSession.presenceHeartbeat = null
          })
      }, PRESENCE_HEARTBEAT_MS)

      activeSession.participantsUnsubscribe = subscribeToCallParticipants(
        (nextParticipants) => {
          if (activeSession.closed) {
            return
          }
          const ownParticipant = nextParticipants.find(
            (participant) => participant.uid === activeSession.uid,
          )
          if (
            ownParticipant
            && ownParticipant.sessionId !== activeSession.sessionId
          ) {
            void handleLeave('This account joined the call from another tab or device.')
            return
          }

          const remoteParticipants = nextParticipants.filter(
            (participant) =>
              participant.uid !== activeSession.uid
              && isParticipantActive(participant),
          )
          activeSession.remoteParticipants = remoteParticipants
          setParticipants(remoteParticipants)

          for (const [uid, peer] of activeSession.peers) {
            const participant = remoteParticipants.find((item) => item.uid === uid)
            if (!participant || participant.sessionId !== peer.sessionId) {
              closePeer(peer)
              activeSession.peers.delete(uid)
              setRemoteStreams((current) => {
                const next = { ...current }
                delete next[uid]
                return next
              })
            }
          }
          for (const participant of remoteParticipants) {
            try {
              ensurePeer(activeSession, participant)
            } catch (error) {
              showError(error, `Could not connect to ${participant.displayName}.`)
            }
          }
        },
        (error) => showError(error, 'Could not listen for call participants.'),
      )
      activeSession.signalsUnsubscribe = subscribeToCallSignals(
        user.uid,
        (signal) => {
          activeSession.signalQueue = activeSession.signalQueue
            .then(() => processSignal(activeSession, signal))
            .catch((error: unknown) => {
              showError(error, 'Could not process call signaling data.')
            })
        },
        (error) => showError(error, 'Could not listen for call signaling.'),
      )
      setJoined(true)
    } catch (error) {
      if (session) {
        sessionRef.current = null
        await disposeSession(session).catch((cleanupError: unknown) => {
          showError(cleanupError, 'Could not clean up after the failed join.')
        })
      }
      setErrorMessage(errorMessageFrom(error, 'Could not join the call.'))
    } finally {
      if (mountedRef.current) {
        setJoining(false)
      }
    }
  }

  async function handleLeave(reason?: string) {
    const session = sessionRef.current
    if (!session || leaving) {
      return
    }

    sessionRef.current = null
    setLeaving(true)
    setJoined(false)
    setParticipants([])
    setRemoteStreams({})
    setLocalStream(null)
    setLocalScreenStream(null)
    setMicMuted(false)
    setCameraOn(false)
    setScreenSharing(false)
    setErrorMessage(reason ?? null)
    try {
      await disposeSession(session)
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'The call ended, but cleanup was incomplete.'))
    } finally {
      setLeaving(false)
    }
  }

  function toggleMicrophone() {
    const session = sessionRef.current
    const track = session?.voiceStream.getAudioTracks()[0]
    if (!session || !track) {
      return
    }

    track.enabled = micMuted
    setMicMuted(!micMuted)
  }

  async function toggleCamera() {
    const session = sessionRef.current
    if (!session || joining || cameraToggleRef.current) {
      return
    }
    cameraToggleRef.current = true

    try {
      if (cameraOn) {
        const currentTrack = session.voiceStream.getVideoTracks()[0]
        if (!currentTrack) {
          return
        }
        const results = await Promise.allSettled(
          [...session.peers.values()].map(async (peer) => {
            await peer.cameraTransceiver.sender.replaceTrack(null)
            peer.cameraTransceiver.direction = 'recvonly'
          }),
        )
        session.voiceStream.removeTrack(currentTrack)
        currentTrack.stop()
        setLocalStream(new MediaStream(session.voiceStream.getTracks()))
        setCameraOn(false)
        if (sessionRef.current === session) {
          try {
            await updateCallParticipant(session.uid, session.sessionId, { cameraOn: false })
          } catch (error) {
            showError(error, 'Could not update camera status.')
          }
        }
        renegotiatePeers(session)
        const failed = results.find((result) => result.status === 'rejected')
        if (failed?.status === 'rejected') {
          showError(failed.reason, 'Could not detach the camera from every peer.')
        }
        return
      }

      let cameraTrack: MediaStreamTrack | null = null
      try {
        const cameraStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            width: { ideal: 640, max: 1280 },
            height: { ideal: 360, max: 720 },
            frameRate: { ideal: 20, max: 24 },
          },
        })
        cameraTrack = cameraStream.getVideoTracks()[0] ?? null
        if (!cameraTrack || sessionRef.current !== session) {
          cameraStream.getTracks().forEach((track) => track.stop())
          return
        }

        session.voiceStream.addTrack(cameraTrack)
        const results = await Promise.allSettled(
          [...session.peers.values()].map(async (peer) => {
            peer.cameraTransceiver.direction = 'sendrecv'
            await peer.cameraTransceiver.sender.replaceTrack(cameraTrack)
          }),
        )
        const failed = results.find((result) => result.status === 'rejected')
        if (failed?.status === 'rejected') {
          throw failed.reason
        }
        await updateCallParticipant(session.uid, session.sessionId, { cameraOn: true })
        if (sessionRef.current !== session) {
          return
        }
        setLocalStream(new MediaStream(session.voiceStream.getTracks()))
        setCameraOn(true)
        renegotiatePeers(session)
        void logCameraSenderState(session, cameraTrack).catch((error: unknown) => {
          console.error('[Disscord] Could not inspect camera senders.', error)
        })
      } catch (error) {
        if (cameraTrack) {
          await Promise.allSettled(
            [...session.peers.values()].map(async (peer) => {
              await peer.cameraTransceiver.sender.replaceTrack(null)
              peer.cameraTransceiver.direction = 'recvonly'
            }),
          )
          session.voiceStream.removeTrack(cameraTrack)
          cameraTrack.stop()
          renegotiatePeers(session)
        }
        if (sessionRef.current === session) {
          setLocalStream(new MediaStream(session.voiceStream.getTracks()))
          setCameraOn(false)
          showError(error, 'Could not turn on the camera.')
        }
      }
    } finally {
      cameraToggleRef.current = false
    }
  }

  async function stopScreenShare(session: CallSession) {
    if (session.stoppingScreen || session.closed) {
      return
    }

    session.stoppingScreen = true
    const tracks = session.screenStream.getTracks()
    const errors: string[] = []
    try {
      const results = await Promise.allSettled(
        [...session.peers.values()].flatMap((peer) => [
          peer.screenVideoTransceiver.sender.replaceTrack(null),
          peer.screenAudioTransceiver.sender.replaceTrack(null),
        ]),
      )
      for (const result of results) {
        if (result.status === 'rejected') {
          errors.push(errorMessageFrom(result.reason, 'Could not detach a shared media track.'))
        }
      }
      tracks.forEach((track) => {
        session.screenStream.removeTrack(track)
        track.stop()
      })
      if (sessionRef.current === session) {
        setLocalScreenStream(null)
        setScreenSharing(false)
        try {
          await updateCallParticipant(
            session.uid,
            session.sessionId,
            { screenSharing: false },
          )
        } catch (error) {
          errors.push(errorMessageFrom(error, 'Could not update screen-share status.'))
        }
        renegotiatePeers(session)
      }
    } finally {
      session.stoppingScreen = false
    }
    if (errors.length > 0) {
      throw new Error(errors.join(' '))
    }
  }

  async function toggleScreenShare() {
    const session = sessionRef.current
    if (!session || joining || screenToggleRef.current) {
      return
    }
    screenToggleRef.current = true

    try {
      if (screenSharing) {
        try {
          await stopScreenShare(session)
        } catch (error) {
          showError(error, 'Could not stop screen sharing.')
        }
        return
      }

      if (!navigator.mediaDevices?.getDisplayMedia) {
        setErrorMessage('Screen sharing is not supported by this browser.')
        return
      }

      let capturedStream: MediaStream | null = null
      let audioCaptureFailed = false
      try {
        const captureOptions = {
          video: true,
          audio: true,
          systemAudio: 'include',
          windowAudio: 'window',
        } satisfies DisplayMediaAudioOptions
        try {
          capturedStream = await navigator.mediaDevices.getDisplayMedia(captureOptions)
        } catch (error) {
          if (!isAudioCaptureStartError(error)) {
            throw error
          }
          audioCaptureFailed = true
          try {
            capturedStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: false,
            })
          } catch (fallbackError) {
            throw new Error(
              `Chrome could not start audio capture (${errorMessageFrom(error, 'unknown error')}). `
              + `The video-only retry also failed (${errorMessageFrom(fallbackError, 'unknown error')}).`,
            )
          }
        }
        if (sessionRef.current !== session) {
          capturedStream.getTracks().forEach((track) => track.stop())
          return
        }

        const videoTrack = capturedStream.getVideoTracks()[0]
        const audioTrack = capturedStream.getAudioTracks()[0]
        if (!videoTrack) {
          throw new Error('No screen video was selected.')
        }

        session.screenStream.addTrack(videoTrack)
        if (audioTrack) {
          session.screenStream.addTrack(audioTrack)
        }
        const results = await Promise.allSettled(
          [...session.peers.values()].flatMap((peer) => [
            peer.screenVideoTransceiver.sender.replaceTrack(videoTrack),
            peer.screenAudioTransceiver.sender.replaceTrack(audioTrack ?? null),
          ]),
        )
        const failed = results.find((result) => result.status === 'rejected')
        if (failed?.status === 'rejected') {
          throw failed.reason
        }
        await updateCallParticipant(session.uid, session.sessionId, { screenSharing: true })
        if (sessionRef.current !== session) {
          return
        }

        setLocalScreenStream(session.screenStream)
        setScreenSharing(true)
        renegotiatePeers(session)
        setErrorMessage(audioTrack
          ? null
          : audioCaptureFailed
            ? 'Screen sharing is on without system audio because Chrome could not start audio capture.'
            : 'Screen sharing is on, but this browser or selected source did not provide system audio.')
        videoTrack.onended = () => {
          void stopScreenShare(session).catch((error: unknown) => {
            showError(error, 'Could not stop screen sharing.')
          })
        }
      } catch (error) {
        if (capturedStream) {
          await Promise.allSettled(
            [...session.peers.values()].flatMap((peer) => [
              peer.screenVideoTransceiver.sender.replaceTrack(null),
              peer.screenAudioTransceiver.sender.replaceTrack(null),
            ]),
          )
          capturedStream.getTracks().forEach((track) => {
            session.screenStream.removeTrack(track)
            track.stop()
          })
          if (sessionRef.current === session) {
            renegotiatePeers(session)
          }
        }
        if (sessionRef.current === session) {
          setLocalScreenStream(null)
          setScreenSharing(false)
          showError(error, 'Could not start screen sharing.')
        }
      }
    } finally {
      screenToggleRef.current = false
    }
  }

  const localName = user?.displayName || user?.email || 'Member'
  const activeShares: ScreenShare[] = []
  if (screenSharing && localScreenStream) {
    activeShares.push({
      uid: user?.uid ?? '',
      name: localName,
      local: true,
      stream: localScreenStream,
    })
  }
  for (const participant of participants) {
    const remoteScreen = remoteStreams[participant.uid]?.screen
    if (participant.screenSharing && remoteScreen) {
      activeShares.push({
        uid: participant.uid,
        name: participant.displayName,
        local: false,
        stream: remoteScreen,
      })
    }
  }

  return (
    <section className="call-panel" aria-label="The Call">
      <header className="call-header">
        <div>
          <div className="call-eyebrow"><span className="call-status-dot" /> THE CALL</div>
          <h2>Six seats, one stage.</h2>
        </div>
        <span className="call-count">
          {joined ? `${participants.length + 1} / 6 in the room` : '6-person room'}
        </span>
      </header>

      <div className="call-content">
        {errorMessage && <p className="call-error" role="alert">{errorMessage}</p>}

        {activeShares.length > 0 && (
          <div className="call-stage-grid" aria-label="Screen shares">
            {activeShares.map((share) => (
              <article className="call-stage" key={`${share.uid}-screen`}>
                <MediaVideo
                  className="call-stage-video"
                  label={`${share.name}'s shared screen`}
                  muted
                  stream={share.stream}
                />
                {!share.local && <MediaAudio stream={share.stream} />}
                <div className="call-stage-caption">
                  <span>{share.name} is sharing a screen</span>
                  {share.stream.getAudioTracks().length > 0 && <span>System audio</span>}
                </div>
              </article>
            ))}
          </div>
        )}

        {joined && (
          <div className="call-participant-grid" aria-live="polite">
            <ParticipantTile
              cameraOn={cameraOn}
              displayName={`${localName} (you)`}
              local
              micMuted={micMuted}
              stream={localStream}
            />
            {participants
              .filter((participant) => participant.uid !== user?.uid)
              .map((participant) => (
                <ParticipantTile
                  cameraOn={participant.cameraOn}
                  displayName={participant.displayName}
                  key={participant.uid}
                  micMuted={false}
                  onVolumeChange={(volume) => {
                    setParticipantVolumes((current) => ({
                      ...current,
                      [participant.uid]: volume,
                    }))
                  }}
                  stream={remoteStreams[participant.uid]?.media ?? null}
                  volume={participantVolumes[participant.uid] ?? 1}
                />
              ))}
          </div>
        )}

        <div className="call-controls">
          {!joined ? (
            <button
              className="call-button call-join"
              disabled={joining || leaving || !user}
              onClick={() => void handleJoin()}
              type="button"
            >
              {joining ? 'Joining…' : 'Join call'}
            </button>
          ) : (
            <>
              <button
                aria-pressed={!micMuted}
                className={`call-button${micMuted ? ' is-muted' : ''}`}
                onClick={toggleMicrophone}
                type="button"
              >
                {micMuted ? 'Unmute mic' : 'Mute mic'}
              </button>
              <button
                aria-pressed={cameraOn}
                className="call-button"
                onClick={() => void toggleCamera()}
                type="button"
              >
                {cameraOn ? 'Turn camera off' : 'Turn camera on'}
              </button>
              <button
                aria-pressed={screenSharing}
                className={`call-button${screenSharing ? ' is-active' : ''}`}
                onClick={() => void toggleScreenShare()}
                type="button"
              >
                {screenSharing ? 'Stop sharing' : 'Share screen'}
              </button>
              <button
                className="call-button call-leave"
                disabled={leaving}
                onClick={() => void handleLeave()}
                type="button"
              >
                {leaving ? 'Leaving…' : 'Leave call'}
              </button>
            </>
          )}
        </div>

        {!joined && (
          <p className="call-note">
            Join with your microphone. Camera starts off; screen-audio availability depends on your browser and source.
          </p>
        )}
        {joined && (
          <p className="call-note">
            Direct peer-to-peer mesh using public STUN only. Some networks block direct connections; no TURN relay is configured.
          </p>
        )}
      </div>
    </section>
  )
}

function ParticipantTile({
  cameraOn,
  displayName,
  local,
  micMuted,
  onVolumeChange,
  stream,
  volume = 1,
}: {
  cameraOn: boolean
  displayName: string
  local?: boolean
  micMuted: boolean
  onVolumeChange?: (volume: number) => void
  stream: MediaStream | null
  volume?: number
}) {
  const hasVideo = cameraOn && Boolean(stream?.getVideoTracks().length)

  return (
    <article className={`call-participant${local ? ' is-local' : ''}`}>
      {hasVideo && stream ? (
        <MediaVideo
          className="call-participant-video"
          label={`${displayName} video`}
          muted
          stream={stream}
        />
      ) : (
        <div className="call-avatar" aria-hidden="true">
          {displayName.trim().charAt(0).toUpperCase() || '•'}
        </div>
      )}
      {!local && stream && <MediaAudio stream={stream} volume={volume} />}
      <div className="call-participant-info">
        <strong>{displayName}</strong>
        <span>
          {local && micMuted
            ? 'Mic muted'
            : cameraOn
              ? hasVideo ? 'Camera on' : 'Waiting for video'
              : 'Voice'}
        </span>
        {!local && onVolumeChange && (
          <label className="call-volume-control">
            <span>Volume</span>
            <input
              aria-label={`Volume for ${displayName}`}
              max="1"
              min="0"
              onChange={(event) => onVolumeChange(Number(event.currentTarget.value))}
              step="0.05"
              type="range"
              value={volume}
            />
          </label>
        )}
      </div>
    </article>
  )
}

function MediaVideo({
  className,
  label,
  muted,
  stream,
}: {
  className: string
  label: string
  muted: boolean
  stream: MediaStream
}) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) {
      return
    }
    video.srcObject = stream
    return () => {
      video.srcObject = null
    }
  }, [stream])

  return (
    <video
      aria-label={label}
      autoPlay
      className={className}
      muted={muted}
      playsInline
      ref={videoRef}
    />
  )
}

function MediaAudio({
  stream,
  volume = 1,
}: {
  stream: MediaStream
  volume?: number
}) {
  const audioRef = useRef<HTMLAudioElement>(null)

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) {
      return
    }
    audio.srcObject = stream
    return () => {
      audio.srcObject = null
    }
  }, [stream])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume
    }
  }, [volume])

  return <audio autoPlay ref={audioRef} />
}

function closePeer(peer: PeerConnectionRecord) {
  peer.connection.onicecandidate = null
  peer.connection.onnegotiationneeded = null
  peer.connection.ontrack = null
  peer.connection.onconnectionstatechange = null
  peer.connection.close()
  peer.remoteMedia.getTracks().forEach((track) => peer.remoteMedia.removeTrack(track))
  peer.remoteScreen.getTracks().forEach((track) => peer.remoteScreen.removeTrack(track))
}

function matchesTransceiver(
  actual: RTCRtpTransceiver,
  expected: RTCRtpTransceiver,
): boolean {
  return actual === expected
    || (
      actual.mid !== null
      && expected.mid !== null
      && actual.mid === expected.mid
    )
}

function bindPeerTransceivers(peer: PeerConnectionRecord): void {
  const transceivers = peer.connection.getTransceivers()
  const byMid = new Map(
    transceivers
      .filter((transceiver): transceiver is RTCRtpTransceiver & { mid: string } =>
        transceiver.mid !== null,
      )
      .map((transceiver) => [transceiver.mid, transceiver]),
  )

  peer.cameraTransceiver = byMid.get(CALL_MEDIA_MIDS.camera) ?? peer.cameraTransceiver
  peer.screenVideoTransceiver = byMid.get(CALL_MEDIA_MIDS.screenVideo)
    ?? peer.screenVideoTransceiver
  peer.screenAudioTransceiver = byMid.get(CALL_MEDIA_MIDS.screenAudio)
    ?? peer.screenAudioTransceiver
}

async function logCameraSenderState(
  session: CallSession,
  cameraTrack: MediaStreamTrack,
): Promise<void> {
  await new Promise<void>((resolve) => window.setTimeout(resolve, 1500))
  if (session.closed) {
    return
  }

  const peerStates = await Promise.all(
    [...session.peers.values()].map(async (peer) => {
      const transceiver = peer.cameraTransceiver
      const stats = await peer.connection.getStats()
      const outboundVideo: Array<{
        mid: string | null
        bytesSent: number | undefined
        framesEncoded: number | undefined
      }> = []
      stats.forEach((report) => {
        if (report.type !== 'outbound-rtp') {
          return
        }
        const outbound = report as RTCOutboundRtpStreamStats
        if (outbound.kind === 'video') {
          outboundVideo.push({
            mid: outbound.mid ?? null,
            bytesSent: outbound.bytesSent,
            framesEncoded: outbound.framesEncoded,
          })
        }
      })

      return {
        transceiverMid: transceiver.mid,
        direction: transceiver.direction,
        currentDirection: transceiver.currentDirection,
        senderHasCameraTrack: transceiver.sender.track === cameraTrack,
        senderTrackReadyState: transceiver.sender.track?.readyState ?? null,
        connectionState: peer.connection.connectionState,
        iceConnectionState: peer.connection.iceConnectionState,
        outboundVideo,
      }
    }),
  )
  console.info('[Disscord] Camera sender diagnostics', peerStates)
}

async function disposeSession(session: CallSession): Promise<void> {
  if (session.closed) {
    return
  }
  session.closed = true
  if (session.presenceInterval !== null) {
    window.clearInterval(session.presenceInterval)
    session.presenceInterval = null
  }
  session.participantsUnsubscribe?.()
  session.signalsUnsubscribe?.()
  for (const peer of session.peers.values()) {
    closePeer(peer)
  }
  session.peers.clear()
  for (const track of [
    ...session.voiceStream.getTracks(),
    ...session.screenStream.getTracks(),
  ]) {
    track.stop()
  }
  await session.signalQueue
  await session.presenceHeartbeat
  await Promise.allSettled([...session.pendingWrites])

  if (session.participantCreated) {
    const errors: string[] = []
    try {
      await removeCallParticipant(session.uid, session.sessionId)
    } catch (error) {
      errors.push(errorMessageFrom(error, 'Could not remove the call participant.'))
    }
    try {
      await removeCallSignals(session.uid, session.sessionId)
    } catch (error) {
      errors.push(errorMessageFrom(error, 'Could not remove call signaling data.'))
    }
    if (errors.length > 0) {
      throw new Error(errors.join(' '))
    }
  }
}

function isParticipantActive(participant: CallParticipant, now = Date.now()): boolean {
  return now - participant.lastSeenAt <= PRESENCE_EXPIRY_MS
}

function errorMessageFrom(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function isAudioCaptureStartError(error: unknown): boolean {
  return error instanceof Error
    && (
      error.name === 'NotReadableError'
      || /could not start audio source/i.test(error.message)
    )
}
