/** Explains what a proposal's actions do, and points out what a signer should worry about. */
import {
  type Abi,
  type AbiFunction,
  type Address,
  decodeFunctionData,
  formatEther,
  getAbiItem,
  type Hex,
  hexToString,
  isAddress,
  isAddressEqual,
  keccak256,
  slice,
  stringToHex,
} from 'viem'
import { daoAbi, multisigAbi, sppAbi, tokenAbi } from './abi.ts'
import { newMembersFromMetadata } from './members.ts'
import type { Action } from './proposal.ts'
import type { DeploymentRecord, Member } from './record.ts'

export interface Review {
  /** One per action, in order. */
  actions: { title: string; details: string[] }[]
  warnings: string[]
}

/** What each multisig would look like after the actions. */
interface Body {
  label: string
  /** By lowercase address */
  members: Map<string, string>
  minApprovals: number
}

const PERMISSIONS = new Map(
  ['ROOT', 'EXECUTE', 'UPGRADE_DAO', 'SET_TRUSTED_FORWARDER', 'SET_METADATA', 'REGISTER_STANDARD_CALLBACK']
    .concat(['SET_TARGET_CONFIG', 'CREATE_PROPOSAL', 'EXECUTE_PROPOSAL', 'UPDATE_MULTISIG_SETTINGS', 'UPDATE_STAGES'])
    .concat(['ADVANCE', 'UPDATE_RULES', 'UPGRADE_PLUGIN', 'EDIT', 'CANCEL'])
    .map((name) => [keccak256(stringToHex(`${name}_PERMISSION`)), name]),
)

/**
 * Text in the result can come from the proposer, such as names in the metadata. Escape it before display.
 * Member changes are judged against the record, so they are only meaningful for a proposal that is open.
 */
export function reviewActions(record: DeploymentRecord, actions: readonly Action[], metadata: Hex): Review {
  const warnings: string[] = []
  const proposed = newMembersFromMetadata(hexToString(metadata))
  const bodies: Record<'eoa' | 'pqAccount', Body> = {
    eoa: currentBody(record, 'eoa', 'conventional multisig', record.conventionalMinApprovals),
    pqAccount: currentBody(record, 'pqAccount', 'PQ multisig', record.pqMinApprovals),
  }
  let changesMembers = false

  const name = (address: Address): string => {
    const known: [Address, string][] = [
      [record.dao, 'the DAO'],
      [record.spp, 'SPP'],
      [record.sppCondition, "SPP's rules for creating proposals"],
      ...slowPathAddresses(record),
      [record.conventionalMultisig, 'the conventional multisig'],
      [record.pqMultisig, 'the PQ multisig'],
      ...record.members.flatMap((m): [Address, string][] => [[m.eoa, m.name], [m.pqAccount, `${m.name}'s PQ account`]]),
    ]
    const found = known.find(([a]) => isAddressEqual(a, address))
    return found ? `${address} (${found[1]})` : address
  }

  const reviewed = actions.map((action, i) => {
    const raw = [`to ${name(action.to)}`, `data ${action.data}`]
    const value = action.value > 0n ? `sending ${formatEther(action.value)} ETH` : ''
    const withValue = (title: string) => (value ? `${title}, ${value}` : title)

    const describeCall = (call: DecodedCall | undefined, otherwise: string) => ({
      title: withValue(call ? `Call ${call.name}` : otherwise),
      details: [raw[0], ...(call?.args ?? []).map(([label, v]) => `${label}: ${show(v, name)}`), raw[1]],
    })

    const key = isAddressEqual(action.to, record.conventionalMultisig)
      ? 'eoa'
      : isAddressEqual(action.to, record.pqMultisig)
        ? 'pqAccount'
        : undefined
    if (key) {
      const details = applyToBody(bodies[key], key, action.data, proposed, record.members)
      if (details) {
        changesMembers = true
        return { title: withValue(details.title), details: details.lines }
      }
    }

    const setup = [record.dao, record.spp, record.sppCondition, ...slowPathAddresses(record).map(([a]) => a)]
    if (key || setup.some((a) => isAddressEqual(a, action.to))) {
      const decoded = decode([...daoAbi, ...sppAbi, ...multisigAbi], action.data)
      if (!decoded && action.data === '0x' && !key) return { title: withValue(`Call ${name(action.to)}`), details: [] }
      warnings.push(
        `Action ${i + 1} changes the governance setup itself. Check what it leaves in place before approving: ` +
          'it could remove the need for one of the multisigs.',
      )
      return describeCall(decoded, 'Call an unknown function')
    }

    if (action.data === '0x') {
      return { title: value ? `Send ${formatEther(action.value)} ETH` : 'Empty call', details: [`to ${name(action.to)}`] }
    }
    const token = decode(tokenAbi, action.data)
    if (token) token.name += ', if the target is a token'
    return describeCall(token, `Call ${slice(action.data, 0, 4)}, an unknown function`)
  })

  if (changesMembers) warnings.push(...judgeBodies(record, bodies))
  return { actions: reviewed, warnings }
}

function slowPathAddresses(record: DeploymentRecord): [Address, string][] {
  if (!record.slowSpp || !record.slowSppCondition) return []
  return [
    [record.slowSpp, 'the slow SPP, which needs no PQ approval'],
    [record.slowSppCondition, "the slow SPP's rules for creating proposals"],
  ]
}

function currentBody(record: DeploymentRecord, key: 'eoa' | 'pqAccount', label: string, minApprovals: number): Body {
  return { label, minApprovals, members: new Map(record.members.map((m) => [m[key].toLowerCase(), m.name])) }
}

/** Updates `body` and describes the change, or returns undefined if the call isn't a member change. */
function applyToBody(body: Body, key: 'eoa' | 'pqAccount', data: Hex, proposed: Member[], members: Member[]) {
  let call
  try {
    call = decodeFunctionData({ abi: multisigAbi, data })
  } catch {
    return undefined
  }
  if (call.functionName === 'addAddresses') {
    const lines = call.args[0].map((address) => {
      const member = [...members, ...proposed].find((m) => isAddressEqual(m[key], address))
      body.members.set(address.toLowerCase(), member?.name ?? address)
      if (!member) return `${address}, unknown: the proposal doesn't say whose it is`
      return key === 'pqAccount' ? `${member.name}: ${address}, for PQ key ${member.pqPublicKey}` : `${member.name}: ${address}`
    })
    return { title: `Add to the ${body.label}`, lines }
  }
  if (call.functionName === 'removeAddresses') {
    const lines = call.args[0].map((address) => {
      const name = body.members.get(address.toLowerCase())
      body.members.delete(address.toLowerCase())
      return `${name ?? 'unknown'}: ${address}`
    })
    return { title: `Remove from the ${body.label}`, lines }
  }
  if (call.functionName === 'updateMultisigSettings') {
    const { minApprovals, onlyListed } = call.args[0]
    // Turning this off would let anyone count as a member when proposals are created.
    if (!onlyListed) return undefined
    const lines = [`from ${body.minApprovals} to ${minApprovals} approvals`]
    body.minApprovals = minApprovals
    return { title: `Change the threshold of the ${body.label}`, lines }
  }
  return undefined
}

function judgeBodies(record: DeploymentRecord, { eoa, pqAccount }: Record<'eoa' | 'pqAccount', Body>): string[] {
  const warnings: string[] = []
  const before = new Map(record.members.map((m) => [m.name, m]))
  for (const body of [eoa, pqAccount]) {
    if (body.minApprovals >= body.members.size) {
      warnings.push(
        `The ${body.label} would need ${body.minApprovals} of ${body.members.size} members, ` +
          'so losing one key would freeze the DAO for good.',
      )
    }
  }
  const unknownPq = [...pqAccount.members].filter(([address, name]) => address === name.toLowerCase())
  for (const [address] of unknownPq) {
    warnings.push(
      `${address} would join the PQ multisig, but the proposal doesn't show that it is an immutable PQ account. ` +
        'Any other account could be taken over or bricked by whoever breaks one scheme.',
    )
  }
  const names = (body: Body) => [...body.members.values()].sort().join('\n')
  if (names(eoa) !== names(pqAccount)) {
    warnings.push('The two multisigs would no longer have the same members.')
  }
  for (const [address, name] of [...eoa.members, ...pqAccount.members]) {
    const old = before.get(name)
    if (old && ![old.eoa, old.pqAccount].some((a) => a.toLowerCase() === address)) {
      warnings.push(`A new member is called ${name}, like an existing one, but has another key.`)
    }
  }
  const added = [...pqAccount.members.values()].filter((name) => !before.has(name) && !name.startsWith('0x'))
  if (added.length) {
    warnings.push(`The proposer supplied the names and keys. Confirm them directly with: ${added.join(', ')}.`)
  }
  return warnings
}

interface DecodedCall {
  name: string
  args: [label: string, value: unknown][]
}

function decode(abi: Abi, data: Hex): DecodedCall | undefined {
  try {
    const { functionName, args = [] } = decodeFunctionData({ abi, data })
    const item = getAbiItem({ abi, name: slice(data, 0, 4) }) as AbiFunction
    return { name: functionName, args: args.map((value, i) => [item.inputs[i].name ?? `argument ${i + 1}`, value]) }
  } catch {
    return undefined
  }
}

function show(value: unknown, name: (address: Address) => string): string {
  if (typeof value === 'string') return isAddress(value) ? name(value) : (PERMISSIONS.get(value as Hex) ?? value)
  if (Array.isArray(value)) return `[${value.map((v) => show(v, name)).join(', ')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value).map(([k, v]) => `${k}: ${show(v, name)}`).join(', ')}}`
  }
  return String(value)
}
