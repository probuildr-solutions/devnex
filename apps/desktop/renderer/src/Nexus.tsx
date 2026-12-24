// The nexus itself: the scene behind the window, the dial on an empty stream, and the start-up screen.
import { NexusMark, StudioIcon, type Studio } from './HudIcons.tsx'

/** Where each link leaves the core, in degrees from the x axis. */
const LINKS: { studio: Studio; angle: number; name: string }[] = [
  { studio: 'api', angle: -90, name: 'API' },
  { studio: 'ssh', angle: 30, name: 'Servers' },
  { studio: 'data', angle: 150, name: 'Data' },
]
const HEX = 'M0-64 55.4-32V32L0 64-55.4 32V-32Z'

export function Backdrop({ studio, busy }: { studio: Studio; busy: boolean }) {
  return (
    <div aria-hidden className="scene">
      <div className="scene-floor" />
      <svg viewBox="-500 -500 1000 1000" className="scene-net" data-busy={busy || undefined}>
        <g className="turn">
          <circle r="452" opacity="0.35" strokeDasharray="2 12" strokeWidth="6" />
          <circle r="430" opacity="0.3" strokeDasharray="220 40 12 40" />
        </g>
        <g className="turn-back">
          <circle r="210" opacity="0.3" strokeDasharray="1 7" strokeWidth="9" />
          <circle r="196" opacity="0.35" strokeDasharray="90 24" />
        </g>
        <path d={HEX} strokeWidth="2" opacity="0.8" />
        <path d={HEX} transform="scale(1.45) rotate(30)" opacity="0.35" />
        {LINKS.map((link, i) => (
          <g key={link.studio} transform={`rotate(${link.angle})`}>
            <g className="node" data-on={link.studio === studio || undefined}>
              <path d="M70 0H340" />
              <path d="M150 0l18 16h90" opacity="0.6" />
              <circle cx="262" cy="16" r="4" />
              <g transform="translate(372 0)">
                <circle r="34" /><circle r="44" strokeDasharray="4 8" />
                {/* Kept upright whichever way the link points. */}
                <g transform={`rotate(${-link.angle}) scale(1.8) translate(-12 -12)`}><StudioIcon studio={link.studio} /></g>
              </g>
            </g>
            <circle className="packet" r="4" style={{ animationDelay: `${-i * 1.9}s` }} />
          </g>
        ))}
      </svg>
    </div>
  )
}

export function NexusDial({ studio, counts, onSelect }: {
  studio: Studio
  /** Live links of each kind, shown on its node. */
  counts: Record<Studio, number>
  onSelect(studio: Studio): void
}) {
  return (
    <div className="nexus">
      <svg aria-hidden viewBox="-100 -100 200 200" className="nexus-rings">
        <circle className="turn" r="92" opacity="0.4" strokeDasharray="1 5" strokeWidth="4" />
        <circle className="turn-back" r="62" opacity="0.5" strokeDasharray="40 10 4 10" />
        <path d="M0-26 22.5-13V13L0 26-22.5 13V-13Z" opacity="0.9" />
        {LINKS.map((l) => (
          <path key={l.studio} transform={`rotate(${l.angle})`} d="M28 0H76" strokeWidth={l.studio === studio ? 2 : 1} opacity={l.studio === studio ? 1 : 0.4} />
        ))}
      </svg>
      <NexusMark className="absolute left-1/2 top-1/2 size-8 -translate-x-1/2 -translate-y-1/2 text-accent" />
      {LINKS.map((l) => {
        const a = (l.angle * Math.PI) / 180
        return (
          <button
            key={l.studio}
            type="button"
            className="nexus-node"
            aria-current={l.studio === studio || undefined}
            style={{ left: `${50 + 41 * Math.cos(a)}%`, top: `${50 + 41 * Math.sin(a)}%` }}
            onClick={() => onSelect(l.studio)}
          >
            <span className="flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.14em]">
              <StudioIcon studio={l.studio} className="size-3.5 text-accent" />{l.name}
            </span>
            <span className="hud-label">{counts[l.studio]} live</span>
          </button>
        )
      })}
    </div>
  )
}

export function Boot() {
  return (
    <div aria-hidden className="boot">
      <NexusMark className="size-20 text-accent" />
      <div className="font-display text-2xl uppercase tracking-[0.3em]">DevNex</div>
      <div className="boot-bar"><span /></div>
      <div className="hud-label">linking data · api · servers</div>
    </div>
  )
}
