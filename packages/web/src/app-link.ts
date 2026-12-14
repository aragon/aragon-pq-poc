/**
 * The messages between the browser extension, in the Aragon app's page, and our own page, in a popup.
 *
 * Neither side gives the other any power: requests only choose which proposal our page shows, and the
 * answers are public. Our page checks the proposal and asks for the password as always.
 */
export type AppRequest =
  | { kind: 'connect'; id: string }
  | { kind: 'transaction'; id: string; from: string; to: string; data: string; value: string }

export interface AppAnswer {
  pqAragon: true
  id: string
  /** An account for `connect`, a transaction hash for `transaction`. */
  result: string
}

const PREFIX = '#app='

export const requestHash = (request: AppRequest) => PREFIX + encodeURIComponent(JSON.stringify(request))

export function parseRequest(hash: string): AppRequest | undefined {
  if (!hash.startsWith(PREFIX)) return undefined
  try {
    const request = JSON.parse(decodeURIComponent(hash.slice(PREFIX.length)))
    const strings = request.kind === 'connect' ? ['id'] : ['id', 'from', 'to', 'data', 'value']
    const known = request.kind === 'connect' || request.kind === 'transaction'
    return known && strings.every((key) => typeof request[key] === 'string') ? request : undefined
  } catch {
    return undefined
  }
}
