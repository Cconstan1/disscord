import { lazy, Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { MAX_SOUND_EMOJI_LENGTH } from '../lib/soundboard.ts'
import './EmojiSelector.css'

const FullEmojiPicker = lazy(() => import('emoji-picker-react'))

type EmojiSelectorProps = {
  id: string
  label: string
  value: string
  onChange: (emoji: string) => void
  disabled?: boolean
}

export function EmojiSelector({
  id,
  label,
  value,
  onChange,
  disabled = false,
}: EmojiSelectorProps) {
  const [open, setOpen] = useState(false)
  const dialogId = `${id}-emoji-dialog`

  return (
    <div className="emoji-selector">
      <label htmlFor={id}>{label}</label>
      <div className="emoji-selector-controls">
        <input
          disabled={disabled}
          id={id}
          maxLength={MAX_SOUND_EMOJI_LENGTH}
          onChange={(event) => onChange(event.currentTarget.value)}
          value={value}
        />
        <button
          aria-controls={open ? dialogId : undefined}
          aria-expanded={open}
          aria-label={`Choose ${label.toLowerCase()}`}
          className="emoji-selector-trigger"
          disabled={disabled}
          onClick={() => setOpen(true)}
          type="button"
        >
          Choose emoji
        </button>
      </div>
      {open && createPortal(
        <div
          className="emoji-picker-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setOpen(false)
            }
          }}
        >
          <section
            aria-label={`Choose ${label.toLowerCase()}`}
            aria-modal="true"
            className="emoji-picker-dialog"
            id={dialogId}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setOpen(false)
              }
            }}
            role="dialog"
          >
            <header className="emoji-picker-heading">
              <strong>Choose an emoji</strong>
              <button
                aria-label="Close emoji picker"
                onClick={() => setOpen(false)}
                type="button"
              >
                Close
              </button>
            </header>
            <Suspense fallback={<p className="emoji-picker-loading">Loading emoji…</p>}>
              <FullEmojiPicker
                autoFocusSearch
                colorScheme="dark"
                height="min(70vh, 480px)"
                lazyLoadEmojis
                onEmojiClick={(selection) => {
                  onChange(selection.emoji)
                  setOpen(false)
                }}
                searchPlaceholder="Search all emojis"
                width="100%"
              />
            </Suspense>
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}
