import { describe, expect, it } from 'vitest'
import { phrasesFor, speakable, voiceMayPress } from '../../packages/core/voice.ts'

describe('voice phrases', () => {
  it('says labels as words', () => {
    expect(speakable('Files & Shell')).toBe('files and shell')
    expect(speakable('+ Server')).toBe('new server')
    expect(speakable('Run ↑')).toBe('run')
  })

  it('offers natural ways to say a command', () => {
    expect(phrasesFor('Studio: Data')).toContain('open data studio')
    expect(phrasesFor('Request: Send')).toContain('send request')
    expect(phrasesFor('Window: Minimize')).toContain('minimize window')
  })

  it('gives menu commands a phrase', () => {
    for (const title of ['File: New request', 'Edit: Undo', 'View: Zoom in', 'Run: Rollback']) expect(phrasesFor(title).length).toBeGreaterThan(0)
    expect(phrasesFor('View: Toggle Atlas')).toContain('toggle atlas')
  })

  it('does not listen for one bare word of a command, or press anything destructive', () => {
    expect(phrasesFor('Transaction: Commit')).not.toContain('commit')
    expect(voiceMayPress('Delete environment')).toBe(false)
    expect(voiceMayPress('History')).toBe(true)
  })
})
