import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHANNELS, type HistoryEntry, type Profile, type Reply } from '../../../packages/contracts/ipc.ts'
import { JsonStore } from '../../../packages/core/profile-store.ts'
import { CipherVault, WindowsVault, type Vault } from '../../../packages/core/vault.ts'
import { HostClient } from './host-client.ts'
import { createServices } from './services.ts'
import { runSmoke } from './smoke.ts'

const dist = join(__dirname, '..')
// Native binaries cannot be loaded from inside an asar archive.
const nativePath = join(dist, 'native', 'devnex_native.node').replace('app.asar', 'app.asar.unpacked')
process.env.DEVNEX_NATIVE_PATH = nativePath

const page = join(dist, 'renderer', 'index.html')
const pageUrl = pathToFileURL(page).href
const smoke = !app.isPackaged && process.argv.includes('--smoke')

app.setName('DevNex')
if (!app.isPackaged && process.env.DEVNEX_USER_DATA) app.setPath('userData', process.env.DEVNEX_USER_DATA)

function createVault(userData: string): Vault {
  if (process.platform === 'win32') return new WindowsVault()
  return new CipherVault(join(userData, 'secrets.json'), {
    // Linux falls back to a hard-coded key without a Secret Service; refuse that.
    isAvailable: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  })
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: 'DevNex',
    backgroundColor: '#0f1117',
    show: false,
    webPreferences: {
      preload: join(dist, 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  if (!smoke) window.once('ready-to-show', () => window.show())
  void window.loadFile(page)
  return window
}

function start(): void {
  session.defaultSession.setPermissionRequestHandler((_c, _p, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  if (app.isPackaged) Menu.setApplicationMenu(null)

  const userData = app.getPath('userData')
  const host = new HostClient(join(dist, 'db-host', 'index.cjs'), nativePath)
  let window: BrowserWindow | undefined
  const services = createServices({
    profiles: new JsonStore<Profile[]>(join(userData, 'connections.json'), []),
    history: new JsonStore<HistoryEntry[]>(join(userData, 'history.json'), []),
    vault: createVault(userData),
    host,
    async confirm(message, detail) {
      const { response } = await dialog.showMessageBox(window!, {
        type: 'warning', message, detail, buttons: ['Cancel', 'Run statement'], defaultId: 0, cancelId: 0,
      })
      return response === 1
    },
  })

  for (const channel of CHANNELS) {
    ipcMain.handle(`devnex:${channel}`, async (event, argument: unknown): Promise<Reply<unknown>> => {
      // Only the top frame of our own page may call services.
      if (event.senderFrame?.url.split(/[?#]/)[0] !== pageUrl || event.senderFrame.parent) {
        return { ok: false, error: { message: 'Untrusted sender', code: 'FORBIDDEN' } }
      }
      try {
        const run = services[channel] as (a: unknown) => Promise<unknown>
        return { ok: true, value: await run(argument) }
      } catch (error) {
        const e = error as Error & { code?: string }
        return { ok: false, error: { message: e.message, code: e.code ?? 'ERROR' } }
      }
    })
  }

  window = createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) window = createWindow()
  })
  app.on('will-quit', () => host.stop())
  if (smoke) void runSmoke(window, host)
}

void app.whenReady().then(start)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
