import { useState, type FormEvent } from 'react'
import { CallPanel } from './components/CallPanel.tsx'
import { ChatPanel } from './components/ChatPanel.tsx'
import { Soundboard } from './components/Soundboard.tsx'
import { useAuth } from './hooks/useAuth.ts'

function App() {
  const { user, signInWithGoogle, signOut } = useAuth()
  const [accountActionError, setAccountActionError] = useState<string | null>(null)
  const [accountActionBusy, setAccountActionBusy] = useState(false)

  async function handleSignOut() {
    setAccountActionError(null)
    setAccountActionBusy(true)
    try {
      await signOut()
    } catch (error) {
      setAccountActionError(
        error instanceof Error ? error.message : 'Could not sign out.',
      )
    } finally {
      setAccountActionBusy(false)
    }
  }

  async function handleSwitchAccount() {
    setAccountActionError(null)
    setAccountActionBusy(true)
    try {
      await signInWithGoogle()
    } catch (error) {
      setAccountActionError(
        error instanceof Error ? error.message : 'Could not switch accounts.',
      )
    } finally {
      setAccountActionBusy(false)
    }
  }

  return (
    <main className="page-shell" id="home">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="Disscord home">
          <span className="brand-mark" aria-hidden="true">d</span>
          <span>disscord</span>
        </a>
        <div className="account-controls">
          <a className="sandbox-link" href={`${import.meta.env.BASE_URL}sandbox`}>
            Sandbox
          </a>
          <span className="account-email">{user?.email}</span>
          <ProfileSettings key={user?.uid} />
          <button
            className="sign-out-button"
            disabled={accountActionBusy}
            onClick={handleSwitchAccount}
            type="button"
          >
            Switch account
          </button>
          <button
            className="sign-out-button"
            disabled={accountActionBusy}
            onClick={handleSignOut}
            type="button"
          >
            Sign out
          </button>
        </div>
      </header>

      <section className="welcome">
        <div className="eyebrow"><span className="status-dot" /> PHILOSOPHY NIGHT</div>
        <h1>Good ideas.<br /><span>Questionable sound effects.</span></h1>
        <p className="tagline">Talks cheap. Soundbites aren't.</p>
        <div className="setup-notice" role="status">
          <span className="notice-icon" aria-hidden="true">✦</span>
          <div>
            <strong>You're through the door.</strong>
            <p>The peer-to-peer call, persistent chat, and shared soundboard are ready.</p>
          </div>
        </div>
        {accountActionError && <p className="action-error" role="alert">{accountActionError}</p>}
      </section>

      <CallPanel />
      <Soundboard />
      <ChatPanel />

      <footer className="footer">
        <span>MADE FOR PHILOSOPHY NIGHT</span>
        <span>NOT A PLACE FOR FINAL ANSWERS</span>
      </footer>
    </main>
  )
}

export default App

function ProfileSettings() {
  const { preferredDisplayName, savePreferredDisplayName } = useAuth()
  const [draft, setDraft] = useState(preferredDisplayName)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setSaved(false)
    setSaving(true)
    try {
      const normalizedName = draft.trim()
      await savePreferredDisplayName(normalizedName)
      setDraft(normalizedName)
      setSaved(true)
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : 'Could not save your display name.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="profile-settings">
      <summary className="sign-out-button profile-settings-trigger">Edit name</summary>
      <form className="profile-settings-form" onSubmit={(event) => void handleSubmit(event)}>
        <label htmlFor="preferred-display-name">Preferred display name</label>
        <input
          autoComplete="nickname"
          id="preferred-display-name"
          maxLength={80}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            setSaved(false)
          }}
          required
          value={draft}
        />
        <p className="profile-settings-description">
          Shown in calls and on new chat messages. Past messages keep their original name;
          this does not change your Google profile.
        </p>
        {error && <p className="profile-settings-error" role="alert">{error}</p>}
        {saved && <p className="profile-settings-saved" role="status">Display name saved.</p>}
        <button
          className="sign-out-button profile-settings-save"
          disabled={saving || !draft.trim() || draft.trim() === preferredDisplayName}
          type="submit"
        >
          {saving ? 'Saving…' : 'Save name'}
        </button>
      </form>
    </details>
  )
}
