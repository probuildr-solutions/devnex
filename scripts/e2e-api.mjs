// Drives API Studio in the real UI over the DevTools protocol against a local server.
// Usage: [DEVNEX_APP=path/to/DevNex.exe] [DEVNEX_SHOTS=dir] node scripts/e2e-api.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { echo, fakeWebSocketServer } from '../tests/unit/fake-websocket.mts'

const SECRET = 'e2e-secret-token'
const asked = []
const grants = []
const api = http.createServer((req, res) => {
  if (req.url === '/slow') return
  if (req.url.startsWith('/authorize?')) {
    const query = new URL(req.url, 'http://x').searchParams
    res.writeHead(302, { location: `${query.get('redirect_uri')}?code=e2e-code&state=${query.get('state')}` })
    return res.end()
  }
  if (req.url === '/token') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      grants.push(new URLSearchParams(body).get('grant_type'))
      res.end(JSON.stringify({ access_token: SECRET, expires_in: 3600 }))
    })
    return
  }
  // A stand-in for an AI provider, so no real service is called.
  if (req.url === '/v1/messages') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      asked.push(JSON.parse(body))
      res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'The request looks fine.' }] }))
    })
    return
  }
  const ok = req.headers.authorization === `Bearer ${SECRET}` || req.headers['x-api-key'] === SECRET
  res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ path: req.url, authorised: ok }))
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
const base = `127.0.0.1:${api.address().port}`
const feed = await fakeWebSocketServer(echo)

const packaged = process.env.DEVNEX_APP
const userData = mkdtempSync(join(tmpdir(), 'devnex-e2e-api-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
// Answers the file dialogs in unpackaged builds.
const picked = mkdtempSync(join(tmpdir(), 'devnex-e2e-api-files-'))
env.DEVNEX_TEST_FILES = picked
const flags = ['--remote-debugging-port=9335', `--user-data-dir=${userData}`]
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

/** Sets a React-controlled input, textarea or select. */
const set = (selector, value, index = 0) =>
  evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })()`)

async function screenshot(name) {
  if (!process.env.DEVNEX_SHOTS) return
  await sleep(400)
  const { result } = await send('Page.captureScreenshot')
  writeFileSync(join(process.env.DEVNEX_SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'))
}

const card = (n) => `document.querySelectorAll('article')[${n}]`

try {
  let target
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200)
    target = await fetch('http://127.0.0.1:9335/json')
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
  await click('[data-studio=api]')
  await until('API studio shows', `!!document.querySelector('[aria-label=URL]')`)

  await click('[title="New environment"]')
  await set('[aria-label="Environment name"]', 'E2E')
  await set('[aria-label="Variable value"]', base)
  await click('[role=dialog] button', '+ Variable')
  await set('[aria-label="Variable name"]', 'token', 1)
  await evaluate(`document.querySelectorAll('[role=dialog] input[type=checkbox]')[1].click()`)
  await set('[aria-label="Variable value"]', SECRET, 1)
  await click('[role=dialog] button[type=submit]')
  await until('environment saved and selected', `document.querySelector('[data-environment][aria-pressed=true]')?.textContent.includes('E2E')`)

  await set('[aria-label=URL]', '{{base}}/users')
  await click('[aria-label=Composer] button', 'auth')
  await set('[aria-label=Authentication]', 'bearer')
  await set('[aria-label=Token]', '{{token}}')
  await click('[aria-label=Composer] button', 'checks')
  await set('[aria-label=Checks]', 'status == 200\njson $.authorised == true\nheader content-type contains xml')
  await click('[aria-label=Composer] button', 'Send')
  await until('response card shows 200', `${card(0)}?.querySelector('[data-status]')?.textContent.startsWith('200')`)
  await until('secret variable reached the server', `${card(0)}.querySelector('[data-body]').textContent.includes('"authorised": true')`)
  await until('checks are counted on the card', `${card(0)}.querySelector('[data-checks]')?.textContent.trim() === '2/3 checks'`)
  await click('[data-checks]')
  await until('the failed check says what was found', `${card(0)}.querySelector('[data-check=fail]')?.textContent.includes('header content-type contains xml — got application/json')`)
  await screenshot('api-response')

  await click('[aria-label=Composer] button', 'Save')
  await set('[aria-label="Request name"]', 'List users')
  await set('[aria-label="Collection"]', 'Demo')
  await click('[aria-label="Save request"] button[type=submit]')
  await until('request saved to the Atlas', `document.querySelector('[aria-label="Saved requests"]').textContent.includes('List users')`)

  await set('[aria-label=URL]', '{{base}}/slow')
  await click('[aria-label=Composer] button', 'Send')
  await until('slow request can be cancelled', `${card(1)}?.textContent.includes('Cancel')`)
  await click('article button', 'Cancel')
  await until('request cancelled', `${card(1)}.textContent.includes('Request cancelled')`)

  await click('[data-saved]')
  await until('saved request reloads', `document.querySelector('[aria-label=URL]').value === '{{base}}/users'`)
  await until('checks are saved with it', `document.querySelector('[aria-label=Checks]')?.value.includes('json $.authorised == true')`)
  await click('[aria-label=Composer] button', 'cURL')
  await until('request is copied as curl', `document.body.innerText.includes('Copied as curl')`)
  await click('[aria-label=Composer] button', 'History')
  await until('history recorded', `document.querySelector('[aria-label=History]')?.textContent.includes('{{base}}/slow')`)
  await click('[aria-label=Composer] button', 'History')

  await set('[aria-label=URL]', `ws://${feed.address}/feed`)
  await until('composer offers to connect', `[...document.querySelectorAll('[aria-label=Composer] button')].some((b) => b.textContent === 'Connect')`)
  await click('[aria-label=Composer] button', 'Connect')
  await until('socket connects', `${card(2)}?.querySelector('[data-status]')?.textContent === 'Connected'`)
  await set('[aria-label=Message]', 'hello socket')
  await click('article button', 'Send')
  await until('message echoed back', `${card(2)}.querySelector('[data-message=in]')?.textContent.includes('hello socket')`)
  await screenshot('api-socket')
  await click('article button', 'Disconnect')
  await until('socket closes', `${card(2)}.querySelector('[data-status]').textContent === 'Closed 1000'`)

  await set('[aria-label=URL]', '{{base}}/keyed')
  await click('[aria-label=Composer] button', 'auth')
  await set('[aria-label=Authentication]', 'apikey')
  await set('[aria-label="Key name"]', 'X-API-Key')
  await set('[aria-label="Key value"]', '{{token}}')
  await click('[aria-label=Composer] button', 'Send')
  await until('an API key from a secret variable is accepted', `${card(3)}?.querySelector('[data-body]')?.textContent.includes('"authorised": true')`)

  await set('[aria-label=URL]', "curl -X PUT http://example.test/y -H 'Authorization: Bearer pasted' -d 'a=1'")
  await until('a pasted curl command fills the composer', `document.querySelector('[aria-label=URL]').value === 'http://example.test/y' &&
    document.querySelector('[aria-label=Method]').value === 'PUT' && document.querySelector('[aria-label=Authentication]').value === 'bearer' &&
    document.querySelector('[aria-label=Token]').value === 'pasted'`)

  await evaluate(`window.devnex.saveAiSettings({ kind: 'anthropic', baseUrl: 'http://${base}', model: 'claude-opus-5-5', apiKey: 'e2e-test-key' })`)
  await evaluate(`[...${card(0)}.querySelectorAll('button')].find((b) => b.textContent.includes('Debug with AI')).click()`)
  await until('debug dialog opens', `!!document.querySelector('[role=dialog][aria-label="Debug with AI"]')`)
  await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').click()`)
  await click('[role=dialog] button', 'Review')
  await until('exchange is shown before sending', `document.querySelector('[data-preview]')?.textContent.includes('200 OK')`)
  const shown = await evaluate(`document.querySelector('[data-preview]').textContent`)
  if (asked.length || shown.includes(SECRET) || !shown.includes('"authorised":true')) throw new Error('Unexpected preview: ' + shown)
  await screenshot('api-debug')
  await click('[role=dialog] button', 'Send')
  await until('advice arrives', `[...document.querySelectorAll('[data-answer]')].some((a) => a.textContent.includes('looks fine'))`)
  if (asked[0].messages[0].content !== shown) throw new Error('What was sent differs from what was shown')
  console.log('ok  only the reviewed, masked text was sent')

  await click('article button', 'Follow up')
  await until('follow-up dialog opens', `!!document.querySelector('[role=dialog][aria-label="Follow-up question"]')`)
  await set('[role=dialog] [aria-label=Question]', 'Is the token the problem?')
  await click('[role=dialog] button', 'Review')
  await until('the whole conversation is shown', `(document.querySelector('[data-preview]')?.textContent ?? '').startsWith('New question:\\nIs the token the problem?') && document.querySelector('[data-preview]').textContent.includes('Earlier answer:\\nThe request looks fine.')`)
  const again = await evaluate(`document.querySelector('[data-preview]').textContent`)
  if (asked.length !== 1) throw new Error('Sent before the follow-up was confirmed')
  await click('[role=dialog] button', 'Send')
  await until('follow-up is answered', `document.querySelectorAll('[data-answer]').length === 2`)
  const roles = asked[1].messages.map((m) => m.role).join()
  if (roles !== 'user,assistant,user' || !again.includes(asked[1].messages[0].content)) throw new Error('Follow-up sent something else: ' + roles)
  console.log('ok  follow-up sent the shown conversation')

  await evaluate(`[...${card(2)}.querySelectorAll('button')].find((b) => b.textContent.includes('Debug with AI')).click()`)
  await until('socket debug dialog opens', `!!document.querySelector('[role=dialog][aria-label="Debug with AI"]')`)
  await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').click()`)
  await click('[role=dialog] button', 'Review')
  await until('session is shown before sending', `document.querySelector('[data-preview]')?.textContent.includes('closed with code 1000')`)
  const session = await evaluate(`document.querySelector('[data-preview]').textContent`)
  if (asked.length !== 2 || !session.includes('← hello socket') || !session.includes('→ hello socket') || session.includes(SECRET)) throw new Error('Unexpected session preview: ' + session)
  await click('[role=dialog] button', 'Send')
  await until('session advice arrives', `document.querySelectorAll('[data-answer]').length === 3`)
  if (asked[2].messages[0].content !== session) throw new Error('What was sent differs from what was shown')
  console.log('ok  socket session sent as shown')

  if (!packaged) {
    await click('[title="Export Demo"]')
    await until('collection exports', `document.body.textContent.includes('Exported 1 request(s)')`)
    const exported = readFileSync(join(picked, 'exported.json'), 'utf8')
    if (!exported.includes('{{token}}') || exported.includes(SECRET)) throw new Error('Unexpected export: ' + exported)
    writeFileSync(join(picked, 'collection.json'), exported)
    await click('[title="Import a Postman collection"]')
    await until('collection imports beside the original', `[...document.querySelectorAll('[aria-label="Saved requests"] h3')].map((h) => h.textContent).join() === 'Demo,Demo (2)'`)
    await screenshot('api-collections')
  }

  if (!packaged) {
    await set('[aria-label=URL]', '{{base}}/oauth')
    if (!(await evaluate(`!!document.querySelector('[aria-label=Authentication]')`))) await click('[aria-label=Composer] button', 'auth')
    await set('[aria-label=Authentication]', 'oauth2')
    for (const [grant, label] of [['client_credentials', 'client credentials'], ['authorization_code', 'browser sign-in']]) {
      await set('[aria-label="Grant type"]', grant)
      if (grant === 'authorization_code') await set('[aria-label="Authorization URL"]', 'http://{{base}}/authorize')
      await set('[aria-label="Token URL"]', 'http://{{base}}/token')
      await set('[aria-label="Client ID"]', 'e2e-app')
      const before = await evaluate(`document.querySelectorAll('[aria-label="Run stream"] article').length`)
      await click('[aria-label=Composer] button', 'Send')
      await until(`OAuth 2 ${label} gets a token the server accepts`, `(() => { const cards = document.querySelectorAll('[aria-label="Run stream"] article'); return cards.length > ${before} && [...cards].at(-1).querySelector('[data-body]')?.textContent.includes('"authorised": true') })()`)
    }
    if (grants.join() !== 'client_credentials,authorization_code') throw new Error('Unexpected grants: ' + grants)
    await screenshot('api-oauth')
  }

  {
    const cards = `document.querySelectorAll('[aria-label="Run stream"] article')`
    const send = async (what, check) => {
      const before = await evaluate(`${cards}.length`)
      await click('[aria-label=Composer] button', 'Send')
      await until(what, `(() => { const all = ${cards}; const last = [...all].at(-1); return all.length > ${before} && (${check}) })()`)
    }
    await set('[aria-label=URL]', '{{base}}/captured-path')
    await click('[aria-label=Composer] button', 'checks')
    await set('[aria-label=Captures]', 'seen = json $.path')
    await send('a response value is saved as a variable', `last.querySelector('[data-captures]')?.textContent.includes('1/1 saved')`)
    await set('[aria-label=Captures]', '')
    await set('[aria-label=URL]', '{{base}}{{seen}}')
    await send('the next request uses the saved value', `last.querySelector('[data-body]')?.textContent.includes('"path": "/captured-path"')`)
    await screenshot('api-capture')
  }

  const stored = readdirSync(userData).filter((f) => f.endsWith('.json'))
    .map((f) => readFileSync(join(userData, f), 'utf8')).join()
  if (!stored.includes('{{token}}') || stored.includes(SECRET)) throw new Error('Secret handling on disk is wrong')
  console.log('ok  no secret on disk')

  await click('[title="Toggle theme"]')
  await screenshot('api-light')
  await click('[title="Toggle theme"]')
  console.log('API E2E passed')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  // Secrets live in the OS store, not the temporary directory: always remove them.
  if (socket?.readyState === WebSocket.OPEN) {
    await evaluate('window.devnex.deleteAiSettings()').catch(() => {})
    await evaluate('window.devnex.listEnvironments().then((all) => Promise.all(all.map((e) => window.devnex.deleteEnvironment(e.id))))').catch(() => {})
  }
  socket?.close()
  app.kill()
  api.closeAllConnections()
  api.close()
  feed.close()
  await sleep(1000)
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  rmSync(picked, { recursive: true, force: true })
}
