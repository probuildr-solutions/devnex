import type { DevNexApi } from '../../../../packages/contracts/ipc.ts'

declare global {
  interface Window {
    devnex: DevNexApi
  }
}

export const api = window.devnex
