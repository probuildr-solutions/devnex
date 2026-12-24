// Turns command titles and button names into phrases a speech recognizer can listen for.

/** Lower-case words only: what a person would say for a label. */
export const speakable = (label: string): string =>
  label.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' new ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 80)

/** The ways to say a palette title such as "Transaction: Commit". */
export function phrasesFor(title: string): string[] {
  const [group = '', ...rest] = title.split(':')
  const action = rest.join(' ').trim()
  const phrases = [title]
  if (action) {
    phrases.push(`${action} ${group}`)
    // One word on its own is too easily heard by mistake.
    if (speakable(action).includes(' ')) phrases.push(action)
    if (group === 'Studio') phrases.push(`open ${action} studio`, `open ${action}`)
  }
  return [...new Set(phrases.map(speakable).filter(Boolean))]
}

/** Buttons that destroy something are never pressed by voice. */
export const voiceMayPress = (name: string): boolean => !/\b(delete|remove|discard|forget|drop)\b/.test(speakable(name))
