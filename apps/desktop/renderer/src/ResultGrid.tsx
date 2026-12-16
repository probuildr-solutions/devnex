import { useState } from 'react'
import type { ResultSet } from '../../../../packages/contracts/driver.ts'

const ROW = 24
const WIDTH = 180

/** Fixed row height virtualisation: only the visible rows are in the DOM. */
export function ResultGrid({ set }: { set: ResultSet }) {
  const [view, setView] = useState({ top: 0, height: 600 })
  if (!set.columns.length) {
    return <p className="p-3">Statement OK. {set.affectedRows} row(s) affected, {set.warnings} warning(s).</p>
  }
  const first = Math.max(0, Math.floor(view.top / ROW) - 10)
  const last = Math.min(set.rows.length, Math.ceil((view.top + view.height) / ROW) + 10)
  const width = 56 + set.columns.length * WIDTH

  return (
    <div
      className="h-full overflow-auto font-mono text-xs"
      onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
      role="table"
    >
      <div className="sticky top-0 z-10 flex border-b border-line bg-solid" style={{ width, height: ROW }} role="row">
        <div className="w-14 shrink-0 px-2 py-1 text-muted">#</div>
        {set.columns.map((c, i) => (
          <div key={i} role="columnheader" className="shrink-0 truncate border-l border-line px-2 py-1 font-semibold" style={{ width: WIDTH }} title={`${c.name} : ${c.type}`}>
            {c.name} <span className="font-normal text-muted">{c.type}</span>
          </div>
        ))}
      </div>
      <div style={{ height: set.rows.length * ROW, position: 'relative', width }}>
        {set.rows.slice(first, last).map((row, offset) => (
          <div key={first + offset} role="row" className="absolute flex border-b border-line hover:bg-raised" style={{ top: (first + offset) * ROW, height: ROW }}>
            <div className="w-14 shrink-0 px-2 py-1 text-muted">{first + offset + 1}</div>
            {row.map((cell, i) => (
              <div key={i} role="cell" className={`shrink-0 select-text truncate whitespace-pre border-l border-line px-2 py-1 ${cell === null ? 'italic text-muted' : ''}`} style={{ width: WIDTH }} title={cell === null ? 'NULL' : String(cell).slice(0, 1000)}>
                {cell === null ? 'NULL' : String(cell).slice(0, 300)}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
