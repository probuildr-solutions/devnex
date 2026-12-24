// Table and column names for completion in the SQL editor, loaded in the background.
import { useEffect, useState } from 'react'
import { api } from './api.ts'

/** Wide schemas are cut here: completion is a convenience, not a catalogue. */
const MAX_TABLES = 150
const PARALLEL = 4

/** Maps table name to column names. Tables appear at once; their columns fill in as they arrive. */
export function useCompletionSchema(connectionId: string | undefined, database: string | undefined, version: number) {
  const [tables, setTables] = useState<Record<string, string[]>>({})

  useEffect(() => {
    if (!connectionId || !database) {
      setTables({})
      return
    }
    let stale = false
    void (async () => {
      const list = await api.tables({ connectionId, database })
      if (stale) return
      const names = list.slice(0, MAX_TABLES).map((t) => t.name)
      const found: Record<string, string[]> = Object.fromEntries(names.map((n) => [n, []]))
      setTables({ ...found })
      let next = 0
      const worker = async () => {
        for (; !stale && next < names.length; ) {
          const table = names[next++]!
          try {
            found[table] = (await api.columns({ connectionId, database, table })).map((c) => c.name)
          } catch {
            // A table that cannot be described is still offered by name.
          }
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
      if (!stale) setTables({ ...found })
    })().catch(() => !stale && setTables({}))
    return () => { stale = true }
  }, [connectionId, database, version])

  return tables
}
