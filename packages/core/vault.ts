// Secrets live in the OS credential store: Credential Manager on Windows (native addon),
// and Electron safeStorage (Keychain / Secret Service) on macOS and Linux.
import { loadNative } from '../../native/index.ts'
import { JsonStore } from './profile-store.ts'

export interface Vault {
  set(key: string, secret: string): void
  get(key: string): string | null
  delete(key: string): void
}

const PART_BYTES = 2400

export class WindowsVault implements Vault {
  constructor(private readonly prefix = 'DevNex') {}

  private target(key: string, part = 0): string {
    return part ? `${this.prefix}:${key}#${part}` : `${this.prefix}:${key}`
  }

  set(key: string, secret: string): void {
    this.delete(key)
    const data = Buffer.from(secret, 'utf8')
    const parts = Math.max(1, Math.ceil(data.length / PART_BYTES))
    for (let i = 0; i < parts; i++) {
      loadNative().credentialWrite!(this.target(key, i), data.subarray(i * PART_BYTES, (i + 1) * PART_BYTES))
    }
  }

  private read(key: string): Buffer[] {
    const parts: Buffer[] = []
    for (;;) {
      const part = loadNative().credentialRead!(this.target(key, parts.length))
      if (!part) return parts
      parts.push(part)
    }
  }

  get(key: string): string | null {
    const parts = this.read(key)
    return parts.length ? Buffer.concat(parts).toString('utf8') : null
  }

  delete(key: string): void {
    for (let i = this.read(key).length - 1; i >= 0; i--) loadNative().credentialDelete!(this.target(key, i))
  }
}

export interface Cipher {
  isAvailable(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

export class CipherVault implements Vault {
  private readonly store: JsonStore<Record<string, string>>

  constructor(path: string, private readonly cipher: Cipher) {
    this.store = new JsonStore<Record<string, string>>(path, {})
  }

  private check(): void {
    if (!this.cipher.isAvailable()) {
      throw new Error('No OS secret store is available, so DevNex will not save the password.')
    }
  }

  set(key: string, secret: string): void {
    this.check()
    this.store.set({ ...this.store.get(), [key]: this.cipher.encrypt(secret).toString('base64') })
  }

  get(key: string): string | null {
    const data = this.store.get()[key]
    if (!data) return null
    this.check()
    return this.cipher.decrypt(Buffer.from(data, 'base64'))
  }

  delete(key: string): void {
    const { [key]: _, ...rest } = this.store.get()
    this.store.set(rest)
  }
}
