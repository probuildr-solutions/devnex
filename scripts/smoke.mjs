import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electron = createRequire(import.meta.url)('electron')
const userData = mkdtempSync(join(tmpdir(), 'devnex-smoke-'))
const env = { ...process.env, DEVNEX_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
const result = spawnSync(electron, ['.', '--smoke'], { stdio: 'inherit', env, timeout: 60_000 })
rmSync(userData, { recursive: true, force: true })
console.log(result.status === 0 ? 'Smoke test passed' : 'Smoke test FAILED')
process.exit(result.status ?? 1)
