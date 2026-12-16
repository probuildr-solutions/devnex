// State and actions for the Servers studio. The stream itself belongs to App.
import { useCallback, useEffect, useState } from 'react'
import type { Server, SshEvent, Transfer } from '../../../../packages/contracts/ssh.ts'
import { api } from './api.ts'
import { hueFor } from './hue.ts'
import type { SshRun } from './TerminalCard.tsx'
import { terminal, writeTerminal } from './terminals.ts'

export function useSsh({ say, add, update, closeSessions }: {
  say(text: string, bad?: boolean): void
  add(run: SshRun): void
  update(id: string, change: Partial<SshRun>, onlyIfStatus?: string): void
  /** Marks one session, or all of them, as closed. */
  closeSessions(id: string | undefined, reason: string): void
}) {
  const [servers, setServers] = useState<Server[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [activeId, setActiveId] = useState<string>()
  const fail = useCallback((e: Error) => say(e.message, true), [say])
  const reload = useCallback(() => void api.listServers().then(setServers, fail), [fail])
  useEffect(reload, [reload])

  useEffect(
    () =>
      api.onSshEvents((events: SshEvent[]) => {
        for (const event of events) {
          if (event.type === 'data') writeTerminal(event.sessionId, event.data)
          else if (event.type === 'closed') closeSessions(event.sessionId, event.reason)
          else if (event.type === 'host-exit') closeSessions(undefined, 'The SSH process stopped')
          else {
            const { transfer } = event
            setTransfers((all) =>
              all.some((t) => t.id === transfer.id) ? all.map((t) => (t.id === transfer.id ? transfer : t)) : [...all, transfer])
            if (transfer.state === 'error') say(`${transfer.name}: ${transfer.error}`, true)
          }
        }
      }),
    [closeSessions, say],
  )

  const connect = async (server: Server) => {
    const id = crypto.randomUUID()
    add({
      kind: 'ssh', id, serverId: server.id, serverName: server.name,
      target: `${server.username}@${server.host}:${server.port}`,
      hue: hueFor(server.id), startedAt: Date.now(), status: 'connecting',
    })
    // Created before connecting so no early output is lost.
    const { term } = terminal(id)
    try {
      await api.openShell({ sessionId: id, serverId: server.id, cols: term.cols, rows: term.rows })
      update(id, { status: 'open' }, 'connecting')
      setActiveId(id)
      await api.resizeShell({ sessionId: id, cols: term.cols, rows: term.rows }).catch(() => {})
    } catch (e) {
      update(id, { status: 'error', error: (e as Error).message }, 'connecting')
    }
  }

  return {
    servers, reload, connect, transfers, activeId, setActiveId,
    clearTransfers: () => setTransfers((all) => all.filter((t) => t.state === 'running')),
    disconnect: (id: string) => {
      void api.closeShell(id).catch(fail)
      closeSessions(id, 'Disconnected')
    },
    forgetHostKey: (serverId: string) =>
      void api.forgetHostKey(serverId).then(() => say('Host key forgotten. Connect again to review the new one.'), fail),
  }
}
