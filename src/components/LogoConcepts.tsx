import './LogoConcepts.css'

const concepts = [
  {
    name: 'Signal Bloom',
    className: 'signal-bloom',
    description: 'Conversations branching out into something unexpected.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <path d="M36 9c-8 9-8 16 0 23 8-7 8-14 0-23Z" />
        <path d="M17 28c3 12 9 16 19 14-1-11-7-16-19-14Z" />
        <path d="M55 28c-12-2-18 3-19 14 10 2 16-2 19-14Z" />
        <path d="M29 43h14l-7 17-7-17Z" />
      </svg>
    ),
  },
  {
    name: 'Campfire Channel',
    className: 'campfire-channel',
    description: 'A warm place to gather, share stories, and riff.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <path d="M36 10c2 11-7 13-7 22-4-4-5-8-4-12-9 8-13 16-10 25 3 10 11 15 21 15s19-6 21-16c2-9-3-18-14-26 1 7-1 11-5 14 1-9-1-15-2-22Z" />
        <path className="mark-cutout" d="M37 34c1 6-4 8-4 12-3-2-3-5-2-7-5 4-6 9-4 13 2 4 5 6 9 6s8-3 9-7c1-5-2-9-7-13 0 3-1 5-2 6 0-4 0-7 1-10Z" />
        <path className="mark-detail" d="m22 60 10-7m8 7-10-7m7 7 11-8" />
      </svg>
    ),
  },
  {
    name: 'Orbit Rooms',
    className: 'orbit-rooms',
    description: 'A little room for your people, with room to grow.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <ellipse cx="36" cy="36" rx="27" ry="13" transform="rotate(-32 36 36)" />
        <rect x="25" y="25" width="22" height="22" rx="6" />
        <circle cx="36" cy="36" r="3" />
        <circle className="mark-satellite" cx="56" cy="17" r="4" />
      </svg>
    ),
  },
  {
    name: 'Soundwave Kite',
    className: 'soundwave-kite',
    description: 'Voice chat with a little lift and a lot of momentum.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <path d="m36 8 24 24-24 32L12 32 36 8Z" />
        <path className="mark-cutout" d="M23 32h5m5-7v14m6-19v24m6-18v12m5-8v4" />
        <path className="mark-detail" d="M36 64v5l-5-4" />
      </svg>
    ),
  },
  {
    name: 'Pixel Portal',
    className: 'pixel-portal',
    description: 'An unmistakable doorway into your favorite corner.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <path d="M14 60V29h9V19h10v9h7V17h10v10h8v33H14Z" />
        <path className="mark-cutout" d="M27 60V39h18v21" />
        <path className="mark-detail" d="M36 34v-5m0 12v-2m-5-3h-2m12 0h-2" />
      </svg>
    ),
  },
  {
    name: 'Open Mind',
    className: 'open-mind',
    description: 'A thoughtful profile with an orbit of new ideas.',
    mark: (
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <path
          className="mind-profile"
          d="M43 5C29 5 20 15 20 28c0 5-2 9-5 12l-5 5 6 3-1 4 5 3-2 3 4 4v4c0 3 2 5 6 5h16v-8c8-2 15-8 19-16 4-8 5-18 1-27C60 10 53 5 43 5Z"
        />
        <ellipse className="mind-orbit" cx="41" cy="27" rx="17" ry="7" transform="rotate(-32 41 27)" />
        <ellipse className="mind-orbit" cx="41" cy="27" rx="17" ry="7" transform="rotate(32 41 27)" />
        <ellipse className="mind-orbit" cx="41" cy="27" rx="17" ry="7" transform="rotate(90 41 27)" />
        <circle className="mind-core" cx="41" cy="27" r="3.5" />
      </svg>
    ),
  },
]

export function LogoConcepts() {
  return (
    <section className="logo-concepts" aria-labelledby="logo-concepts-title">
      <div className="logo-concepts-heading">
        <div className="feature-label">VISUAL DIRECTIONS</div>
        <h2 id="logo-concepts-title">Six ways to show up.</h2>
        <p>Distinct starting points for a friendly place to talk and play.</p>
      </div>
      <div className="logo-concept-grid">
        {concepts.map((concept, index) => (
          <article className={`logo-concept-card ${concept.className}`} key={concept.name}>
            <div className="logo-concept-preview">
              <div className="logo-concept-mark">{concept.mark}</div>
              <span className="logo-concept-wordmark">PHILOSOPHY<br />NIGHT</span>
            </div>
            <div className="logo-concept-copy">
              <span className="logo-concept-number">{String(index + 1).padStart(2, '0')}</span>
              <div>
                <h3>{concept.name}</h3>
                <p>{concept.description}</p>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
