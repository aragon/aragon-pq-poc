import { BaseError, decodeErrorResult, type Hex } from 'viem'
import { daoAbi, entryPointAbi, multisigAbi, sppAbi } from './abi.ts'

const ERRORS = [...daoAbi, ...multisigAbi, ...sppAbi, ...entryPointAbi].filter((item) => item.type === 'error')

/** Says why a call reverted, given the error viem threw. */
export function revertReason(error: unknown): string {
  if (!(error instanceof BaseError)) return String(error)
  const source = error.walk((e) => typeof dataOf(e) === 'string')
  return (source && describeRevert(dataOf(source)!)) ?? error.shortMessage.replace(/\.$/, '')
}

/** Describes revert data, or returns undefined if it isn't an error we know. */
export function describeRevert(data: Hex): string | undefined {
  try {
    const { errorName, args = [] } = decodeErrorResult({ abi: ERRORS, data })
    const inner = args.at(-1)
    // Errors that wrap another one
    if (errorName === 'SubProposalCreationFailed' || errorName === 'FailedOpWithRevert') {
      return `${errorName}: ${describeRevert(inner as Hex) ?? inner}`
    }
    if (errorName === 'Reentrancy') return 'the submitting account has code, such as an EIP-7702 delegation. Use another one'
    if (errorName === 'ActionFailed') return `action ${Number(inner) + 1} reverts`
    if ((errorName as string) === 'Error') return String(inner)
    return `${errorName}(${args.join(', ')})`
  } catch {
    return undefined
  }
}

function dataOf(error: unknown): Hex | undefined {
  const data = (error as { data?: unknown }).data
  if (typeof data === 'string' && /^0x[0-9a-f]{8,}$/i.test(data)) return data as Hex
  const nested = (data as { data?: unknown } | undefined)?.data
  return typeof nested === 'string' && nested.startsWith('0x') ? (nested as Hex) : undefined
}
