/** Proposals that change members or thresholds, always in both multisigs at once. */
import { encodeFunctionData, type Hex, isAddressEqual, stringToHex } from 'viem'
import { multisigAbi } from './abi.ts'
import type { Action } from './proposal.ts'
import { createMember, type DeploymentRecord, type Member } from './record.ts'

export interface MemberChange {
  add: Member[]
  /** Names */
  remove: string[]
  conventionalMinApprovals?: number
  pqMinApprovals?: number
}

export interface MemberChangePlan {
  actions: Action[]
  /** Lists the new members' keys, so that reviewers can check the PQ account addresses. */
  metadata: Hex
  /** The record once the proposal is executed. */
  record: DeploymentRecord
}

export function planMemberChange(record: DeploymentRecord, change: MemberChange): MemberChangePlan {
  const removed = change.remove.map((name) => {
    const member = record.members.find((m) => m.name === name)
    if (!member) throw new Error(`${name} isn't a member`)
    return member
  })
  const members = [...record.members.filter((m) => !removed.includes(m)), ...change.add]
  requireDistinct(members)
  // A removed and re-added address would make the multisig revert: additions come first.
  for (const m of change.add) {
    const old = removed.find((o) => isAddressEqual(o.eoa, m.eoa) || isAddressEqual(o.pqAccount, m.pqAccount))
    if (old) throw new Error(`${m.name} would reuse a key of ${old.name}, who is being removed. Use two proposals.`)
  }

  const bodies = [
    {
      address: record.conventionalMultisig,
      current: record.conventionalMinApprovals,
      next: change.conventionalMinApprovals ?? record.conventionalMinApprovals,
      key: 'eoa',
    },
    {
      address: record.pqMultisig,
      current: record.pqMinApprovals,
      next: change.pqMinApprovals ?? record.pqMinApprovals,
      key: 'pqAccount',
    },
  ] as const

  const actions = bodies.flatMap(({ address, current, next, key }) => {
    requireSafeThreshold(next, members.length)
    const addresses = (list: Member[]) => list.map((m) => m[key])
    const call = (data: Hex): Action => ({ to: address, value: 0n, data })
    const list = (functionName: 'addAddresses' | 'removeAddresses', of: Member[]) =>
      of.length ? [call(encodeFunctionData({ abi: multisigAbi, functionName, args: [addresses(of)] }))] : []
    const threshold = call(
      encodeFunctionData({
        abi: multisigAbi,
        functionName: 'updateMultisigSettings',
        args: [{ onlyListed: true, minApprovals: next }],
      }),
    )
    // The multisig refuses any step that leaves fewer members than its threshold.
    return [
      ...list('addAddresses', change.add),
      ...(next < current ? [threshold] : []),
      ...list('removeAddresses', removed),
      ...(next > current ? [threshold] : []),
    ]
  })
  if (actions.length === 0) throw new Error('nothing to change')

  const metadata = {
    title: 'Change members or thresholds',
    newMembers: change.add.map(({ name, eoa, pqPublicKey }) => ({ name, eoa, pqPublicKey })),
  }
  return {
    actions,
    metadata: stringToHex(JSON.stringify(metadata)),
    record: { ...record, members, conventionalMinApprovals: bodies[0].next, pqMinApprovals: bodies[1].next },
  }
}

/**
 * The new members a proposal's metadata lists. The proposer wrote this, but can't fake the PQ accounts.
 * A list with a repeated name or key is ignored: it could make two people look like one member.
 */
export function newMembersFromMetadata(metadata: string): Member[] {
  try {
    const { newMembers } = JSON.parse(metadata)
    const members = newMembers.map((m: Record<string, unknown>) => createMember(m?.name, m?.eoa, m?.pqPublicKey))
    requireDistinct(members)
    return members
  } catch {
    return []
  }
}

function requireDistinct(members: Member[]) {
  const seen = new Map<string, string>()
  for (const m of members) {
    for (const id of [`name ${m.name}`, m.eoa, m.pqAccount]) {
      const other = seen.get(id)
      if (other) throw new Error(`${m.name} and ${other} share a name or key`)
      seen.set(id, m.name)
    }
  }
}

function requireSafeThreshold(threshold: number, members: number) {
  if (!Number.isInteger(threshold) || threshold < 1) throw new Error('a threshold must be at least 1')
  if (threshold >= members) {
    throw new Error(`a threshold of ${threshold} with ${members} members would let one lost key freeze the DAO`)
  }
}

