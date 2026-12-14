/**
 * Transactions from a PQ account: ERC-4337 UserOperations that pay no fee, so the account needs no ETH
 * and anyone without code can submit them.
 */
import {
  type Address,
  concatHex,
  encodeFunctionData,
  type Hex,
  hashTypedData,
  padHex,
  toHex as numberToHex,
} from 'viem'
import config from '../../../config/pq-account.json' with { type: 'json' }
import { entryPointAbi, pqAccountAbi } from './abi.ts'
import { accountAddress } from './account.ts'
import { fromHex, toHex } from './bytes.ts'
import type { LeanSphincsKey } from './leansphincs.ts'

export const ENTRY_POINT = config.entryPoint as Address

/**
 * Generous limits cost the account nothing, because it pays no fee. Deploying the account takes the most
 * verification gas, about 0.8M since the Amsterdam fork made creating state expensive.
 */
const VERIFICATION_GAS = 3_000_000n
/** With no fees there is nothing to send here, but EntryPoint refuses the zero address. */
const BENEFICIARY = '0x000000000000000000000000000000000000dEaD'

export interface UserOperation {
  sender: Address
  nonce: bigint
  initCode: Hex
  callData: Hex
  accountGasLimits: Hex
  preVerificationGas: bigint
  gasFees: Hex
  paymasterAndData: Hex
  signature: Hex
}

export interface PQCall {
  publicKey: Uint8Array
  /** Whether the account already exists. If it doesn't, the operation deploys it. */
  deployed: boolean
  to: Address
  data: Hex
  callGas: bigint
}

export function buildUserOperation({ publicKey, deployed, to, data, callGas }: PQCall): UserOperation {
  // A random nonce key, so that whoever breaks the signature scheme can't use up the next nonce first.
  const nonceKey = BigInt(toHex(crypto.getRandomValues(new Uint8Array(24))))
  return {
    sender: accountAddress(publicKey),
    nonce: nonceKey << 64n,
    initCode: deployed
      ? '0x'
      : concatHex([
          config.accountFactory as Address,
          encodeFunctionData({ abi: pqAccountAbi, functionName: 'createAccount', args: [toHex(publicKey), 0n] }),
        ]),
    callData: encodeFunctionData({ abi: pqAccountAbi, functionName: 'execute', args: [to, 0n, data] }),
    accountGasLimits: concatHex([numberToHex(VERIFICATION_GAS, { size: 16 }), numberToHex(callGas, { size: 16 })]),
    preVerificationGas: 0n,
    gasFees: padHex('0x', { size: 32 }),
    paymasterAndData: '0x',
    signature: '0x',
  }
}

/** Computed here and not by the RPC, which could return the hash of something else to sign. */
export function userOperationHash(op: UserOperation, chainId: number): Hex {
  return hashTypedData({
    domain: { name: 'ERC4337', version: '1', chainId, verifyingContract: ENTRY_POINT },
    types: {
      PackedUserOperation: [
        { name: 'sender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'initCode', type: 'bytes' },
        { name: 'callData', type: 'bytes' },
        { name: 'accountGasLimits', type: 'bytes32' },
        { name: 'preVerificationGas', type: 'uint256' },
        { name: 'gasFees', type: 'bytes32' },
        { name: 'paymasterAndData', type: 'bytes' },
      ],
    },
    primaryType: 'PackedUserOperation',
    message: op,
  })
}

export function signUserOperation(op: UserOperation, chainId: number, key: LeanSphincsKey): UserOperation {
  if (accountAddress(key.publicKey) !== op.sender) throw new Error("the key doesn't control this account")
  return { ...op, signature: toHex(key.sign(fromHex(userOperationHash(op, chainId)))) }
}

/** The transaction that submits a signed operation. */
export function submission(op: UserOperation): { to: Address; data: Hex; gas: bigint } {
  const data = encodeFunctionData({ abi: entryPointAbi, functionName: 'handleOps', args: [[op], BENEFICIARY] })
  const callGas = BigInt(`0x${op.accountGasLimits.slice(34)}`)
  // On top of the operation's own limits: calldata at Amsterdam's 64 gas per byte, and overhead.
  const gas = VERIFICATION_GAS + callGas + BigInt(data.length / 2) * 64n + 500_000n
  return { to: ENTRY_POINT, data, gas }
}
