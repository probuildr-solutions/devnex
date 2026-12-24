// The radar behind the window and the loading screen.
import { Wordmark } from './Hud.tsx'
import { NexusMark, type Studio } from './HudIcons.tsx'

/** A repeatable scatter, so the lines do not jump about between renders. */
const scatter = (i: number, salt: number) => ((i * 73 + salt * 41) % 101) / 101

/** One moving line: where it starts, how long it is and how fast it goes. */
const streak = (i: number, extra: React.CSSProperties = {}): React.CSSProperties => ({
  width: `${70 + scatter(i, 3) * 190}px`,
  animationDuration: `calc(${(7 + scatter(i, 5) * 9).toFixed(2)}s * var(--pace))`,
  animationDelay: `-${(scatter(i, 7) * 14).toFixed(2)}s`,
  opacity: 0.45 + scatter(i, 9) * 0.55,
  ...extra,
})

const COMMANDS = ['$ ssh deploy@host', '$ ls -la /var/log', '$ tail -f app.log', 'drwxr-xr-x  releases', '$ systemctl status', 'sftp> put build.tar', '$ df -h', '-rw-r--r--  .env', '$ journalctl -u api', 'sftp> get dump.sql', '$ ps aux | grep node', 'total 48']

/** What moves behind the radar says which studio this is. It is decoration: none of it is real traffic. */
function Flow({ studio }: { studio: Studio }) {
  if (studio === 'data') {
    // Rows of records streaming through.
    return (
      <div className="flow flow-data">
        {Array.from({ length: 22 }, (_, i) => <span key={i} className="flow-line" style={streak(i, { top: `${((i + scatter(i, 1) * 0.6) * 100) / 22}%` })} />)}
      </div>
    )
  }
  if (studio === 'api') {
    // Requests going out one way, replies coming back the other.
    return (
      <div className="flow flow-api">
        {Array.from({ length: 8 }, (_, lane) => (
          <div key={lane} className="flow-lane" style={{ top: `${8 + lane * 11.5}%` }}>
            <span className="flow-line flow-out" style={streak(lane)} />
            <span className="flow-line flow-back" style={streak(lane + 8)} />
          </div>
        ))}
      </div>
    )
  }
  // Terminal output scrolling up both sides.
  return (
    <div className="flow flow-shell">
      {[4, 19, 70, 85].map((left, column) => (
        <div key={left} className="flow-column" style={{ left: `${left}%`, animationDuration: `calc(${26 + column * 7}s * var(--pace))` }}>
          {/* Twice over, so the scroll has no seam. */}
          {[0, 1].map((copy) => (
            <div key={copy}>
              {Array.from({ length: 24 }, (_, i) => <p key={i} style={{ opacity: 0.25 + scatter(i, column) * 0.75 }}>{COMMANDS[(i * 5 + column * 3) % COMMANDS.length]}</p>)}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function Backdrop({ busy, studio }: { busy: boolean; studio: Studio }) {
  return (
    <div aria-hidden className="scene" data-busy={busy || undefined}>
      <Flow studio={studio} />
      <div className="scene-radar">
        <div className="scene-beam" />
        <svg viewBox="-500 -500 1000 1000" fill="none" stroke="currentColor">
          {[120, 240, 360, 480].map((r) => <circle key={r} r={r} />)}
          <circle r="420" strokeWidth="14" strokeDasharray="1 21" />
          <path d="M-500 0H500M0-500V500" strokeDasharray="4 8" />
          <path d="M-60-60h-30v30M60-60h30v30M-60 60h-30v-30M60 60h30v-30" strokeWidth="2" />
        </svg>
      </div>
      <div className="scene-scan" />
    </div>
  )
}

/** The loading screen: the reactor with only its core turning. */
export function Boot() {
  return (
    <div aria-hidden className="boot">
      <div className="boot-core">
        <svg viewBox="-100 -100 200 200" className="reactor-art" fill="none" stroke="currentColor">
          <circle className="spin-cw" style={{ animationDuration: '14s' }} r="94" strokeWidth="4" strokeDasharray="1 8.8" opacity=".5" />
          <circle className="spin-ccw" style={{ animationDuration: '5s' }} r="60" strokeWidth="2" strokeDasharray="70 55.7" opacity=".8" />
          <circle r="76" opacity=".2" />
          {/* How far loading has come. */}
          <circle className="boot-arc" r="76" strokeWidth="5" pathLength={100} strokeDasharray="100" transform="rotate(-90)" />
          <circle className="pulse" r="44" />
          <circle r="44" opacity=".5" />
        </svg>
        <NexusMark className="reactor-heart" />
      </div>
      <Wordmark className="h-9" />
      <p className="boot-label">Loading</p>
    </div>
  )
}
