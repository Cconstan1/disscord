import { useState } from 'react'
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
    <main className="page-shell">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="Disscord home">
          <span className="brand-mark" aria-hidden="true">d</span>
          <span>disscord</span>
        </a>
        <div className="account-controls">
          <span className="account-email">{user?.email}</span>
          <button className="sign-out-button" onClick={handleSignOut} type="button">
            Sign out
          </button>
        </div>
      </header>

      <section className="welcome" id="home">
        <div className="eyebrow"><span className="status-dot" /> PHILOSOPHY NIGHT</div>
        <h1>Good ideas.<br /><span>Questionable sound effects.</span></h1>
        <p className="tagline">Talks cheap. Soundbites aren't.</p>
        <div className="setup-notice" role="status">
          <span className="notice-icon" aria-hidden="true">✦</span>
          <div>
            <strong>You're through the door.</strong>
            <p>Persistent chat and the shared soundboard are live. Voice/video is next.</p>
          </div>
        </div>
        {signOutError && <p className="action-error" role="alert">{signOutError}</p>}
      </section>

      <ChatPanel />
      <Soundboard />

      <section className="feature-grid" aria-label="Philosophy Night features">
        <article className="feature-card">
          <span className="feature-icon" aria-hidden="true">◉</span>
          <div className="feature-label">THE CALL</div>
          <h2>Six seats, one stage.</h2>
          <p>Video, voice, and screen sharing for the whole group.</p>
        </article>
        <article className="feature-card">
          <span className="feature-icon" aria-hidden="true">▤</span>
          <div className="feature-label">THE THREAD</div>
          <h2>Keep the good bits.</h2>
          <p>Persistent chat for links, images, and the occasional meme.</p>
        </article>
        <article className="feature-card">
          <span className="feature-icon" aria-hidden="true">♫</span>
          <div className="feature-label">THE BOARD</div>
          <h2>Sound bites, on demand.</h2>
          <p>Shared clips for perfectly timed interruptions.</p>
        </article>
      </section>

      <footer className="footer">
        <span>MADE FOR PHILOSOPHY NIGHT</span>
        <span>NOT A PLACE FOR FINAL ANSWERS</span>
      </footer>
    </main>
  )
}

export default App
