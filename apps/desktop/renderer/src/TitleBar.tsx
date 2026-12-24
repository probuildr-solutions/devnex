// The title bar DevNex draws in place of the system's: the mark, the menus and the window buttons.
import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api.ts'
import { NexusMark } from './HudIcons.tsx'
import type { WindowAction } from '../../../../packages/contracts/ipc.ts'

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

const act = (action: WindowAction) => api.windowControl(action).catch(() => ({ maximized: false }))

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

function WindowButton({ label, danger, onClick, children }: { label: string; danger?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className={`win-button ${danger ? 'win-close' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <svg aria-hidden viewBox="0 0 20 20" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.6">{children}</svg>
    </button>
  )
}

function WindowControls() {
  const maximized = useMaximized()
  return (
    <div className="no-drag flex items-stretch">
      <WindowButton label="Minimize" onClick={() => void act('minimize')}>
        <path d="M3 13h14" /><path d="M3 13l2.5-3M17 13l-2.5-3" opacity=".55" />
      </WindowButton>
      <WindowButton label={maximized ? 'Restore' : 'Maximize'} onClick={() => void act('toggleMaximize')}>
        {maximized
          ? <><path d="M3.5 9.5l2-2h7v7l-2 2h-7z" /><path d="M8 5l1.5-1.5h7v7L15 12" opacity=".6" /></>
          : <path d="M3.5 8V6L6 3.5h2M12 3.5h4.5V8M16.5 12v2L14 16.5h-2M8 16.5H3.5V12" />}
      </WindowButton>
      <WindowButton label="Close" danger onClick={() => void act('close')}>
        <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" /><path d="M10 1.5l8.5 8.5-8.5 8.5L1.5 10z" opacity=".45" />
      </WindowButton>
    </div>
  )
}

function MenuBar({ menus, locked }: { menus: MenuSpec[]; locked: boolean }) {
  const [open, setOpen] = useState<string>()
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!(e.target as Element).closest('[data-menubar]')) setOpen(undefined) }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(undefined) }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [open])
  const step = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + items.length) % items.length]?.focus()
  }
  // Pressing on a menu must not take focus, or Copy and Paste would lose what they act on.
  return (
    <div data-menubar role="menubar" className="no-drag flex items-stretch" onMouseDown={(e) => e.preventDefault()}>
      {menus.map((menu) => (
        <div key={menu.name} className="relative flex" onKeyDown={step}>
          <button type="button" role="menuitem" data-menu={menu.name} className="menu-title" aria-haspopup="menu" aria-expanded={open === menu.name} disabled={locked} onClick={() => setOpen(open === menu.name ? undefined : menu.name)} onPointerEnter={() => { if (open) setOpen(menu.name) }}>
            {menu.name}
          </button>
          {open === menu.name && !locked && (
            <div role="menu" aria-label={menu.name} className="menu rise">
              {menu.items.map((item, i) => item ? (
                <button key={item.label} type="button" role="menuitem" className="row" onClick={() => { setOpen(undefined); item.run() }}>
                  <span className="flex-1">{item.label}</span>
                  {item.keys && <kbd className="text-[10px] text-muted">{item.keys}</kbd>}
                </button>
              ) : <hr key={i} className="my-1 border-line" />)}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/** Its empty parts drag the window, and a double click on them maximizes it. */
export function TitleBar({ menus, locked }: { menus: MenuSpec[]; locked: boolean }) {
  return (
    <div className="titlebar drag">
      <h1 className="m-0 flex items-center gap-2 pl-3 pr-3 text-[13px] font-bold uppercase tracking-[0.24em]">
        <NexusMark className="size-5 text-accent" />
        <span>Dev<span className="text-accent">Nex</span></span>
      </h1>
      <MenuBar menus={menus} locked={locked} />
      <span aria-hidden className="titlebar-rail" />
      <WindowControls />
    </div>
  )
}
