// Draws title="…" hints in the app's style. The attribute is lifted while the pointer is over an
// element, so the system's own tooltip does not appear as well, and put back when it leaves.
export function installTooltips(): void {
  const tip = document.createElement('div')
  tip.className = 'tooltip'
  tip.setAttribute('role', 'tooltip')
  let held: { element: Element; title: string } | undefined
  let timer = 0

  const release = () => {
    window.clearTimeout(timer)
    tip.remove()
    if (held && !held.element.hasAttribute('title')) held.element.setAttribute('title', held.title)
    held = undefined
  }
  document.addEventListener('pointerover', (event) => {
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
      const at = element.getBoundingClientRect()
      const below = at.bottom + 6 + tip.offsetHeight < window.innerHeight
      tip.style.left = `${Math.max(6, Math.min(at.left, window.innerWidth - tip.offsetWidth - 6))}px`
      tip.style.top = `${below ? at.bottom + 6 : at.top - tip.offsetHeight - 6}px`
    }, 450)
  })
  document.addEventListener('pointerdown', release, true)
  document.addEventListener('pointerleave', release)
}
