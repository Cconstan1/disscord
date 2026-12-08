import { useEffect, useRef, useState } from 'react'
import type { Unsubscribe } from 'firebase/firestore'
import type { GtcrnWorkletNode } from '@sapphi-red/web-noise-suppressor'
import { useAuth } from '../hooks/useAuth.ts'
import {
  createCameraEffectsProcessor,
  DEFAULT_BACKGROUND_BLUR,
  DEFAULT_CAMERA_ZOOM,
  MAX_CAMERA_ZOOM,
  MAX_BACKGROUND_BLUR,
  normalizeCameraEffectsSettings,
  type CameraEffectsProcessor,
  type CameraEffectsSettings,
} from '../lib/backgroundBlur.ts'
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
import { createEnhancedNoiseSuppressor } from '../lib/noiseSuppression.ts'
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
const CAMERA_SETTINGS_STORAGE_PREFIX = 'disscord.camera-settings.v1.'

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
  microphoneInputTrack: MediaStreamTrack
  microphoneContext: AudioContext | null
  microphoneGain: GainNode | null
  microphoneDenoiser: GtcrnWorkletNode | null
  microphoneDenoiserGain: GainNode | null
  microphoneBypassGain: GainNode | null
  cameraSourceTrack: MediaStreamTrack | null
  cameraEffectsProcessor: CameraEffectsProcessor | null
  cameraEffectsSettings: CameraEffectsSettings
  screenStream: MediaStream
  screenAudioInputTrack: MediaStreamTrack | null
  screenAudioSourceNode: MediaStreamAudioSourceNode | null
  screenAudioGain: GainNode | null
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
  const { user, preferredDisplayName } = useAuth()
  const userUid = user?.uid
  const [participants, setParticipants] = useState<CallParticipant[]>([])
  const [remoteStreams, setRemoteStreams] = useState<Record<string, RemoteStreams>>({})
  const [participantVolumes, setParticipantVolumes] = useState<Record<string, number>>({})
  const [screenShareVolumes, setScreenShareVolumes] = useState<Record<string, number>>({})
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null)
  const [panelExpanded, setPanelExpanded] = useState(true)
  const [callAudioContext, setCallAudioContext] = useState<AudioContext | null>(null)
  const [screenAudioVolume, setScreenAudioVolume] = useState(100)
  const [screenAudioVolumeAvailable, setScreenAudioVolumeAvailable] = useState(false)
  const [joined, setJoined] = useState(false)
  const [joining, setJoining] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [micMuted, setMicMuted] = useState(false)
  const [micVolume, setMicVolume] = useState(100)
  const [micVolumeAvailable, setMicVolumeAvailable] = useState(false)
  const [noiseFilterAmount, setNoiseFilterAmount] = useState(100)
  const [noiseSuppressionAvailable, setNoiseSuppressionAvailable] = useState(false)
  const [micLevelVisible, setMicLevelVisible] = useState(false)
  const [cameraOn, setCameraOn] = useState(false)
  const [backgroundBlur, setBackgroundBlur] = useState(true)
  const [blurAmount, setBlurAmount] = useState(DEFAULT_BACKGROUND_BLUR)
  const [zoom, setZoom] = useState(DEFAULT_CAMERA_ZOOM)
  const [panX, setPanX] = useState(0)
  const [panY, setPanY] = useState(0)
  const [cameraBusy, setCameraBusy] = useState(false)
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false)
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

  useEffect(() => {
    const session = sessionRef.current
    if (!preferredDisplayName || !session?.participantCreated) {
      return
    }

    void updateCallParticipant(
      session.uid,
      session.sessionId,
      { displayName: preferredDisplayName },
    ).catch((error: unknown) => {
      if (!mountedRef.current) {
        return
      }

      const detail = errorMessageFrom(error, '')
      setErrorMessage(
        detail
          ? `Could not update your call display name. (${detail})`
          : 'Could not update your call display name.',
      )
    })
  }, [joined, preferredDisplayName])

  function showError(error: unknown, fallback: string) {
    if (mountedRef.current) {
      const detail = errorMessageFrom(error, '')
      setErrorMessage(detail ? `${fallback} (${detail})` : fallback)
    }
  }

  function restoreCameraAfterEffectsFailure(session: CallSession, error: Error) {
    showError(error, 'Camera effects stopped.')
    const processor = session.cameraEffectsProcessor
    const sourceTrack = session.cameraSourceTrack
    if (
      !processor
      || !sourceTrack
      || sessionRef.current !== session
      || cameraToggleRef.current
    ) {
      return
    }

    cameraToggleRef.current = true
    setCameraBusy(true)
    void (async () => {
      try {
        const results = await Promise.allSettled(
          [...session.peers.values()].map((peer) =>
            peer.cameraTransceiver.sender.replaceTrack(sourceTrack),
          ),
        )
        const failed = results.find((result) => result.status === 'rejected')
        if (failed?.status === 'rejected') {
          showError(failed.reason, 'Could not restore the original camera feed.')
          return
        }

        const currentTrack = session.voiceStream.getVideoTracks()[0]
        if (currentTrack) {
          session.voiceStream.removeTrack(currentTrack)
          currentTrack.stop()
        }
        session.voiceStream.addTrack(sourceTrack)
        processor.stop()
        session.cameraEffectsProcessor = null
        session.cameraEffectsSettings = {
          ...session.cameraEffectsSettings,
          backgroundBlur: false,
          zoom: DEFAULT_CAMERA_ZOOM,
          panX: 0,
          panY: 0,
        }
        persistCameraSettings(session.uid, session.cameraEffectsSettings)
        setBackgroundBlur(false)
        setZoom(DEFAULT_CAMERA_ZOOM)
        setPanX(0)
        setPanY(0)
        setLocalStream(new MediaStream(session.voiceStream.getTracks()))
      } finally {
        cameraToggleRef.current = false
        if (mountedRef.current) {
          setCameraBusy(false)
        }
      }
    })()
  }

  function setCameraSettingsState(settings: CameraEffectsSettings) {
    setBackgroundBlur(settings.backgroundBlur)
    setBlurAmount(settings.blurAmount)
    setZoom(settings.zoom)
    setPanX(settings.panX)
    setPanY(settings.panY)
  }

  function persistCameraSettings(
    uid: string | null | undefined,
    settings: CameraEffectsSettings,
  ) {
    if (!uid) {
      return
    }
    try {
      window.localStorage.setItem(
        `${CAMERA_SETTINGS_STORAGE_PREFIX}${uid}`,
        JSON.stringify(settings),
      )
    } catch (error) {
      showError(error, 'Could not save camera settings on this device.')
    }
  }

  async function applyCameraSettingsToTrack(
    session: CallSession,
    settings: CameraEffectsSettings,
  ): Promise<void> {
    const sourceTrack = session.cameraSourceTrack
    if (!sourceTrack) {
      throw new Error('The camera track is no longer available.')
    }

    const needsProcessor = settings.backgroundBlur || settings.zoom > DEFAULT_CAMERA_ZOOM
    const nextProcessor = needsProcessor
      ? await createCameraEffectsProcessor(
        sourceTrack,
        settings,
        (error) => restoreCameraAfterEffectsFailure(session, error),
      )
      : null
    if (sessionRef.current !== session || session.closed) {
      nextProcessor?.stop()
      return
    }

    const previousTrack = session.voiceStream.getVideoTracks()[0]
    const nextTrack = nextProcessor?.track ?? sourceTrack
    const results = await Promise.allSettled(
      [...session.peers.values()].map((peer) =>
        peer.cameraTransceiver.sender.replaceTrack(nextTrack),
      ),
    )
    const failed = results.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') {
      await Promise.allSettled(
        [...session.peers.values()].map((peer) =>
          peer.cameraTransceiver.sender.replaceTrack(previousTrack ?? null),
        ),
      )
      nextProcessor?.stop()
      throw failed.reason
    }
    if (sessionRef.current !== session || session.closed) {
      nextProcessor?.stop()
      return
    }

    if (previousTrack) {
      session.voiceStream.removeTrack(previousTrack)
    }
    session.voiceStream.addTrack(nextTrack)
    session.cameraEffectsProcessor?.stop()
    session.cameraEffectsProcessor = nextProcessor
    if (previousTrack && previousTrack !== sourceTrack) {
      previousTrack.stop()
    }
    session.cameraEffectsSettings = settings
    setLocalStream(new MediaStream(session.voiceStream.getTracks()))
  }

  function updateCameraSettings(settings: CameraEffectsSettings) {
    if (cameraToggleRef.current) {
      return
    }
    const session = sessionRef.current
    const settingsUid = session?.uid ?? userUid
    if (!session) {
      setCameraSettingsState(settings)
      persistCameraSettings(settingsUid, settings)
      return
    }
    if (!cameraOn) {
      session.cameraEffectsSettings = settings
      setCameraSettingsState(settings)
      persistCameraSettings(settingsUid, settings)
      return
    }

    const currentProcessor = session.cameraEffectsProcessor
    const needsProcessor = settings.backgroundBlur || settings.zoom > DEFAULT_CAMERA_ZOOM
    const processorModeChanged =
      session.cameraEffectsSettings.backgroundBlur !== settings.backgroundBlur
      || Boolean(currentProcessor) !== needsProcessor
    if (!processorModeChanged) {
      currentProcessor?.setSettings(settings)
      session.cameraEffectsSettings = settings
      setCameraSettingsState(settings)
      persistCameraSettings(settingsUid, settings)
      return
    }

    cameraToggleRef.current = true
    setCameraBusy(true)
    void (async () => {
      try {
        await applyCameraSettingsToTrack(session, settings)
        if (sessionRef.current === session) {
          setCameraSettingsState(session.cameraEffectsSettings)
          persistCameraSettings(settingsUid, session.cameraEffectsSettings)
        }
      } catch (error) {
        showError(error, 'Could not update camera effects.')
      } finally {
        cameraToggleRef.current = false
        if (mountedRef.current) {
          setCameraBusy(false)
        }
      }
    })()
  }

  function changeCameraSettings(patch: Partial<CameraEffectsSettings>) {
    const session = sessionRef.current
    const currentSettings = session?.cameraEffectsSettings ?? {
      backgroundBlur,
      blurAmount,
      zoom,
      panX,
      panY,
    }
    updateCameraSettings({ ...currentSettings, ...patch })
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
      direction: screenVideoTrack ? 'sendrecv' : 'recvonly',
      streams: [session.screenStream],
    })
    const screenAudioTransceiver = connection.addTransceiver(screenAudioTrack ?? 'audio', {
      direction: screenAudioTrack ? 'sendrecv' : 'recvonly',
      streams: [session.screenStream],
    })
    const remoteScreen = new MediaStream([
      screenVideoTransceiver.receiver.track,
      screenAudioTransceiver.receiver.track,
    ])
    const peer: PeerConnectionRecord = {
      uid: participant.uid,
      sessionId: participant.sessionId,
      connection,
      initiator: session.uid < participant.uid,
      makingOffer: false,
      needsOffer: false,
      pendingCandidates: [],
      remoteMedia: new MediaStream(),
      remoteScreen,
      cameraTransceiver,
      screenVideoTransceiver,
      screenAudioTransceiver,
    }
    session.peers.set(participant.uid, peer)
    if (mountedRef.current) {
      setRemoteStreams((current) => ({
        ...current,
        [participant.uid]: {
          media: peer.remoteMedia,
          screen: peer.remoteScreen,
        },
      }))
    }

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
      if (mountedRef.current) {
        setRemoteStreams((current) => ({
          ...current,
          [peer.uid]: {
            media: peer.remoteMedia,
            screen: peer.remoteScreen,
          },
        }))
      }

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
    let microphoneStream: MediaStream | null = null
    let microphoneInputTrack: MediaStreamTrack | null = null
    let microphoneOutputTrack: MediaStreamTrack | null = null
    let microphoneContext: AudioContext | null = null
    let microphoneDenoiser: GtcrnWorkletNode | null = null
    let microphoneDenoiserGain: GainNode | null = null
    let microphoneBypassGain: GainNode | null = null
    let noiseSuppressionLoadError: unknown = null
    let cameraSettings = createDefaultCameraSettings()
    try {
      try {
        cameraSettings = loadCameraSettings(user.uid)
      } catch (error) {
        showError(error, 'Could not load saved camera settings.')
      }
      setCameraSettingsState(cameraSettings)

      if (window.AudioContext) {
        try {
          microphoneContext = new AudioContext({ sampleRate: 48_000 })
          if (microphoneContext.state !== 'running') {
            await microphoneContext.resume()
          }
          if (microphoneContext.state !== 'running') {
            throw new Error('The audio processing context did not start.')
          }
          try {
            microphoneDenoiser = await createEnhancedNoiseSuppressor(microphoneContext)
          } catch (error) {
            noiseSuppressionLoadError = error
          }
        } catch (error) {
          if (microphoneContext && microphoneContext.state !== 'closed') {
            await microphoneContext.close().catch((cleanupError: unknown) => {
              console.error('Could not close the microphone audio context.', cleanupError)
            })
          }
          microphoneContext = null
          setErrorMessage(
            `Mic volume control is unavailable; your mic will use its default volume. (${errorMessageFrom(error, 'Audio processing could not start.')})`,
          )
        }
      } else {
        setErrorMessage(
          'Mic volume control is unavailable in this browser; your mic will use its default volume.',
        )
      }

      microphoneStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
        video: false,
      })
      if (!mountedRef.current) {
        microphoneStream.getTracks().forEach((track) => track.stop())
        microphoneDenoiser?.destroy()
        if (microphoneContext && microphoneContext.state !== 'closed') {
          await microphoneContext.close().catch((error: unknown) => {
            console.error('Could not close the microphone audio context.', error)
          })
        }
        return
      }
      microphoneInputTrack = microphoneStream.getAudioTracks()[0] ?? null
      if (!microphoneInputTrack) {
        microphoneStream.getTracks().forEach((track) => track.stop())
        throw new Error('No microphone was found. Connect a microphone and try again.')
      }

      let microphoneGain: GainNode | null = null
      microphoneOutputTrack = microphoneInputTrack
      if (microphoneContext) {
        const source = microphoneContext.createMediaStreamSource(microphoneStream)
        const destination = microphoneContext.createMediaStreamDestination()
        microphoneGain = microphoneContext.createGain()
        microphoneGain.gain.value = micVolume / 100
        if (microphoneDenoiser) {
          try {
            microphoneDenoiserGain = microphoneContext.createGain()
            microphoneBypassGain = microphoneContext.createGain()
            microphoneDenoiserGain.gain.value = 1
            microphoneBypassGain.gain.value = 0
            source.connect(microphoneDenoiser)
            microphoneDenoiser.connect(microphoneDenoiserGain)
            microphoneDenoiserGain.connect(microphoneGain)
            source.connect(microphoneBypassGain)
            microphoneBypassGain.connect(microphoneGain)
          } catch (error) {
            source.disconnect()
            microphoneDenoiser.destroy()
            microphoneDenoiser.disconnect()
            microphoneDenoiserGain?.disconnect()
            microphoneBypassGain?.disconnect()
            microphoneDenoiser = null
            microphoneDenoiserGain = null
            microphoneBypassGain = null
            noiseSuppressionLoadError = error
            source.connect(microphoneGain)
          }
        } else {
          source.connect(microphoneGain)
        }
        microphoneGain.connect(destination)
        microphoneOutputTrack = destination.stream.getAudioTracks()[0] ?? null
        if (!microphoneOutputTrack) {
          throw new Error('Could not create the microphone volume control.')
        }
      }

      const voiceStream = new MediaStream([microphoneOutputTrack])
      const activeSession: CallSession = {
        uid: user.uid,
        sessionId: crypto.randomUUID(),
        voiceStream,
        microphoneInputTrack,
        microphoneContext,
        microphoneGain,
        microphoneDenoiser,
        microphoneDenoiserGain,
        microphoneBypassGain,
        cameraSourceTrack: null,
        cameraEffectsProcessor: null,
        cameraEffectsSettings: cameraSettings,
        screenStream: new MediaStream(),
        screenAudioInputTrack: null,
        screenAudioSourceNode: null,
        screenAudioGain: null,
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
      if (microphoneDenoiser) {
        microphoneDenoiser.onprocessorerror = () => {
          if (sessionRef.current !== activeSession) {
            return
          }
          const currentTime = microphoneContext?.currentTime ?? 0
          microphoneDenoiserGain?.gain.setTargetAtTime(0, currentTime, 0.02)
          microphoneBypassGain?.gain.setTargetAtTime(1, currentTime, 0.02)
          setNoiseFilterAmount(0)
          setNoiseSuppressionAvailable(false)
          showError(
            new Error('The local noise suppression processor stopped.'),
            'Enhanced noise suppression stopped; browser processing remains in use.',
          )
        }
      }
      setLocalStream(voiceStream)
      setCallAudioContext(microphoneContext)
      setMicMuted(false)
      setMicVolume(100)
      setMicVolumeAvailable(Boolean(microphoneGain))
      setNoiseFilterAmount(microphoneDenoiser ? 100 : 0)
      setNoiseSuppressionAvailable(Boolean(microphoneDenoiser))
      setCameraOn(false)
      setScreenSharing(false)
      setScreenAudioVolumeAvailable(false)
      await publishCallParticipant(
        user,
        activeSession.sessionId,
        preferredDisplayName || user.displayName || user.email || 'Member',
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
      if (noiseSuppressionLoadError) {
        showError(
          noiseSuppressionLoadError,
          'Enhanced noise suppression is unavailable; browser processing remains in use.',
        )
      }
      setJoined(true)
    } catch (error) {
      if (session) {
        sessionRef.current = null
        await disposeSession(session).catch((cleanupError: unknown) => {
          showError(cleanupError, 'Could not clean up after the failed join.')
        })
      } else {
        microphoneStream?.getTracks().forEach((track) => track.stop())
        if (microphoneOutputTrack && microphoneOutputTrack !== microphoneInputTrack) {
          microphoneOutputTrack.stop()
        }
        microphoneDenoiser?.destroy()
        microphoneDenoiser?.disconnect()
        microphoneDenoiserGain?.disconnect()
        microphoneBypassGain?.disconnect()
        if (microphoneContext && microphoneContext.state !== 'closed') {
          await microphoneContext.close().catch((cleanupError: unknown) => {
            console.error('Could not close the microphone audio context.', cleanupError)
          })
        }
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
    setCallAudioContext(null)
    setScreenAudioVolumeAvailable(false)
    setMicMuted(false)
    setMicVolume(100)
    setMicVolumeAvailable(false)
    setNoiseFilterAmount(100)
    setNoiseSuppressionAvailable(false)
    setMicLevelVisible(false)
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
    if (!session) {
      return
    }

    session.microphoneInputTrack.enabled = micMuted
    setMicMuted(!micMuted)
  }

  function changeNoiseFilterAmount(amount: number) {
    const session = sessionRef.current
    if (
      !session
      || !session.microphoneContext
      || !session.microphoneDenoiserGain
      || !session.microphoneBypassGain
      || !session.microphoneDenoiser
    ) {
      return
    }

    const level = Math.max(0, Math.min(100, amount))
    const mix = level / 100
    const denoisedLevel = Math.sin(mix * Math.PI / 2)
    const bypassLevel = Math.cos(mix * Math.PI / 2)
    const now = session.microphoneContext.currentTime
    for (const [gain, value] of [
      [session.microphoneDenoiserGain, denoisedLevel],
      [session.microphoneBypassGain, bypassLevel],
    ] as const) {
      gain.gain.cancelScheduledValues(now)
      gain.gain.setValueAtTime(gain.gain.value, now)
      gain.gain.linearRampToValueAtTime(value, now + 0.03)
    }
    setNoiseFilterAmount(level)
  }

  function changeMicVolume(volume: number) {
    setMicVolume(volume)
    const session = sessionRef.current
    if (session?.microphoneGain && session.microphoneContext?.state === 'running') {
      session.microphoneGain.gain.setTargetAtTime(
        volume / 100,
        session.microphoneContext.currentTime,
        0.02,
      )
    }
  }

  async function toggleCamera() {
    const session = sessionRef.current
    if (!session || joining || cameraToggleRef.current) {
      return
    }
    cameraToggleRef.current = true
    setCameraBusy(true)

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
        session.cameraEffectsProcessor?.stop()
        session.cameraEffectsProcessor = null
        session.cameraSourceTrack?.stop()
        session.cameraSourceTrack = null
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
      let effectsProcessor: CameraEffectsProcessor | null = null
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

        const settings = session.cameraEffectsSettings
        if (settings.backgroundBlur || settings.zoom > DEFAULT_CAMERA_ZOOM) {
          effectsProcessor = await createCameraEffectsProcessor(
            cameraTrack,
            settings,
            (error) => restoreCameraAfterEffectsFailure(session, error),
          )
        }
        if (sessionRef.current !== session) {
          effectsProcessor?.stop()
          cameraTrack.stop()
          return
        }
        const outgoingTrack = effectsProcessor?.track ?? cameraTrack
        session.cameraSourceTrack = cameraTrack
        session.cameraEffectsProcessor = effectsProcessor
        session.voiceStream.addTrack(outgoingTrack)
        const results = await Promise.allSettled(
          [...session.peers.values()].map(async (peer) => {
            peer.cameraTransceiver.direction = 'sendrecv'
            await peer.cameraTransceiver.sender.replaceTrack(outgoingTrack)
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
      } catch (error) {
        if (cameraTrack) {
          await Promise.allSettled(
            [...session.peers.values()].map(async (peer) => {
              await peer.cameraTransceiver.sender.replaceTrack(null)
              peer.cameraTransceiver.direction = 'recvonly'
            }),
          )
          const outgoingTrack = session.voiceStream.getVideoTracks()[0]
          if (outgoingTrack) {
            session.voiceStream.removeTrack(outgoingTrack)
            outgoingTrack.stop()
          }
          effectsProcessor?.stop()
          session.cameraEffectsProcessor = null
          session.cameraSourceTrack = null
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
      if (mountedRef.current) {
        setCameraBusy(false)
      }
    }
  }

  function changeScreenAudioVolume(volume: number) {
    setScreenAudioVolume(volume)
    const session = sessionRef.current
    const gain = session?.screenAudioGain
    const context = session?.microphoneContext
    if (!gain || !context) {
      return
    }

    gain.gain.setTargetAtTime(volume / 100, context.currentTime, 0.02)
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
        [...session.peers.values()].flatMap((peer) => {
          peer.screenVideoTransceiver.direction = 'recvonly'
          peer.screenAudioTransceiver.direction = 'recvonly'
          return [
            peer.screenVideoTransceiver.sender.replaceTrack(null),
            peer.screenAudioTransceiver.sender.replaceTrack(null),
          ]
        }),
      )
      for (const result of results) {
        if (result.status === 'rejected') {
          errors.push(errorMessageFrom(result.reason, 'Could not detach a shared media track.'))
        }
      }
      session.screenAudioSourceNode?.disconnect()
      session.screenAudioGain?.disconnect()
      session.screenAudioInputTrack?.stop()
      session.screenAudioSourceNode = null
      session.screenAudioGain = null
      session.screenAudioInputTrack = null
      tracks.forEach((track) => {
        session.screenStream.removeTrack(track)
        track.stop()
      })
      if (sessionRef.current === session) {
        setLocalScreenStream(null)
        setScreenSharing(false)
        setScreenAudioVolumeAvailable(false)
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

        let outgoingAudioTrack = audioTrack
        if (audioTrack) {
          session.screenAudioInputTrack = audioTrack
          const context = session.microphoneContext
          if (context) {
            const sourceNode = context.createMediaStreamSource(
              new MediaStream([audioTrack]),
            )
            let gain: GainNode | null = null
            try {
              const gainNode = context.createGain()
              gain = gainNode
              const destination = context.createMediaStreamDestination()
              gain.gain.value = screenAudioVolume / 100
              sourceNode.connect(gainNode)
              gainNode.connect(destination)
              outgoingAudioTrack = destination.stream.getAudioTracks()[0] ?? null
              if (!outgoingAudioTrack) {
                throw new Error('Could not create the shared audio volume control.')
              }
              session.screenAudioSourceNode = sourceNode
              session.screenAudioGain = gainNode
            } catch (error) {
              sourceNode.disconnect()
              gain?.disconnect()
              throw error
            }
          }
        }

        session.screenStream.addTrack(videoTrack)
        if (outgoingAudioTrack) {
          session.screenStream.addTrack(outgoingAudioTrack)
        }
        const results = await Promise.allSettled(
          [...session.peers.values()].flatMap((peer) => {
            peer.screenVideoTransceiver.direction = 'sendrecv'
            peer.screenAudioTransceiver.direction = outgoingAudioTrack
              ? 'sendrecv'
              : 'recvonly'
            return [
              peer.screenVideoTransceiver.sender.replaceTrack(videoTrack),
              peer.screenAudioTransceiver.sender.replaceTrack(outgoingAudioTrack),
            ]
          }),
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
        setScreenAudioVolumeAvailable(Boolean(audioTrack && session.screenAudioGain))
        renegotiatePeers(session)
        setErrorMessage(audioTrack
          ? session.screenAudioGain
            ? null
            : 'Screen sharing is on, but outgoing screen-audio volume control is unavailable.'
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
            [...session.peers.values()].flatMap((peer) => {
              peer.screenVideoTransceiver.direction = 'recvonly'
              peer.screenAudioTransceiver.direction = 'recvonly'
              return [
                peer.screenVideoTransceiver.sender.replaceTrack(null),
                peer.screenAudioTransceiver.sender.replaceTrack(null),
              ]
            }),
          )
          session.screenAudioSourceNode?.disconnect()
          session.screenAudioGain?.disconnect()
          session.screenAudioInputTrack?.stop()
          session.screenAudioSourceNode = null
          session.screenAudioGain = null
          session.screenAudioInputTrack = null
          session.screenStream.getTracks().forEach((track) => {
            session.screenStream.removeTrack(track)
            track.stop()
          })
          capturedStream.getTracks().forEach((track) => {
            track.stop()
          })
          if (sessionRef.current === session) {
            renegotiatePeers(session)
            setScreenAudioVolumeAvailable(false)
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

  const localName = preferredDisplayName || user?.displayName || user?.email || 'Member'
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
        <div className="panel-header-meta">
          <span className="call-count">
            {joined ? `${participants.length + 1} / 6 in the room` : '6-person room'}
            <br />
            (unless you want more)
          </span>
          <button
            aria-controls="call-panel-content"
            aria-expanded={panelExpanded}
            aria-label={panelExpanded ? 'Collapse The Call' : 'Expand The Call'}
            className="panel-toggle-button"
            onClick={() => setPanelExpanded((expanded) => !expanded)}
            type="button"
          >
            <span className="panel-toggle-indicator" aria-hidden="true">
              {panelExpanded ? '−' : '+'}
            </span>
          </button>
        </div>
      </header>

      <div className="call-content" hidden={!panelExpanded} id="call-panel-content">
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
                {!share.local && (
                  <MediaAudio
                    stream={share.stream}
                    volume={screenShareVolumes[share.uid] ?? 1}
                  />
                )}
                <div className="call-stage-caption">
                  <span>{share.name} is sharing a screen</span>
                  <SystemAudioIndicator stream={share.stream} />
                  {share.local && screenAudioVolumeAvailable ? (
                    <label className="call-volume-control call-stage-volume-control">
                      <span>Shared audio</span>
                      <input
                        aria-label="Outgoing screen audio volume"
                        max="100"
                        min="0"
                        onChange={(event) =>
                          changeScreenAudioVolume(Number(event.currentTarget.value))
                        }
                        type="range"
                        value={screenAudioVolume}
                      />
                      <output>{screenAudioVolume}%</output>
                    </label>
                  ) : !share.local ? (
                    <label className="call-volume-control call-stage-volume-control">
                      <span>Playback</span>
                      <input
                        aria-label={`Playback volume for ${share.name}'s screen audio`}
                        max="100"
                        min="0"
                        onChange={(event) => {
                          const volume = Number(event.currentTarget.value) / 100
                          setScreenShareVolumes((current) => ({
                            ...current,
                            [share.uid]: volume,
                          }))
                        }}
                        type="range"
                        value={Math.round((screenShareVolumes[share.uid] ?? 1) * 100)}
                      />
                      <output>
                        {Math.round((screenShareVolumes[share.uid] ?? 1) * 100)}%
                      </output>
                    </label>
                  ) : null}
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
              micLevelVisible={micLevelVisible}
              micMuted={micMuted}
              stream={localStream}
            />
            {participants
              .filter((participant) => participant.uid !== user?.uid)
              .map((participant) => (
                <ParticipantTile
                  audioContext={callAudioContext}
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
              <div className="call-control-section" role="group" aria-labelledby="call-mic-title">
                <h3 className="call-control-title" id="call-mic-title">Mic</h3>
                <div className="call-control-actions">
                  <button
                    aria-pressed={!micMuted}
                    className={`call-button${micMuted ? ' is-muted' : ''}`}
                    onClick={toggleMicrophone}
                    type="button"
                  >
                    {micMuted ? 'Unmute mic' : 'Mute mic'}
                  </button>
                  <div className="call-noise-filter-row">
                    <label className="call-noise-filter-control">
                      <span>Background noise reduction</span>
                      <input
                        aria-describedby="call-noise-filter-help"
                        aria-label="Background noise reduction"
                        disabled={!noiseSuppressionAvailable}
                        max="100"
                        min="0"
                        onChange={(event) =>
                          changeNoiseFilterAmount(Number(event.currentTarget.value))}
                        step="1"
                        type="range"
                        value={noiseFilterAmount}
                      />
                      <output>
                        {!noiseSuppressionAvailable
                          ? 'Unavailable'
                          : noiseFilterAmount === 0
                            ? 'Off'
                            : noiseFilterAmount === 100
                              ? 'Full'
                              : `${noiseFilterAmount}%`}
                      </output>
                    </label>
                    <button
                      aria-label="Set background noise reduction to Full, the default"
                      className="call-button"
                      disabled={!noiseSuppressionAvailable || noiseFilterAmount === 100}
                      onClick={() => changeNoiseFilterAmount(100)}
                      type="button"
                    >
                      Default
                    </button>
                  </div>
                  <p className="call-control-hint" id="call-noise-filter-help">
                    Higher settings apply more local filtering and may make speech less natural. Your browser may also filter the microphone.
                  </p>
                  <button
                    aria-pressed={micLevelVisible}
                    className={`call-button${micLevelVisible ? ' is-active' : ''}`}
                    onClick={() => setMicLevelVisible((visible) => !visible)}
                    type="button"
                  >
                    {micLevelVisible ? 'Hide mic level' : 'Show mic level'}
                  </button>
                  <div className="call-mic-volume-row">
                    <label className="call-mic-volume-control">
                      <span>Your mic volume</span>
                      <input
                        aria-label="Outgoing microphone volume"
                        disabled={!micVolumeAvailable}
                        max="200"
                        min="0"
                        onChange={(event) => changeMicVolume(Number(event.currentTarget.value))}
                        step="5"
                        type="range"
                        value={micVolume}
                      />
                      <output>
                        {micVolumeAvailable ? `${micVolume}%` : 'Unavailable'}
                      </output>
                    </label>
                    <button
                      aria-label="Reset microphone volume to 100%"
                      className="call-button call-volume-reset"
                      disabled={!micVolumeAvailable}
                      onClick={() => changeMicVolume(100)}
                      type="button"
                    >
                      Default
                    </button>
                  </div>
                </div>
              </div>
              <div className="call-control-section" role="group" aria-labelledby="call-camera-title">
                <h3 className="call-control-title" id="call-camera-title">Camera</h3>
                <div className="call-control-actions">
                  <button
                    aria-pressed={cameraOn}
                    className="call-button"
                    disabled={cameraBusy}
                    onClick={() => void toggleCamera()}
                    type="button"
                  >
                    {cameraOn ? 'Turn camera off' : 'Turn camera on'}
                  </button>
                  <button
                    aria-controls="call-camera-settings"
                    aria-expanded={cameraSettingsOpen}
                    className={`call-button${cameraSettingsOpen ? ' is-active' : ''}`}
                    onClick={() => setCameraSettingsOpen((open) => !open)}
                    type="button"
                  >
                    {cameraSettingsOpen ? 'Hide camera settings' : 'Camera settings'}
                  </button>
                  <div
                    className="call-camera-settings"
                    hidden={!cameraSettingsOpen}
                    id="call-camera-settings"
                  >
                    <button
                      aria-pressed={backgroundBlur}
                      className={`call-button${backgroundBlur ? ' is-active' : ''}`}
                      disabled={cameraBusy}
                      onClick={() => changeCameraSettings({ backgroundBlur: !backgroundBlur })}
                      type="button"
                    >
                      {backgroundBlur ? 'Background blur on' : 'Blur background'}
                    </button>
                    {backgroundBlur && (
                      <label className="call-blur-control">
                        <span>Blur strength</span>
                        <input
                          aria-label="Background blur strength"
                          disabled={cameraBusy}
                          max={MAX_BACKGROUND_BLUR}
                          min="0"
                          onChange={(event) => {
                            const amount = Number(event.currentTarget.value)
                            changeCameraSettings({ blurAmount: amount })
                          }}
                          step="1"
                          type="range"
                          value={blurAmount}
                        />
                        <output>{blurAmount}px</output>
                      </label>
                    )}
                    {cameraOn && (
                      <>
                        <div className="call-camera-zoom">
                          <label className="call-camera-control">
                            <span>Camera zoom</span>
                            <input
                              aria-label="Camera zoom"
                              disabled={cameraBusy}
                              max={MAX_CAMERA_ZOOM}
                              min={DEFAULT_CAMERA_ZOOM}
                              onChange={(event) => {
                                changeCameraSettings({ zoom: Number(event.currentTarget.value) })
                              }}
                              step="0.1"
                              type="range"
                              value={zoom}
                            />
                            <output>{zoom.toFixed(1)}x</output>
                          </label>
                          <button
                            className="call-button"
                            disabled={cameraBusy || zoom === DEFAULT_CAMERA_ZOOM}
                            onClick={() => changeCameraSettings({ zoom: DEFAULT_CAMERA_ZOOM })}
                            type="button"
                          >
                            Default
                          </button>
                        </div>
                        {zoom > DEFAULT_CAMERA_ZOOM && (
                          <div className="call-camera-pan">
                            <label className="call-camera-control">
                              <span>Pan horizontally</span>
                              <input
                                aria-label="Camera horizontal pan"
                                disabled={cameraBusy}
                                max="100"
                                min="-100"
                                onChange={(event) => {
                                  changeCameraSettings({ panX: Number(event.currentTarget.value) / 100 })
                                }}
                                step="1"
                                type="range"
                                value={Math.round(panX * 100)}
                              />
                              <output>{Math.round(panX * 100)}%</output>
                            </label>
                            <label className="call-camera-control">
                              <span>Pan vertically</span>
                              <input
                                aria-label="Camera vertical pan"
                                disabled={cameraBusy}
                                max="100"
                                min="-100"
                                onChange={(event) => {
                                  changeCameraSettings({ panY: Number(event.currentTarget.value) / 100 })
                                }}
                                step="1"
                                type="range"
                                value={Math.round(panY * 100)}
                              />
                              <output>{Math.round(panY * 100)}%</output>
                            </label>
                            <button
                              className="call-button"
                              disabled={cameraBusy || (panX === 0 && panY === 0)}
                              onClick={() => changeCameraSettings({ panX: 0, panY: 0 })}
                              type="button"
                            >
                              Center pan
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div className="call-control-section call-share-section" role="group" aria-labelledby="call-share-title">
                <h3 className="call-control-title" id="call-share-title">Share screen</h3>
                <div className="call-control-actions">
                  <button
                    aria-pressed={screenSharing}
                    className={`call-button${screenSharing ? ' is-active' : ''}`}
                    onClick={() => void toggleScreenShare()}
                    type="button"
                  >
                    {screenSharing ? 'Stop sharing' : 'Share screen'}
                  </button>
                </div>
              </div>
              <div className="call-leave-row">
                <button
                  className="call-button call-leave"
                  disabled={leaving}
                  onClick={() => void handleLeave()}
                  type="button"
                >
                  {leaving ? 'Leaving…' : 'Leave call'}
                </button>
              </div>
            </>
          )}
        </div>

        {!joined && (
          <p className="call-note">
            Background noise reduction is on by default when supported and can be adjusted during the call.
          </p>
        )}
        {joined && (
          <p className="call-note">
            Background noise reduction is {noiseSuppressionAvailable
              ? noiseFilterAmount === 0 ? 'off' : `${noiseFilterAmount}%`
              : 'unavailable; browser processing is used instead'}. Browser noise suppression may also be active. Direct peer-to-peer mesh uses public STUN only; some networks block direct connections, and no TURN relay is configured.
          </p>
        )}
      </div>
    </section>
  )
}

function ParticipantTile({
  audioContext,
  cameraOn,
  displayName,
  local,
  micLevelVisible = false,
  micMuted,
  onVolumeChange,
  stream,
  volume = 1,
}: {
  audioContext?: AudioContext | null
  cameraOn: boolean
  displayName: string
  local?: boolean
  micLevelVisible?: boolean
  micMuted: boolean
  onVolumeChange?: (volume: number) => void
  stream: MediaStream | null
  volume?: number
}) {
  const hasVideo = cameraOn && Boolean(stream?.getVideoTracks().length)
  const hasPlaybackControls = !local && Boolean(onVolumeChange)

  return (
    <article
      className={`call-participant${local ? ' is-local' : ''}${hasPlaybackControls ? ' has-playback-controls' : ''}`}
    >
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
      <div className="call-participant-info">
        <strong>{displayName}</strong>
        <span>
          {local && micMuted
            ? 'Mic muted'
            : cameraOn
              ? hasVideo ? 'Camera on' : 'Waiting for video'
              : 'Voice'}
        </span>
        {local && micLevelVisible && stream && (
          <MicLevelMeter micMuted={micMuted} track={stream.getAudioTracks()[0] ?? null} />
        )}
        {!local && onVolumeChange && (
          <RemoteParticipantAudio
            audioContext={audioContext ?? null}
            displayName={displayName}
            onVolumeChange={onVolumeChange}
            stream={stream}
            volume={volume}
          />
        )}
      </div>
    </article>
  )
}

function RemoteParticipantAudio({
  audioContext,
  displayName,
  onVolumeChange,
  stream,
  volume,
}: {
  audioContext: AudioContext | null
  displayName: string
  onVolumeChange: (volume: number) => void
  stream: MediaStream | null
  volume: number
}) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const gainRef = useRef<GainNode | null>(null)
  const volumeRef = useRef(volume)
  const audioTrack = stream?.getAudioTracks()[0] ?? null
  const [reading, setReading] = useState<{
    track: MediaStreamTrack | null
    context: AudioContext | null
    level: number
    active: boolean
    unavailable: boolean
  }>({ track: audioTrack, context: audioContext, level: 0, active: false, unavailable: false })

  useEffect(() => {
    volumeRef.current = volume
    const gain = gainRef.current
    if (gain && audioContext?.state === 'running') {
      gain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.02)
    } else if (audioRef.current) {
      audioRef.current.volume = Math.min(1, Math.max(0, volume))
    }
  }, [audioContext, volume])

  useEffect(() => {
    const audio = audioRef.current
    if (audio) {
      audio.srcObject = stream
    }
    if (!audioTrack || !audioContext || audioContext.state === 'closed') {
      return () => {
        if (audio) {
          audio.srcObject = null
        }
      }
    }

    const inputTrack = audioTrack
    const context = audioContext
    let active = true
    let animationFrame = 0
    let lastUpdate = 0
    let smoothedLevel = 0
    let source: MediaStreamAudioSourceNode | null = null
    let gain: GainNode | null = null
    let analyser: AnalyserNode | null = null

    async function startMonitor() {
      try {
        if (context.state === 'suspended') {
          await context.resume()
        }
        if (!active || context.state !== 'running') {
          return
        }

        source = context.createMediaStreamSource(new MediaStream([inputTrack]))
        gain = context.createGain()
        analyser = context.createAnalyser()
        analyser.fftSize = 512
        gain.gain.value = volumeRef.current
        source.connect(analyser)
        source.connect(gain)
        gain.connect(context.destination)
        if (audio) {
          audio.muted = true
        }
        gainRef.current = gain
        setReading({
          track: inputTrack,
          context,
          level: 0,
          active: true,
          unavailable: false,
        })
        const samples = new Float32Array(analyser.fftSize)

        const updateLevel = (timestamp: number) => {
          if (!active || !analyser) {
            return
          }
          if (timestamp - lastUpdate >= 50) {
            lastUpdate = timestamp
            let sumOfSquares = 0
            analyser.getFloatTimeDomainData(samples)
            for (const sample of samples) {
              sumOfSquares += sample * sample
            }
            const rms = Math.sqrt(sumOfSquares / samples.length)
            const decibels = rms > 0 ? 20 * Math.log10(rms) : -60
            const targetLevel = Math.max(0, Math.min(100, ((decibels + 60) / 48) * 100))
            smoothedLevel += (targetLevel - smoothedLevel)
              * (targetLevel > smoothedLevel ? 0.35 : 0.18)
            setReading({
              track: inputTrack,
              context,
              level: smoothedLevel,
              active: true,
              unavailable: false,
            })
          }
          animationFrame = requestAnimationFrame(updateLevel)
        }
        animationFrame = requestAnimationFrame(updateLevel)
      } catch {
        if (active) {
          gainRef.current = null
          source?.disconnect()
          gain?.disconnect()
          analyser?.disconnect()
          if (audio) {
            audio.muted = false
          }
          setReading({
            track: audioTrack,
            context: audioContext,
            level: 0,
            active: false,
            unavailable: true,
          })
        }
      }
    }

    void startMonitor()
    return () => {
      active = false
      cancelAnimationFrame(animationFrame)
      gainRef.current = null
      source?.disconnect()
      gain?.disconnect()
      analyser?.disconnect()
      if (audio) {
        audio.srcObject = null
      }
    }
  }, [audioContext, audioTrack, stream])

  const readingMatches = reading.track === audioTrack && reading.context === audioContext
  const graphActive = readingMatches && reading.active && !reading.unavailable && Boolean(audioTrack)
    && audioContext?.state === 'running'
  const usingAudioGraph = Boolean(audioTrack && audioContext?.state === 'running'
    && !(readingMatches && reading.unavailable))
  const fallbackAvailable = Boolean(audioTrack && !usingAudioGraph)
  const volumeAvailable = graphActive || fallbackAvailable
  const maxVolume = graphActive ? 2 : 1
  const level = readingMatches ? reading.level : 0
  const meterLabel = !audioTrack
    ? 'Waiting'
    : !audioContext || audioContext.state !== 'running' || reading.unavailable
      ? 'Unavailable'
      : !readingMatches || !reading.active
        ? 'Waiting'
        : level < 12
        ? 'Quiet'
        : level >= 85
          ? 'Loud'
          : 'Good'
  const muted = volume === 0

  return (
    <>
      {stream && (
        <audio
          autoPlay
          muted={usingAudioGraph}
          ref={audioRef}
        />
      )}
      <div
        aria-label={`${displayName} microphone level`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.round(level)}
        aria-valuetext={meterLabel}
        className={`call-mic-meter${level >= 85 ? ' is-loud' : ''}`}
        role="meter"
      >
        <span>Mic level</span>
        <span className="call-mic-meter-track" aria-hidden="true">
          <span style={{ width: `${level}%` }} />
        </span>
        <span className="call-mic-meter-label">{meterLabel}</span>
      </div>
      <div className="call-remote-audio-controls">
        <label className="call-remote-volume-control">
          <span>Playback</span>
          <input
            aria-label={`Playback volume for ${displayName}`}
            disabled={!volumeAvailable}
            max={maxVolume}
            min="0"
            onChange={(event) => onVolumeChange(Number(event.currentTarget.value))}
            step="0.05"
            type="range"
            value={Math.min(volume, maxVolume)}
          />
          <output>{Math.round(Math.min(volume, maxVolume) * 100)}%</output>
        </label>
        <div className="call-remote-audio-buttons">
          <button
            aria-label={`Reset ${displayName} playback to 100%`}
            className="call-button"
            disabled={!volumeAvailable}
            onClick={() => onVolumeChange(1)}
            type="button"
          >
            Default
          </button>
          <button
            aria-label={`${muted ? 'Unmute' : 'Mute'} ${displayName}`}
            aria-pressed={muted}
            className={`call-button${muted ? ' is-muted' : ''}`}
            disabled={!volumeAvailable}
            onClick={() => onVolumeChange(muted ? 1 : 0)}
            type="button"
          >
            {muted ? 'Unmute' : 'Mute'}
          </button>
        </div>
      </div>
    </>
  )
}

function MicLevelMeter({
  micMuted,
  track,
}: {
  micMuted: boolean
  track: MediaStreamTrack | null
}) {
  const [reading, setReading] = useState<{
    track: MediaStreamTrack | null
    level: number
    unavailable: boolean
  }>({ track, level: 0, unavailable: false })

  useEffect(() => {
    if (!track || !window.AudioContext) {
      return
    }

    const audioTrack = track
    let active = true
    let animationFrame = 0
    let lastUpdate = 0
    let smoothedLevel = 0
    let audioContext: AudioContext | null = null

    async function startMeter() {
      try {
        audioContext = new AudioContext()
        const analyser = audioContext.createAnalyser()
        analyser.fftSize = 512
        audioContext.createMediaStreamSource(new MediaStream([audioTrack])).connect(analyser)
        if (audioContext.state === 'suspended') {
          await audioContext.resume()
        }
        if (!active) {
          return
        }

        const samples = new Float32Array(analyser.fftSize)
        const updateLevel = (timestamp: number) => {
          if (!active) {
            return
          }
          if (timestamp - lastUpdate >= 50) {
            lastUpdate = timestamp
            let sumOfSquares = 0
            analyser.getFloatTimeDomainData(samples)
            for (const sample of samples) {
              sumOfSquares += sample * sample
            }
            const rms = Math.sqrt(sumOfSquares / samples.length)
            const decibels = rms > 0 ? 20 * Math.log10(rms) : -60
            const targetLevel = audioTrack.enabled
              ? Math.max(0, Math.min(100, ((decibels + 60) / 48) * 100))
              : 0
            smoothedLevel += (targetLevel - smoothedLevel)
              * (targetLevel > smoothedLevel ? 0.35 : 0.18)
            setReading({ track: audioTrack, level: smoothedLevel, unavailable: false })
          }
          animationFrame = requestAnimationFrame(updateLevel)
        }
        animationFrame = requestAnimationFrame(updateLevel)
      } catch {
        if (active) {
          setReading({ track: audioTrack, level: 0, unavailable: true })
        }
      }
    }

    void startMeter()
    return () => {
      active = false
      cancelAnimationFrame(animationFrame)
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch((error: unknown) => {
          console.error('Could not close the microphone level meter.', error)
        })
      }
    }
  }, [track])

  const level = reading.track === track ? reading.level : 0
  const unavailable = !track
    || !window.AudioContext
    || (reading.track === track && reading.unavailable)
  const label = unavailable
    ? 'Unavailable'
    : micMuted || !track?.enabled
      ? 'Mic muted'
      : level < 12
        ? 'Speak to test'
        : level >= 85
          ? 'Loud'
          : 'Good'
  const displayedLevel = micMuted || !track?.enabled ? 0 : Math.round(level)

  return (
    <div
      aria-label="Microphone level"
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={displayedLevel}
      aria-valuetext={label}
      className={`call-mic-meter${displayedLevel >= 85 ? ' is-loud' : ''}`}
      role="meter"
    >
      <span>Mic level</span>
      <span className="call-mic-meter-track" aria-hidden="true">
        <span style={{ width: `${displayedLevel}%` }} />
      </span>
      <span className="call-mic-meter-label">{label}</span>
    </div>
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

function SystemAudioIndicator({ stream }: { stream: MediaStream }) {
  const [active, setActive] = useState(false)

  useEffect(() => {
    const tracks = stream.getAudioTracks()
    const updateActive = () => {
      setActive(tracks.some((track) => track.readyState === 'live' && !track.muted))
    }

    tracks.forEach((track) => {
      track.addEventListener('unmute', updateActive)
      track.addEventListener('mute', updateActive)
      track.addEventListener('ended', updateActive)
    })
    updateActive()
    return () => {
      tracks.forEach((track) => {
        track.removeEventListener('unmute', updateActive)
        track.removeEventListener('mute', updateActive)
        track.removeEventListener('ended', updateActive)
      })
    }
  }, [stream])

  return active ? <span>System audio</span> : null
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
  peer.remoteScreen = new MediaStream([
    peer.screenVideoTransceiver.receiver.track,
    peer.screenAudioTransceiver.receiver.track,
  ])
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
  session.screenAudioInputTrack?.stop()
  session.screenAudioSourceNode?.disconnect()
  session.screenAudioGain?.disconnect()
  session.screenAudioInputTrack = null
  session.screenAudioSourceNode = null
  session.screenAudioGain = null
  session.microphoneInputTrack.stop()
  session.microphoneDenoiser?.destroy()
  session.microphoneDenoiser?.disconnect()
  session.microphoneDenoiserGain?.disconnect()
  session.microphoneBypassGain?.disconnect()
  session.microphoneDenoiser = null
  session.microphoneDenoiserGain = null
  session.microphoneBypassGain = null
  session.cameraEffectsProcessor?.stop()
  session.cameraSourceTrack?.stop()
  session.cameraEffectsProcessor = null
  session.cameraSourceTrack = null
  const cleanupErrors: string[] = []
  if (session.microphoneContext && session.microphoneContext.state !== 'closed') {
    try {
      await session.microphoneContext.close()
    } catch (error) {
      cleanupErrors.push(
        errorMessageFrom(error, 'Could not close the microphone audio context.'),
      )
    }
  }
  await session.signalQueue
  await session.presenceHeartbeat
  await Promise.allSettled([...session.pendingWrites])

  if (session.participantCreated) {
    try {
      await removeCallParticipant(session.uid, session.sessionId)
    } catch (error) {
      cleanupErrors.push(errorMessageFrom(error, 'Could not remove the call participant.'))
    }
    try {
      await removeCallSignals(session.uid, session.sessionId)
    } catch (error) {
      cleanupErrors.push(errorMessageFrom(error, 'Could not remove call signaling data.'))
    }
  }
  if (cleanupErrors.length > 0) {
    throw new Error(cleanupErrors.join(' '))
  }
}

function createDefaultCameraSettings(): CameraEffectsSettings {
  return {
    backgroundBlur: true,
    blurAmount: DEFAULT_BACKGROUND_BLUR,
    zoom: DEFAULT_CAMERA_ZOOM,
    panX: 0,
    panY: 0,
  }
}

function loadCameraSettings(uid: string): CameraEffectsSettings {
  const serialized = window.localStorage.getItem(`${CAMERA_SETTINGS_STORAGE_PREFIX}${uid}`)
  if (serialized === null) {
    return createDefaultCameraSettings()
  }

  const parsed: unknown = JSON.parse(serialized)
  if (!isCameraEffectsSettings(parsed)) {
    throw new Error('Saved camera settings have an unexpected format.')
  }
  return normalizeCameraEffectsSettings(parsed)
}

function isCameraEffectsSettings(value: unknown): value is CameraEffectsSettings {
  return typeof value === 'object'
    && value !== null
    && 'backgroundBlur' in value
    && typeof value.backgroundBlur === 'boolean'
    && 'blurAmount' in value
    && typeof value.blurAmount === 'number'
    && 'zoom' in value
    && typeof value.zoom === 'number'
    && 'panX' in value
    && typeof value.panX === 'number'
    && 'panY' in value
    && typeof value.panY === 'number'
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
