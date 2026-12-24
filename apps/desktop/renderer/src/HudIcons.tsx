// DevNex's own line drawings: the mark, and one sign for each kind of system it joins.
export type Studio = 'data' | 'api' | 'ssh'

const PATHS: Record<Studio, string> = {
  // Stacked plates.
  data: 'M12 3l8 3.5-8 3.5-8-3.5zM4 11.5l8 3.5 8-3.5M4 16.5l8 3.5 8-3.5',
  // Two nodes, one link out and one back.
  api: 'M3.5 6.5L6 4l2.5 2.5L6 9zM15.5 17.5L18 15l2.5 2.5L18 20zM8.5 6.5H15l3 3V15M15.5 17.5H9l-3-3V9',
  // A folder holding a prompt.
  ssh: 'M3 5h6l2 2.5h10V19H3zM7 11l3 2.5L7 16M12.5 16H17',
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
