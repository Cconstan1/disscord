import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { getDownloadURL, ref } from 'firebase/storage'
import {
  deleteSoundClip,
  deleteSoundPlaybackEvent,
  MAX_SOUND_NAME_LENGTH,
  publishSoundPlayback,
  subscribeToPlaybackEvents,
  subscribeToSoundboard,
  uploadSoundClip,
  validateSoundFile,
  type SoundClip,
} from '../lib/soundboard.ts'
import { readSoundDuration } from '../lib/audio.ts'
import { db, storage } from '../lib/firebase.ts'
import { useAuth } from '../hooks/useAuth.ts'
import { EmojiSelector } from './EmojiSelector.tsx'
import { SoundClipEditor } from './SoundClipEditor.tsx'
import './Soundboard.css'

const PLAYBACK_EVENT_LIFETIME_MS = 30_000
const SOUNDBOARD_VOLUME_STORAGE_KEY = 'soundboard-volume'

export function Soundboard() {
  const { user } = useAuth()
  return <SoundboardForUser key={user?.uid ?? 'anonymous'} user={user} />
}

function SoundboardForUser({
  user,
}: {
  user: ReturnType<typeof useAuth>['user']
}) {
  const [panelExpanded, setPanelExpanded] = useState(true)
  const [clips, setClips] = useState<SoundClip[]>([])
  const [clipUrls, setClipUrls] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(db !== null)
  const [subscriptionError, setSubscriptionError] = useState<string | null>(
    () => db ? null : 'Firebase Firestore is not configured.',
  )
  const storageConfigurationError = storage
    ? null
    : 'Firebase Storage is not configured.'
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState('🔊')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [durationMs, setDurationMs] = useState<number | null>(null)
  const [validatingFile, setValidatingFile] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [volumePreference] = useState(() => loadSoundboardVolume(user?.uid))
  const [soundboardVolume, setSoundboardVolume] = useState(volumePreference.volume)
  const soundboardVolumeRef = useRef(soundboardVolume)
  const soundboardVolumeStorageKey = user
    ? `${SOUNDBOARD_VOLUME_STORAGE_KEY}:${user.uid}`
    : null
  const [errorMessage, setErrorMessage] = useState<string | null>(
    volumePreference.error,
  )
  const [editingClip, setEditingClip] = useState<SoundClip | null>(null)
  const [clientId] = useState(() => crypto.randomUUID())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const clipsRef = useRef<SoundClip[]>([])
  const clipAudioVersionsRef = useRef(new Map<string, number | string>())
  const clipUrlCacheRef = useRef(new Map<string, Promise<string>>())
  const resolvedClipUrlsRef = useRef(new Map<string, string>())
  const activeAudioRef = useRef<HTMLAudioElement | null>(null)
  const activeClipIdRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const playClipRef = useRef<(clip: SoundClip) => void>(() => undefined)
  const fileValidationIdRef = useRef(0)

  const startAudio = useCallback((clip: SoundClip, url: string) => {
    activeAudioRef.current?.pause()
    const audio = new Audio(url)
    audio.preload = 'auto'
    audio.volume = soundboardVolumeRef.current / 100
    activeAudioRef.current = audio
    activeClipIdRef.current = clip.id
    setPlayingId(clip.id)
    setErrorMessage(null)
    audio.onended = () => {
      if (activeAudioRef.current === audio) {
        activeAudioRef.current = null
        activeClipIdRef.current = null
        setPlayingId(null)
      }
    }
    audio.onerror = () => {
      if (activeAudioRef.current === audio) {
        activeAudioRef.current = null
        activeClipIdRef.current = null
        setPlayingId(null)
        setErrorMessage(`Could not play "${clip.name}".`)
      }
    }
    void audio.play().catch((error: unknown) => {
      if (activeAudioRef.current === audio) {
        activeAudioRef.current = null
        activeClipIdRef.current = null
        setPlayingId(null)
      }
      setErrorMessage(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Your browser blocked shared audio. Click a clip once to enable playback.'
          : errorMessageFrom(error, `Could not play "${clip.name}".`),
      )
    })
  }, [])

  const playClip = useCallback((clip: SoundClip) => {
    const url = resolvedClipUrlsRef.current.get(clip.id)
    if (!url) {
      const cachedUrl = clipUrlCacheRef.current.get(clip.id)
      if (!cachedUrl) {
        setErrorMessage(`"${clip.name}" is not ready to play yet.`)
        return
      }
      cachedUrl
        .then((loadedUrl) => startAudio(clip, loadedUrl))
        .catch((error: unknown) => {
          setErrorMessage(errorMessageFrom(error, `Could not load "${clip.name}".`))
        })
      return
    }

    startAudio(clip, url)
  }, [startAudio])

  useEffect(() => {
    mountedRef.current = true
    if (!db) {
      return
    }

    const unsubscribeClips = subscribeToSoundboard(
      (nextClips) => {
        clipsRef.current = nextClips
        setClips(nextClips)
        setLoading(false)
        setSubscriptionError(null)
      },
      (error) => {
        setSubscriptionError(error.message)
        setLoading(false)
      },
    )
    const unsubscribeEvents = user
      ? subscribeToPlaybackEvents(
          (event) => {
            if (event.clientId === clientId) {
              return
            }
            const clip = clipsRef.current.find((item) => item.id === event.soundId)
            if (clip) {
              playClipRef.current(clip)
            }
          },
          (error) => setErrorMessage(error.message),
        )
      : () => undefined

    return () => {
      unsubscribeClips()
      unsubscribeEvents()
      fileValidationIdRef.current += 1
      activeAudioRef.current?.pause()
      mountedRef.current = false
    }
  }, [clientId, user])

  useEffect(() => {
    if (!soundboardVolumeStorageKey) {
      return
    }

    function syncSoundboardVolume(event: StorageEvent) {
      if (event.key !== soundboardVolumeStorageKey && event.key !== null) {
        return
      }

      try {
        const volume = parseSoundboardVolume(
          event.key === null ? null : event.newValue,
        )
        soundboardVolumeRef.current = volume
        setSoundboardVolume(volume)
        if (activeAudioRef.current) {
          activeAudioRef.current.volume = volume / 100
        }
      } catch (error) {
        setErrorMessage(errorMessageFrom(error, 'Could not load soundboard volume.'))
      }
    }

    window.addEventListener('storage', syncSoundboardVolume)
    return () => window.removeEventListener('storage', syncSoundboardVolume)
  }, [soundboardVolumeStorageKey])

  useEffect(() => {
    for (const clip of clips) {
      const audioVersion = clip.updatedAt?.toMillis()
        ?? `${clip.fileName}:${clip.bytes}:${clip.durationMs}`
      if (
        clipAudioVersionsRef.current.get(clip.id) === audioVersion
        && clipUrlCacheRef.current.has(clip.id)
      ) {
        continue
      }
      if (!storage) {
        continue
      }

      clipAudioVersionsRef.current.set(clip.id, audioVersion)
      clipUrlCacheRef.current.delete(clip.id)
      resolvedClipUrlsRef.current.delete(clip.id)
      const clipUrlPromise = getDownloadURL(
        ref(storage, `soundboard/${clip.createdBy}/${clip.fileName}`),
      )
      clipUrlCacheRef.current.set(clip.id, clipUrlPromise)
      clipUrlPromise
        .then((url) => {
          resolvedClipUrlsRef.current.set(clip.id, url)
          setClipUrls((current) => ({ ...current, [clip.id]: url }))
        })
        .catch((error: unknown) => {
          clipUrlCacheRef.current.delete(clip.id)
          setErrorMessage(errorMessageFrom(error, `Could not load "${clip.name}".`))
        })
    }
  }, [clips])

  useEffect(() => {
    playClipRef.current = playClip
  }, [playClip])

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!user || !selectedFile || durationMs === null || uploading) {
      return
    }

    setErrorMessage(null)
    setUploading(true)
    setUploadProgress(0)
    try {
      await uploadSoundClip(
        user,
        name,
        emoji,
        selectedFile,
        durationMs,
        setUploadProgress,
      )
      setName('')
      setEmoji('🔊')
      setSelectedFile(null)
      setDurationMs(null)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not upload this sound.'))
    } finally {
      setUploading(false)
      setUploadProgress(null)
    }
  }

  async function handleFileSelection(file: File | null) {
    if (!file) {
      return
    }

    const validationId = ++fileValidationIdRef.current
    setSelectedFile(null)
    setDurationMs(null)
    setErrorMessage(null)
    setValidatingFile(true)
    try {
      validateSoundFile(file, 1)
      const fileDurationMs = await readSoundDuration(file)
      validateSoundFile(file, fileDurationMs)
      if (validationId === fileValidationIdRef.current) {
        setSelectedFile(file)
        setDurationMs(fileDurationMs)
      }
    } catch (error) {
      if (validationId === fileValidationIdRef.current) {
        setErrorMessage(errorMessageFrom(error, 'This audio file cannot be uploaded.'))
      }
    } finally {
      if (validationId === fileValidationIdRef.current) {
        setValidatingFile(false)
      }
    }
  }

  async function handlePlay(clip: SoundClip) {
    if (!user) {
      return
    }

    playClip(clip)
    try {
      const eventId = await publishSoundPlayback(user, clip.id, clientId)
      window.setTimeout(() => {
        void deleteSoundPlaybackEvent(eventId).catch((error: unknown) => {
          if (mountedRef.current) {
            setErrorMessage(errorMessageFrom(error, 'Could not clean up a playback event.'))
          } else {
            console.error('Could not clean up a soundboard playback event.', error)
          }
        })
      }, PLAYBACK_EVENT_LIFETIME_MS)
    } catch (error) {
      setErrorMessage(
        `This clip played locally, but the shared playback signal failed: ${errorMessageFrom(error, 'unknown error')}`,
      )
    }
  }

  async function handleDelete(clip: SoundClip) {
    if (deletingId) {
      return
    }

    setErrorMessage(null)
    setDeletingId(clip.id)
    if (activeClipIdRef.current === clip.id) {
      activeAudioRef.current?.pause()
      activeAudioRef.current = null
      activeClipIdRef.current = null
      setPlayingId(null)
    }

    try {
      await deleteSoundClip(clip)
      if (editingClip?.id === clip.id) {
        setEditingClip(null)
      }
      clipAudioVersionsRef.current.delete(clip.id)
      clipUrlCacheRef.current.delete(clip.id)
      resolvedClipUrlsRef.current.delete(clip.id)
      setClipUrls((current) => {
        const next = { ...current }
        delete next[clip.id]
        return next
      })
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not delete this sound.'))
    } finally {
      setDeletingId(null)
    }
  }

  function handleEditSaved(clip: SoundClip, audioReplaced: boolean) {
    setEditingClip(null)
    if (audioReplaced && activeClipIdRef.current === clip.id) {
      activeAudioRef.current?.pause()
      activeAudioRef.current = null
      activeClipIdRef.current = null
      setPlayingId(null)
    }
  }

  function handleSoundboardVolumeChange(volume: number) {
    soundboardVolumeRef.current = volume
    setSoundboardVolume(volume)
    if (activeAudioRef.current) {
      activeAudioRef.current.volume = volume / 100
    }
    if (!soundboardVolumeStorageKey) {
      return
    }

    try {
      window.localStorage.setItem(soundboardVolumeStorageKey, String(volume))
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not save soundboard volume.'))
    }
  }

  return (
    <section className="soundboard-panel" aria-label="Shared soundboard">
      <header className="soundboard-header">
        <div>
          <div className="soundboard-eyebrow"><span className="status-dot" /> THE BOARD</div>
          <h2>Soundboard</h2>
        </div>
        <div className="panel-header-meta">
          <span className="soundboard-note">Shared with the room</span>
          <button
            aria-controls="soundboard-panel-content"
            aria-expanded={panelExpanded}
            aria-label={panelExpanded ? 'Collapse Soundboard' : 'Expand Soundboard'}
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

      <div className="soundboard-content" hidden={!panelExpanded} id="soundboard-panel-content">
        <label className="soundboard-volume-control">
          <span>Sound volume</span>
          <input
            aria-label="Soundboard playback volume"
            max="100"
            min="0"
            onChange={(event) => handleSoundboardVolumeChange(Number(event.currentTarget.value))}
            type="range"
            value={soundboardVolume}
          />
          <output>{soundboardVolume}%</output>
        </label>
        {subscriptionError && (
          <p className="soundboard-error" role="alert">
            Could not load the soundboard: {subscriptionError}
          </p>
        )}
        {storageConfigurationError && (
          <p className="soundboard-error" role="alert">{storageConfigurationError}</p>
        )}
        {errorMessage && <p className="soundboard-error" role="alert">{errorMessage}</p>}

        <div className="soundboard-grid" aria-live="polite" aria-busy={loading}>
          {loading && <p className="soundboard-empty">Loading shared sounds…</p>}
          {!loading && !subscriptionError && clips.length === 0 && (
            <p className="soundboard-empty">No sound bites yet. Add the first one.</p>
          )}
          {clips.map((clip) => (
            <article className="soundboard-card" key={clip.id}>
              <button
                className={`soundboard-play${playingId === clip.id ? ' is-playing' : ''}`}
                disabled={!clipUrls[clip.id] || deletingId !== null}
                onClick={() => void handlePlay(clip)}
                type="button"
              >
                <span className="soundboard-emoji" aria-hidden="true">{clip.emoji || '🔊'}</span>
                <strong>{clip.name}</strong>
                <span className="soundboard-duration">{formatDuration(clip.durationMs)}</span>
                <span className="soundboard-play-hint">
                  {playingId === clip.id
                    ? 'Playing…'
                    : clipUrls[clip.id] ? 'Play' : 'Loading audio…'}
                </span>
              </button>
              <div className="soundboard-card-actions">
                <button
                  className="soundboard-edit"
                  disabled={deletingId !== null}
                  onClick={() => setEditingClip(clip)}
                  type="button"
                >
                  Edit
                </button>
                <button
                  aria-label={`Delete ${clip.name} from the soundboard`}
                  className="soundboard-delete"
                  disabled={deletingId !== null}
                  onClick={() => void handleDelete(clip)}
                  type="button"
                >
                  {deletingId === clip.id ? 'Removing…' : 'Remove'}
                </button>
              </div>
            </article>
          ))}
        </div>

        {editingClip && (
          <SoundClipEditor
            clip={editingClip}
            onCancel={() => setEditingClip(null)}
            onSaved={(audioReplaced) => handleEditSaved(editingClip, audioReplaced)}
          />
        )}

        <form className="soundboard-uploader" onSubmit={(event) => void handleUpload(event)}>
          <div className="soundboard-form-heading">
            <h3>Add a sound bite</h3>
            <span>Up to 5 seconds · 512 KiB max</span>
          </div>
          <div className="soundboard-audio-picker">
            <input
              accept="audio/mpeg,audio/ogg,audio/webm,audio/mp4,audio/wav,audio/x-wav,audio/aac"
              className="soundboard-file-input"
              disabled={uploading || validatingFile}
              onChange={(event) => {
                void handleFileSelection(event.currentTarget.files?.[0] ?? null)
                event.currentTarget.value = ''
              }}
              ref={fileInputRef}
              type="file"
            />
            <button
              className="soundboard-choose-button"
              disabled={uploading || validatingFile}
              onClick={() => fileInputRef.current?.click()}
              type="button"
            >
              {validatingFile ? 'Checking audio…' : 'Choose audio file'}
            </button>
          </div>
          <p className="soundboard-upload-hint">
            Supported: MP3, OGG, WebM, MP4, WAV, AAC
          </p>

          {selectedFile && durationMs !== null && (
            <div className="soundboard-selected-file">
              <span>
                {selectedFile.name} · {formatDuration(durationMs)} · {formatBytes(selectedFile.size)}
              </span>
              <button
                disabled={uploading}
                onClick={() => {
                  fileValidationIdRef.current += 1
                  setSelectedFile(null)
                  setDurationMs(null)
                  if (fileInputRef.current) {
                    fileInputRef.current.value = ''
                  }
                }}
                type="button"
              >
                Remove
              </button>
            </div>
          )}
          {uploadProgress !== null && (
            <div className="soundboard-progress" role="status">
              <span>Uploading… {uploadProgress}%</span>
              <progress max="100" value={uploadProgress} />
            </div>
          )}

          <div className="soundboard-fields">
            <label>
              <span>Name</span>
              <input
                maxLength={MAX_SOUND_NAME_LENGTH}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder="e.g. Dramatic pause"
                required
                value={name}
              />
            </label>
            <EmojiSelector
              disabled={uploading}
              id="new-sound-emoji"
              label="Emoji"
              onChange={setEmoji}
              value={emoji}
            />
          </div>

          <div className="soundboard-submit-row">
            <button
              className="soundboard-submit"
              disabled={
                uploading
                || validatingFile
                || !selectedFile
                || durationMs === null
                || !name.trim()
              }
              type="submit"
            >
              {uploading ? 'Uploading…' : 'Add to board'}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}

function formatDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)}s`
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KiB`
}

function errorMessageFrom(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function loadSoundboardVolume(uid: string | undefined) {
  if (!uid || typeof window === 'undefined') {
    return { volume: 100, error: null }
  }

  try {
    const savedVolume = window.localStorage.getItem(
      `${SOUNDBOARD_VOLUME_STORAGE_KEY}:${uid}`,
    )
    return { volume: parseSoundboardVolume(savedVolume), error: null }
  } catch (error) {
    return {
      volume: 100,
      error: errorMessageFrom(error, 'Could not load soundboard volume.'),
    }
  }
}

function parseSoundboardVolume(savedVolume: string | null): number {
  const parsedVolume = savedVolume === null ? 100 : Number(savedVolume)
  if (!Number.isFinite(parsedVolume)) {
    throw new Error('Saved soundboard volume has an unexpected format.')
  }
  return Math.min(100, Math.max(0, parsedVolume))
}
