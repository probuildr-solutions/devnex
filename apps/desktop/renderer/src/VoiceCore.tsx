// The voice core: a brain inside turning rings. Pressing it starts and stops listening.
import type { Heard, VoiceState } from './useVoice.ts'

/** One hemisphere, seen from above; the other is its mirror image. */
const LOBE = 'M-3-50C-20-60-42-51-44-35C-58-30-62-10-51 0C-62 15-53 37-36 37C-33 52-13 58-3 46Z'
const FOLDS = ['M-3-32C-16-34-18-20-32-24', 'M-44-35C-32-36-26-30-28-14', 'M-51 0C-38-6-30 8-16 0S-8-12-3-10', 'M-36 37C-38 24-26 18-16 24S-3 20-3 20', 'M-30 4C-32 14-42 14-44 22']
const NODES = [[-20, -42], [-36, -24], [-16, -14], [-44, -6], [-26, 4], [-10, 10], [-40, 22], [-20, 28], [-12, 44]] as const
const LINKS = [[0, 1], [0, 2], [1, 3], [1, 2], [2, 4], [3, 4], [4, 5], [2, 5], [3, 6], [4, 7], [6, 7], [5, 7], [7, 8]] as const

function Hemisphere({ mirrored }: { mirrored?: boolean }) {
  return (
    <g transform={mirrored ? 'scale(-1 1)' : undefined}>
      <path className="brain-lobe" d={LOBE} />
      {FOLDS.map((d) => <path key={d} className="brain-fold" d={d} />)}
      {LINKS.map(([from, to], i) => (
        <line key={`${from}-${to}`} className="brain-link" x1={NODES[from][0]} y1={NODES[from][1]} x2={NODES[to][0]} y2={NODES[to][1]} style={{ animationDelay: `-${((i * 7 + (mirrored ? 3 : 0)) % 13) / 5}s` }} />
      ))}
      {NODES.map(([x, y], i) => <circle key={i} className="brain-node" cx={x} cy={y} r={2.2} style={{ animationDelay: `-${((i * 5 + (mirrored ? 2 : 0)) % 9) / 4}s` }} />)}
    </g>
  )
}

/** The brain alone, for the middle of the reactor. */
export function Brain() {
  return (
    <svg aria-hidden viewBox="-64 -64 128 128">
      <g className="brain"><Hemisphere /><Hemisphere mirrored /></g>
    </svg>
  )
}

export function VoiceCore({ state, heard, onToggle, small }: { state: VoiceState; heard?: Heard; onToggle(): void; small?: boolean }) {
  const label = state === 'off' ? 'Start voice commands' : 'Stop voice commands'
  return (
    <button type="button" data-voice={state} aria-label={label} title={label} className={`voice-core ${small ? 'voice-small' : ''}`} onClick={onToggle}>
      <svg aria-hidden viewBox="-100 -100 200 200">
        <circle className="voice-ring spin-cw" r="96" strokeDasharray="2 8" style={{ animationDuration: '60s' }} />
        <circle className="voice-ring voice-arc spin-ccw" r="88" strokeDasharray="90 48.2" style={{ animationDuration: '14s' }} />
        <circle className="voice-ring spin-cw" r="79" strokeDasharray="30 19.6" style={{ animationDuration: '22s' }} />
        <circle className="voice-pulse" r="70" />
        <circle className="voice-ring" r="70" />
        <g className="brain"><Hemisphere /><Hemisphere mirrored /></g>
        {/* A light circling the brain. */}
        <g className="spin-cw" style={{ animationDuration: '4s' }}><circle className="voice-orbit" cx="0" cy="-70" r="3.5" /></g>
        <g className="spin-ccw" style={{ animationDuration: '7s' }}><circle className="voice-orbit" cx="0" cy="88" r="2.5" /></g>
      </svg>
      <span className="voice-status" role="status">
        {state === 'starting' ? 'Waking…' : state === 'listening' ? (heard ? `${heard.ran ? '✓' : '?'} ${heard.text}${heard.note ? ` · ${heard.note}` : ''}` : 'Listening…') : ''}
      </span>
    </button>
  )
}
