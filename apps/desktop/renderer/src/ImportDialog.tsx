// One choice to make before picking the file: what to do when something fails.
export function ImportDialog({ title, script, onClose, onChoose }: {
  title: string
  script: boolean
  onClose(): void
  onChoose(skip: boolean): void
}) {
  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <form
        role="dialog"
        aria-label="Import"
        className="rise w-[440px] space-y-3 rounded-2xl border border-line bg-solid p-5 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault()
          onChoose(new FormData(e.currentTarget).get('onError') === 'skip')
        }}
      >
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="m-0 text-xs text-muted">
          {script
            ? 'Statements run one at a time and each takes effect immediately, unless the file uses a transaction.'
            : 'CSV needs a header row naming the columns. JSON may be an array of objects or one object per line.'}
        </p>
        <label className="flex gap-2">
          <input type="radio" name="onError" value="stop" defaultChecked autoFocus />
          <span>{script ? 'Stop at the first failing statement' : 'All or nothing: undo everything if any row fails'}</span>
        </label>
        <label className="flex gap-2">
          <input type="radio" name="onError" value="skip" />
          <span>{script ? 'Skip failing statements and continue' : 'Keep good rows and list the ones that fail'}</span>
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary">Choose file…</button>
        </div>
      </form>
    </div>
  )
}
