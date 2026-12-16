// Drives the Servers studio in the real UI against the server from scripts/ssh-test-server.sh.
// Usage: [DEVNEX_SHOTS=dir] node scripts/e2e-ssh.mjs
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PASSWORD = 'local-test-only'
const userData = mkdtempSync(join(tmpdir(), 'devnex-e2e-ssh-'))
const files = mkdtempSync(join(tmpdir(), 'devnex-e2e-files-'))
const payload = randomBytes(3_000_000)
writeFileSync(join(files, 'upload.bin'), payload)

// The trust prompt is a native dialog, so record the server's key in advance.
const fingerprint = execFileSync('docker', ['exec', 'devnex-ssh', 'ssh-keygen', '-lf', '/etc/ssh/ssh_host_ed25519_key.pub'])
  .toString().split(' ')[1]
writeFileSync(join(userData, 'known-hosts.json'), JSON.stringify({ '127.0.0.1:2222': { algorithm: 'ssh-ed25519', fingerprint } }))

const env = { ...process.env, DEVNEX_TEST_FILES: files }
delete env.ELECTRON_RUN_AS_NODE
const app = spawn(createRequire(import.meta.url)('electron'), ['.', '--remote-debugging-port=9336', `--user-data-dir=${userData}`], { env })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let socket
let id = 0
const pending = new Map()
const send = (method, params = {}) =>
  new Promise((resolve) => {
    pending.set(++id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })

async function evaluate(expression) {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? expression)
  return reply.result.result.value
}

async function until(label, expression) {
  for (let i = 0; i < 150; i++) {
    if (await evaluate(expression)) return console.log(`ok  ${label}`)
    await sleep(100)
  }
  throw new Error(`Timed out: ${label}\n${await evaluate('document.body.innerText')}`)
}

const click = (selector, text) =>
  evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => !${JSON.stringify(text ?? '')} || e.textContent.includes(${JSON.stringify(text ?? '')})).click()`)

const set = (selector, value) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })()`)

/** Types into the focused terminal the way a keyboard would. */
async function type(line) {
  await evaluate(`document.querySelector('.xterm textarea').focus()`)
  await send('Input.insertText', { text: line })
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
}

async function screenshot(name) {
  if (!process.env.DEVNEX_SHOTS) return
  await sleep(400)
  const { result } = await send('Page.captureScreenshot')
  writeFileSync(join(process.env.DEVNEX_SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'))
}

const screen = `document.querySelector('.xterm-rows')?.textContent ?? ''`
const entry = (name) => `document.querySelector('[data-entry="${name}"]')`

try {
  let target
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200)
    target = await fetch('http://127.0.0.1:9336/json')
      .then((r) => r.json())
      .then((list) => list.find((t) => t.type === 'page'), () => undefined)
  }
  socket = new WebSocket(target.webSocketDebuggerUrl)
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    pending.get(message.id)?.(message)
  }
  await new Promise((r) => (socket.onopen = r))
  await evaluate('window.confirm = () => true')

  await until('window loaded', `!!document.querySelector('h1')`)
  await click('[data-studio=ssh]')
  await click('[title="New SSH server"]')
  await set('[aria-label="Server name"]', 'E2E box')
  await set('[aria-label=Host]', '127.0.0.1')
  await set('[aria-label=Port]', '2222')
  await set('[aria-label=Username]', 'tester')
  await set('[aria-label=Secret]', PASSWORD)
  await click('[role=dialog] button[type=submit]')
  await until('server saved', `!!document.querySelector('button[data-server]') && !document.querySelector('[role=dialog]')`)

  await click('button[data-server]', 'E2E box')
  await until('shell connects', `document.querySelector('article [data-status]')?.textContent === 'Connected'`)
  await type('echo dev$((40+2))nex')
  await until('command runs in the terminal', `(${screen}).includes('dev42nex')`)
  await type('stty size')
  await until('terminal size reached the server', `/size\\d+ \\d{2,3}/.test(${screen})`)
  await type('printf hello > note.txt; yes | head -c 5000000 >/dev/null; seq 1 20000; echo fin$((1+1))')
  await until('a flood of output is drawn to the end', `(${screen}).includes('fin2')`)

  await until('Atlas shows the home directory', `document.querySelector('[data-path]')?.textContent === '/home/tester'`)
  await click('[aria-label="Remote files"] [title=Refresh]')
  await until('new file is listed', `!!${entry('note.txt')}`)
  await click('[aria-label="Remote files"] button', 'New folder')
  await set('[aria-label="Folder name"]', 'uploads')
  await click('[aria-label="Remote files"] button', 'Create')
  await until('folder created', `!!${entry('uploads')}`)
  await click('[title="Open uploads"]')
  await until('folder opens', `document.querySelector('[data-path]').textContent.endsWith('/uploads')`)
  await click('[aria-label="Remote files"] button', 'Upload')
  await until('upload finishes', `!!document.querySelector('[data-transfer=done]') && !!${entry('upload.bin')}`)
  await click('[title="Download upload.bin"]')
  await until('download finishes', `document.querySelectorAll('[data-transfer=done]').length === 2`)
  if (!readFileSync(join(files, 'downloaded-upload.bin')).equals(payload)) throw new Error('Downloaded file differs')
  console.log('ok  downloaded file is identical')

  await click('[title="Options for upload.bin"]')
  await set('[aria-label="Permissions"]', '600')
  await set('[aria-label="New name"]', 'renamed.bin')
  await click('[data-entry] button[type=submit]')
  await until('file renamed', `!!${entry('renamed.bin')}`)
  await screenshot('ssh')
  await click('[title="Options for renamed.bin"]')
  await click('[data-entry] button', 'Delete')
  await until('file deleted', `!${entry('renamed.bin')}`)

  await type('exit')
  await until('session closes on exit', `document.querySelector('article [data-status]').textContent === 'Closed'`)

  const stored = readdirSync(userData).filter((f) => f.endsWith('.json'))
    .map((f) => readFileSync(join(userData, f), 'utf8')).join()
  if (stored.includes(PASSWORD)) throw new Error('The password was written to disk')
  console.log('ok  no password on disk')
  console.log('SSH E2E passed')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  // Passwords live in the OS store, not the temporary directory: always remove them.
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate('window.devnex.listServers().then((all) => Promise.all(all.map((s) => window.devnex.deleteServer(s.id))))').catch(() => {})
  }
  socket?.close()
  app.kill()
  await sleep(1000)
  for (const dir of [userData, files]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
