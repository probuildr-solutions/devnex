export type VoiceEvent =
  | { type: 'ready' }
  | { type: 'heard'; text: string; confidence: number }
  /** The recognizer could not use the sound it got, e.g. "TooSoft". */
  | { type: 'trouble'; problem: string }
  /** Listening ended without being asked to; a message says why if it failed. */
  | { type: 'stopped'; message?: string }

/** Main to renderer: what the recognizer heard. */
export const VOICE_EVENTS = 'devnex:voice-events'
