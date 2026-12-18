/**
 * Proposals on the slow path, in setups that have one.
 *
 * A slow proposal needs the conventional multisig only. Once approved, someone advances it, which
 * starts the delay. Any conventional member can cancel it during the delay, and anyone can execute it
 * afterwards. Nothing here involves a PQ key.
 */
import { type Address, type Client, getAbiItem, type Hex, isAddressEqual } from 'viem'
import { readContract, getLogs } from 'viem/actions'
import { sppAbi } from './abi.ts'
import {
  type Action,
  APPROVAL,
  type BodyProposal,
  bodyProposalId,
  listProposals,
  liveWarnings,
  MismatchError,
  proposalId,
  readBody,
  requireChain,
} from './proposal.ts'
import type { DeploymentRecord } from './record.ts'
import { type Review, reviewActions } from './review.ts'

export type SlowState =
  /** The conventional multisig hasn't approved yet. */
  | 'active'
  /** Approved. The delay starts once someone advances the proposal. */
  | 'approved'
  /** The delay is running. */
  | 'waiting'
  /** The delay is over. */
  | 'ready'
  | 'canceled'
  | 'executed'
  | 'expired'

export interface SlowProposal {
  id: bigint
  creator: Address
  block: bigint
  metadata: Hex
  actions: readonly Action[]
  allowFailureMap: bigint
  state: SlowState
  conventional: BodyProposal
  /** Unix time by which it must be advanced, or executed once the delay has started. */
  expires: number
  /** Unix time at which the delay ends, once it has started. */
  delayEnds?: number
  /** The delay its stage was created with, in seconds. */
  delay: number
  review: Review
}

export interface SlowPath {
  spp: Address
  condition: Address
  delay: number
}

export function slowPath(record: DeploymentRecord): SlowPath | undefined {
  if (!record.slowSpp || !record.slowSppCondition || !record.slowDelay) return undefined
  return { spp: record.slowSpp, condition: record.slowSppCondition, delay: record.slowDelay }
}

export function requireSlowPath(record: DeploymentRecord): SlowPath {
  const path = slowPath(record)
  if (!path) throw new Error('this setup has no slow path')
  return path
}

/** Which SPP a proposal lives in. IDs commit to the SPP's address, so it can't be in both. */
export async function pathOf(client: Client, record: DeploymentRecord, id: bigint): Promise<'fast' | 'slow'> {
  const path = slowPath(record)
  if (!path) return 'fast'
  const stored = await readContract(client, { address: path.spp, abi: sppAbi, functionName: 'getProposal', args: [id] })
  return stored.lastStageTransition === 0n ? 'fast' : 'slow'
}

export async function loadSlowProposal(client: Client, record: DeploymentRecord, id: bigint): Promise<SlowProposal> {
  await requireChain(client, record)
  const path = requireSlowPath(record)
  const spp = { address: path.spp, abi: sppAbi } as const
  const [stored, conventional] = await Promise.all([
    readContract(client, { ...spp, functionName: 'getProposal', args: [id] }),
    readBody(client, record, path.spp, record.conventionalMultisig, 'eoa', id),
  ])
  if (stored.lastStageTransition === 0n) throw new Error('no such proposal')

  const [created] = await getLogs(client, {
    address: path.spp,
    event: getAbiItem({ abi: sppAbi, name: 'ProposalCreated' }),
    args: { proposalId: id },
    fromBlock: conventional.block,
    toBlock: conventional.block,
    strict: true,
  })
  if (!created) throw new MismatchError("The proposal's creation event is missing")

  const { actions, creator, allowFailureMap, targetConfig } = stored
  const content = { chainId: record.chainId, block: conventional.block, actions, metadata: created.args.metadata, creator }
  if (proposalId(path.spp, content) !== id) throw new MismatchError("The proposal's actions don't match its ID")
  if (bodyProposalId(path.spp, conventional.body, id, content) !== conventional.id) {
    throw new MismatchError("The multisig's proposal isn't the one that approves this")
  }

  const [state, stages] = await Promise.all([
    readContract(client, { ...spp, functionName: 'state', args: [id] }),
    readContract(client, { ...spp, functionName: 'getStages', args: [BigInt(stored.stageConfigIndex)] }),
  ])
  const [approval, wait] = stages
  const shaped =
    stages.length === 2 &&
    approval.approvalThreshold === 1 &&
    approval.vetoThreshold === 0 &&
    approval.bodies.length === 1 &&
    isAddressEqual(approval.bodies[0].addr, record.conventionalMultisig) &&
    approval.bodies[0].resultType === APPROVAL &&
    !approval.bodies[0].isManual &&
    wait.bodies.length === 0 &&
    wait.cancelable
  if (!shaped) throw new MismatchError("The proposal isn't an approval by the conventional multisig followed by a delay")
  if (wait.minAdvance !== BigInt(path.delay)) throw new MismatchError("The proposal's delay isn't the one in the record")
  if (!isAddressEqual(targetConfig.target, record.dao) || targetConfig.operation !== 0) {
    throw new MismatchError("The proposal's actions wouldn't be run by the DAO")
  }

  const waiting = stored.currentStage === 1
  const stage = waiting ? wait : approval
  const proposal: SlowProposal = {
    id,
    creator,
    block: conventional.block,
    metadata: created.args.metadata,
    actions,
    allowFailureMap,
    state: slowState(state, waiting),
    conventional,
    expires: Number(stored.lastStageTransition + stage.maxAdvance),
    delayEnds: waiting ? Number(stored.lastStageTransition + wait.minAdvance) : undefined,
    delay: path.delay,
    review: reviewActions(record, actions, created.args.metadata),
  }
  if (isSlowOpen(proposal)) proposal.review.warnings.push(...(await liveWarnings(client, record, proposal, path.spp)))
  else proposal.review.warnings = []
  return proposal
}

/** Newest first. Doesn't verify anything: load a proposal before acting on it. */
export async function listSlowProposals(client: Client, record: DeploymentRecord) {
  const { spp } = requireSlowPath(record)
  const listed = await listProposals(client, record, spp)
  return Promise.all(
    listed.map(async (p) => {
      const [state, stored] = await Promise.all([
        readContract(client, { address: spp, abi: sppAbi, functionName: 'state', args: [p.id] }),
        readContract(client, { address: spp, abi: sppAbi, functionName: 'getProposal', args: [p.id] }),
      ])
      return { ...p, state: slowState(state, stored.currentStage === 1) }
    }),
  )
}

/** From SPP's state and whether the proposal has reached the delay stage. */
function slowState(state: number, waiting: boolean): SlowState {
  if (state === 0) return waiting ? 'waiting' : 'active'
  if (state === 3) return waiting ? 'ready' : 'approved'
  return (['active', 'canceled', 'executed', 'ready', 'expired'] as const)[state]
}

export const isSlowOpen = (p: SlowProposal) => ['active', 'approved', 'waiting', 'ready'].includes(p.state)

export const SLOW_STATE_TEXT: Record<SlowState, string> = {
  active: 'waiting for the conventional multisig',
  approved: "approved, but the delay hasn't started: someone has to advance it",
  waiting: 'in its delay, and can be canceled',
  ready: 'delay over, ready to execute',
  executed: 'executed',
  canceled: 'canceled',
  expired: 'expired',
}

export function formatDelay(seconds: number): string {
  const units: [number, string][] = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']]
  const parts: string[] = []
  for (const [size, name] of units) {
    const n = Math.floor(seconds / size)
    seconds -= n * size
    if (n) parts.push(`${n} ${name}${n === 1 ? '' : 's'}`)
  }
  return parts.join(' ') || '0 seconds'
}
