// Draws title="…" hints in the app's style. The attribute is lifted while the pointer is over an
// element, so the system's own tooltip does not appear as well, and put back when it leaves.
export function installTooltips(): void {
  const tip = document.createElement('div')
  tip.className = 'tooltip'
  tip.setAttribute('role', 'tooltip')
  let held: { element: Element; title: string } | undefined
  let timer = 0
  let pointer = { x: 0, y: 0 }
  document.addEventListener('pointermove', (event) => (pointer = { x: event.clientX, y: event.clientY }), true)

  const release = () => {
    window.clearTimeout(timer)
    tip.remove()
    if (held && !held.element.hasAttribute('title')) held.element.setAttribute('title', held.title)
    held = undefined
  }
  document.addEventListener('pointerover', (event) => {
    pointer = { x: event.clientX, y: event.clientY }
    const target = event.target as Element
    if (held?.element.contains(target)) return
    release()
    const element = target.closest?.('[title]')
    const title = element?.getAttribute('title')
    if (!element || !title) return
    held = { element, title }
    element.removeAttribute('title')
    // An icon-only button is named by its title, so keep that name while the attribute is away.
    if (!element.hasAttribute('aria-label') && !element.textContent?.trim()) element.setAttribute('aria-label', title)
    timer = window.setTimeout(() => {
      if (!element.isConnected) return
      tip.textContent = title
      document.body.append(tip)
      // A reactor segment is a full-size box clipped to its shape, so its box says nothing about where
      // it is seen. Its hint goes under the pointer instead.
      const sector = element.matches('.sector')
      const at = sector ? new DOMRect(pointer.x, pointer.y, 0, 16) : element.getBoundingClientRect()
      const below = at.bottom + 6 + tip.offsetHeight < window.innerHeight
      const left = sector ? at.left - tip.offsetWidth / 2 : at.left
      tip.style.left = `${Math.max(6, Math.min(left, window.innerWidth - tip.offsetWidth - 6))}px`
      tip.style.top = `${below ? at.bottom + 6 : at.top - tip.offsetHeight - 6}px`
    }, 450)
  })
  document.addEventListener('pointerdown', release, true)
  document.addEventListener('pointerleave', release)
}
