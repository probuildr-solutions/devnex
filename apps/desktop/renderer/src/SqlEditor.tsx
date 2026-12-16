import { useEffect, useRef } from 'react'
import { basicSetup } from 'codemirror'
import { EditorView, keymap } from '@codemirror/view'
import { Compartment, Prec } from '@codemirror/state'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { oneDark } from '@codemirror/theme-one-dark'

export function SqlEditor({ value, engine, dark, onChange, onRun }: {
  value: string
  /** Fixed for the lifetime of the editor. */
  engine: 'mysql' | 'postgresql'
  dark: boolean
  onChange(value: string): void
  /** Receives the selection when there is one, otherwise the whole document. */
  onRun(sql: string): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(undefined)
  const theme = useRef(new Compartment())
  const handlers = useRef({ onChange, onRun })
  handlers.current = { onChange, onRun }

  useEffect(() => {
    const run = (v: EditorView) => {
      const { from, to } = v.state.selection.main
      handlers.current.onRun(from === to ? v.state.doc.toString() : v.state.sliceDoc(from, to))
      return true
    }
    view.current = new EditorView({
      parent: host.current!,
      doc: value,
      extensions: [
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run }])),
        basicSetup,
        sql({ dialect: engine === 'postgresql' ? PostgreSQL : MySQL, upperCaseKeywords: true }),
        theme.current.of(dark ? oneDark : []),
        EditorView.updateListener.of((u) => u.docChanged && handlers.current.onChange(u.state.doc.toString())),
      ],
    })
    view.current.focus()
    return () => view.current?.destroy()
    // The editor owns its document; the parent remounts it (by key) per tab.
  }, [])

  useEffect(() => {
    view.current?.dispatch({ effects: theme.current.reconfigure(dark ? oneDark : []) })
  }, [dark])

  return <div ref={host} className="h-full overflow-hidden" />
}
