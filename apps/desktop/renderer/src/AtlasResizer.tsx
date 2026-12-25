// The edge between the Atlas and the stream. Drag it, or focus it and use the arrows; a double click
// puts the width back. The width is one setting for every studio's Atlas.
import { useEffect, useState } from 'react'

const DEFAULT = 288
const MIN = 200
const MAX = 560

/** Never so wide that the stream has less than half the window. */
const fit = (width: number) => Math.round(Math.max(MIN, Math.min(width, MAX, window.innerWidth / 2)))

export function AtlasResizer() {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('atlasWidth')) || DEFAULT)
  useEffect(() => {
    const apply = () => document.documentElement.style.setProperty('--atlas', `${fit(width)}px`)
    apply()
    localStorage.setItem('atlasWidth', String(width))
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [width])
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label="Atlas width" tabIndex={0}
      aria-valuenow={width} aria-valuemin={MIN} aria-valuemax={MAX}
      title="Drag to resize; double-click to reset"
      className="atlas-resizer"
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const panel = e.currentTarget.previousElementSibling!.getBoundingClientRect()
        setWidth(fit(e.clientX - panel.left))
      }}
      onDoubleClick={() => setWidth(DEFAULT)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0
        if (!step) return
        e.preventDefault()
        e.stopPropagation()
        setWidth((w) => fit(w + step))
      }}
    />
  )
}
