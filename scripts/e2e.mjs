// Drives the real UI over the DevTools protocol against a live MySQL server.
// Usage: DEVNEX_PASSWORD=... [DEVNEX_ENGINE=mysql|postgresql] [DEVNEX_PORT=...] [DEVNEX_APP=path/to/DevNex.exe] node scripts/e2e.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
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
// Answers the file dialogs in unpackaged builds.
const files = mkdtempSync(join(tmpdir(), 'devnex-e2e-files-'))
env.DEVNEX_TEST_FILES = files
writeFileSync(join(files, 'import.csv'), 'id,name\n2,second\n3,"third, quoted"\n')
writeFileSync(join(files, 'script.sql'), "INSERT INTO devnex_e2e.items VALUES (4, 'from; script');\nINSERT INTO devnex_e2e.items VALUES (4, 'duplicate');\n")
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

/** Clicks "Run statement" in the confirmation window the main process opens for a risky statement. */
async function approve() {
  const boxes = () => fetch('http://127.0.0.1:9334/json').then((r) => r.json()).then((all) => all.filter((t) => t.url.startsWith('data:text/html')))
  let box
  for (let i = 0; i < 100 && !box; i++) {
    await sleep(100)
    box = (await boxes())[0]
  }
  if (!box) throw new Error('A risky statement ran without asking')
  const channel = new WebSocket(box.webSocketDebuggerUrl)
  const replies = new Map()
  let last = 0
  channel.onmessage = ({ data }) => { const m = JSON.parse(data); replies.get(m.id)?.(m.result) }
  await new Promise((r) => (channel.onopen = r))
  const call = (method, params) => new Promise((r) => { replies.set(++last, r); channel.send(JSON.stringify({ id: last, method, params })) })
  let at
  for (let i = 0; i < 100 && !at; i++) {
    await sleep(100)
    at = (await call('Runtime.evaluate', { expression: "(() => { const r = document.querySelector('a.ok')?.getBoundingClientRect(); return r && [r.x + r.width / 2, r.y + r.height / 2] })()", returnByValue: true })).result.value
  }
  // The window closes on the click, so these replies may never come.
  for (const type of ['mousePressed', 'mouseReleased']) void call('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 })
  for (let i = 0; i < 100 && (await boxes()).length; i++) await sleep(100)
  channel.close()
  console.log('ok  a risky statement asks first')
}

const exported = (name) => readFileSync(join(files, name), 'utf8')

async function transfers() {
  const query = (sql) => evaluate(`window.devnex.listProfiles().then((all) => window.devnex.query({ connectionId: all[0].id, executionId: crypto.randomUUID(), sql: ${JSON.stringify(sql)} }))`)
  const drop = async (sql) => {
    const done = query(sql)
    await approve()
    await done
  }
  await drop(engine === 'postgresql' ? 'DROP SCHEMA IF EXISTS devnex_e2e CASCADE' : 'DROP DATABASE IF EXISTS devnex_e2e')
  await query(engine === 'postgresql' ? 'CREATE SCHEMA devnex_e2e' : 'CREATE DATABASE devnex_e2e')
  await query('CREATE TABLE devnex_e2e.items (id INT PRIMARY KEY, name VARCHAR(64))')
  await query("INSERT INTO devnex_e2e.items VALUES (1, 'first')")
  await click('[aria-label="Database explorer"] [title=Refresh]')
  await until('new namespace appears', `!!document.querySelector('[data-database=devnex_e2e]')`)
  await click('[data-database=devnex_e2e]')
  await until('its table appears', `!!document.querySelector('[title="Export items"]')`)

  // Completion knows the tables of the chosen database and their columns.
  const options = `[...document.querySelectorAll('.cm-tooltip-autocomplete [role=option]')].map((o) => o.textContent).join()`
  await evaluate(`document.querySelector('.cm-content').focus()`)
  await send('Input.insertText', { text: 'SELECT * FROM ite' })
  await until('table names are offered', `/\\bitems\\b/.test(${options})`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.insertText', { text: 'ms; SELECT items.' })
  await until('column names are offered', `/\\bname\\b/.test(${options}) && /\\bid\\b/.test(${options})`)
  await screenshot('completion')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })

  const finished = (label, summary) =>
    until(label, `(() => {
      const card = [...document.querySelectorAll('[aria-label="Run stream"] article')].at(-1)
      return card?.querySelector('[data-status]')?.textContent === 'Done' && card.querySelector('[data-summary]').textContent.startsWith(${JSON.stringify(summary)})
    })()`)
  await click('[title="Export items"]')
  await finished('table exports', '1 row(s)')
  if (exported('items.csv') !== 'id,name\r\n1,first\r\n') throw new Error('Unexpected export: ' + exported('items.csv'))
  console.log('ok  exported file is correct')

  await click('[title="Import into items"]')
  await click('[role=dialog] button', 'Choose file')
  await finished('CSV imports', '2 row(s)')
  await click('[title="Run a SQL file"]')
  await evaluate(`document.querySelector('[role=dialog] input[value=skip]').click()`)
  await click('[role=dialog] button', 'Choose file')
  await finished('SQL file runs and reports the bad statement', '1 statement(s) · 1 skipped')
  await screenshot('transfers')

  await click('[title="Query first 100 rows of items"]')
  await until('query result can be exported', `(() => {
    const card = [...document.querySelectorAll('[aria-label="Run stream"] article')].at(-1)
    return card.querySelector('pre')?.textContent.includes('items') && !!card.querySelector('[title="Run again and save every row to a file"]')
  })()`)
  await evaluate(`[...document.querySelectorAll('[title="Run again and save every row to a file"]')].at(-1).click()`)
  await finished('query result exports', '4 row(s)')
  if (!exported('query.csv').includes('"third, quoted"') || !exported('query.csv').includes('from; script')) {
    throw new Error('Unexpected export: ' + exported('query.csv'))
  }
  console.log('ok  imported rows are all there')
  await drop(engine === 'postgresql' ? 'DROP SCHEMA devnex_e2e CASCADE' : 'DROP DATABASE devnex_e2e')
}

/** A stand-in for an AI provider, so no real service is called. */
async function assistant() {
  const received = []
  const provider = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      received.push({ key: req.headers['x-api-key'], body: JSON.parse(body) })
      const review = JSON.parse(body).system.includes('database reviewer')
      if (review) return res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Two findings.\n```sql\nSELECT 1;\n```\n```sql\nSELECT 6 * 7;\n```' }] }))
      res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Counting them.\n\n\`\`\`sql\nSELECT 40 + 2;\n\`\`\`' }] }))
    })
  })
  await new Promise((r) => provider.listen(0, '127.0.0.1', r))
  const set = (label, value) =>
    evaluate(`(() => {
      const input = document.querySelector('[role=dialog] [aria-label=${JSON.stringify(label)}]')
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)

  await click('[aria-label=Composer] button', 'Ask AI')
  await until('provider setup opens first', `!!document.querySelector('[role=dialog][aria-label="AI provider"]')`)
  await set('Address', `http://127.0.0.1:${provider.address().port}`)
  await set('API key', 'e2e-test-key')
  await click('[role=dialog] button[type=submit]')
  await until('provider saved', `!document.querySelector('[role=dialog]')`)
  await click('[aria-label=Composer] button', 'Ask AI')
  await until('ask dialog opens', `!!document.querySelector('[role=dialog][aria-label="Ask AI"]')`)
  await set('Question', 'count the users')
  await click('[role=dialog] button', 'Review')
  await until('request is shown before sending', `document.querySelector('[data-preview]')?.textContent.includes('count the users')`)
  if (received.length) throw new Error('Something was sent before the user agreed')
  const shown = await evaluate(`document.querySelector('[data-preview]').textContent`)
  await screenshot('ai-review')
  await click('[role=dialog] button', 'Send')
  await until('answer arrives', `document.querySelector('[data-answer]')?.textContent.includes('Counting them')`)
  if (received[0].body.messages[0].content !== shown) throw new Error('What was sent differs from what was shown')
  if (received[0].key !== 'e2e-test-key' || !shown.includes('Schema "')) throw new Error('Key or schema missing')
  console.log('ok  exactly the reviewed text was sent')
  await click('article button', 'Load into editor')
  await until('suggestion is loaded, not run', `document.querySelector('.cm-content').textContent.includes('SELECT 40 + 2')`)
  await screenshot('ai-answer')

  await click('[aria-label=Composer] button', 'Run')
  await until('suggestion runs when the user says so', `[...document.querySelectorAll('[role=cell]')].some((c) => c.textContent === '42')`)
  await click('[aria-label="Database explorer"] button', 'Analyse')
  await until('analysis dialog opens', `!!document.querySelector('[role=dialog][aria-label="Analyse schema"]')`)
  await click('[role=dialog] button', 'Review')
  await until('structure is shown before sending', `/index: |constraint: /.test(document.querySelector('[data-preview]')?.textContent ?? '')`)
  await screenshot('ai-schema')
  await click('[role=dialog] button', 'Send')
  await until('findings offer each statement', `!!document.querySelector('[aria-label="Load a statement into the editor"]')`)
  await evaluate(`(() => {
    const select = document.querySelector('[aria-label="Load a statement into the editor"]')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '1')
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await until('the chosen statement is loaded', `document.querySelector('.cm-content').textContent.includes('SELECT 6 * 7')`)
  await evaluate('window.devnex.deleteAiSettings()')
  provider.close()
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
  await click('[data-studio=data]')
  await click('[data-open=data]')
  await click('[title="Side panel"]')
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
  // Answers the app's own confirmation box.
  await evaluate("new MutationObserver(() => document.querySelector('[data-confirm]')?.click()).observe(document.body, { childList: true, subtree: true })")
  await click('[aria-label=History] button')
  await click('button', 'Begin transaction')
  await until('transaction banner shows', `document.body.textContent.includes('Transaction open')`)
  await screenshot('transaction')
  await click('button', 'Rollback')
  await click('[title="Toggle theme"]')
  await screenshot('light')
  await click('[title="Toggle theme"]')
  await assistant()
  if (!packaged) await transfers()
  await click('[title="Connection options"]')
  await click('[data-act]', 'Delete')
  await until('profile and secret removed', `!document.querySelector('button[data-connection]')`)
  console.log('E2E passed')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  // The profile directory is temporary, but saved passwords live in the OS store: always remove them.
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate('window.devnex.listProfiles().then((all) => Promise.all(all.map((p) => window.devnex.deleteProfile(p.id))))').catch(() => {})
    await evaluate('window.devnex.deleteAiSettings()').catch(() => {})
  }
  socket?.close()
  app.kill()
  setTimeout(() => process.exit(), 3000).unref()
  await sleep(1000)
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  rmSync(files, { recursive: true, force: true })
}
