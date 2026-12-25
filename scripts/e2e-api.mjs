// Drives API Studio in the real UI over the DevTools protocol against a local server.
// Usage: [DEVNEX_APP=path/to/DevNex.exe] [DEVNEX_SHOTS=dir] node scripts/e2e-api.mjs
import { execFileSync, spawn } from 'node:child_process'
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
// A synthesised recording stands in for the microphone, so the real recognizer is exercised.
if (process.platform === 'win32') {
  const wave = join(picked, 'voice.wav')
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${wave}'); $p = New-Object System.Speech.Synthesis.PromptBuilder; $p.AppendBreak([TimeSpan]::FromSeconds(1)); $p.AppendText('open data studio'); $p.AppendBreak([TimeSpan]::FromSeconds(3)); $p.AppendText('press history'); $p.AppendBreak([TimeSpan]::FromSeconds(3)); $p.AppendText('command palette'); $p.AppendBreak([TimeSpan]::FromSeconds(3)); $p.AppendText('toggle atlas'); $p.AppendBreak([TimeSpan]::FromSeconds(2)); $s.Speak($p); $s.Dispose()`])
  env.DEVNEX_VOICE_WAVE = wave
  env.DEVNEX_VOICE_STEPWISE = '1'
}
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
  await new Promise((r) => setTimeout(r, 500))
  await screenshot('boot')
  await new Promise((r) => setTimeout(r, 1700))
  await screenshot('reactor')
  await click('[data-studio=api]')
  await new Promise((r) => setTimeout(r, 900))
  await screenshot('reactor-api')
  await click('[data-open=api]')
  await new Promise((r) => setTimeout(r, 600))
  await screenshot('no-panel')
  await click('[title="Side panel"]')
  await until('API studio shows', `!!document.querySelector('[aria-label=URL]')`)
  await until('the empty message is centred on the window, panel or not', `(() => { const b = document.querySelector('[data-empty]').getBoundingClientRect(); return !!document.querySelector('aside') && Math.abs(b.x + b.width / 2 - innerWidth / 2) < 2 && Math.abs(b.y + b.height / 2 - innerHeight / 2) < 2 })()`)
  await screenshot('empty')
  if (process.platform === 'win32') {
    await click('.voice-core')
    await until('a spoken command opens the Data studio', `!!document.querySelector('.flow-data')`)
    await screenshot('voice')
    await until('a button on screen can be pressed by name', `document.querySelector('[data-voice]').textContent.includes('✓ press history')`)
    await until('the command palette opens by voice', `!!document.querySelector('[role=dialog][aria-label="Command palette"]')`)
    await until('a menu command in the open palette runs by voice', `!document.querySelector('[role=dialog][aria-label="Command palette"]') && document.querySelector('[data-voice]').textContent.includes('✓ toggle atlas')`)
    await click('[aria-label="Stop voice commands"]')
    await until('listening stops', `!!document.querySelector('[data-voice=off]')`)
    // "Toggle atlas" hid the side panel; the steps below expect it.
    await click('[title="Side panel"]')
  }
  // Each studio has its own movement behind the radar.
  for (const studio of ['data', 'ssh', 'api']) {
    await click(`[data-open=${studio}]`)
    await until(`${studio} shows its own flow`, `!!document.querySelector('.flow-${studio === 'ssh' ? 'shell' : studio}')`)
    await new Promise((r) => setTimeout(r, 1200))
    await screenshot(`flow-${studio}`)
  }
  await new Promise((r) => setTimeout(r, 1500))

  await click('[title="New environment"]')
  await set('[aria-label="Environment name"]', 'E2E')
  await set('[aria-label="Variable value"]', base)
  await click('[role=dialog] button', '+ Variable')
  await set('[aria-label="Variable name"]', 'token', 1)
  await evaluate(`document.querySelectorAll('[role=dialog] input[type=checkbox]')[1].click()`)
  await set('[aria-label="Variable value"]', SECRET, 1)
  await new Promise((r) => setTimeout(r, 400))
  await screenshot('dialog')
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
  await screenshot('loader')
  await click('article button', 'Cancel')
  await until('request cancelled', `${card(1)}.textContent.includes('Request cancelled')`)

  await click('[data-saved]')
  await until('saved request reloads', `document.querySelector('[aria-label=URL]').value === '{{base}}/users'`)
  await until('checks are saved with it', `document.querySelector('[aria-label=Checks]')?.value.includes('json $.authorised == true')`)
  await click('[aria-label=Composer] button', 'cURL')
  await until('request is copied as curl', `document.body.innerText.includes('Copied as curl')`)
  await set('[aria-label="Copy as code"]', 'python')
  await until('request is copied as code', `document.body.innerText.includes('Copied as Python requests')`)
  // The saved request owns its calls: a new request starts empty, and opening this one brings them back.
  const stream = `document.querySelectorAll('[aria-label="Run stream"] article').length`
  const calls = () => { try { return readdirSync(join(userData, 'calls')).flatMap((f) => JSON.parse(readFileSync(join(userData, 'calls', f), 'utf8'))).length } catch { return 0 } }
  for (let i = 0; i < 50 && calls() < 2; i++) await sleep(100)
  if (calls() !== 2) throw new Error(`Expected both calls to be kept with the request, found ${calls()}`)
  console.log('ok  both calls are kept with the saved request')
  await click('[aria-label="Saved requests"] button', 'New request')
  await until('a new request starts with no calls', `${stream} === 0 && document.querySelector('[aria-label=URL]').value === ''`)
  const chosen = `document.querySelector('[aria-label=Environment]').selectedOptions[0].textContent`
  await until('a new request has no environment until one is chosen', `${chosen} === 'No environment'`)
  await click('[data-saved]')
  await until('the saved request shows its calls again', `${stream} === 2`)
  await until('and brings back its environment', `${chosen} === 'E2E'`)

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
    await click('[title^="Import a Postman"]')
    await until('collection imports beside the original', `[...document.querySelectorAll('[aria-label="Saved requests"] h3')].map((h) => h.textContent).join() === 'Demo,Demo (2)'`)
    writeFileSync(join(picked, 'collection.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'Described' }, servers: [{ url: 'http://{{base}}' }], paths: { '/described': { get: { summary: 'From OpenAPI' } } } }))
    await click('[title^="Import a Postman"]')
    await until('an OpenAPI description imports', `[...document.querySelectorAll('[aria-label="Saved requests"] h3')].some((h) => h.textContent === 'Described') && document.body.textContent.includes('From OpenAPI')`)
    writeFileSync(join(picked, 'collection.json'), JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: 'https://recorded.test/items', headers: [] } }] } }))
    await click('[aria-label="Saved requests"] button', 'Import…')
    await until('a HAR recording imports', `document.querySelector('[aria-label="Saved requests"]').textContent.includes('01 GET /items')`)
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
    await evaluate(`void (document.querySelector('[aria-label="Saved requests"]') || document.querySelector('[title="Side panel"]').click())`)
    const cards = `document.querySelectorAll('[aria-label="Run stream"] article').length`
    await until('the Atlas offers a new request', `!!document.querySelector('[aria-label="Saved requests"]')`)
    await evaluate(`document.querySelector('[data-saved]').click()`)
    await evaluate(`new Promise((r) => setTimeout(r, 300))`)
    await click('[aria-label="Saved requests"] button', 'New request')
    await set('[aria-label=URL]', '{{base}}/unsaved')
    await click('[aria-label=Composer] button', 'Send')
    await until('a new request has only its own call', `${cards} === 1`)
    await click('[aria-label="Saved requests"] button', 'New request')
    await until('leaving it unsaved sets it aside', `${cards} === 0 && !!document.querySelector('[data-unsaved]')`)
    await click('[data-unsaved]')
    await until('it can be taken up again with its call', `${cards} === 1 && document.querySelector('[aria-label=URL]').value === '{{base}}/unsaved'`)
    await screenshot('new-request')
  }

  {
    // A collection runs in order, passes values along, and stops at the first request that fails.
    await evaluate(`window.devnex.listEnvironments().then(async (all) => {
      const environmentId = all.find((e) => e.name === 'E2E').id
      const auth = { type: 'bearer', token: '{{token}}' }
      const save = (name, url, more) => window.devnex.saveRequest({ name, collection: 'Flow', environmentId, request: { method: 'GET', url, auth, ...more } })
      await save('1 first', '{{base}}/one', { captures: [{ name: 'seen', from: 'json', target: '$.path' }] })
      await save('2 second', '{{base}}{{seen}}-two', { assertions: [{ type: 'json', target: '$.path', op: '==', value: '/one-two' }] })
      await save('3 stops', '{{base}}/{{nothing}}')
      await save('4 never', '{{base}}/four')
    })`)
    const runs = `document.querySelectorAll('[aria-label="Run stream"] [data-kind=collection]')`
    const last = `[...${runs}].at(-1)`
    await click('[title="Run Demo"]')
    await until('running a collection asks first', `document.querySelector('[role=alertdialog]')?.textContent.includes('1 request(s) from "Demo"')`)
    await click('[data-confirm]')
    await until('a failed check fails the run', `${last}?.querySelector('[data-status]').textContent === 'Failed' && ${last}.textContent.includes('1 check(s) failed')`)
    // Run Demo again: the card for its second run can be compared with the first.
    await click('[title="Run Demo"]')
    await click('[data-confirm]')
    await until('the run is repeated', `${runs}.length === 2 && ${last}.querySelector('[data-status]').textContent === 'Failed'`)
    await click('[data-saved]', 'List users')
    const newest = `[...document.querySelectorAll('[aria-label="Run stream"] [data-kind=http]')].at(-1)`
    await until('a later call can be compared with the one before', `[...(${newest}?.querySelectorAll('button') ?? [])].some((b) => b.textContent === 'Changes')`)
    await evaluate(`[...${newest}.querySelectorAll('button')].find((b) => b.textContent === 'Changes').click()`)
    await until('the comparison is shown', `!!${newest}.querySelector('[data-changes]')`)
    await screenshot('changes')
    // A response that carries a token says what is in it. This one expired long ago. The server echoes
    // the path, so the token sent in it comes back; the second send also gives Changes something to show.
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const jwt = `${part({ alg: 'HS256' })}.${part({ sub: 'ada', exp: 1000 })}.c2ln`
    const tab = (name) => `[...(${newest}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.startsWith('${name}'))`
    await set('[aria-label=URL]', `{{base}}/${jwt}`)
    await click('[aria-label=Composer] button', 'Send')
    await until('a response with a token offers to decode it', `!!${tab('JWT')}`)
    await evaluate(`${tab('JWT')}.click()`)
    await until('the claims and the expiry are shown', `/expired[\\s\\S]*"sub": "ada"/.test(${newest}.querySelector('[data-tokens]')?.textContent ?? '')`)
    await evaluate(`${tab('Changes')}.click()`)
    await until('different responses show removed and added lines', `!!${newest}.querySelector('[data-diff="-"]') && !!${newest}.querySelector('[data-diff="+"]')`)
    await screenshot('diff')
    await click('[title="Run Flow"]')
    await click('[data-confirm]')
    await until('values pass along and the run stops at the first failure', `[...(${last}?.querySelectorAll('[data-step]') ?? [])].map((n) => n.dataset.step).join() === 'passed,passed,failed,skipped'`)
    await screenshot('collection-run')
    await click('[aria-label="Run stream"] [data-step]', '2 second')
    await until('a step opens its request with the call it made', `document.querySelector('[aria-label=URL]').value === '{{base}}{{seen}}-two' && !!document.querySelector('[aria-label="Run stream"] [data-kind=http]')`)
    await until('a kept call shows its checks as they came out', `document.querySelector('[aria-label="Run stream"] [data-kind=http] [data-checks]')?.textContent.trim() === '1/1 checks'`)
  }

  {
    // A global variable fills a request that has no environment.
    await click('[aria-label="Saved requests"] button', '+ New request')
    await click('[title="Variables every request can use"]')
    await click('[role=dialog][aria-label=Environment] button', '+ Variable')
    const rows = await evaluate(`document.querySelectorAll('[aria-label="Variable name"]').length`)
    await set('[aria-label="Variable name"]', 'gpath', rows - 1)
    await set('[aria-label="Variable value"]', 'from-globals', rows - 1)
    await screenshot('globals')
    await click('[role=dialog][aria-label=Environment] button', 'Save')
    await until('the globals are saved, and are not an environment to select', `!document.querySelector('[role=dialog]') && ![...document.querySelector('[aria-label=Environment]').options].some((o) => o.text === 'Globals')`)
  }

  {
    // The Atlas can be widened and narrowed, and a double click puts it back.
    await evaluate(`void (document.querySelector('[aria-label="Saved requests"]') || document.querySelector('[title="Side panel"]').click())`)
    const wide = `Math.round(document.querySelector('[aria-label="Saved requests"]').getBoundingClientRect().width)`
    await until('the Atlas starts at its usual width', `${wide} === 288`)
    const edge = await evaluate(`(() => { const b = document.querySelector('[aria-label="Atlas width"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: edge.x, y: edge.y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x - 60, y: edge.y, button: 'left', buttons: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: edge.x - 60, y: edge.y, button: 'left', clickCount: 1 })
    await until('dragging its edge narrows it', `${wide} < 250 && ${wide} >= 200`)
    await evaluate(`document.querySelector('[aria-label="Atlas width"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
    await until('the arrows widen it', `${wide} > 245`)
    await screenshot('resized')
    await evaluate(`document.querySelector('[aria-label="Atlas width"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    await until('a double click puts it back', `${wide} === 288`)
  }

  {
    await screenshot('studio')
    await click('[data-core]')
    await until('the core opens the reactor', `getComputedStyle(document.querySelector('.reactor')).visibility === 'visible'`)
    await new Promise((r) => setTimeout(r, 700))
    // Real hit testing: nothing may lie on top of a studio.
    // Real hit testing: each slice must be what lies under its own label.
    await until('its slices can be clicked', `[...document.querySelectorAll('.slice')].every((n) => { const b = n.querySelector('.slice-label').getBoundingClientRect(); return n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) })`)
    await screenshot('slices')
    // A segment's box is the whole reactor, so its hint has to follow the pointer.
    const at = await evaluate(`(() => { const b = document.querySelector('.slice .slice-icon').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
    await until('a slice shows its hint beside the pointer', `(() => { const b = document.querySelector('.tooltip')?.getBoundingClientRect(); return !!b && Math.abs(b.x + b.width / 2 - ${at.x}) < 3 && b.y > ${at.y} && b.y < ${at.y} + 40 })()`)
    await screenshot('tooltip')
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
    // The smallest window allowed, in the light theme: every word must stay inside its own slice.
    await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 560, deviceScaleFactor: 1, mobile: false })
    await click('[title="Toggle theme"]')
    await new Promise((r) => setTimeout(r, 900))
    await screenshot('small')
    await until('slice names and icons stay inside their slices', `[...document.querySelectorAll('.slice')].every((n) => {
      const text = n.querySelector('.slice-name'), path = n.querySelector('[id^=name-]'), b = n.querySelector('.slice-icon').getBoundingClientRect()
      const on = text.getScreenCTM()
      const clear = [...Array(text.getNumberOfChars()).keys()].every((i) => {
        const e = text.getExtentOfChar(i), c = new DOMPoint(e.x + e.width / 2, e.y + e.height / 2).matrixTransform(on)
        return Math.hypot(Math.max(b.left - c.x, 0, c.x - b.right), Math.max(b.top - c.y, 0, c.y - b.bottom)) > 7
      })
      return clear && text.getComputedTextLength() <= path.getTotalLength() && [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]].every(([x, y]) => n.contains(document.elementFromPoint(x, y)))
    })`)
    await click('[title="Toggle theme"]')
    await send('Emulation.clearDeviceMetricsOverride')
    await new Promise((r) => setTimeout(r, 900))
    await click('[data-studio=api]')
    await until('a slice opens its options beside it', `getComputedStyle(document.querySelector('[data-menu=api] .sector')).visibility === 'visible'`)
    await new Promise((r) => setTimeout(r, 900))
    await screenshot('options')
    const escape = `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`
    await evaluate(escape)
    await new Promise((r) => setTimeout(r, 200))
    await evaluate(escape)
    await until('Escape closes the core', `document.querySelector('[data-core]').getAttribute('aria-expanded') === 'false'`)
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
