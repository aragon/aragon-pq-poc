/** Text for both the command line and the web page. */
import { type Address, type Hex, isAddressEqual, toHex } from 'viem'
import type { BodyProposal, Proposal } from './proposal.ts'
import type { DeploymentRecord } from './record.ts'

/**
 * Proposals contain text chosen by the proposer. Escape everything that could move the cursor, recolor,
 * reverse or hide text, so that it can't rewrite the review.
 */
export function printable(text: string): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)
}

export const formatId = (id: bigint): Hex => toHex(id, { size: 32 })

export const formatTime = (unix: number) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`

export function formatAccount(record: DeploymentRecord, address: Address): string {
  for (const m of record.members) {
    if (isAddressEqual(m.eoa, address)) return `${m.name}, ${address}`
    if (isAddressEqual(m.pqAccount, address)) return `${m.name}'s PQ account, ${address}`
  }
  return `${address}, not a member in the record`
}

export const STATE_TEXT: Record<Proposal['state'], string> = {
  active: 'waiting for approvals',
  ready: 'approved, ready to execute',
  executed: 'executed',
  canceled: 'canceled',
  expired: 'expired',
}

export function formatApprovals({ approvals, minApprovals, approvedBy }: BodyProposal): string {
  const others = approvals - approvedBy.length
  const names = [...approvedBy.map((m) => m.name), ...(others > 0 ? [`${others} not in the record`] : [])]
  return `${approvals} of ${minApprovals} approvals${names.length ? ` (${names.join(', ')})` : ''}`
}
