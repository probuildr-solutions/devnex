// Secrets live in the OS credential store: Credential Manager on Windows (native addon),
// and Electron safeStorage (Keychain / Secret Service) on macOS and Linux.
import { loadNative } from '../../native/index.ts'
import { JsonStore } from './profile-store.ts'

export interface Vault {
  set(key: string, secret: string): void
  get(key: string): string | null
  delete(key: string): void
}

export class WindowsVault implements Vault {
  constructor(private readonly prefix = 'DevNex') {}

  set(key: string, secret: string): void {
    loadNative().credentialWrite!(`${this.prefix}:${key}`, Buffer.from(secret, 'utf8'))
  }

  get(key: string): string | null {
    return loadNative().credentialRead!(`${this.prefix}:${key}`)?.toString('utf8') ?? null
  }

  delete(key: string): void {
    loadNative().credentialDelete!(`${this.prefix}:${key}`)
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
