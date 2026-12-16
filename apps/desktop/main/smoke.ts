// Start-up check used by `npm run smoke` and CI: renderer, preload bridge, IPC,
// the utility process and the native addon must all work inside Electron.
import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import type { HostClient } from './host-client.ts'

export async function runSmoke(window: BrowserWindow, host: HostClient, http: HostClient): Promise<void> {
  setTimeout(() => {
    console.error('smoke: timed out')
    app.exit(1)
  }, 30_000)
  try {
    const problems: string[] = []
    window.webContents.on('console-message', (event) => {
      if (event.level === 'error') problems.push(event.message)
    })
    if (window.webContents.isLoading()) {
      await new Promise((resolve) => window.webContents.once('did-finish-load', () => resolve(undefined)))
    }
    const ui = await window.webContents.executeJavaScript(`(async () => {
      await new Promise((r) => setTimeout(r, 800))
      return {
        heading: document.querySelector('h1')?.textContent,
        editor: !!document.querySelector('.cm-editor'),
        profiles: await window.devnex.listProfiles(),
        nodeLeak: typeof require !== 'undefined' || typeof process !== 'undefined',
      }
    })()`)
    // Port 1 refuses connections; reaching that error proves the host loaded the addon and ran the driver.
    const code = await host
      .call('test', { host: '127.0.0.1', port: 1, user: 'x', password: '', connectTimeoutMs: 5000 })
      .then(() => 'connected', (e) => e.code)
    const httpCode = await http
      .call('send', { executionId: 'smoke', request: { method: 'GET', url: 'http://127.0.0.1:1/', timeoutMs: 5000 } })
      .then(() => 'connected', (e) => e.code)
    console.log('smoke:', JSON.stringify({ ...ui, hostError: code, httpError: httpCode, problems }))
    if (process.env.DEVNEX_SCREENSHOT) {
      window.showInactive()
      await new Promise((r) => setTimeout(r, 1500))
      writeFileSync(process.env.DEVNEX_SCREENSHOT, (await window.webContents.capturePage()).toPNG())
    }
    const ok = ui.heading === 'DevNex' && ui.editor && !ui.nodeLeak && code === 'ECONNREFUSED' && httpCode === 'ECONNREFUSED' && !problems.length
    app.exit(ok ? 0 : 1)
  } catch (error) {
    console.error('smoke:', error)
    app.exit(1)
  }
}
