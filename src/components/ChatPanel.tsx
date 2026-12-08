import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { getDownloadURL, ref } from 'firebase/storage'
import {
  deleteChatMessage,
  MAX_CHAT_TEXT_LENGTH,
  sendChatMessage,
  subscribeToChatMessages,
  validateChatImage,
  type ChatMessage,
} from '../lib/chat.ts'
import { db, storage } from '../lib/firebase.ts'
import { useAuth } from '../hooks/useAuth.ts'
import './ChatPanel.css'

export function ChatPanel() {
  const { user, preferredDisplayName } = useAuth()
  const [panelExpanded, setPanelExpanded] = useState(true)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(db !== null)
  const [draft, setDraft] = useState('')
  const [selectedImage, setSelectedImage] = useState<File | null>(null)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [subscriptionError, setSubscriptionError] = useState<string | null>(
    () => db ? null : 'Firebase Firestore is not configured.',
  )
  const fileInputRef = useRef<HTMLInputElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!db) {
      return
    }

    return subscribeToChatMessages(
      (nextMessages) => {
        setMessages(nextMessages)
        setLoading(false)
        setSubscriptionError(null)
      },
      (error) => {
        setSubscriptionError(error.message)
        setLoading(false)
      },
    )
  }, [])

  useEffect(() => {
    const feed = feedRef.current
    if (feed) {
      feed.scrollTop = feed.scrollHeight
    }
  }, [messages])

  function chooseImage(file: File | null) {
    if (!file) {
      return
    }

    try {
      validateChatImage(file)
      setSelectedImage(file)
      setErrorMessage(null)
    } catch (error) {
      setSelectedImage(null)
      setErrorMessage(errorMessageFrom(error, 'This image cannot be uploaded.'))
    }
  }

  async function handleSend(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!user || sending || (!draft.trim() && !selectedImage)) {
      return
    }

    setErrorMessage(null)
    setSending(true)
    setUploadProgress(selectedImage ? 0 : null)
    try {
      await sendChatMessage(
        user,
        draft,
        selectedImage ?? undefined,
        setUploadProgress,
        preferredDisplayName,
      )
      setDraft('')
      setSelectedImage(null)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not send this message.'))
    } finally {
      setSending(false)
      setUploadProgress(null)
    }
  }

  async function handleDelete(message: ChatMessage) {
    if (!user || message.authorUid !== user.uid || deletingId) {
      return
    }

    setErrorMessage(null)
    setDeletingId(message.id)
    try {
      await deleteChatMessage(user, message)
    } catch (error) {
      setErrorMessage(errorMessageFrom(error, 'Could not delete this message.'))
    } finally {
      setDeletingId(null)
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const imageItem = Array.from(event.clipboardData.items).find(
      (item) => item.kind === 'file' && item.type.startsWith('image/'),
    )
    const file = imageItem?.getAsFile()
    if (file) {
      event.preventDefault()
      chooseImage(file)
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === 'Enter'
      && !event.shiftKey
      && !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      void handleSend()
    }
  }

  return (
    <section className="chat-panel" aria-label="Philosophy Night group chat">
      <header className="chat-header">
        <div>
          <div className="chat-eyebrow"><span className="status-dot" /> THE THREAD</div>
          <h2>Group chat</h2>
        </div>
        <div className="panel-header-meta">
          <span className="chat-retention">History stays here</span>
          <button
            aria-controls="chat-panel-feed chat-panel-composer"
            aria-expanded={panelExpanded}
            aria-label={panelExpanded ? 'Collapse Group chat' : 'Expand Group chat'}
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

      <div
        className="chat-feed"
        aria-live="polite"
        aria-busy={loading}
        hidden={!panelExpanded}
        id="chat-panel-feed"
        ref={feedRef}
      >
        {loading && <p className="chat-empty">Loading the conversation…</p>}
        {!loading && !subscriptionError && messages.length === 0 && (
          <p className="chat-empty">It’s quiet in here. Start the conversation.</p>
        )}
        {subscriptionError && (
          <p className="chat-error" role="alert">
            Could not load chat: {subscriptionError}
          </p>
        )}
        {messages.map((message) => (
          <article className="chat-message" key={message.id}>
            <div className="chat-message-heading">
              <strong>{message.authorName}</strong>
              <time dateTime={message.createdAt?.toDate().toISOString()}>
                {formatTimestamp(message.createdAt)}
              </time>
              {user?.uid === message.authorUid && (
                <button
                  aria-label={`Delete message from ${message.authorName}`}
                  className="chat-delete-button"
                  disabled={deletingId !== null}
                  onClick={() => void handleDelete(message)}
                  type="button"
                >
                  {deletingId === message.id ? 'Deleting…' : 'Delete'}
                </button>
              )}
            </div>
            {message.text && (
              <p className="chat-message-text">{renderMessageText(message.text)}</p>
            )}
            {message.attachmentPath && (
              <ChatAttachment path={message.attachmentPath} />
            )}
          </article>
        ))}
      </div>

      <form
        className="chat-composer"
        hidden={!panelExpanded}
        id="chat-panel-composer"
        onSubmit={(event) => void handleSend(event)}
      >
        {errorMessage && <p className="chat-error" role="alert">{errorMessage}</p>}
        {selectedImage && (
          <div className="chat-file-chip">
            <span>{selectedImage.name} · {formatBytes(selectedImage.size)}</span>
            <button
              aria-label="Remove attached image"
              disabled={sending}
              onClick={() => {
                setSelectedImage(null)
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
          <div className="chat-upload-progress" role="status">
            <span>Uploading image… {uploadProgress}%</span>
            <progress max="100" value={uploadProgress} />
          </div>
        )}
        <label className="chat-input-label" htmlFor="chat-message-input">
          Message
        </label>
        <textarea
          id="chat-message-input"
          maxLength={MAX_CHAT_TEXT_LENGTH}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={handleComposerKeyDown}
          onPaste={handlePaste}
          placeholder="Add a thought to the conversation…"
          value={draft}
          rows={3}
        />
        <div className="chat-composer-footer">
          <div className="chat-composer-tools">
            <input
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="chat-file-input"
              onChange={(event) => {
                chooseImage(event.currentTarget.files?.[0] ?? null)
                event.currentTarget.value = ''
              }}
              ref={fileInputRef}
              type="file"
            />
            <button
              className="chat-attach-button"
              disabled={sending || selectedImage !== null}
              onClick={() => fileInputRef.current?.click()}
              type="button"
            >
              Attach image
            </button>
            <span className="chat-hint">Enter to send · Shift+Enter for a new line</span>
          </div>
          <div className="chat-send-controls">
            <span className="chat-character-count">
              {draft.length}/{MAX_CHAT_TEXT_LENGTH}
            </span>
            <button
              className="chat-send-button"
              disabled={sending || (!draft.trim() && !selectedImage)}
              type="submit"
            >
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      </form>
    </section>
  )
}

function ChatAttachment({ path }: { path: string }) {
  const [result, setResult] = useState<{ path: string; url?: string; error?: string } | null>(null)
  const currentResult = result?.path === path ? result : null

  useEffect(() => {
    if (!storage) {
      return
    }

    let active = true
    getDownloadURL(ref(storage, path))
      .then((url) => {
        if (active) {
          setResult({ path, url })
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setResult({
            path,
            error: errorMessageFrom(error, 'Could not load this image.'),
          })
        }
      })

    return () => {
      active = false
    }
  }, [path])

  if (!currentResult) {
    return <p className="chat-attachment-status">Loading image…</p>
  }
  if (currentResult.error) {
    return <p className="chat-attachment-status" role="status">{currentResult.error}</p>
  }

  return (
    <a
      className="chat-attachment-link"
      href={currentResult.url}
      rel="noreferrer"
      target="_blank"
    >
      <img alt="Image attachment" className="chat-attachment" src={currentResult.url} />
    </a>
  )
}

function renderMessageText(text: string) {
  const urlPattern = /https?:\/\/[^\s]+/g
  const content: ReactNode[] = []
  let currentIndex = 0
  let match: RegExpExecArray | null

  while ((match = urlPattern.exec(text)) !== null) {
    const matchedUrl = match[0]
    const { url, punctuation } = splitTrailingPunctuation(matchedUrl)
    if (!url) {
      continue
    }

    if (match.index > currentIndex) {
      content.push(text.slice(currentIndex, match.index))
    }
    content.push(
      <a href={url} key={`${match.index}-${url}`} rel="noreferrer" target="_blank">
        {url}
      </a>,
    )
    if (punctuation) {
      content.push(punctuation)
    }
    currentIndex = match.index + matchedUrl.length
  }

  if (currentIndex < text.length) {
    content.push(text.slice(currentIndex))
  }

  return content
}

function splitTrailingPunctuation(value: string): { url: string; punctuation: string } {
  const match = value.match(/[.,!?;:)\]}]+$/)
  if (!match) {
    return { url: value, punctuation: '' }
  }
  return {
    url: value.slice(0, -match[0].length),
    punctuation: match[0],
  }
}

function formatTimestamp(timestamp: ChatMessage['createdAt']): string {
  if (!timestamp) {
    return 'Sending…'
  }
  return timestamp.toDate().toLocaleString([], {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function errorMessageFrom(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}
