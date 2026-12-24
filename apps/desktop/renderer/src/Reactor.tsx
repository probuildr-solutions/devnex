// The reactor: a doughnut around the DevNex core, sliced into the three studios. Pressing a slice wraps
// it in curved menus: what you can do there, and the connections, environments or servers you have saved.
// It is what the app opens on, and the core on the title bar brings it back.
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { StudioIcon, type Studio } from './HudIcons.tsx'
import { Brain } from './VoiceCore.tsx'

export interface ReactorAction {
  label: string
  title?: string
  /** It goes on into the studio; otherwise the reactor stays, or the dialog it opens takes over. */
  enter?: boolean
  run(): void
}

export interface ReactorItem {
  id: string
  name: string
  title: string
  kind: 'connection' | 'environment' | 'server'
  /** A live link, or for an environment the selected one. */
  on: boolean
  current: boolean
  /** Choosing it goes on into the studio. */
  run(): void
  /** What the ⋯ above it offers. */
  options: ReactorAction[]
}

export interface ReactorMenu {
  /** Names the group of saved things. */
  label: string
  actions: ReactorAction[]
  items: ReactorItem[]
}

const SLICES: { studio: Studio; name: string; what: string; angle: number }[] = [
  { studio: 'data', name: 'Data', what: 'databases', angle: -90 },
  { studio: 'api', name: 'API', what: 'requests', angle: 30 },
  { studio: 'ssh', name: 'Files & Shell', what: 'servers', angle: 150 },
]

// Geometry, in a box from -SIZE to SIZE.
const SIZE = 264
const SLICE = { inner: 74, outer: 122 }
const ACTIONS = { inner: 131, outer: 179 }
const ITEMS = { inner: 187, outer: 235 }
const CAPS = { inner: 240, outer: 261 }
/** The width of the cut between two neighbours: the same at every radius, so their edges run parallel. */
const CUT = 9

const point = (radius: number, degrees: number): [number, number] => {
  const turn = (degrees * Math.PI) / 180
  return [radius * Math.cos(turn), radius * Math.sin(turn)]
}
const fixed = (n: number) => n.toFixed(2)
const percent = (n: number) => fixed(((n + SIZE) / (2 * SIZE)) * 100)
/** The angle that half a cut takes up at a radius. */
const trim = (radius: number) => (Math.asin(CUT / 2 / radius) * 180) / Math.PI

interface Band { inner: number; outer: number }

function ends({ inner, outer }: Band, from: number, to: number) {
  return { a: from + trim(outer), b: to - trim(outer), c: to - trim(inner), d: from + trim(inner) }
}

function outline(band: Band, from: number, to: number): string {
  const { a, b, c, d } = ends(band, from, to)
  const at = (radius: number, degrees: number) => point(radius, degrees).map(fixed).join(' ')
  const { inner, outer } = band
  return `M${at(outer, a)}A${outer} ${outer} 0 ${b - a > 180 ? 1 : 0} 1 ${at(outer, b)}L${at(inner, c)}A${inner} ${inner} 0 ${c - d > 180 ? 1 : 0} 0 ${at(inner, d)}Z`
}

/** The area that takes the pointer: the outline, a little larger so its line is not clipped. */
function hitArea(band: Band, from: number, to: number): string {
  const { a, b, c, d } = ends(band, from, to)
  const arc = (radius: number, start: number, end: number) => Array.from({ length: 13 }, (_, i) => {
    const [x, y] = point(radius, start + ((end - start) * i) / 12)
    return `${percent(x)}% ${percent(y)}%`
  })
  return `polygon(${[...arc(band.outer + 2, a - 0.6, b + 0.6), ...arc(band.inner - 2, c + 0.6, d - 0.6)].join(',')})`
}

/** One piece of a ring: a button shaped to it. */
function Segment({ band, from, to, children, className, style, ...rest }: {
  band: Band
  from: number
  to: number
  children: ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, string | boolean | undefined>) {
  return (
    <button type="button" className={`sector ${className ?? ''}`} style={{ clipPath: hitArea(band, from, to), ...style }} {...rest}>
      {children}
    </button>
  )
}

/** A path for text along an arc. Below the middle of the window it runs the other way, so text is never upside down. */
function textArc(radius: number, from: number, to: number): string {
  const under = Math.sin((((from + to) / 2) * Math.PI) / 180) > 0.05
  const [start, end] = under ? [to, from] : [from, to]
  return `M${point(radius, start).map(fixed).join(' ')}A${radius} ${radius} 0 0 ${under ? 0 : 1} ${point(radius, end).map(fixed).join(' ')}`
}

/** A segment with its label bent along it. */
function Curved({ id, band, from, to, label, order, ...rest }: {
  id: string
  band: Band
  from: number
  to: number
  label: string
  /** Its place in the ring, for the way they arrive. */
  order: number
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'id'> & Record<`data-${string}`, string | boolean | undefined>) {
  const radius = (band.inner + band.outer) / 2
  const path = textArc(radius, from, to)
  const room = Math.max(3, Math.floor((((to - from) * Math.PI) / 180 * radius - 14) / 9))
  const shown = label.length > room ? `${label.slice(0, room - 1)}…` : label
  return (
    <Segment band={band} from={from} to={to} style={{ '--order': order } as CSSProperties} {...rest}>
      <svg aria-hidden viewBox={`${-SIZE} ${-SIZE} ${2 * SIZE} ${2 * SIZE}`}>
        <path className="shape" d={outline(band, from, to)} />
        <path id={id} d={path} fill="none" stroke="none" />
        <text dy="0.35em"><textPath href={`#${id}`} startOffset="50%" textAnchor="middle">{shown}</textPath></text>
      </svg>
      <span className="sr-only">{label}</span>
    </Segment>
  )
}

/** Where the pieces of a ring sit: centred on the slice, closing up when there are many. */
function spread(count: number, centre: number, widest: number): [number, number][] {
  const span = Math.min(widest, 320 / Math.max(count, 1))
  const start = centre - (span * count) / 2
  return Array.from({ length: count }, (_, i) => [start + span * i, start + span * (i + 1)])
}

/**
 * One trace: where it leaves the reactor (degrees), the row it runs along, how far it goes before
 * turning, where it ends (900 runs off the window) and, for some, a branch: how far past the bend,
 * how far up or down, and how long.
 */
type Trace = [angle: number, row: number, run: number, end: number, branch?: [after: number, rise: number, length: number]]

// Routed like a board: the two sides differ, with some lines bundled and some on their own.
const RIGHT: Trace[] = [
  [-36, -212, 10, 900, [90, -16, 60]],
  [-28, -130, 52, 430],
  [-23, -112, 46, 900],
  [-18, -94, 40, 900, [210, 30, 24]],
  [-4, -14, 140, 350],
  [7, 24, 24, 900, [60, 28, 130]],
  [14, 96, 90, 560],
  [19, 112, 86, 900],
  [31, 206, 18, 480, [30, -26, 90]],
  [40, 240, 14, 900],
]
const LEFT: Trace[] = [
  [-40, -190, 58, 900],
  [-33, -172, 52, 900, [150, -34, 40]],
  [-19, -118, 16, 380],
  [-10, -34, 30, 900, [120, -30, 100]],
  [-6, -18, 36, 520],
  [3, 10, 150, 900],
  [16, 130, 14, 420],
  [24, 150, 22, 900],
  [29, 168, 24, 900, [180, 34, 56]],
  [38, 226, 12, 350],
]
/** Loose vias, where nothing is routed. */
const VIAS: [x: number, y: number][] = [[318, -200], [332, -200], [346, -200], [620, -46], [640, -46], [300, 170], [-420, -66], [-436, -66], [-330, 60], [-330, 76], [-330, 92], [-590, 196], [-500, -228]]

/** Circuit traces running into the reactor from both sides, with pulses travelling along them. */
function Board() {
  return (
    <g className="board" transform="scale(0.88)">
      {[RIGHT, LEFT].map((traces, half) => traces.map(([angle, row, run, end, branch], i) => {
        const side = half ? -1 : 1
        const [x, y] = point(184, angle)
        const turn = x + run
        const bend = turn + Math.abs(row - y)
        const far = Math.max(end, bend + 40)
        const d = `M${fixed(side * x)} ${fixed(y)}H${fixed(side * turn)}L${fixed(side * bend)} ${row}H${side * far}`
        return (
          <g key={`${side}-${angle}`}>
            <path className="trace" d={d} />
            {/* Uneven pace and direction, so it reads as traffic rather than a pattern. */}
            <path className={`trace-pulse ${(i * 3 + half) % 5 < 2 ? 'trace-in' : ''}`} d={d} pathLength={100} style={{ animationDuration: `${2.2 + ((i * 7 + half * 3) % 6) * 0.55}s`, animationDelay: `-${(((i * 13 + half * 5) % 10) * 0.37).toFixed(2)}s` }} />
            <circle className="pad" cx={fixed(side * x)} cy={fixed(y)} r="3.5" />
            {far < 900 && <circle className="pad" cx={side * far} cy={row} r="5" />}
            {branch && (
              <>
                <path className="trace" d={`M${fixed(side * (bend + branch[0]))} ${row}l${side * Math.abs(branch[1])} ${branch[1]}h${side * branch[2]}`} />
                <circle className="pad" cx={fixed(side * (bend + branch[0] + Math.abs(branch[1]) + branch[2]))} cy={row + branch[1]} r="3" />
              </>
            )}
          </g>
        )
      }))}
      {VIAS.map(([x, y]) => <circle key={`${x} ${y}`} className="pad" cx={x} cy={y} r="3" />)}
    </g>
  )
}

export function Reactor({ listening, onVoice, open, studio, counts, menus, onStudio, onEnter, onClose }: {
  open: boolean
  listening: boolean
  onVoice(): void
  studio: Studio
  /** Live links of each kind. */
  counts: Record<Studio, number>
  menus: Record<Studio, ReactorMenu>
  /** The studio is now the one being worked in; the reactor stays. */
  onStudio(studio: Studio): void
  /** Leave the reactor for the studio. */
  onEnter(studio: Studio): void
  onClose(): void
}) {
  const [picked, setPicked] = useState<Studio>()
  /** The saved thing whose options fill the inner menu ring. */
  const [chosen, setChosen] = useState<string>()
  useEffect(() => { if (!open) { setPicked(undefined); setChosen(undefined) } }, [open])
  useEffect(() => {
    if (!open) return
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (chosen) setChosen(undefined)
      else if (picked) setPicked(undefined)
      else onClose()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [open, picked, chosen, onClose])

  return (
    <div className={`reactor ${open ? 'reactor-open' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) { setPicked(undefined); setChosen(undefined) } }}>
      <div className={`reactor-ring ${picked ? 'reactor-spread' : ''}`}>
        <svg aria-hidden viewBox={`${-SIZE} ${-SIZE} ${2 * SIZE} ${2 * SIZE}`} className="reactor-art" fill="none" stroke="currentColor">
          <Board />
          {/* Every circle turns, neighbours in opposite directions and at their own pace. */}
          <g className="idle">
            <circle className="spin-cw" style={{ animationDuration: '40s' }} r="154" strokeWidth="6" strokeDasharray="1 11.2" opacity=".5" />
            <circle className="spin-ccw" style={{ animationDuration: '22s' }} r="143" strokeDasharray="180 40 60 40" opacity=".55" />
            <circle className="spin-cw" style={{ animationDuration: '6s' }} r="132" strokeWidth="3" strokeDasharray="56 151.3" opacity=".9" />
          </g>
          <circle className="pulse" r="65" />
          <circle className="spin-ccw" style={{ animationDuration: '12s' }} r="65" strokeDasharray="76 26.1" opacity=".65" />
          <circle className="spin-cw" style={{ animationDuration: '9s' }} r="56" strokeWidth="4" strokeDasharray="15 8.6" opacity=".75" />
        </svg>
        <button type="button" className="reactor-brain" data-listening={listening || undefined} aria-label={listening ? 'Stop listening' : 'Listen for a command'} title={listening ? 'Stop listening' : 'Listen for a command'} onClick={onVoice}><Brain /></button>

        <div role="group" aria-label="Studio">
          {SLICES.map((s, i) => {
            // The icon sits towards the rim, the name along the arc towards the core.
            const [x, y] = point(SLICE.outer - 13, s.angle)
            return (
              <Segment
                key={s.studio}
                band={SLICE}
                from={s.angle - 60}
                to={s.angle + 60}
                className="slice"
                style={{ '--order': i, '--dx': fixed(Math.cos((s.angle * Math.PI) / 180)), '--dy': fixed(Math.sin((s.angle * Math.PI) / 180)) } as CSSProperties}
                data-studio={s.studio}
                title={counts[s.studio] ? `${counts[s.studio]} live` : s.what}
                aria-pressed={studio === s.studio}
                aria-expanded={picked === s.studio}
                onClick={() => { setPicked(picked === s.studio ? undefined : s.studio); setChosen(undefined); onStudio(s.studio) }}
              >
                <svg aria-hidden viewBox={`${-SIZE} ${-SIZE} ${2 * SIZE} ${2 * SIZE}`}>
                  <path className="shape" d={outline(SLICE, s.angle - 60, s.angle + 60)} />
                  <path id={`name-${s.studio}`} d={textArc(SLICE.inner + 13, s.angle - 55, s.angle + 55)} fill="none" stroke="none" />
                  <text className="slice-name" dy="0.35em"><textPath href={`#name-${s.studio}`} startOffset="50%" textAnchor="middle">{counts[s.studio] ? `${s.name} · ${counts[s.studio]}` : s.name}</textPath></text>
                </svg>
                <span className="slice-label" style={{ left: `${percent(x)}%`, top: `${percent(y)}%` }}>
                  <StudioIcon studio={s.studio} className="slice-icon" />
                </span>
                <span className="sr-only">{s.name}</span>
              </Segment>
            )
          })}
        </div>

        {SLICES.map((s) => {
          const menu = menus[s.studio]
          const item = menu.items.find((one) => one.id === chosen)
          const actions: ReactorAction[] = item
            ? [...item.options, { label: '‹ Back', run: () => setChosen(undefined) }]
            : [{ label: 'Open ›', enter: true, run: () => {} }, ...menu.actions]
          const arcs = spread(actions.length, s.angle, 34)
          const saved = spread(menu.items.length, s.angle, 36)
          return (
            <div key={s.studio} role="group" aria-label={menu.label} data-menu={s.studio} className={`ring-menu ${picked === s.studio ? 'ring-menu-open' : ''}`}>
              {actions.map((action, i) => (
                <Curved
                  key={`${item?.id ?? ''}-${action.label}`}
                  id={`arc-${s.studio}-a${i}`}
                  band={ACTIONS}
                  from={arcs[i]![0]}
                  to={arcs[i]![1]}
                  order={i}
                  label={action.label}
                  title={action.title}
                  className={`petal ${!item && i === 0 ? 'petal-main' : ''}`}
                  data-open={!item && i === 0 ? s.studio : undefined}
                  data-act
                  onClick={() => { if (action.enter) onEnter(s.studio); action.run(); if (item) setChosen(undefined) }}
                />
              ))}
              {menu.items.map((one, i) => (
                <Curved
                  key={one.id}
                  id={`arc-${s.studio}-i${i}`}
                  band={ITEMS}
                  from={saved[i]![0]}
                  to={saved[i]![1]}
                  order={i + 2}
                  label={one.name}
                  title={one.title}
                  className={`petal ${one.on ? 'petal-on' : ''} ${one.current ? 'petal-current' : ''}`}
                  data-connection={one.kind === 'connection' || undefined}
                  data-environment={one.kind === 'environment' || undefined}
                  data-server={one.kind === 'server' || undefined}
                  aria-pressed={one.current}
                  onClick={() => { onEnter(s.studio); one.run() }}
                />
              ))}
              {menu.items.map((one, i) => (
                <Curved
                  key={`${one.id}-options`}
                  id={`arc-${s.studio}-c${i}`}
                  band={CAPS}
                  from={saved[i]![0]}
                  to={saved[i]![1]}
                  order={i + 3}
                  label="•••"
                  title={`${one.kind[0]!.toUpperCase()}${one.kind.slice(1)} options`}
                  className="petal petal-cap"
                  aria-expanded={chosen === one.id}
                  onClick={() => setChosen(chosen === one.id ? undefined : one.id)}
                />
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
