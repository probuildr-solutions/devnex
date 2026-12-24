// DevNex's own line drawings: the mark, and one sign for each kind of system it joins.
export type Studio = 'data' | 'api' | 'ssh'

const PATHS: Record<Studio, string> = {
  // Stacked tables.
  data: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  // A request going out and a response coming back.
  api: 'M3 8h15M14 4l4 4-4 4M21 16H6M10 12l-4 4 4 4',
  // A rack.
  ssh: 'M3 4h18v7H3zM3 13h18v7H3zM7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6',
}

export function StudioIcon({ studio, className }: { studio: Studio; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="24" height="24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[studio]} />
    </svg>
  )
}

/** Three links meeting in one core. */
export function NexusMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="-20 -20 40 40" className={className} fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M0-17 14.7-8.5V8.5L0 17-14.7 8.5V-8.5Z" opacity="0.55" />
      <path d="M0 0V-17M0 0 14.7 8.5M0 0-14.7 8.5" />
      <circle r="4.5" fill="currentColor" stroke="none" />
    </svg>
  )
}
