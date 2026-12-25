import { useState } from 'react'

export interface Command {
  title: string
  run(): void
}

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [filter, setFilter] = useState('')
  const [index, setIndex] = useState(0)
  const matches = commands.filter((c) => c.title.toLowerCase().includes(filter.toLowerCase()))
  const choose = (command?: Command) => {
    onClose()
    command?.run()
  }
  return (
    <div className="fixed inset-0 z-30" onClick={onClose}>
      <div role="dialog" aria-label="Command palette" className="mx-auto mt-16 rise w-[520px] overflow-hidden rounded-2xl border border-line bg-solid shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="field rounded-b-none border-0 border-b px-3 py-2"
          placeholder="Type a command"
          value={filter}
          onChange={(e) => { setFilter(e.target.value); setIndex(0) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'Enter') choose(matches[index])
            else if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(Math.min(index + 1, matches.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(Math.max(index - 1, 0)) }
          }}
        />
        <div className="fade-y max-h-72 overflow-auto py-1">
          {matches.map((c, i) => (
            <button key={c.title} className={`row px-3 py-1 ${i === index ? 'bg-raised' : ''}`} onMouseEnter={() => setIndex(i)} onClick={() => choose(c)}>
              {c.title}
            </button>
          ))}
          {!matches.length && <div className="px-3 py-1 text-muted">No matching command</div>}
        </div>
      </div>
    </div>
  )
}
