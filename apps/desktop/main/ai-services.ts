// AI provider setup and SQL assistance. Only what the user was shown is ever sent.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AiPrepareApiInput, AiPrepareInput, AiPrepareSchemaInput, AiSettingsInput, type AiPreview, type AiSettings } from '../../../packages/contracts/ai.ts'
import type { ColumnInfo, TableDetails, TableInfo } from '../../../packages/contracts/driver.ts'
import type { HttpResponseData } from '../../../packages/contracts/http.ts'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import { buildApiPrompt } from '../../../packages/ai/api-prompt.ts'
import { buildRequest, checkBaseUrl, readAnswer } from '../../../packages/ai/providers.ts'
import { buildPrompt, buildSchemaPrompt, type TableSchema } from '../../../packages/ai/prompt.ts'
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

type AiMethods = Pick<DevNexApi, 'getAiSettings' | 'saveAiSettings' | 'deleteAiSettings' | 'prepareAi' | 'prepareApiAi' | 'prepareSchemaAi' | 'askAi' | 'cancelAi'>

const MAX_TABLES = 60
const MAX_SCHEMA_CHARS = 60_000
const MAX_PREPARED = 5

export function createAiServices({ settings, vault, http, database, secrets }: AiDeps): AiMethods {
  const keyName = (s: StoredAi) => `ai:${s.id}`
  const prepared = new Map<string, AiPreview & { settingsId: string; baseUrl: string }>()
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
  const hold = (requestId: string, s: StoredAi, system: string, message: string, tables = 0, omittedTables = 0): AiPreview => {
    const preview: AiPreview = { destination: new URL(s.baseUrl).host, model: s.model, system, message, tables, omittedTables }
    prepared.set(requestId, { ...preview, settingsId: s.id, baseUrl: s.baseUrl })
    while (prepared.size > MAX_PREPARED) prepared.delete(prepared.keys().next().value!)
    return preview
  }

  return {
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
      return view(next)
    },
    async deleteAiSettings() {
      const s = settings.get()
      if (s) vault.delete(keyName(s))
      settings.set(null)
      prepared.clear()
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
      const request = buildRequest(s, vault.get(keyName(s)), ready.system, ready.message)
      const response = await http.call<HttpResponseData>('send', { executionId: requestId, request })
      return readAnswer(s.kind, response)
    },
    async cancelAi(raw) {
      await http.call('cancel', { executionId: z.uuid().parse(raw) })
    },
  }
}
