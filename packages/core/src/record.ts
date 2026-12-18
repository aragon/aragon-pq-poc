/** The deployment record: what the setup is supposed to look like. Written by scripts/deploy.sh. */
import { type Address, getAddress, type Hex, isAddress, isAddressEqual } from 'viem'
import config from '../../../config/pq-account.json' with { type: 'json' }
import { accountAddress } from './account.ts'
import { fromHex } from './bytes.ts'

export interface Member {
  name: string
  eoa: Address
  pqAccount: Address
  pqPublicKey: Hex
}

export interface DeploymentRecord {
  chainId: number
  deployBlock: number
  dao: Address
  conventionalMultisig: Address
  pqMultisig: Address
  spp: Address
  /** Decides who can create proposals. */
  sppCondition: Address
  pqAccountFactory: Address
  conventionalMinApprovals: number
  pqMinApprovals: number
  members: Member[]
  /**
   * The slow path, if the setup has one: a second SPP that needs only the conventional multisig, then
   * makes proposals wait `slowDelay` seconds, in which any conventional member can cancel them.
   */
  slowSpp?: Address
  slowSppCondition?: Address
  slowDelay?: number
  /** Fields that only the check script uses. Kept when a new record is written. */
  [other: string]: unknown
}

const ADDRESSES = ['dao', 'conventionalMultisig', 'pqMultisig', 'spp', 'sppCondition', 'pqAccountFactory'] as const
const NUMBERS = ['chainId', 'deployBlock', 'conventionalMinApprovals', 'pqMinApprovals'] as const

export function parseRecord(json: string): DeploymentRecord {
  let r: Record<string, unknown>
  try {
    r = JSON.parse(json)
  } catch {
    throw new Error('not a deployment record: invalid JSON')
  }
  if (typeof r !== 'object' || r === null || !Array.isArray(r.members)) throw new Error('not a deployment record')
  for (const key of ADDRESSES) r[key] = parseAddress(r[key], key)
  for (const key of NUMBERS) {
    if (!Number.isSafeInteger(r[key])) throw new Error(`deployment record: ${key} isn't a number`)
  }
  if (!isAddressEqual(r.pqAccountFactory as Address, config.accountFactory as Address)) {
    throw new Error("deployment record: the PQ account factory isn't this repo's build")
  }
  if (r.slowSpp !== undefined || r.slowSppCondition !== undefined || r.slowDelay !== undefined) {
    r.slowSpp = parseAddress(r.slowSpp, 'slowSpp')
    r.slowSppCondition = parseAddress(r.slowSppCondition, 'slowSppCondition')
    if (!Number.isSafeInteger(r.slowDelay) || (r.slowDelay as number) <= 0) {
      throw new Error("deployment record: slowDelay isn't a positive number")
    }
  }
  r.members = r.members.map((m) => {
    const member = createMember(m?.name, m?.eoa, m?.pqPublicKey)
    if (!isAddressEqual(parseAddress(m.pqAccount, `${member.name}'s PQ account`), member.pqAccount)) {
      throw new Error(`deployment record: ${member.name}'s PQ account doesn't belong to their key`)
    }
    return member
  })
  return r as DeploymentRecord
}

/** The PQ account follows from the key, so it is never taken from the input. */
export function createMember(name: unknown, eoa: unknown, pqPublicKey: unknown): Member {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(name)) {
    throw new Error('a member name must be 1 to 40 letters, digits, spaces, dots, dashes or underscores')
  }
  if (typeof pqPublicKey !== 'string' || !/^0x[0-9a-f]{64}$/i.test(pqPublicKey)) {
    throw new Error(`${name}'s PQ public key isn't 32 bytes of hex`)
  }
  const key = pqPublicKey.toLowerCase() as Hex
  return { name, eoa: parseAddress(eoa, `${name}'s EOA`), pqAccount: accountAddress(fromHex(key)), pqPublicKey: key }
}

/** Rejects a wrong checksum, which viem's `getAddress` silently corrects. It means a typo. */
export function parseAddress(value: unknown, what: string): Address {
  if (typeof value !== 'string' || !isAddress(value)) throw new Error(`${what} isn't an address`)
  return getAddress(value)
}
