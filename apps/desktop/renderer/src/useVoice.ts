// Runs what was said: palette commands by name, and any button on screen with "press …".
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { phrasesFor, speakable, voiceMayPress } from '../../../../packages/core/voice.ts'
import type { VoiceEvent } from '../../../../packages/contracts/voice.ts'
import { api } from './api.ts'
import type { Command } from './CommandPalette.tsx'

export type VoiceState = 'off' | 'starting' | 'listening'
export interface Heard {
  text: string
  ran: boolean
  /** Why nothing ran, when it is worth saying. */
  note?: string
}

/** Below this the recognizer is guessing. */
const SURE = 0.55

/** What Windows reports when the sound itself is the problem. */
const TROUBLE: Record<string, string> = { NoSignal: 'No sound yet. If you are speaking, check the microphone', TooSoft: 'Too quiet', TooLoud: 'Too loud', TooNoisy: 'Too much noise' }

/** What can be said right now. An open dialog narrows it to that dialog. */
function vocabulary(commands: Command[], stop: () => void): Map<string, () => void> {
  const words = new Map<string, () => void>()
  const add = (phrase: string, run: () => void) => { if (phrase && !words.has(phrase)) words.set(phrase, run) }
  const confirm = document.querySelector('[role=alertdialog]')
  // The palette is only a list of commands, so with it open they can all still be said.
  const palette = confirm ? null : document.querySelector<HTMLElement>('[role=dialog][aria-label="Command palette"]')
  // The history list sits above the composer and blocks nothing.
  const dialog = palette ? null : document.querySelector('[role=dialog]:not([aria-label=History])')
  const dismiss = () => palette?.parentElement?.click()
  add('stop listening', stop)
  if (palette) add('close', dismiss)
  if (!confirm && !dialog) {
    for (const command of commands) {
      const run = () => { dismiss(); command.run() }
      for (const phrase of phrasesFor(command.title)) add(phrase, run)
    }
    // Reading from the open list, one word is enough: "history".
    if (palette) for (const command of commands) add(speakable(command.title.split(':').slice(1).join(' ')), () => { dismiss(); command.run() })
  }

  const scope = confirm ?? dialog ?? (palette ? null : document.body)
  for (const button of scope?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []) {
    // The window's own buttons have their own commands, which ask first.
    if (!button.checkVisibility({ visibilityProperty: true }) || button.closest('.strip, [data-voice], .reactor-brain')) continue
    const name = speakable(button.getAttribute('aria-label') || button.textContent || '').split(' ').slice(0, 5).join(' ')
    if (!name || !voiceMayPress(name)) continue
    // A yes is always a click: by voice a question can only be turned down.
    if (confirm && name !== 'cancel') continue
    const press = () => button.click()
    add(`press ${name}`, press)
    if (name === 'cancel' || name === 'close') add(name, press)
  }
  return words
}

export function useVoice(commands: RefObject<Command[]>, say: (text: string, bad?: boolean) => void) {
  const [state, setState] = useState<VoiceState>('off')
  const [heard, setHeard] = useState<Heard>()
  const words = useRef(new Map<string, () => void>())
  const sent = useRef('')
  const heardAt = useRef(0)

  const stop = useCallback(() => {
    setState('off')
    setHeard(undefined)
    sent.current = ''
    void api.voiceStop()
  }, [])

  /** Rebuilds the vocabulary and returns it if it has changed since it was last sent. */
  const refresh = useCallback(() => {
    words.current = vocabulary(commands.current, stop)
    const phrases = [...words.current.keys()].slice(0, 800)
    const key = phrases.join('|')
    if (key === sent.current) return
    sent.current = key
    return phrases
  }, [commands, stop])

  const start = useCallback(() => {
    sent.current = ''
    setState('starting')
    api.voiceStart(refresh()!).catch((e: Error) => {
      setState('off')
      say(e.message, true)
    })
  }, [refresh, say])

  useEffect(() => api.onVoiceEvents((event: VoiceEvent) => {
    if (event.type === 'ready') setState('listening')
    else if (event.type === 'stopped') {
      setState('off')
      sent.current = ''
      if (event.message) say(`Voice: ${event.message}`, true)
    } else if (event.type === 'trouble') {
      if (Date.now() - heardAt.current > 5000) setHeard({ text: TROUBLE[event.problem] ?? 'Could not hear that', ran: false })
    } else {
      refresh()
      const run = event.confidence >= SURE ? words.current.get(event.text) : undefined
      setHeard({ text: event.text, ran: !!run, note: event.confidence < SURE ? `${Math.round(event.confidence * 100)}% sure, say it again` : undefined })
      heardAt.current = Date.now()
      run?.()
    }
  }), [refresh, say])

  // Screens change under the listener, so the recognizer is told what is on them.
  useEffect(() => {
    if (state !== 'listening') return
    const timer = setInterval(() => {
      const phrases = refresh()
      if (phrases) void api.voicePhrases(phrases)
    }, 700)
    return () => clearInterval(timer)
  }, [state, refresh])

  return { state, heard, start, stop, toggle: state === 'off' ? start : stop }
}
