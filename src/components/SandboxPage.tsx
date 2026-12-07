import { LogoConcepts } from './LogoConcepts.tsx'

export function SandboxPage() {
  return (
    <main className="page-shell sandbox-page">
      <header className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="Disscord home">
          <span className="brand-mark" aria-hidden="true">d</span>
          <span>disscord</span>
        </a>
        <span className="topbar-note">SANDBOX</span>
      </header>

      <section className="sandbox-roadmap" aria-labelledby="sandbox-roadmap-title">
        <div className="sandbox-roadmap-heading">
          <div className="feature-label">IN THE WORKS</div>
          <h2 id="sandbox-roadmap-title">What’s coming next</h2>
          <p>We’re building and testing improvements. Here are a few things on our radar.</p>
        </div>
        <ul className="sandbox-roadmap-list">
          <li>A refreshed logo with a community-chat feel</li>
          <li>Camera background blur</li>
          <li>Monitor your own computer audio</li>
          <li>Noise reduction to quiet typing and other background sounds</li>
          <li>A live volume meter and microphone level check</li>
          <li>
            Exploring a native desktop app for more audio options, with cross-platform
            development and testing ahead
          </li>
        </ul>
      </section>

      <LogoConcepts />

      <footer className="footer">
        <span>MADE FOR PHILOSOPHY NIGHT</span>
        <span>NOT A PLACE FOR FINAL ANSWERS</span>
      </footer>
    </main>
  )
}
