// Drives the real UI over the DevTools protocol against a live MySQL server.
// Usage: DEVNEX_PASSWORD=... [DEVNEX_ENGINE=mysql|postgresql] [DEVNEX_PORT=...] [DEVNEX_APP=path/to/DevNex.exe] node scripts/e2e.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const engine = process.env.DEVNEX_ENGINE ?? 'mysql'
// A system catalogue that every server has, and a value expected in it.
const sample = engine === 'postgresql'
  ? { port: '5432', namespace: 'pg_catalog', table: 'pg_roles', expect: 'postgres' }
  : { port: '3306', namespace: 'mysql', table: 'user', expect: 'root' }
const password = process.env.DEVNEX_PASSWORD
const port = process.env.DEVNEX_PORT ?? sample.port
if (!password) throw new Error('Set DEVNEX_PASSWORD')

const packaged = process.env.DEVNEX_APP
const userData = mkdtempSync(join(tmpdir(), 'devnex-e2e-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.DEVNEX_PASSWORD
const flags = ['--remote-debugging-port=9334', `--user-data-dir=${userData}`]
const app = spawn(packaged ?? createRequire(import.meta.url)('electron'), packaged ? flags : ['.', ...flags], { env })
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
  for (let i = 0; i < 100; i++) {
    if (await evaluate(expression)) return console.log(`ok  ${label}`)
    await sleep(100)
  }
  throw new Error(`Timed out: ${label}\n${await evaluate('document.body.innerText')}`)
}

const click = (selector, text) =>
  evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => !${JSON.stringify(text ?? '')} || e.textContent.includes(${JSON.stringify(text ?? '')})).click()`)

const fill = (label, value) =>
  evaluate(`(() => {
    const input = [...document.querySelectorAll('[role=dialog] label')]
      .find((l) => l.firstElementChild?.textContent === ${JSON.stringify(label)}).querySelector('input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)

async function screenshot(name) {
  if (!process.env.DEVNEX_SHOTS) return
  await sleep(400) // let colour transitions finish
  const { result } = await send('Page.captureScreenshot')
  writeFileSync(join(process.env.DEVNEX_SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'))
}

try {
  let target
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200)
    target = await fetch('http://127.0.0.1:9334/json')
      .then((r) => r.json())
      .then((list) => list.find((t) => t.type === 'page'), () => undefined)
  }
  socket = new WebSocket(target.webSocketDebuggerUrl)
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    pending.get(message.id)?.(message)
  }
  await new Promise((r) => (socket.onopen = r))

  await until('window loaded', `!!document.querySelector('h1')`)
  await click('[title="New connection"]')
  await evaluate(`(() => {
    const select = document.querySelector('[role=dialog] select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(engine)})
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await fill('Name', 'E2E server')
  await fill('Port', port)
  await fill('Password', password)
  await click('[role=dialog] button', 'Test')
  await until('connection test succeeds', `document.querySelector('[role=status]')?.textContent.startsWith('Connected to')`)
  await click('[role=dialog] button', 'Save')
  await until('profile saved', `!document.querySelector('[role=dialog]')`)
  await click('button[data-connection]', 'E2E server')
  await until('explorer lists databases', `document.querySelector('[aria-label="Database explorer"]')?.textContent.includes('information_schema')`)
  console.log(`    engine: ${engine}`)
  await click('[aria-label=Composer] button', 'Run')
  await until('query returns a grid', `!!document.querySelector('[role=cell]')`)
  await click(`[data-database="${sample.namespace}"]`)
  await until('tables load', `!!document.querySelector('[title="Query first 100 rows of ${sample.table}"]')`)
  await click(`[title="Query first 100 rows of ${sample.table}"]`)
  await until('table preview shows rows', `[...document.querySelectorAll('[role=table]')].some((t) => t.textContent.includes('${sample.expect}'))`)
  await screenshot('results')
  await click('[aria-label=Composer] button', 'History')
  await until('history recorded', `document.querySelector('[aria-label=History]')?.textContent.includes('LIMIT 100')`)
  await evaluate('window.confirm = () => true')
  await click('[aria-label=History] button')
  await click('button', 'Begin transaction')
  await until('transaction banner shows', `document.body.textContent.includes('Transaction open')`)
  await screenshot('transaction')
  await click('button', 'Rollback')
  await click('[title="Toggle theme"]')
  await screenshot('light')
  await click('[title="Toggle theme"]')
  await click('[title="Connection options"]')
  await click('button.row', 'Delete')
  await until('profile and secret removed', `!document.querySelector('button[data-connection]')`)
  console.log('E2E passed')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  // The profile directory is temporary, but saved passwords live in the OS store: always remove them.
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate('window.devnex.listProfiles().then((all) => Promise.all(all.map((p) => window.devnex.deleteProfile(p.id))))').catch(() => {})
  }
  socket?.close()
  app.kill()
  await sleep(1000)
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
