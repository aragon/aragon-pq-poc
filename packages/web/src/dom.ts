/**
 * Builds elements. Strings only ever become text, never HTML, and are escaped so that a proposer can't
 * reorder or hide parts of the review with invisible characters.
 */
import { printable } from '@pq-aragon/core'

type Child = Node | string | false | undefined

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props)
  for (const child of children) {
    if (child) element.append(typeof child === 'string' ? printable(child) : child)
  }
  return element
}
