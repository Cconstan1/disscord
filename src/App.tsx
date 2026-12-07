import { useState } from 'react'
import { CallPanel } from './components/CallPanel.tsx'
import { ChatPanel } from './components/ChatPanel.tsx'
import { Soundboard } from './components/Soundboard.tsx'
import { useAuth } from './hooks/useAuth.ts'

function App() {
  const { user, signOut } = useAuth()
  const [signOutError, setSignOutError] = useState<string | null>(null)

  async function handleSignOut() {
    setSignOutError(null)
    try {
      await signOut()
    } catch (error) {
      setSignOutError(
        error instanceof Error ? error.message : 'Could not sign out.',
      )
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
          <button className="sign-out-button" onClick={handleSignOut} type="button">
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
        {signOutError && <p className="action-error" role="alert">{signOutError}</p>}
      </section>

      <CallPanel />
      <ChatPanel />
      <Soundboard />

      <footer className="footer">
        <span>MADE FOR PHILOSOPHY NIGHT</span>
        <span>NOT A PLACE FOR FINAL ANSWERS</span>
      </footer>
    </main>
  )
}

export default App
