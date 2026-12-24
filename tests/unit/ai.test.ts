import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAiServices, type StoredAi } from '../../apps/desktop/main/ai-services.ts'
import { send } from '../../native/protocol-engines/http/client.ts'
import { buildApiPrompt, buildSocketPrompt } from '../../packages/ai/api-prompt.ts'
import { buildPrompt } from '../../packages/ai/prompt.ts'
import { buildRequest, checkBaseUrl, readAnswer } from '../../packages/ai/providers.ts'
import type { HttpResponseData } from '../../packages/contracts/http.ts'
import { JsonStore } from '../../packages/core/profile-store.ts'

const reply = (status: number, body: unknown) => ({ status, statusText: 'x', body: JSON.stringify(body) }) as HttpResponseData

describe('providers', () => {
  it('allows plain http only to this computer', () => {
    expect(checkBaseUrl('https://api.anthropic.com/')).toBe('https://api.anthropic.com')
    expect(checkBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1')
    for (const bad of ['http://example.com', 'ftp://x', 'https://u:p@example.com', 'https://a.com/?k=1', 'nonsense']) {
      expect(() => checkBaseUrl(bad), bad).toThrow()
    }
  })

  it('asks Claude for fallbacks only where they exist', () => {
    const build = (model: string, baseUrl = 'https://api.anthropic.com') =>
      buildRequest({ kind: 'anthropic', baseUrl, model }, 'k', 's', [{ role: 'user', content: 'm' }])
    const current = build('claude-opus-5-5')
    expect(current.url).toBe('https://api.anthropic.com/v1/messages')
    expect(current.headers).toContainEqual(['anthropic-beta', 'server-side-fallback-2026-07-01'])
    expect(JSON.parse(current.body)).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', system: 's' })
    for (const other of [build('claude-haiku-5-5'), build('claude-opus-5-5', 'https://proxy.example')]) {
      expect(JSON.parse(other.body)).not.toHaveProperty('fallbacks')
    }
  })

  it('reads answers, refusals and errors', () => {
    const answer = readAnswer('anthropic', reply(200, {
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Here:\n```sql\nSELECT 1;\n```' }],
    }))
    expect(answer).toEqual({ text: 'Here:\n```sql\nSELECT 1;\n```', statements: ['SELECT 1;'], truncated: false })
    expect(readAnswer('openai', reply(200, { choices: [{ finish_reason: 'length', message: { content: 'cut' } }] })).truncated).toBe(true)
    expect(() => readAnswer('anthropic', reply(200, { stop_reason: 'refusal', content: [{ type: 'text', text: 'partial' }] }))).toThrow('declined')
    expect(() => readAnswer('anthropic', reply(401, { error: { message: 'bad key' } }))).toThrow('401: bad key. Check the API key')
    expect(() => readAnswer('openai', reply(200, {}))).toThrow('no answer')
  })
})

describe('prompt', () => {
  it('sends structure and the statement, hiding literals near credentials', () => {
    const { system, message } = buildPrompt({
      task: 'fix', engine: 'mysql', question: '', namespace: 'shop',
      sql: "CREATE USER a IDENTIFIED BY 's3cr\\'et'", error: "syntax near 'PASSWORD=hunter2'",
      tables: [{ name: 't', type: 'table', columns: [{ name: 'id', type: 'int', nullable: false, key: 'PRI' }] }],
    })
    expect(system).toContain('MySQL')
    expect(message).toContain('table t (id int primary key not null)')
    expect(message).not.toMatch(/s3cr|hunter2/)
  })
})

describe('AI services against a local provider', () => {
  const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = []
  let server: http.Server
  let base: string
  let dir: string

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'devnex-ai-'))
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(body) })
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '```sql\nSELECT 2;\n```' } }] }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const setup = () => {
    const secrets = new Map<string, string>()
    const services = createAiServices({
      settings: new JsonStore<StoredAi | null>(join(dir, `${crypto.randomUUID()}.json`), null),
      vault: { set: (k, v) => void secrets.set(k, v), get: (k) => secrets.get(k) ?? null, delete: (k) => void secrets.delete(k) },
      http: { call: async <T>(_: string, { request }: any) => (await send({ ...request, body: Buffer.from(request.body) })) as T },
      secrets: () => [],
      database: {
        tables: async () => [{ name: 'other', type: 'table' }, { name: 'orders', type: 'table' }],
        columns: async () => [{ name: 'id', type: 'int', nullable: false, key: 'PRI' }],
        describe: async () => [{ table: 'orders', rows: 1200, bytes: 4096, indexes: ['primary key PRIMARY (id)'], constraints: ['foreign key f (id) references other (id)'] }],
      },
    })
    return { services, secrets }
  }
  const request = () => ({
    requestId: crypto.randomUUID(), task: 'write' as const, engine: 'mysql' as const, question: 'count the orders',
    schema: { connectionId: crypto.randomUUID(), database: 'shop' },
  })

  it('sends nothing until asked, then exactly what was previewed, once', async () => {
    const { services } = setup()
    const saved = await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'local', apiKey: 'test-key' })
    expect(saved).toEqual({ kind: 'openai', baseUrl: base, model: 'local', hasKey: true })
    const input = request()
    const preview = await services.prepareAi(input)
    expect(seen).toHaveLength(0)
    // The table named in the question comes first.
    expect(preview.message.indexOf('orders')).toBeLessThan(preview.message.indexOf('other'))
    expect(await services.askAi(input.requestId)).toMatchObject({ statements: ['SELECT 2;'] })
    expect(seen[0]!.url).toBe('/v1/chat/completions')
    expect(seen[0]!.headers.authorization).toBe('Bearer test-key')
    expect(seen[0]!.body.messages[1].content).toBe(preview.message)
    await expect(services.askAi(input.requestId)).rejects.toThrow('Review the request again')
  })

  it('describes structure and size for a review, and nothing else', async () => {
    const { services } = setup()
    await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'm' })
    const { schema } = request()
    const preview = await services.prepareSchemaAi({ requestId: crypto.randomUUID(), engine: 'mysql', schema, focus: 'the orders table' })
    expect(preview.tables).toBe(2)
    expect(preview.message).toContain('table orders (about 1200 rows, 4 KB)\n  columns: id int primary key not null\n  index: primary key PRIMARY (id)')
    expect(preview.message).toContain('constraint: foreign key f (id) references other (id)')
    expect(preview.message).toContain('Look especially at:\nthe orders table')
  })

  it('continues a conversation, sending it whole and showing all of it first', async () => {
    const { services } = setup()
    await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'local', apiKey: 'test-key' })
    const first = request()
    await services.prepareAi(first)
    const before = seen.length
    await services.askAi(first.requestId)

    const next = { requestId: crypto.randomUUID(), previousId: first.requestId, question: "why not an index? IDENTIFIED BY 'pw'" }
    const preview = await services.prepareFollowUpAi(next)
    expect(seen).toHaveLength(before + 1)
    expect(preview.message.startsWith('New question:\nwhy not an index?')).toBe(true)
    expect(preview.message).toContain('Earlier answer:\n```sql\nSELECT 2;')
    expect(preview.message).not.toContain("'pw'")
    await services.askAi(next.requestId)

    const turns = seen.at(-1)!.body.messages
    expect(turns.map((t: { role: string }) => t.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(turns[3].content).toContain('why not an index?')
    expect(preview.message).toContain(turns[1].content)
    expect(preview.message).toContain(turns[2].content)

    // The follow-up can be continued in turn, once.
    const third = { requestId: crypto.randomUUID(), previousId: next.requestId, question: 'and a unique one?' }
    await services.prepareFollowUpAi(third)
    await services.askAi(third.requestId)
    expect(seen.at(-1)!.body.messages).toHaveLength(6)
    await expect(services.askAi(third.requestId)).rejects.toThrow('Review the request again')
  })

  it('refuses a follow-up when the conversation or the provider is gone', async () => {
    const { services } = setup()
    await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'local', apiKey: 'k' })
    const ask = (previousId: string, question = 'more?') => services.prepareFollowUpAi({ requestId: crypto.randomUUID(), previousId, question })
    await expect(ask(crypto.randomUUID())).rejects.toThrow('no longer available')
    const first = request()
    await services.prepareAi(first)
    await services.askAi(first.requestId)
    await expect(ask(first.requestId, '   ')).rejects.toThrow()
    await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'other', apiKey: 'k' })
    await expect(ask(first.requestId)).rejects.toThrow('no longer available')
  })

  it('never carries a key to another address', async () => {
    const { services, secrets } = setup()
    await services.saveAiSettings({ kind: 'openai', baseUrl: base, model: 'm', apiKey: 'test-key' })
    const input = request()
    await services.prepareAi(input)
    const moved = await services.saveAiSettings({ kind: 'openai', baseUrl: 'https://elsewhere.example/v1', model: 'm' })
    expect(moved.hasKey).toBe(false)
    expect(secrets.size).toBe(0)
    await expect(services.askAi(input.requestId)).rejects.toThrow('Review the request again')
  })
})

describe('API debugging prompt', () => {
  const exchange = (includeBodies: boolean) => ({
    includeBodies,
    question: 'why 401?',
    request: {
      method: 'POST' as const,
      url: 'https://user:pw@api.example.com/{{version}}/login?api_key=k-12345&page=2&token={{t}}',
      headers: [['Authorization', 'Bearer literal-token-value'], ['X-Api-Key', '{{key}}'], ['Accept', 'application/json']] as [string, string][],
      auth: { type: 'basic' as const, username: 'me', password: 'hunter22' },
      body: '{"password":"hunter22","name":"Ada","client_secret": "abc","pin":1,"api_key":98765}',
      bodyType: 'json' as const,
      followRedirects: true,
      verifyTls: true,
      assertions: [], captures: [],
    },
    response: {
      status: 401, statusText: 'Unauthorized', durationMs: 12.4, redirects: 0, truncated: false,
      headers: [['Set-Cookie', 'sid=abcdef'], ['Location', '/next?code=xyz789'], ['X-Echo', 'the value is env-secret-value']] as [string, string][],
      body: 'echo env-secret-value and eyJhbGci.eyJzdWIi.sig-part access_token=zzz999&ok=1 {"refresh_token":"cut-off-val',
    },
  })

  it('masks credentials wherever they turn up', () => {
    for (const bodies of [true, false]) {
      const { message } = buildApiPrompt(exchange(bodies), ['env-secret-value'])
      for (const secret of ['user:pw', 'k-12345', 'literal-token-value', 'hunter22', '"abc"', '98765', 'abcdef', 'xyz789', 'env-secret-value', 'eyJhbGci', 'zzz999', 'cut-off-val']) {
        expect(message, secret).not.toContain(secret)
      }
      expect(message).toContain('page=2&token={{t}}')
      expect(message).toContain('X-Api-Key: {{key}}')
      expect(message).toContain('401 Unauthorized')
    }
  })

  it('leaves bodies out unless asked', () => {
    expect(buildApiPrompt(exchange(false), []).message).not.toContain('Ada')
    expect(buildApiPrompt(exchange(false), []).message).toContain('(body not included)')
    expect(buildApiPrompt(exchange(true), []).message).toContain('"name":"Ada"')
  })
})

describe('WebSocket debugging prompt', () => {
  const session = (includeMessages: boolean) => ({
    includeMessages, question: 'why does it drop?',
    request: {
      method: 'GET' as const, url: 'wss://user:pw@feed.example.com/live?token=t-12345&room=7',
      headers: [['Authorization', 'Bearer literal-token-value'], ['Origin', 'https://app.example.com']] as [string, string][],
      auth: { type: 'none' as const }, body: '', bodyType: 'none' as const, followRedirects: true, verifyTls: true, assertions: [], captures: [],
    },
    status: 'closed' as const, protocol: 'v1', closeCode: 1006, closeReason: 'gone',
    messages: [
      { direction: 'out' as const, kind: 'text' as const, text: '{"op":"login","password":"hunter22"}', bytes: 40, at: 1 },
      { direction: 'in' as const, kind: 'text' as const, text: 'echo env-secret-value ok', bytes: 25, at: 2 },
    ],
    lost: 3,
  })

  it('summarises the session and masks credentials wherever they turn up', () => {
    for (const messages of [true, false]) {
      const { message } = buildSocketPrompt(session(messages), ['env-secret-value'])
      for (const secret of ['user:pw', 't-12345', 'literal-token-value', 'hunter22', 'env-secret-value']) expect(message, secret).not.toContain(secret)
      expect(message).toContain('room=7')
      expect(message).toContain('closed with code 1006: gone')
      expect(message).toContain('1 received, 1 sent, and 3 older or dropped ones not available')
    }
  })

  it('leaves message contents out unless asked', () => {
    expect(buildSocketPrompt(session(false), []).message).toContain('(message contents not included)')
    expect(buildSocketPrompt(session(false), []).message).not.toContain('login')
    const shown = buildSocketPrompt(session(true), []).message
    expect(shown).toContain('→ {"op":"login","password":"***"}')
    expect(shown).toContain('← echo env-secret-value ok')
  })
})
