import { rmSync } from 'node:fs'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, session, shell } from 'electron'
import { z } from 'zod'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHANNELS, DATA_EVENTS, SOCKET_EVENTS, SSH_EVENTS, type HistoryEntry, type Profile, type Reply } from '../../../packages/contracts/ipc.ts'
import { VOICE_EVENTS } from '../../../packages/contracts/voice.ts'
import { createVoice } from './voice.ts'
import { JsonStore } from '../../../packages/core/profile-store.ts'
import { CipherVault, WindowsVault, type Vault } from '../../../packages/core/vault.ts'
import type { Environment, SavedRequest, StoredCall } from '../../../packages/contracts/http.ts'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import { createApiServices, secretValues } from './api-services.ts'
import { HostClient } from './host-client.ts'
import { createSshServices } from './ssh-services.ts'
import type { Server, Tunnel } from '../../../packages/contracts/ssh.ts'
import type { KnownHostKey } from '../../../native/protocol-engines/ssh/transport.ts'
import { createAiServices, type StoredAi } from './ai-services.ts'
import { createDataServices } from './data-services.ts'
import { createServices } from './services.ts'
import { createOAuth } from './oauth.ts'
import { confirmAction, controlWindow } from './window.ts'
import { runSmoke } from './smoke.ts'

const dist = join(__dirname, '..')
// Native binaries cannot be loaded from inside an asar archive.
const nativePath = join(dist, 'native', 'devnex_native.node').replace('app.asar', 'app.asar.unpacked')
process.env.DEVNEX_NATIVE_PATH = nativePath

const page = join(dist, 'renderer', 'index.html')
const pageUrl = pathToFileURL(page).href
const smoke = !app.isPackaged && process.argv.includes('--smoke')
// UI tests cannot operate native file dialogs; development builds can point them at a folder.
const testFiles = app.isPackaged ? undefined : process.env.DEVNEX_TEST_FILES
if (app.isPackaged) { delete process.env.DEVNEX_VOICE_WAVE; delete process.env.DEVNEX_VOICE_STEPWISE }

/** Each saved request's calls in their own file, so that one large history is not rewritten with every call. */
function callStore(folder: string) {
  const stores = new Map<string, JsonStore<StoredCall[]>>()
  const path = (id: string) => join(folder, `${id}.json`)
  const store = (id: string) => stores.get(id) ?? stores.set(id, new JsonStore<StoredCall[]>(path(id), [])).get(id)!
  return {
    get: (id: string) => store(id).get(),
    set: (id: string, calls: StoredCall[]) => store(id).set(calls),
    remove: (id: string) => {
      stores.delete(id)
      rmSync(path(id), { force: true })
    },
  }
}

app.setName('DevNex')
app.setAppUserModelId('com.devnex.ide')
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
    // DevNex draws its own title bar, menus and window buttons.
    frame: false,
    icon: join(dist, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#040a12',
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
  // Developer tools stay reachable while there is no system menu to open them from.
  if (!app.isPackaged) window.webContents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown' && input.key === 'F12') window.webContents.toggleDevTools() })
  if (!smoke) window.once('ready-to-show', () => window.show())
  void window.loadFile(page)
  return window
}

function start(): void {
  session.defaultSession.setPermissionRequestHandler((_c, _p, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  // macOS keeps its menu at the top of the screen, and needs it for the clipboard shortcuts.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

  const userData = app.getPath('userData')
  let window: BrowserWindow | undefined
  const host = new HostClient(join(dist, 'db-host', 'index.cjs'), nativePath, 'DevNex Database Host', (events) => {
    if (window && !window.isDestroyed()) window.webContents.send(DATA_EVENTS, events)
  })
  const http = new HostClient(join(dist, 'http-host', 'index.cjs'), nativePath, 'DevNex HTTP Host', (events) => {
    if (window && !window.isDestroyed()) window.webContents.send(SOCKET_EVENTS, events)
  })
  const vault = createVault(userData)
  const ssh = new HostClient(join(dist, 'ssh-host', 'index.cjs'), nativePath, 'DevNex SSH Host', (events) => {
    if (window && !window.isDestroyed()) window.webContents.send(SSH_EVENTS, events)
  })
  const { forwarder, ...remote } = createSshServices({
    servers: new JsonStore<Server[]>(join(userData, 'servers.json'), []),
    tunnels: new JsonStore<Tunnel[]>(join(userData, 'tunnels.json'), []),
    knownHosts: new JsonStore<Record<string, KnownHostKey>>(join(userData, 'known-hosts.json'), {}),
    vault,
    ssh,
    dialogs: {
      confirm: (message, detail, action) => confirmAction(window!, message, detail, action),
      async pickKeyFile() {
        const { filePaths } = await dialog.showOpenDialog(window!, {
          title: 'Choose a private key', properties: ['openFile', 'showHiddenFiles'],
        })
        return filePaths[0] ?? null
      },
      async pickUploads() {
        if (testFiles) return [join(testFiles, 'upload.bin')]
        return (await dialog.showOpenDialog(window!, { title: 'Upload files', properties: ['openFile', 'multiSelections'] })).filePaths
      },
      async pickDestination(name) {
        if (testFiles) return join(testFiles, `downloaded-${name}`)
        return (await dialog.showSaveDialog(window!, { title: 'Save file', defaultPath: name })).filePath || null
      },
    },
  })
  const { profile, describe, ...database } = createServices({
    forwarder,
    profiles: new JsonStore<Profile[]>(join(userData, 'connections.json'), []),
    history: new JsonStore<HistoryEntry[]>(join(userData, 'history.json'), []),
    vault,
    host,
    confirm: (message, detail) => confirmAction(window!, message, detail, 'Run statement'),
  })

  const environments = new JsonStore<Environment[]>(join(userData, 'environments.json'), [])
  const oauth = createOAuth({
    http,
    async openBrowser(url) {
      // UI tests stand in for the browser and follow the provider's redirect themselves.
      if (testFiles) return void fetch(url).catch(() => {}), true
      if (!(await confirmAction(window!, 'Open the sign-in page in your browser?', new URL(url).origin, 'Open browser'))) return false
      await shell.openExternal(url)
      return true
    },
  })
  const voice = createVoice((event) => {
    if (window && !window.isDestroyed()) window.webContents.send(VOICE_EVENTS, event)
  })
  const services: DevNexApi = {
    voiceStart: voice.voiceStart,
    voicePhrases: voice.voicePhrases,
    voiceStop: voice.voiceStop,
    ...database,
    ...createApiServices({
      requests: new JsonStore<SavedRequest[]>(join(userData, 'requests.json'), []),
      environments,
      calls: callStore(join(userData, 'calls')),
      vault,
      http,
      oauth,
      files: {
        async pickImport() {
          if (testFiles) return join(testFiles, 'collection.json')
          const { filePaths } = await dialog.showOpenDialog(window!, { title: 'Import a collection, API description or HAR recording', properties: ['openFile'], filters: [{ name: 'Postman collection, OpenAPI (JSON) or HAR', extensions: ['json', 'har'] }] })
          return filePaths[0] ?? null
        },
        async pickExport(name) {
          if (testFiles) return join(testFiles, 'exported.json')
          const { filePath } = await dialog.showSaveDialog(window!, { title: 'Export collection', defaultPath: `${name}.postman_collection.json`, filters: [{ name: 'Postman collection', extensions: ['json'] }] })
          return filePath || null
        },
      },
    }),
    ...remote,
    windowControl: async (action) => controlWindow(window!, action),
    async copyText(text) {
      clipboard.writeText(z.string().max(1_000_000).parse(text))
    },
    ...createAiServices({
      settings: new JsonStore<StoredAi | null>(join(userData, 'ai.json'), null),
      vault,
      http,
      database: { ...database, describe },
      secrets: () => [...secretValues(environments, vault), ...oauth.issued()],
    }),
    ...createDataServices({
      profile,
      host,
      dialogs: {
        async confirm(message, detail, action) {
          if (testFiles) return true
          return confirmAction(window!, message, detail, action)
        },
        async pickExport(name) {
          if (testFiles) return join(testFiles, `${name}.${process.env.DEVNEX_TEST_FORMAT ?? 'csv'}`)
          const { filePath } = await dialog.showSaveDialog(window!, {
            title: 'Export', defaultPath: `${name}.csv`,
            filters: [{ name: 'CSV', extensions: ['csv'] }, { name: 'JSON', extensions: ['json'] }, { name: 'SQL', extensions: ['sql'] }],
          })
          return filePath || null
        },
        async pickImport(kind) {
          if (testFiles) return join(testFiles, kind === 'script' ? 'script.sql' : 'import.csv')
          const { filePaths } = await dialog.showOpenDialog(window!, {
            title: kind === 'script' ? 'Run SQL file' : 'Import CSV or JSON', properties: ['openFile'],
            filters: kind === 'script'
              ? [{ name: 'SQL', extensions: ['sql'] }]
              : [{ name: 'CSV or JSON', extensions: ['csv', 'tsv', 'json', 'ndjson', 'jsonl'] }],
          })
          return filePaths[0] ?? null
        },
      },
    }),
  }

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

  const open = () => {
    window = createWindow()
    window.on('closed', () => {
      http.stop()
      ssh.stop()
      voice.stop()
    })
  }
  open()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) open()
  })
  app.on('will-quit', () => {
    host.stop()
    http.stop()
    ssh.stop()
  })
  if (smoke) void runSmoke(window!, host, http)
}

void app.whenReady().then(start)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
