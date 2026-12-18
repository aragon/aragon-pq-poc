/**
 * Reads proposals, trusting the RPC as little as possible.
 *
 * Proposal IDs commit to the chain, the creation block, the contracts, the actions, the metadata and the
 * creator. Recomputing them proves that approving the PQ or conventional proposal means approving
 * exactly these actions. The failure map, the target and the state aren't covered, so a lying RPC can
 * still misreport those.
 */
import {
  type Address,
  type Client,
  decodeFunctionData,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  type Hex,
  isAddressEqual,
  keccak256,
  parseAbiParameters,
} from 'viem'
import { call, getBlockNumber, getChainId, getCode, getLogs, getTransactionCount, readContract } from 'viem/actions'
import { daoAbi, multisigAbi, sppAbi } from './abi.ts'
import { revertReason } from './errors.ts'
import type { DeploymentRecord, Member } from './record.ts'
import { type Review, reviewActions } from './review.ts'

export interface Action {
  to: Address
  value: bigint
  data: Hex
}

export type ProposalState = 'active' | 'canceled' | 'executed' | 'ready' | 'expired'
/** In the order of SPP's enum. */
export const STATES: ProposalState[] = ['active', 'canceled', 'executed', 'ready', 'expired']

export interface BodyProposal {
  body: Address
  id: bigint
  approvals: number
  minApprovals: number
  /** Unix time after which the multisig takes no more approvals. */
  closes: number
  /** Those in the record. `approvals` can be higher, if others were members at the time. */
  approvedBy: Member[]
}

export interface Proposal {
  id: bigint
  creator: Address
  block: bigint
  metadata: Hex
  actions: readonly Action[]
  allowFailureMap: bigint
  state: ProposalState
  /** Unix times between which it can be executed, once approved. */
  executableFrom: number
  expires: number
  conventional: BodyProposal
  pq: BodyProposal
  review: Review
}

const ACTIONS = '(address to, uint256 value, bytes data)[]'
export const APPROVAL = 1
const BLOCKS_PER_QUERY = 10_000n // what public RPCs allow

// ---------------------------------------------------------------- IDs

export interface ProposalContent {
  chainId: number
  block: bigint
  actions: readonly Action[]
  metadata: Hex
  creator: Address
}

export function proposalId(spp: Address, c: ProposalContent): bigint {
  const salt = encodeAbiParameters(parseAbiParameters(`${ACTIONS}, bytes, address`), [c.actions, c.metadata, c.creator])
  return identifier(c, spp, salt)
}

/** The ID in one multisig of the proposal that reports its approval to SPP. */
export function bodyProposalId(spp: Address, body: Address, id: bigint, c: ProposalContent): bigint {
  const report = encodeFunctionData({ abi: sppAbi, functionName: 'reportProposalResult', args: [id, 0, APPROVAL, false] })
  const metadata = encodeAbiParameters(parseAbiParameters('address, uint256, uint16'), [spp, id, 0])
  const salt = encodeAbiParameters(parseAbiParameters(`${ACTIONS}, bytes`), [[{ to: spp, value: 0n, data: report }], metadata])
  return identifier(c, body, salt)
}

function identifier({ chainId, block }: ProposalContent, contract: Address, salt: Hex): bigint {
  const types = parseAbiParameters('uint256, uint256, address, bytes32')
  return BigInt(keccak256(encodeAbiParameters(types, [BigInt(chainId), block, contract, keccak256(salt)])))
}

// ---------------------------------------------------------------- reading

export class MismatchError extends Error {
  constructor(what: string) {
    super(`${what}. Don't approve this proposal: the RPC is lying, or the setup isn't the one in the record`)
  }
}

export async function requireChain(client: Client, record: DeploymentRecord) {
  const chainId = await getChainId(client)
  if (chainId !== record.chainId) throw new Error(`the RPC serves chain ${chainId}, the record is for ${record.chainId}`)
}

export async function loadProposal(client: Client, record: DeploymentRecord, id: bigint): Promise<Proposal> {
  await requireChain(client, record)
  const spp = { address: record.spp, abi: sppAbi } as const
  const [stored, conventional, pq] = await Promise.all([
    readContract(client, { ...spp, functionName: 'getProposal', args: [id] }),
    readBody(client, record, record.spp, record.conventionalMultisig, 'eoa', id),
    readBody(client, record, record.spp, record.pqMultisig, 'pqAccount', id),
  ])
  if (stored.lastStageTransition === 0n) throw new Error('no such proposal')

  const [created] = await getLogs(client, {
    address: record.spp,
    event: getAbiItem({ abi: sppAbi, name: 'ProposalCreated' }),
    args: { proposalId: id },
    fromBlock: pq.block,
    toBlock: pq.block,
    strict: true,
  })
  if (!created) throw new MismatchError("The proposal's creation event is missing")

  // The stored actions are the ones that would run, so those must match, not the ones in the event.
  const { actions, creator, allowFailureMap, targetConfig } = stored
  const content = { chainId: record.chainId, block: pq.block, actions, metadata: created.args.metadata, creator }
  if (proposalId(record.spp, content) !== id) throw new MismatchError("The proposal's actions don't match its ID")
  for (const body of [conventional, pq]) {
    if (bodyProposalId(record.spp, body.body, id, content) !== body.id) {
      throw new MismatchError("A multisig's proposal isn't the one that approves this")
    }
  }

  const [state, stages] = await Promise.all([
    readContract(client, { ...spp, functionName: 'state', args: [id] }),
    readContract(client, { ...spp, functionName: 'getStages', args: [BigInt(stored.stageConfigIndex)] }),
  ])
  const stage = stages[0]
  const bodies = [record.conventionalMultisig, record.pqMultisig]
  const needsBoth =
    stages.length === 1 &&
    stage.approvalThreshold === 2 &&
    stage.bodies.length === 2 &&
    bodies.every((b) => stage.bodies.some((s) => isAddressEqual(s.addr, b) && s.resultType === APPROVAL && !s.isManual))
  if (!needsBoth) throw new MismatchError("The proposal doesn't need exactly the two multisigs to approve")
  if (!isAddressEqual(targetConfig.target, record.dao) || targetConfig.operation !== 0) {
    throw new MismatchError("The proposal's actions wouldn't be run by the DAO")
  }

  const proposal: Proposal = {
    id,
    creator,
    block: pq.block,
    metadata: created.args.metadata,
    actions,
    allowFailureMap,
    state: STATES[state],
    executableFrom: Number(stored.lastStageTransition + stage.minAdvance),
    expires: Number(stored.lastStageTransition + stage.maxAdvance),
    conventional,
    pq,
    review: reviewActions(record, actions, created.args.metadata),
  }
  if (isOpen(proposal)) proposal.review.warnings.push(...(await liveWarnings(client, record, proposal)))
  else proposal.review.warnings = [] // nothing left to decide, and the record may be from before or after
  return proposal
}

export const isOpen = (p: Proposal) => p.state === 'active' || p.state === 'ready'

/** A multisig's proposal for stage 0 of proposal `id` in `spp`. */
export async function readBody(
  client: Client,
  record: DeploymentRecord,
  spp: Address,
  body: Address,
  key: 'eoa' | 'pqAccount',
  id: bigint,
) {
  const multisig = { address: body, abi: multisigAbi } as const
  const bodyId = await readContract(client, {
    address: spp,
    abi: sppAbi,
    functionName: 'getBodyProposalId',
    args: [id, 0, body],
  })
  if (bodyId === 0n) throw new Error('no such proposal')
  const [[, approvals, parameters], approved] = await Promise.all([
    readContract(client, { ...multisig, functionName: 'getProposal', args: [bodyId] }),
    Promise.all(
      record.members.map((m) => readContract(client, { ...multisig, functionName: 'hasApproved', args: [bodyId, m[key]] })),
    ),
  ])
  return {
    body,
    id: bodyId,
    approvals,
    minApprovals: parameters.minApprovals,
    closes: Number(parameters.endDate),
    approvedBy: record.members.filter((_, i) => approved[i]),
    /** Multisigs take the member list from the block before creation. */
    block: parameters.snapshotBlock + 1n,
  }
}

/** Newest first. Doesn't verify anything: load a proposal before acting on it. */
export async function listProposals(client: Client, record: DeploymentRecord, spp: Address = record.spp) {
  await requireChain(client, record)
  const latest = await getBlockNumber(client)
  const found: { id: bigint; state: ProposalState; creator: Address; block: bigint }[] = []
  for (let from = BigInt(record.deployBlock); from <= latest; from += BLOCKS_PER_QUERY) {
    const to = from + BLOCKS_PER_QUERY - 1n
    const logs = await getLogs(client, {
      address: spp,
      event: getAbiItem({ abi: sppAbi, name: 'ProposalCreated' }),
      fromBlock: from,
      toBlock: to < latest ? to : latest,
      strict: true,
    })
    for (const { args, blockNumber } of logs) {
      const state = await readContract(client, {
        address: spp,
        abi: sppAbi,
        functionName: 'state',
        args: [args.proposalId],
      })
      found.push({ id: args.proposalId, state: STATES[state], creator: args.creator, block: blockNumber })
    }
  }
  return found.reverse()
}

// ---------------------------------------------------------------- checks that need the chain

type Draft = Pick<Proposal, 'actions' | 'allowFailureMap'>

/**
 * Whether the actions would work now, whether the record is current, and whether new EOAs are EOAs.
 * `executor` is the SPP that would execute them.
 */
export async function liveWarnings(
  client: Client,
  record: DeploymentRecord,
  draft: Draft,
  executor: Address = record.spp,
): Promise<string[]> {
  const warnings: string[] = []
  if (draft.allowFailureMap !== 0n) {
    const numbers = draft.actions.map((_, i) => i).filter((i) => (draft.allowFailureMap >> BigInt(i)) & 1n)
    warnings.push(
      `The proposer allowed these actions to fail without stopping the others: ${numbers.map((i) => i + 1).join(', ') || 'none that exist'}.`,
    )
  }
  const [failure, stale, notEoas] = await Promise.all([
    simulate(client, record, draft, executor),
    recordMismatch(client, record),
    newMembersThatAreNotEoas(client, record, draft),
  ])
  if (failure) warnings.push(failure)
  if (stale) warnings.push(`${stale}. Descriptions of member changes may be wrong. Run scripts/check.sh.`)
  for (const [address, problem] of notEoas) {
    warnings.push(`${address} would join the conventional multisig, but ${problem}.`)
  }
  return warnings
}

/** Runs the actions as they would be executed. Returns what would go wrong. */
async function simulate(client: Client, record: DeploymentRecord, { actions, allowFailureMap }: Draft, executor: Address) {
  const args = [`0x${'00'.repeat(32)}`, actions, allowFailureMap] as const
  try {
    const { data } = await call(client, {
      account: executor,
      to: record.dao,
      data: encodeFunctionData({ abi: daoAbi, functionName: 'execute', args }),
    })
    const [, failures] = decodeFunctionResult({ abi: daoAbi, functionName: 'execute', data: data! })
    if (failures !== 0n) return 'Some actions would fail if this were executed now, and be skipped.'
  } catch (error) {
    return `Execution would fail now: ${revertReason(error)}.`
  }
  return undefined
}

/** Whether members and thresholds on the chain are the recorded ones. Returns the first difference. */
export async function recordMismatch(client: Client, record: DeploymentRecord): Promise<string | undefined> {
  const bodies = [
    ['conventional multisig', record.conventionalMultisig, record.conventionalMinApprovals, 'eoa'],
    ['PQ multisig', record.pqMultisig, record.pqMinApprovals, 'pqAccount'],
  ] as const
  for (const [label, address, minApprovals, key] of bodies) {
    const multisig = { address, abi: multisigAbi } as const
    const [[, actual], count, listed] = await Promise.all([
      readContract(client, { ...multisig, functionName: 'multisigSettings' }),
      readContract(client, { ...multisig, functionName: 'addresslistLength' }),
      Promise.all(
        record.members.map((m) => readContract(client, { ...multisig, functionName: 'isListed', args: [m[key]] })),
      ),
    ])
    if (actual !== minApprovals || count !== BigInt(record.members.length) || listed.includes(false)) {
      return `The ${label}'s members or threshold differ from the record`
    }
  }
  return undefined
}

async function newMembersThatAreNotEoas(client: Client, record: DeploymentRecord, { actions }: Draft) {
  const added = actions.flatMap((a) => {
    if (!isAddressEqual(a.to, record.conventionalMultisig)) return []
    try {
      const decoded = decodeFunctionData({ abi: multisigAbi, data: a.data })
      return decoded.functionName === 'addAddresses' ? decoded.args[0] : []
    } catch {
      return []
    }
  })
  const problems = await Promise.all(added.map((address) => notAPlainEoa(client, address)))
  return added.flatMap((address, i): [Address, string][] => (problems[i] ? [[address, problems[i]]] : []))
}

/**
 * Why an address can't be a conventional member, if it can't. Members must be plain EOAs: code lets
 * someone other than the key act, and an unused address could still become a smart wallet.
 */
export async function notAPlainEoa(client: Client, address: Address): Promise<string | undefined> {
  const [code, nonce] = await Promise.all([getCode(client, { address }), getTransactionCount(client, { address })])
  if (code && /^0xef0100.{40}$/.test(code)) return 'it is an EOA that delegates to code (EIP-7702)'
  if (code && code !== '0x') return 'it is a contract and not an EOA'
  if (nonce === 0) return "it has never sent a transaction, so it could be a smart wallet that isn't deployed yet"
  return undefined
}
