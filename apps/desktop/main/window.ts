// The window pieces DevNex draws itself: the calls behind its title bar, and its own confirmation box.
import { BrowserWindow, type WebContents } from 'electron'
import { z } from 'zod'
import { WINDOW_ACTIONS } from '../../../packages/contracts/ipc.ts'

const action = z.enum(WINDOW_ACTIONS)

export function controlWindow(window: BrowserWindow, input: unknown): { maximized: boolean } {
  const page: WebContents = window.webContents
  switch (action.parse(input)) {
    case 'minimize': window.minimize(); break
    case 'toggleMaximize': if (window.isMaximized()) window.unmaximize(); else window.maximize(); break
    case 'close': setImmediate(() => window.close()); break
    case 'fullScreen': window.setFullScreen(!window.isFullScreen()); break
    case 'undo': page.undo(); break
    case 'redo': page.redo(); break
    case 'cut': page.cut(); break
    case 'copy': page.copy(); break
    case 'paste': page.paste(); break
    case 'selectAll': page.selectAll(); break
    case 'zoomIn': page.setZoomLevel(Math.min(page.getZoomLevel() + 0.5, 3)); break
    case 'zoomOut': page.setZoomLevel(Math.max(page.getZoomLevel() - 0.5, -2)); break
    case 'zoomReset': page.setZoomLevel(0); break
    case 'state': break
  }
  return { maximized: window.isMaximized() }
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

// Never loaded: following one of these links is how the box answers.
const ANSWER = 'https://answer.invalid/'

function markup(message: string, detail: string, ok: string, light: boolean): string {
  const c = light
    ? { bg: '#f7fbfd', ink: '#0b2230', muted: '#45606e', line: '#a9c4d2', accent: '#00678a', onAccent: '#fff', warn: '#8a5a00' }
    : { bg: '#07141f', ink: '#e2f4fb', muted: '#9ab9c8', line: '#1f435c', accent: '#4fd6ff', onAccent: '#03131b', warn: '#ffc56e' }
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(message)}</title>
<style>
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; overflow: hidden; }
  body { display: flex; flex-direction: column; gap: 12px; padding: 18px 20px; background: ${c.bg}; color: ${c.ink}; border: 1px solid ${c.accent}; font: 13px/1.5 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; user-select: none; }
  header { -webkit-app-region: drag; display: flex; align-items: center; gap: 10px; font: 600 11px/1 Bahnschrift, 'DIN Alternate', sans-serif; letter-spacing: .24em; color: ${c.warn}; }
  header::after { content: ''; flex: 1; height: 6px; background: repeating-linear-gradient(90deg, ${c.warn} 0 1px, transparent 1px 7px); opacity: .5; }
  h1 { margin: 0; font: 600 17px/1.35 Bahnschrift, 'DIN Alternate', sans-serif; overflow-wrap: anywhere; }
  pre { flex: 1; min-height: 0; margin: 0; overflow: auto; padding: 10px; border: 1px solid ${c.line}; color: ${c.muted}; font: 12px/1.5 Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  nav { display: flex; justify-content: flex-end; gap: 10px; }
  a { padding: 5px 18px; border: 1px solid ${c.accent}; border-radius: 9px 0; corner-shape: bevel; color: ${c.ink}; text-decoration: none; font: 14px Bahnschrift, 'DIN Alternate', sans-serif; letter-spacing: .04em; }
  a:focus-visible { outline: 2px solid ${c.accent}; outline-offset: 2px; }
  a.ok { background: ${c.accent}; color: ${c.onAccent}; font-weight: 600; }
</style>
<header>CONFIRM</header><h1>${escape(message)}</h1><pre>${escape(detail)}</pre>
<nav><a href="${ANSWER}cancel" autofocus>Cancel</a><a class="ok" href="${ANSWER}ok">${escape(ok)}</a></nav>`
}

/**
 * Asks in a window of its own, drawn by the main process, so the app's page can neither answer for
 * the user nor change what is shown. It runs no script: the buttons are links the main process watches.
 */
export async function confirmAction(parent: BrowserWindow, message: string, detail: string, ok: string): Promise<boolean> {
  const light = await parent.webContents.executeJavaScript('document.documentElement.dataset.theme === "light"').catch(() => false)
  const lines = detail.split('\n').length
  const box = new BrowserWindow({
    parent, modal: true, frame: false, show: false, resizable: false, minimizable: false, maximizable: false,
    width: 520, height: Math.min(520, 210 + Math.max(lines, Math.ceil(detail.length / 60)) * 18),
    title: message, backgroundColor: light === true ? '#f7fbfd' : '#07141f',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  })
  box.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return new Promise((resolve) => {
    let answer = false
    const done = (value: boolean) => {
      answer = value
      if (!box.isDestroyed()) box.destroy()
    }
    box.webContents.on('will-navigate', (event) => {
      event.preventDefault()
      done(event.url === `${ANSWER}ok`)
    })
    box.webContents.on('before-input-event', (_event, input) => { if (input.key === 'Escape') done(false) })
    box.once('closed', () => resolve(answer))
    box.once('ready-to-show', () => box.show())
    void box.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(markup(message, detail.slice(0, 4000), ok, light === true))}`)
  })
}
