import { confirmAction } from './confirm.tsx'
import { useState, type FormEvent } from 'react'
import { GLOBALS_ID, type Environment, type EnvironmentInput } from '../../../../packages/contracts/http.ts'
import { api } from './api.ts'

type Variable = EnvironmentInput['variables'][number]

export function EnvironmentDialog({ environment, onClose, onSaved }: {
  environment?: Environment
  onClose(): void
  onSaved(saved?: Environment): void
}) {
  const [name, setName] = useState(environment?.name ?? '')
  const [variables, setVariables] = useState<Variable[]>(environment?.variables ?? [{ name: 'base', value: '', secret: false }])
  const [error, setError] = useState<string>()
  const global = environment?.id === GLOBALS_ID
  const change = (index: number, patch: Partial<Variable>) =>
    setVariables((all) => all.map((v, i) => (i === index ? { ...v, ...patch } : v)))

  const save = (e: FormEvent) => {
    e.preventDefault()
    api
      .saveEnvironment({ id: environment?.id, name, variables: variables.filter((v) => v.name) })
      .then(onSaved, (x: Error) => setError(x.message))
  }
  const remove = async () => {
    if (!environment || !(await confirmAction(`Delete the environment "${environment.name}" and its secrets?`))) return
    api.deleteEnvironment(environment.id).then(() => onSaved(), (x: Error) => setError(x.message))
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <form onSubmit={save} role="dialog" aria-label="Environment" className="rise w-[560px] space-y-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">{global ? 'Global variables' : `${environment ? 'Edit' : 'New'} environment`}</h2>
        {global
          ? <p className="text-muted">Every request can use these. An environment’s variable of the same name wins.</p>
          : <input autoFocus required className="field" aria-label="Environment name" placeholder="Name, for example Staging" value={name} onChange={(e) => setName(e.target.value)} />}
        <div className="fade-y max-h-72 space-y-1 overflow-auto">
          {variables.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <input className="field w-40 font-mono" aria-label="Variable name" placeholder="name" value={v.name} onChange={(e) => change(i, { name: e.target.value })} />
              <input className="field flex-1 font-mono" aria-label="Variable value" type={v.secret ? 'password' : 'text'} placeholder={v.secret && environment ? 'Leave empty to keep the saved secret' : 'value'} value={v.value} onChange={(e) => change(i, { value: e.target.value })} />
              <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={v.secret} onChange={(e) => change(i, { secret: e.target.checked })} />Secret</label>
              <button type="button" className="ghost" title="Remove variable" onClick={() => setVariables((all) => all.filter((_, x) => x !== i))}>✕</button>
            </div>
          ))}
        </div>
        <button type="button" className="ghost" onClick={() => setVariables((all) => [...all, { name: '', value: '', secret: false }])}>+ Variable</button>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex gap-2 pt-1">
          {environment && !global && <button type="button" className="ghost text-danger" onClick={remove}>Delete</button>}
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary">Save</button>
        </div>
      </form>
    </div>
  )
}
