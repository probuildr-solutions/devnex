// Requests and responses of the supported AI providers. Sending is left to the in-house HTTP engine.
import type { AiAnswer, AiSettings } from '../contracts/ai.ts'
import type { HttpResponseData } from '../contracts/http.ts'

/** One side of the conversation. */
export interface Turn {
  role: 'user' | 'assistant'
  content: string
}

export interface ProviderRequest {
  method: 'POST'
  url: string
  headers: [string, string][]
  body: string
  followRedirects: false
  timeoutMs: number
}

const MAX_TOKENS = 16_000
/** Models that accept Anthropic's server-side fallback when a safety check declines a request. */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/

/** An API key is only ever sent over TLS, or to this computer. */
export function checkBaseUrl(text: string): string {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('Enter the address as a URL, for example https://api.anthropic.com')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Use https. Plain http is allowed only for a model on this computer')
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('The address must not contain credentials or a query')
  return url.href.replace(/\/+$/, '')
}

export function buildRequest(
  settings: Pick<AiSettings, 'kind' | 'baseUrl' | 'model'>, key: string | null, system: string, turns: Turn[],
): ProviderRequest {
  const headers: [string, string][] = [['content-type', 'application/json'], ['accept', 'application/json']]
  const common = { method: 'POST' as const, headers, followRedirects: false as const, timeoutMs: 300_000 }
  if (settings.kind === 'anthropic') {
    if (key) headers.push(['x-api-key', key])
    headers.push(['anthropic-version', '2026-10-21'])
    const fallback = new URL(settings.baseUrl).hostname === 'api.anthropic.com' && FALLBACK_MODELS.test(settings.model)
    if (fallback) headers.push(['anthropic-beta', 'server-side-fallback-2026-07-01'])
    const body = {
      model: settings.model, max_tokens: MAX_TOKENS, system,
      messages: turns,
      ...(fallback && { fallbacks: 'default' }),
    }
    return { ...common, url: `${settings.baseUrl}/v1/messages`, body: JSON.stringify(body) }
  }
  if (key) headers.push(['authorization', `Bearer ${key}`])
  const body = { model: settings.model, messages: [{ role: 'system', content: system }, ...turns] }
  return { ...common, url: `${settings.baseUrl}/chat/completions`, body: JSON.stringify(body) }
}

const sqlBlocks = (text: string) =>
  [...text.matchAll(/```(?:sql|mysql|postgresql|pgsql)[^\n]*\n([\s\S]*?)```/gi)].map((m) => m[1]!.trim()).filter(Boolean).slice(0, 20)

export function readAnswer(kind: AiSettings['kind'], response: HttpResponseData): AiAnswer {
  let body: any
  try {
    body = JSON.parse(response.body ?? '')
  } catch {
    body = undefined
  }
  if (response.status !== 200) {
    const hint =
      response.status === 401 ? ' Check the API key.'
      : response.status === 404 ? ' Check the address and model name.'
      : response.status === 429 || response.status === 529 ? ' Wait a moment and try again.'
      : ''
    const detail = typeof body?.error?.message === 'string' ? body.error.message.slice(0, 300) : response.statusText
    throw new Error(`The provider answered ${response.status}: ${detail}.${hint}`)
  }

  let text: string
  let truncated: boolean
  if (kind === 'anthropic') {
    // A refusal can follow partial output, so it is checked before any content is read.
    if (body?.stop_reason === 'refusal') throw new Error('The model declined to answer this request')
    const blocks: any[] = Array.isArray(body?.content) ? body.content : []
    text = blocks.filter((b) => b?.type === 'text').map((b) => String(b.text)).join('')
    truncated = body?.stop_reason === 'max_tokens'
  } else {
    const choice = body?.choices?.[0]
    if (choice?.finish_reason === 'content_filter') throw new Error('The provider withheld the answer')
    text = typeof choice?.message?.content === 'string' ? choice.message.content : ''
    truncated = choice?.finish_reason === 'length'
  }
  if (!text) throw new Error('The provider returned no answer')
  return { text, statements: sqlBlocks(text), truncated }
}
