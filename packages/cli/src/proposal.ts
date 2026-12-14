import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  type Action,
  createMember,
  daoAbi,
  type DeploymentRecord,
  formatAccount,
  formatId,
  isContract,
  isOpen,
  listProposals,
  liveWarnings,
  loadProposal,
  type Member,
  multisigAbi,
  parseAddress,
  parseRecord,
  planMemberChange,
  type Proposal,
  recordMismatch,
  requireChain,
  reviewActions,
  sppAbi,
  STATE_TEXT,
} from '@pq-aragon/core'
import {
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  isHex,
  type PublicClient,
  parseEventLogs,
  stringToHex,
  toHex,
} from 'viem'
import { formatProposal, formatReview } from './print.ts'
import { readKeyFile, sendFromPQAccount, sendTransaction, type Transaction, type Wallet } from './send.ts'
import type { Terminal } from './terminal.ts'

export interface Context {
  terminal: Terminal
  client: PublicClient
  record: DeploymentRecord
}

export interface Sender {
  wallet: Wallet
  /** Act as the PQ account of this key file. The wallet only pays. */
  pqKey?: string
}

export const readRecord = async (path: string) => parseRecord(await readFile(path, 'utf8'))

export function parseId(text: string): bigint {
  if (!/^(0x[0-9a-f]{1,64}|\d{1,78})$/i.test(text)) throw new Error(`${text} isn't a proposal ID`)
  return BigInt(text)
}

// ---------------------------------------------------------------- reading

export async function list({ terminal, client, record }: Context) {
  const proposals = await listProposals(client, record)
  if (proposals.length === 0) terminal.print('No proposals yet.')
  for (const p of proposals) {
    terminal.print(`${formatId(p.id)}\n  ${STATE_TEXT[p.state]}; block ${p.block}; by ${formatAccount(record, p.creator)}`)
  }
}

export async function show({ terminal, client, record }: Context, id: bigint): Promise<Proposal> {
  const proposal = await loadProposal(client, record, id)
  terminal.print(formatProposal(record, proposal))
  return proposal
}

// ---------------------------------------------------------------- creating

export interface NewProposal {
  actions: Action[]
  metadata: Hex
}

export async function create(context: Context, sender: Sender, { actions, metadata }: NewProposal): Promise<bigint> {
  const { terminal: t, client, record } = context
  await requireChain(client, record)
  const review = reviewActions(record, actions, metadata)
  review.warnings.push(...(await liveWarnings(client, record, { actions, allowFailureMap: 0n })))
  t.print(formatReview(metadata, review))
  await confirm(t, '\nCreate this proposal?')

  // No failure map: either every action works or none happens.
  const data = encodeFunctionData({ abi: sppAbi, functionName: 'createProposal', args: [metadata, actions, 0n, 0n, []] })
  const receipt = await send(context, sender, { to: record.spp, data })
  const created = parseEventLogs({ abi: sppAbi, eventName: 'ProposalCreated', logs: receipt.logs }).find((e) =>
    isAddressEqual(e.address, record.spp),
  )
  if (!created) throw new Error("the transaction succeeded but didn't create a proposal")
  t.print(`\nCreated proposal ${formatId(created.args.proposalId)}`)
  return created.args.proposalId
}

/** `[{"to": "0x…", "value": "wei", "data": "0x…"}]`, where value and data are optional. */
export async function readActions(path: string): Promise<Action[]> {
  let list: unknown
  try {
    list = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new Error(`can't read ${path}: ${(error as Error).message}`)
  }
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${path} must contain a non-empty list of actions`)
  return list.map((entry, i) => {
    const { to, value = '0', data = '0x', ...rest } = entry ?? {}
    const fail = (why: string) => new Error(`action ${i + 1} in ${path}: ${why}`)
    if (Object.keys(rest).length) throw fail(`unknown field ${Object.keys(rest)[0]}`)
    // A JSON number above 2^53 would silently lose digits.
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw fail('value must be an amount in wei, in quotes')
    if (!isHex(data) || data.length % 2) throw fail('data must be 0x-prefixed hex')
    return { to: parseAddress(to, `action ${i + 1} in ${path}: to`), value: BigInt(value), data }
  })
}

export const textMetadata = (text: string): Hex => stringToHex(text)

export interface MemberOptions {
  /** `name:eoa:pqPublicKey` */
  add: string[]
  remove: string[]
  conventionalThreshold?: string
  pqThreshold?: string
  newRecord: string
}

/** Creates a proposal that changes both multisigs, and writes the record it leads to. */
export async function changeMembers(context: Context, sender: Sender, options: MemberOptions): Promise<bigint> {
  const { terminal: t, client, record } = context
  if (existsSync(options.newRecord)) throw new Error(`${options.newRecord} already exists`)
  if (!existsSync(dirname(options.newRecord))) throw new Error(`the folder of ${options.newRecord} doesn't exist`)
  const plan = planMemberChange(record, {
    add: options.add.map(parseMember),
    remove: options.remove,
    conventionalMinApprovals: parseThreshold(options.conventionalThreshold),
    pqMinApprovals: parseThreshold(options.pqThreshold),
  })
  await requireChain(client, record)
  const mismatch = await recordMismatch(client, record)
  if (mismatch) throw new Error(`${mismatch}. Find out why with scripts/check.sh, and fix the record first`)
  for (const m of plan.record.members) {
    if (isContract(await client.getCode({ address: m.eoa }))) {
      throw new Error(`${m.name}'s address ${m.eoa} is a contract. Conventional members must be EOAs`)
    }
  }

  const id = await create(context, sender, plan)
  await writeFile(options.newRecord, JSON.stringify(plan.record, null, 2) + '\n', { flag: 'wx' })
  t.print(`\nWrote ${options.newRecord}. Once the proposal is executed, replace the old record with it and run scripts/check.sh.`)
  return id
}

function parseMember(text: string): Member {
  const parts = text.split(':')
  if (parts.length !== 3) throw new Error(`${text} isn't of the form name:EOA:PQ-public-key`)
  return createMember(...(parts as [string, string, string]))
}

function parseThreshold(text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  if (!/^\d{1,5}$/.test(text)) throw new Error(`${text} isn't a threshold`)
  return Number(text)
}

// ---------------------------------------------------------------- approving and executing

export async function approve(context: Context, sender: Sender, id: bigint) {
  const { terminal: t, client, record } = context
  const keystore = sender.pqKey ? await readKeyFile(sender.pqKey) : undefined
  const member = keystore && record.members.find((m) => m.pqPublicKey === keystore.publicKey)
  if (keystore && !member) throw new Error('this PQ key belongs to no member in the record')

  const proposal = await show(context, id)
  if (!isOpen(proposal)) throw new Error(`this proposal is ${STATE_TEXT[proposal.state]}`)
  const { body, id: bodyId, approvedBy, closes } = keystore ? proposal.pq : proposal.conventional
  if (member && approvedBy.includes(member)) throw new Error(`${member.name} has already approved this with their PQ key`)
  const { timestamp } = await client.getBlock()
  if (timestamp > BigInt(closes)) throw new Error('the time to approve this proposal is over')

  t.print('\nThe IDs were recomputed: your approval covers exactly these actions.')
  await confirm(t, keystore ? `Approve as ${member!.name}, with the PQ key?` : 'Approve with your Ethereum wallet?')

  // Not trying to execute, so that this signature approves and does nothing else.
  const data = encodeFunctionData({ abi: multisigAbi, functionName: 'approve', args: [bodyId, false] })
  await send(context, sender, { to: body, data })

  const state = await client.readContract({ address: record.spp, abi: sppAbi, functionName: 'state', args: [id] })
  t.print(`Approved.${state === 3 ? ' Both multisigs have approved, so anyone can execute it now.' : ''}`)
}

/** Anyone can execute an approved proposal, so there is nothing to confirm. */
export async function execute(context: Context, wallet: Wallet, id: bigint) {
  const { terminal: t, client, record } = context
  const proposal = await show(context, id)
  if (proposal.state !== 'ready') throw new Error(`can't execute: this proposal is ${STATE_TEXT[proposal.state]}`)
  const data = encodeFunctionData({ abi: sppAbi, functionName: 'execute', args: [id] })
  t.print('')
  const receipt = await sendTransaction(t, client, wallet, { to: record.spp, data })

  const executed = parseEventLogs({ abi: daoAbi, eventName: 'Executed', logs: receipt.logs }).find(
    (e) => isAddressEqual(e.address, record.dao) && e.args.callId === toHex(id, { size: 32 }),
  )
  if (!executed) throw new Error("the transaction succeeded but the DAO didn't execute the proposal")
  const failed = proposal.actions.map((_, i) => i).filter((i) => (executed.args.failureMap >> BigInt(i)) & 1n)
  t.print(failed.length ? `Executed, but these actions FAILED: ${failed.map((i) => i + 1).join(', ')}` : 'Executed.')
}

// ---------------------------------------------------------------- helpers

async function send({ terminal, client }: Context, { wallet, pqKey }: Sender, tx: Transaction) {
  if (pqKey) return sendFromPQAccount(terminal, client, wallet, await readKeyFile(pqKey), tx)
  return sendTransaction(terminal, client, wallet, tx)
}

async function confirm(t: Terminal, question: string) {
  if ((await t.ask(`${question} Type yes: `)).toLowerCase() !== 'yes') throw new Error('not confirmed')
}
