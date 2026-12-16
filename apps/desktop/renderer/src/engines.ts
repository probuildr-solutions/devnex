import type { Engine } from '../../../../packages/contracts/ipc.ts'

export const ENGINES: Record<Engine, { label: string; port: number; user: string; quote(name: string): string }> = {
  mysql: { label: 'MySQL', port: 3306, user: 'root', quote: (n) => `\`${n.replaceAll('`', '``')}\`` },
  postgresql: { label: 'PostgreSQL', port: 5432, user: 'postgres', quote: (n) => `"${n.replaceAll('"', '""')}"` },
}
