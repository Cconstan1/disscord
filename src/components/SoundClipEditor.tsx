import { useRef, useState, type FormEvent } from 'react'
import {
  editSoundClip,
  MAX_SOUND_BYTES,
  MAX_SOUND_NAME_LENGTH,
  validateSoundFile,
  type SoundClip,
} from '../lib/soundboard.ts'
import { readSoundDuration } from '../lib/audio.ts'
import { EmojiSelector } from './EmojiSelector.tsx'

type SoundClipEditorProps = {
  clip: SoundClip
  onCancel: () => void
  onSaved: (audioReplaced: boolean) => void
}

export function SoundClipEditor({
  clip,
  onCancel,
  onSaved,
}: SoundClipEditorProps) {
  const [name, setName] = useState(clip.name)
  const [emoji, setEmoji] = useState(clip.emoji)
  const [replacement, setReplacement] = useState<File | null>(null)
  const [replacementDurationMs, setReplacementDurationMs] = useState<number | null>(null)
  const [checkingFile, setCheckingFile] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const validationIdRef = useRef(0)

  async function handleFileSelection(file: File | null) {
    if (!file) {
      return
    }

    const validationId = ++validationIdRef.current
    setReplacement(null)
    setReplacementDurationMs(null)
    setCheckingFile(true)
    setErrorMessage(null)
    try {
      validateSoundFile(file, 1)
      const durationMs = await readSoundDuration(file)
      validateSoundFile(file, durationMs)
      if (validationId === validationIdRef.current) {
        setReplacement(file)
        setReplacementDurationMs(durationMs)
      }
    } catch (error) {
      if (validationId === validationIdRef.current) {
        setErrorMessage(errorMessageFrom(error, 'This audio file cannot be used.'))
      }
    } finally {
      if (validationId === validationIdRef.current) {
        setCheckingFile(false)
      }
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || (replacement && replacementDurationMs === null)) {
      return
    }

    setErrorMessage(null)
    setSaving(true)
    setUploadProgress(replacement ? 0 : null)
    try {
      await editSoundClip(
        clip,
        name,
        emoji,
        replacement && replacementDurationMs !== null
          ? { file: replacement, durationMs: replacementDurationMs }
          : undefined,
        setUploadProgress,
      )
      onSaved(replacement !== null)
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not save this soundbite.'))
    } finally {
      setSaving(false)
      setUploadProgress(null)
    }
  }

  return (
    <form className="soundboard-editor" onSubmit={(event) => void handleSave(event)}>
      <div className="soundboard-form-heading">
        <div>
          <h3>Edit sound bite</h3>
          <span>Changes are shared with everyone.</span>
        </div>
        <button
          aria-label="Close soundbite editor"
          className="soundboard-editor-close"
          disabled={saving}
          onClick={onCancel}
          type="button"
        >
          Close
        </button>
      </div>

      {errorMessage && <p className="soundboard-error" role="alert">{errorMessage}</p>}

      <div className="soundboard-editor-fields">
        <label>
          <span>Name</span>
          <input
            disabled={saving}
            maxLength={MAX_SOUND_NAME_LENGTH}
            onChange={(event) => setName(event.currentTarget.value)}
            required
            value={name}
          />
        </label>
        <EmojiSelector
          disabled={saving}
          id={`edit-sound-emoji-${clip.id}`}
          label="Emoji"
          onChange={setEmoji}
          value={emoji}
        />
      </div>

      <div className="soundboard-replacement">
        <div>
          <strong>Audio clip</strong>
          <p>
            {replacement && replacementDurationMs !== null
              ? `${replacement.name} · ${formatDuration(replacementDurationMs)} · ${formatBytes(replacement.size)}`
              : `Current clip · ${formatDuration(clip.durationMs)} · ${formatBytes(clip.bytes)}`}
          </p>
        </div>
        <input
          accept="audio/mpeg,audio/ogg,audio/webm,audio/mp4,audio/wav,audio/x-wav,audio/aac"
          className="soundboard-file-input"
          disabled={saving || checkingFile}
          onChange={(event) => {
            void handleFileSelection(event.currentTarget.files?.[0] ?? null)
            event.currentTarget.value = ''
          }}
          ref={inputRef}
          type="file"
        />
        <button
          className="soundboard-choose-button"
          disabled={saving || checkingFile}
          onClick={() => inputRef.current?.click()}
          type="button"
        >
          {checkingFile ? 'Checking…' : 'Replace audio'}
        </button>
      </div>

      {uploadProgress !== null && (
        <div className="soundboard-progress" role="status">
          <span>Replacing audio… {uploadProgress}%</span>
          <progress max="100" value={uploadProgress} />
        </div>
      )}

      <div className="soundboard-editor-footer">
        <span>Max {formatBytes(MAX_SOUND_BYTES)} · 5 seconds</span>
        <div>
          <button
            className="soundboard-editor-cancel"
            disabled={saving}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="soundboard-submit"
            disabled={saving || checkingFile || !name.trim()}
            type="submit"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </form>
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
