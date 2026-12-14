/** Sends a call from a PQ account: prepare, sign with `signUserOperation`, check, submit, check again. */
import { type Address, type Client, type Hex, isAddressEqual, type Log, parseEventLogs } from 'viem'
import { call, estimateGas, getCode } from 'viem/actions'
import { entryPointAbi } from './abi.ts'
import { accountAddress } from './account.ts'
import { describeRevert, revertReason } from './errors.ts'
import { buildUserOperation, ENTRY_POINT, submission, type UserOperation, userOperationHash } from './userop.ts'

export interface Call {
  to: Address
  data: Hex
}

/**
 * Bounds for what the account's call may use. Unused gas is free, so the estimate is doubled. EntryPoint
 * must be able to set all of it aside, and a transaction can have at most 16.7M of regular gas.
 */
const MIN_CALL_GAS = 2_000_000n
const MAX_CALL_GAS = 12_000_000n

/** Any account without code. Only used to simulate the submission. */
const SIMULATED_SUBMITTER = '0x000000000000000000000000000000000000dEaD'

/** Throws if the call would fail, so that nobody types a password for nothing. */
export async function prepareUserOperation(client: Client, publicKey: Uint8Array, { to, data }: Call): Promise<UserOperation> {
  const sender = accountAddress(publicKey)
  const estimate = await estimateGas(client, { account: sender, to, data }).catch((error) => {
    throw new Error(`this would fail: ${revertReason(error)}`)
  })
  if (estimate > MAX_CALL_GAS) throw new Error('this needs more gas than a PQ account can use in one transaction')
  const callGas = [MIN_CALL_GAS, 2n * estimate, MAX_CALL_GAS].sort((a, b) => Number(a - b))[1]
  const code = await getCode(client, { address: sender })
  return buildUserOperation({ publicKey, deployed: !!code && code !== '0x', to, data, callGas })
}

/** The transaction that submits a signed operation, after checking that it would work. */
export async function prepareSubmission(client: Client, signed: UserOperation) {
  const transaction = submission(signed)
  await call(client, { account: SIMULATED_SUBMITTER, ...transaction }).catch((error) => {
    throw new Error(`the PQ transaction would fail: ${revertReason(error)}`)
  })
  return transaction
}

/** Throws unless the operation succeeded. The transaction around it succeeds even when it doesn't. */
export function requireOperationSuccess(logs: Log[], op: UserOperation, chainId: number) {
  const userOpHash = userOperationHash(op, chainId)
  const events = parseEventLogs({ abi: entryPointAbi, logs }).filter(
    (e) => isAddressEqual(e.address, ENTRY_POINT) && e.args.userOpHash === userOpHash,
  )
  if (events.some((e) => e.eventName === 'UserOperationEvent' && e.args.success)) return
  const failure = events.find((e) => e.eventName === 'UserOperationRevertReason')
  const reason = failure ? describeRevert(failure.args.revertReason) : undefined
  throw new Error(`the transaction was mined, but the PQ account's call failed${reason ? `: ${reason}` : ''}`)
}
