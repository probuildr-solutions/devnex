// State and actions for the Servers studio. The stream itself belongs to App.
import { useCallback, useEffect, useState } from 'react'
import type { Server, SshEvent, Transfer, Tunnel } from '../../../../packages/contracts/ssh.ts'
import { api } from './api.ts'
import { hueFor } from './hue.ts'
import type { SshRun } from './TerminalCard.tsx'
import type { TunnelRun } from './TunnelCard.tsx'
import { terminal, writeTerminal } from './terminals.ts'

export function useSsh({ say, add, update, closeSessions }: {
  say(text: string, bad?: boolean): void
  add(run: SshRun | TunnelRun): void
  update(id: string, change: Partial<SshRun> | Partial<TunnelRun>, onlyIfStatus?: string): void
  /** Marks one session, or all of them, as closed. */
  closeSessions(id: string | undefined, reason: string): void
}) {
  const [servers, setServers] = useState<Server[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [tunnels, setTunnels] = useState<Tunnel[]>([])
  const [activeId, setActiveId] = useState<string>()
  const fail = useCallback((e: Error) => say(e.message, true), [say])
  const reload = useCallback(() => {
    api.listServers().then(setServers, fail)
    api.listTunnels().then(setTunnels, fail)
  }, [fail])
  useEffect(reload, [reload])

  useEffect(
    () =>
      api.onSshEvents((events: SshEvent[]) => {
        for (const event of events) {
          if (event.type === 'data') writeTerminal(event.sessionId, event.data)
          else if (event.type === 'closed') closeSessions(event.sessionId, event.reason)
          else if (event.type === 'host-exit') closeSessions(undefined, 'The SSH process stopped')
          else if (event.type === 'tunnel') {
            const { connections, received, sent } = event
            update(event.forwardId, { connections, received, sent })
          } else if (event.type === 'tunnel-closed') closeSessions(event.forwardId, event.reason)
          else {
            const { transfer } = event
            setTransfers((all) =>
              all.some((t) => t.id === transfer.id) ? all.map((t) => (t.id === transfer.id ? transfer : t)) : [...all, transfer])
            if (transfer.state === 'error') say(`${transfer.name}: ${transfer.error}`, true)
          }
        }
      }),
    // `update` only calls a state setter, so the first one stays valid.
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

  const startTunnel = async (tunnel: Tunnel) => {
    const id = crypto.randomUUID()
    const server = servers.find((s) => s.id === tunnel.serverId)
    add({
      kind: 'tunnel', id, tunnelId: tunnel.id, name: tunnel.name, serverName: server?.name ?? '?', tunnelKind: tunnel.kind,
      target: tunnel.kind === 'dynamic' ? '' : `${tunnel.targetHost}:${tunnel.targetPort}`,
      hue: hueFor(tunnel.serverId), startedAt: Date.now(), status: 'connecting', port: tunnel.listenPort,
      connections: 0, received: 0, sent: 0,
    })
    try {
      const { port } = await api.startTunnel({ runId: id, tunnelId: tunnel.id })
      update(id, { status: 'open', port }, 'connecting')
    } catch (e) {
      update(id, { status: 'error', error: (e as Error).message }, 'connecting')
    }
  }

  return {
    tunnels, startTunnel,
    stopTunnel: (id: string) => {
      void api.stopTunnel(id).catch(fail)
      closeSessions(id, 'Stopped')
    },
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
