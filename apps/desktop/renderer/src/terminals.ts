// Terminal emulators live outside React so a session's screen survives re-renders.
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { api } from './api.ts'

interface Entry {
  term: Terminal
  fit: FitAddon
  element: HTMLDivElement
}

const entries = new Map<string, Entry>()
const PASTE_CHUNK = 100_000

export function terminal(sessionId: string): Entry {
  let entry = entries.get(sessionId)
  if (entry) return entry
  const term = new Terminal({
    fontFamily: 'ui-monospace, "Cascadia Code", Consolas, monospace',
    fontSize: 13,
    scrollback: 5000,
    cursorBlink: true,
    theme: { background: '#050c14', foreground: '#d6eef7', cursor: '#5fdcff', selectionBackground: '#1d5a75' },
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  // Failures mean the session has gone; the card already says so.
  const ignore = () => {}
  term.onData((data) => {
    for (let at = 0; at < data.length; at += PASTE_CHUNK) {
      void api.sendShell({ sessionId, data: data.slice(at, at + PASTE_CHUNK) }).catch(ignore)
    }
  })
  term.onResize(({ cols, rows }) => void api.resizeShell({ sessionId, cols, rows }).catch(ignore))
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
      e.preventDefault()
      document.execCommand('copy')
      return false
    }
    return true
  })
  const element = document.createElement('div')
  element.style.height = '100%'
  entry = { term, fit, element }
  entries.set(sessionId, entry)
  return entry
}

/** Acknowledging after the screen has taken the data is what stops a flood from piling up. */
export function writeTerminal(sessionId: string, data: Uint8Array): void {
  entries.get(sessionId)?.term.write(data, () => void api.ackShell({ sessionId, bytes: data.length }).catch(() => {}))
}

export function disposeTerminal(sessionId: string): void {
  entries.get(sessionId)?.term.dispose()
  entries.delete(sessionId)
}
