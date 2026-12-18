import {
  type DeploymentRecord,
  formatAccount,
  formatApprovals,
  formatId,
  formatTime,
  isOpen,
  printable,
  type Proposal,
  type Review,
  formatDelay,
  isSlowOpen,
  SLOW_STATE_TEXT,
  type SlowProposal,
  STATE_TEXT,
} from '@pq-aragon/core'
import { type Hex, hexToString } from 'viem'

export function formatProposal(record: DeploymentRecord, p: Proposal): string {
  const now = Date.now() / 1000
  const lines = [
    `Proposal ${formatId(p.id)}`,
    `  State:         ${STATE_TEXT[p.state]}`,
    `  Created by:    ${formatAccount(record, p.creator)}, in block ${p.block}`,
  ]
  if (isOpen(p)) {
    if (p.state === 'active' && p.executableFrom > now) lines.push(`  Executable:    from ${formatTime(p.executableFrom)}`)
    lines.push(`  Approve until: ${formatTime(p.pq.closes)}`, `  Execute until: ${formatTime(p.expires)}`)
  }
  lines.push(
    `  Conventional:  ${formatApprovals(p.conventional)}`,
    `  PQ:            ${formatApprovals(p.pq)}`,
    '',
    formatReview(p.metadata, p.review),
  )
  return lines.join('\n')
}

export function formatSlowProposal(record: DeploymentRecord, p: SlowProposal): string {
  const lines = [
    `Proposal ${formatId(p.id)}, on the slow path`,
    `  State:         ${SLOW_STATE_TEXT[p.state]}`,
    `  Created by:    ${formatAccount(record, p.creator)}, in block ${p.block}`,
    `  Needs:         the conventional multisig, then a delay of ${formatDelay(p.delay)}. No PQ approval`,
  ]
  if (p.state === 'active') lines.push(`  Approve until: ${formatTime(p.conventional.closes)}`)
  if (p.state === 'active' || p.state === 'approved') lines.push(`  Advance until: ${formatTime(p.expires)}`)
  if (p.delayEnds !== undefined && isSlowOpen(p)) {
    lines.push(`  Delay ends:    ${formatTime(p.delayEnds)}`, `  Execute until: ${formatTime(p.expires)}`)
  }
  lines.push(`  Conventional:  ${formatApprovals(p.conventional)}`, '', formatReview(p.metadata, p.review))
  return lines.join('\n')
}

export function formatReview(metadata: Hex, review: Review): string {
  const lines = [
    `Metadata, written by the proposer: ${metadata === '0x' ? 'none' : printable(hexToString(metadata))}`,
    '',
    'The DAO would do this, in order:',
  ]
  review.actions.forEach(({ title, details }, i) => {
    lines.push(`  ${i + 1}. ${printable(title)}`, ...details.map((d) => `       ${printable(d)}`))
  })
  if (review.actions.length === 0) lines.push('  Nothing: there are no actions.')
  if (review.warnings.length) lines.push('', ...review.warnings.map((w) => `WARNING: ${printable(w)}`))
  return lines.join('\n')
}
