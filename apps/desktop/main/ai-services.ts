// AI provider setup and SQL assistance. Only what the user was shown is ever sent.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AiPrepareApiInput, AiPrepareFollowUpInput, AiPrepareInput, AiPrepareSchemaInput, AiPrepareSocketInput, AiSettingsInput, type AiPreview, type AiSettings } from '../../../packages/contracts/ai.ts'
import type { ColumnInfo, TableDetails, TableInfo } from '../../../packages/contracts/driver.ts'
import type { HttpResponseData } from '../../../packages/contracts/http.ts'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import { buildApiPrompt, buildSocketPrompt } from '../../../packages/ai/api-prompt.ts'
import { buildRequest, checkBaseUrl, readAnswer, type Turn } from '../../../packages/ai/providers.ts'
import { buildPrompt, buildSchemaPrompt, redact, type TableSchema } from '../../../packages/ai/prompt.ts'
import type { JsonStore } from '../../../packages/core/profile-store.ts'
import type { Vault } from '../../../packages/core/vault.ts'

export type StoredAi = Omit<AiSettings, 'hasKey'> & { id: string }

export interface AiDeps {
  settings: JsonStore<StoredAi | null>
  vault: Vault
  http: { call<T>(method: string, params: unknown): Promise<T> }
  /** Every stored environment secret, so it can be removed from what is sent. */
  secrets(): string[]
  database: {
    tables(ref: { connectionId: string; database: string }): Promise<unknown>
    columns(ref: { connectionId: string; database: string; table: string }): Promise<unknown>
    describe(ref: { connectionId: string; database: string }): Promise<TableDetails[]>
  }
}

type AiMethods = Pick<DevNexApi, 'getAiSettings' | 'saveAiSettings' | 'deleteAiSettings' | 'prepareAi' | 'prepareApiAi' | 'prepareSchemaAi' | 'prepareFollowUpAi' | 'prepareSocketAi' | 'askAi' | 'cancelAi'>

const MAX_TABLES = 60
const MAX_SCHEMA_CHARS = 60_000
const MAX_PREPARED = 5
/** Answered conversations that can still be continued. */
const MAX_CONVERSATIONS = 10
/** A conversation is sent whole each time, so its size is bounded. */
const MAX_CONVERSATION_CHARS = 150_000

export function createAiServices({ settings, vault, http, database, secrets }: AiDeps): AiMethods {
  const keyName = (s: StoredAi) => `ai:${s.id}`
  type Held = AiPreview & { settingsId: string; baseUrl: string; turns: Turn[] }
  const prepared = new Map<string, Held>()
  const conversations = new Map<string, Held>()
  const view = (s: StoredAi): AiSettings => ({
    kind: s.kind, baseUrl: s.baseUrl, model: s.model, hasKey: vault.get(keyName(s)) !== null,
  })
  const current = () => {
    const s = settings.get()
    if (!s) throw new Error('Set up an AI provider first')
    return s
  }

  /** Tables named in the request come first, so they survive the size limit. */
  async function readSchema(ref: { connectionId: string; database: string }, mentioned: string, details?: TableDetails[]) {
    const byName = new Map(details?.map((d) => [d.table, d]))
    const all = (await database.tables(ref)) as TableInfo[]
    const words = new Set(mentioned.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? [])
    const ordered = [...all].sort((a, b) => Number(words.has(b.name.toLowerCase())) - Number(words.has(a.name.toLowerCase())))
    const tables: TableSchema[] = []
    let size = 0
    for (const table of ordered.slice(0, MAX_TABLES)) {
      const columns = (await database.columns({ ...ref, table: table.name })) as ColumnInfo[]
      const extra = byName.get(table.name)
      size += table.name.length + columns.reduce((n, c) => n + c.name.length + c.type.length + 12, 0) +
        [...(extra?.indexes ?? []), ...(extra?.constraints ?? [])].reduce((n, line) => n + line.length + 12, 0)
      if (size > MAX_SCHEMA_CHARS) break
      tables.push({ ...table, columns, details: extra })
    }
    return { tables, omitted: all.length - tables.length }
  }

  /** Keeps what was shown, so that exactly it is what gets sent. */
  const hold = (requestId: string, s: StoredAi, system: string, message: string, tables = 0, omittedTables = 0, turns: Turn[] = [{ role: 'user', content: message }]): AiPreview => {
    const preview: AiPreview = { destination: new URL(s.baseUrl).host, model: s.model, system, message, tables, omittedTables }
    prepared.set(requestId, { ...preview, settingsId: s.id, baseUrl: s.baseUrl, turns })
    while (prepared.size > MAX_PREPARED) prepared.delete(prepared.keys().next().value!)
    return preview
  }

  return {
    async prepareFollowUpAi(input) {
      const { requestId, previousId, question } = AiPrepareFollowUpInput.parse(input)
      const s = current()
      const before = conversations.get(previousId)
      if (!before) throw new Error('That conversation is no longer available. Ask the question again')
      if (before.settingsId !== s.id || before.baseUrl !== s.baseUrl || before.model !== s.model) {
        throw new Error('The AI provider changed since this answer. Ask the question again')
      }
      const asked = redact(question)
      const turns: Turn[] = [...before.turns, { role: 'user', content: asked }]
      if (turns.reduce((n, t) => n + t.content.length, 0) > MAX_CONVERSATION_CHARS) {
        throw new Error('This conversation is too long to continue. Start a new question')
      }
      // The new text first; the rest goes again with it and is shown too.
      const shown = ['New question:', asked, '', 'Sent again with it, from earlier in this conversation:']
      for (const t of before.turns) shown.push('', t.role === 'user' ? 'Earlier request:' : 'Earlier answer:', t.content)
      return hold(requestId, s, before.system, shown.join('\n'), 0, 0, turns)
    },
    async prepareSocketAi(input) {
      const { requestId, ...session } = AiPrepareSocketInput.parse(input)
      const s = current()
      const { system, message } = buildSocketPrompt(session, secrets())
      return hold(requestId, s, system, message)
    },
    async prepareApiAi(input) {
      const { requestId, ...exchange } = AiPrepareApiInput.parse(input)
      const s = current()
      const { system, message } = buildApiPrompt(exchange, secrets())
      return hold(requestId, s, system, message)
    },
    async prepareSchemaAi(input) {
      const { requestId, engine, schema, focus } = AiPrepareSchemaInput.parse(input)
      const s = current()
      const { tables, omitted } = await readSchema(schema, focus, await database.describe(schema))
      if (!tables.length) throw new Error(`There are no tables in ${schema.database} to analyse`)
      const { system, message } = buildSchemaPrompt({ engine, namespace: schema.database, tables, omitted, focus })
      return hold(requestId, s, system, message, tables.length, omitted)
    },
    async getAiSettings() {
      const s = settings.get()
      return s ? view(s) : null
    },
    async saveAiSettings(input) {
      const { apiKey, ...fields } = AiSettingsInput.parse(input)
      const baseUrl = checkBaseUrl(fields.baseUrl)
      const old = settings.get()
      // A stored key must only ever be sent to the provider it was entered for.
      const same = old && old.kind === fields.kind && old.baseUrl === baseUrl
      const next: StoredAi = { ...fields, baseUrl, id: same ? old.id : randomUUID() }
      if (old && !same) vault.delete(keyName(old))
      if (apiKey) vault.set(keyName(next), apiKey)
      else if (apiKey === '') vault.delete(keyName(next))
      settings.set(next)
      prepared.clear()
      conversations.clear()
      return view(next)
    },
    async deleteAiSettings() {
      const s = settings.get()
      if (s) vault.delete(keyName(s))
      settings.set(null)
      prepared.clear()
      conversations.clear()
    },
    async prepareAi(input) {
      const { requestId, schema, ...request } = AiPrepareInput.parse(input)
      const s = current()
      const found = schema && (await readSchema(schema, `${request.question} ${request.sql ?? ''} ${request.error ?? ''}`))
      const { system, message } = buildPrompt({ ...request, namespace: schema?.database, tables: found?.tables })
      if (!message) throw new Error('Describe what you need, or put a statement in the editor')
      return hold(requestId, s, system, message, found?.tables.length, found?.omitted)
    },
    async askAi(raw) {
      const requestId = z.uuid().parse(raw)
      const ready = prepared.get(requestId)
      const s = current()
      if (!ready || ready.settingsId !== s.id || ready.baseUrl !== s.baseUrl || ready.model !== s.model) {
        throw new Error('Review the request again before sending it')
      }
      prepared.delete(requestId)
      const request = buildRequest(s, vault.get(keyName(s)), ready.system, ready.turns)
      const response = await http.call<HttpResponseData>('send', { executionId: requestId, request })
      const answer = readAnswer(s.kind, response)
      conversations.set(requestId, { ...ready, turns: [...ready.turns, { role: 'assistant', content: answer.text }] })
      while (conversations.size > MAX_CONVERSATIONS) conversations.delete(conversations.keys().next().value!)
      return answer
    },
    async cancelAi(raw) {
      await http.call('cancel', { executionId: z.uuid().parse(raw) })
    },
  }
}
