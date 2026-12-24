// The see-through title bar (core, wordmark, where you are, window buttons) and the loader used
// while something is in progress.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { api } from './api.ts'
import { NexusMark } from './HudIcons.tsx'
import type { WindowAction } from '../../../../packages/contracts/ipc.ts'

const act = (action: WindowAction) => api.windowControl(action).catch(() => ({ maximized: false }))

/** D E V N E X as angular digital letters, each on a 12 by 18 grid. */
const LETTERS = [
  'M0 0H8L12 4V14L8 18H0Z',
  'M12 0H0V18H12M0 9H9',
  'M0 0V11L6 18L12 11V0',
  'M0 18V0L12 18V0',
  'M12 0H0V18H12M0 9H9',
  'M0 0L12 18M12 0L0 18',
]

/** The logo: every stroke is drawn double, a wide line with its middle cut out again. */
export function Wordmark({ className }: { className?: string }) {
  const mask = useId()
  const strokes = (stroke: string, width: number) => (
    <g fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="square">
      {LETTERS.map((d, i) => <path key={i} d={d} transform={`translate(${i * 17} 0)`} />)}
    </g>
  )
  return (
    <svg aria-hidden viewBox="-3 -3 103 24" className={className}>
      <mask id={mask} maskUnits="userSpaceOnUse" x="-3" y="-3" width="103" height="24">
        {strokes('white', 4.4)}
        {strokes('black', 1.8)}
      </mask>
      <rect x="-3" y="-3" width="51" height="24" fill="var(--text)" mask={`url(#${mask})`} />
      <rect x="48" y="-3" width="103" height="24" fill="var(--accent)" mask={`url(#${mask})`} />
    </svg>
  )
}

function BarButton({ label, danger, pressed, onClick, children }: { label: string; danger?: boolean; pressed?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className={`win-button ${danger ? 'win-close' : ''}`} aria-label={label} aria-pressed={pressed} title={label} onClick={onClick}>
      <svg aria-hidden viewBox="0 0 20 20" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="bevel">{children}</svg>
    </button>
  )
}

function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    let live = true
    // Maximizing and restoring both resize the page, so no message from the main process is needed.
    const read = () => void act('state').then((s) => live && setMaximized(s.maximized))
    read()
    window.addEventListener('resize', read)
    return () => { live = false; window.removeEventListener('resize', read) }
  }, [])
  return maximized
}

export interface MenuItem {
  label: string
  keys?: string
  run(): void
}
export interface MenuSpec {
  name: string
  /** A null draws a divider. */
  items: (MenuItem | null)[]
}
function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <time className="tabular-nums">{now.toLocaleTimeString([], { hour12: false })}</time>
}

export function TitleBar({ core, onCore, studio, context, running, live, dark, onTheme, onJump, panel, onPanel, listening, onVoice }: {
  /** The reactor is showing. */
  core: boolean
  onCore(): void
  studio: string
  /** The connection, environment or server being worked on. */
  context: string
  running: number
  live: number
  dark: boolean
  onTheme(): void
  onJump(): void
  /** The side panel is showing. */
  panel: boolean
  onPanel(): void
  listening: boolean
  onVoice(): void
}) {
  const maximized = useMaximized()
  return (
    <div className="strip drag">
      <button type="button" data-core className={`core no-drag ${running ? 'core-busy' : ''}`} aria-expanded={core} aria-label="DevNex core" title={core ? 'Back to the studio' : 'Studios'} onClick={onCore}>
        <svg aria-hidden viewBox="0 0 36 36" className="core-rings">
          <path d="M18 1.5l14.3 8.25v16.5L18 34.5 3.7 26.25V9.75z" fill="none" stroke="currentColor" opacity=".7" />
          <circle className="core-spin" cx="18" cy="18" r="11.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="8 4" />
        </svg>
        <NexusMark className="relative size-3.5" />
      </button>
      <h1 className="m-0 flex shrink-0 items-center">
        <Wordmark className="h-[19px]" />
        <span className="sr-only">DevNex</span>
      </h1>
      {/* Where you are, between two hairlines, in the middle of the window. */}
      <div data-context className="strip-title">
        <span className="strip-hair" />
        <span className="text-muted">{studio}</span>
        <span aria-hidden className="strip-diamond" />
        <span className="truncate text-accent">{context}</span>
        <span className="strip-hair strip-hair-end" />
      </div>
      <div className="strip-status text-muted" title={`${live} live link${live === 1 ? '' : 's'}`}>
        <span className={`strip-lamp ${running ? 'strip-lamp-busy' : ''}`} />
        {running > 0 && <span className="text-accent">{running} running</span>}
        <Clock />
      </div>
      <div className="no-drag bar-group">
        <BarButton label="Voice commands" pressed={listening} onClick={onVoice}><path d="M10 3.5a2.2 2.2 0 0 0-2.2 2.2v4a2.2 2.2 0 0 0 4.4 0v-4A2.2 2.2 0 0 0 10 3.5zM5 9.5a5 5 0 0 0 10 0M10 14.5V17M7.5 17h5" /></BarButton>
        <BarButton label="Command palette" onClick={onJump}><path d="M10 3l6 3.5v7L10 17l-6-3.5v-7zM10 7.5v5M7.5 10h5" /></BarButton>
        <BarButton label="Toggle theme" onClick={onTheme}>
          {dark ? <><path d="M10 6.5l3.5 3.5-3.5 3.5L6.5 10z" /><path d="M10 2v2M10 16v2M2 10h2M16 10h2" /></> : <path d="M13.5 3L7 6.5v7L13.5 17l-3.5-5V8z" />}
        </BarButton>
        <BarButton label="Side panel" pressed={panel} onClick={onPanel}><path d="M3 4.5h14v11H3zM8 4.5v11M4.5 8H6M4.5 11H6" /></BarButton>
      </div>
      <div className="no-drag bar-group bar-window">
        <BarButton label="Minimize" onClick={() => void act('minimize')}><path d="M4 12.5h12" /></BarButton>
        <BarButton label={maximized ? 'Restore' : 'Maximize'} onClick={() => void act('toggleMaximize')}>
          {maximized ? <path d="M4 7.5h8.5V16H4zM7.5 7.5V4H16v8.5h-3.5" /> : <path d="M4 7V4h3M13 4h3v3M16 13v3h-3M7 16H4v-3" />}
        </BarButton>
        <BarButton label="Close" danger onClick={() => void act('close')}><path d="M5 5l10 10M15 5L5 15" /></BarButton>
      </div>
    </div>
  )
}

export function Loader({ label }: { label: string }) {
  return (
    <div className="loader" role="status">
      <span aria-hidden className="loader-reticle" />
      <span className="loader-label">{label}</span>
      <span aria-hidden className="loader-track"><span className="sweep" /></span>
    </div>
  )
}
