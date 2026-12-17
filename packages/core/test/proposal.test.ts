import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Address,
  createClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  encodeEventTopics,
  type Hex,
  keccak256,
  parseAbiParameters,
  stringToHex,
  toHex,
} from 'viem'
import {
  type Action,
  buildUserOperation,
  createMember,
  daoAbi,
  ENTRY_POINT,
  fromHex,
  LeanSphincsKey,
  liveWarnings,
  loadProposal,
  MismatchError,
  multisigAbi,
  parseRecord,
  planMemberChange,
  proposalId,
  bodyProposalId,
  reviewActions,
  signUserOperation,
  sppAbi,
  submission,
  userOperationHash,
} from '../src/index.ts'
import fixture from './proposal.fixture.json' with { type: 'json' }
import network from '../../../config/networks/11155111.json' with { type: 'json' }

const record = parseRecord(JSON.stringify(fixture.record))
const [alice, bob, carol] = record.members
const real = fixture.proposal
const realActions: Action[] = real.actions.map((a) => ({
  to: a.to as Address,
  value: BigInt(a.value ?? 0),
  data: a.data as Hex,
}))
const content = {
  chainId: record.chainId,
  block: BigInt(real.block),
  actions: realActions,
  metadata: real.metadata as Hex,
  creator: real.creator as Address,
}
const seed = (name: string) => fromHex(keccak256(stringToHex(`pq-aragon test seed ${name}`)))
const dave = createMember('dave', `0x${'da'.repeat(20)}`, `0x${'11'.repeat(32)}`)
const call = (functionName: 'addAddresses' | 'removeAddresses', body: Address, who: Address): Action => ({
  to: body,
  value: 0n,
  data: encodeFunctionData({ abi: multisigAbi, functionName, args: [[who]] }),
})

// ---------------------------------------------------------------- a fake RPC

/** What the node claims about the real proposal. Tests change it to lie. */
function claims() {
  return {
    chainId: record.chainId,
    block: content.block,
    actions: realActions as Action[],
    metadata: content.metadata,
    creator: content.creator,
    pqId: BigInt(real.pqId),
    conventionalId: BigInt(real.conventionalId),
    allowFailureMap: 0n,
    target: { target: record.dao, operation: 0 },
    state: 0,
    approvalThreshold: 2,
    bodies: [record.conventionalMultisig, record.pqMultisig],
    pqApprovals: [] as Address[],
    listed: record.members.flatMap((m) => [m.eoa, m.pqAccount]),
    code: new Map<Address, Hex>(),
    unused: [] as Address[],
    failureMap: 0n,
  }
}

function fakeNode(c: ReturnType<typeof claims>) {
  const ethCall = ({ to, data }: { to: Address; data: Hex }): Hex => {
    const answer = (abi: any, functionName: string, result: unknown) => encodeFunctionResult({ abi, functionName, result } as any)
    if (to.toLowerCase() === record.dao.toLowerCase()) return answer(daoAbi, 'execute', [[], c.failureMap])
    if (to.toLowerCase() === record.spp.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: sppAbi, data })
      const known = args?.[0] === BigInt(real.id)
      switch (functionName) {
        case 'getProposal':
          return answer(sppAbi, functionName, {
            allowFailureMap: c.allowFailureMap,
            lastStageTransition: known ? 1_000n : 0n,
            currentStage: 0,
            stageConfigIndex: 1,
            executed: false,
            canceled: false,
            creator: c.creator,
            actions: c.actions,
            targetConfig: c.target,
          })
        case 'getBodyProposalId':
          return answer(sppAbi, functionName, !known ? 0n : args[2] === record.pqMultisig ? c.pqId : c.conventionalId)
        case 'state':
          return answer(sppAbi, functionName, c.state)
        case 'getStages': {
          const bodies = c.bodies.map((addr) => ({ addr, isManual: false, tryAdvance: false, resultType: 1 }))
          const times = { maxAdvance: 30n, minAdvance: 0n, voteDuration: 7n }
          const stage = { bodies, ...times, approvalThreshold: c.approvalThreshold, vetoThreshold: 0 }
          return answer(sppAbi, functionName, [{ ...stage, cancelable: false, editable: false }])
        }
      }
    }
    const { functionName, args } = decodeFunctionData({ abi: multisigAbi, data })
    const isPq = to.toLowerCase() === record.pqMultisig.toLowerCase()
    switch (functionName) {
      case 'getProposal': {
        const parameters = { minApprovals: 2, snapshotBlock: c.block - 1n, startDate: 1_000n, endDate: 1_007n }
        const approvals = isPq ? c.pqApprovals.length : 0
        return answer(multisigAbi, functionName, [false, approvals, parameters, [], 0n, { target: to, operation: 1 }])
      }
      case 'hasApproved':
        return answer(multisigAbi, functionName, c.pqApprovals.includes(args[1]))
      case 'isListed':
        return answer(multisigAbi, functionName, c.listed.includes(args[0]))
      case 'multisigSettings':
        return answer(multisigAbi, functionName, [true, 2])
      case 'addresslistLength':
        return answer(multisigAbi, functionName, 3n)
    }
    throw new Error(`unexpected call to ${functionName}`)
  }

  const request = async ({ method, params }: { method: string; params?: any }) => {
    if (method === 'eth_chainId') return toHex(c.chainId)
    if (method === 'eth_call') return ethCall(params[0])
    if (method === 'eth_getCode') return c.code.get(params[0]) ?? '0x'
    if (method === 'eth_getTransactionCount') return c.unused.includes(params[0]) ? '0x0' : '0x1'
    if (method === 'eth_getLogs') {
      assert.equal(params[0].fromBlock, toHex(c.block), 'looks only at the creation block')
      const types = parseAbiParameters('uint64, uint64, bytes, (address to, uint256 value, bytes data)[], uint256')
      return [
        {
          address: record.spp,
          topics: encodeEventTopics({
            abi: sppAbi,
            eventName: 'ProposalCreated',
            args: { proposalId: BigInt(real.id), creator: c.creator },
          }),
          data: encodeAbiParameters(types, [1_000n, 0n, c.metadata, c.actions, c.allowFailureMap]),
          blockNumber: toHex(c.block),
          blockHash: `0x${'00'.repeat(32)}`,
          transactionHash: `0x${'00'.repeat(32)}`,
          transactionIndex: '0x0',
          logIndex: '0x0',
          removed: false,
        },
      ]
    }
    throw new Error(`unexpected ${method}`)
  }
  return createClient({ transport: custom({ request }, { retryCount: 0 }) })
}

const load = (change: Partial<ReturnType<typeof claims>> = {}) =>
  loadProposal(fakeNode({ ...claims(), ...change }), record, BigInt(real.id))

const warned = (warnings: string[], pattern: RegExp) =>
  assert.ok(warnings.some((w) => pattern.test(w)), `no warning like ${pattern} in ${JSON.stringify(warnings, null, 1)}`)

// ---------------------------------------------------------------- IDs

test('recomputes the IDs the contracts gave a real proposal', () => {
  const id = proposalId(record.spp, content)
  assert.equal(id, BigInt(real.id))
  assert.equal(bodyProposalId(record.spp, record.pqMultisig, id, content), BigInt(real.pqId))
  assert.equal(bodyProposalId(record.spp, record.conventionalMultisig, id, content), BigInt(real.conventionalId))
})

test('loads a proposal from an honest node', async () => {
  const p = await load({ pqApprovals: [alice.pqAccount, dave.pqAccount] })
  assert.equal(p.state, 'active')
  assert.equal(p.pq.approvals, 2)
  assert.deepEqual(p.pq.approvedBy, [alice])
  assert.equal(p.pq.closes, 1_007)
  assert.equal(p.expires, 1_030)
  assert.deepEqual(p.actions, realActions)
})

test('refuses a proposal the node lies about', async () => {
  const harmless: Action[] = [{ to: bob.eoa, value: 1n, data: '0x' }]
  const lies: Record<string, Partial<ReturnType<typeof claims>>> = {
    'other actions': { actions: harmless },
    'a hidden action': { actions: realActions.slice(1) },
    'another value': { actions: realActions.map((a) => ({ ...a, value: a.value + 1n })) },
    'other metadata': { metadata: '0x' },
    'another creator': { creator: bob.eoa },
    'another block': { block: content.block + 1n },
    'another PQ proposal': { pqId: 1n },
    'another conventional proposal': { conventionalId: 1n },
    'one approval is enough': { approvalThreshold: 1 },
    'another multisig': { bodies: [record.conventionalMultisig, bob.eoa] },
    'another target': { target: { target: bob.eoa, operation: 0 } },
    'a delegatecall': { target: { target: record.dao, operation: 1 } },
  }
  for (const [lie, change] of Object.entries(lies)) await assert.rejects(load(change), MismatchError, lie)
  await assert.rejects(load({ chainId: 1 }), /serves chain 1/)
  await assert.rejects(loadProposal(fakeNode(claims()), record, 5n), /no such proposal/)
})

test('warns about what the ID does not cover, and about a stale record', async () => {
  warned((await load({ allowFailureMap: 0b101n })).review.warnings, /allowed these actions to fail .*: 1, 3\./)
  warned((await load({ failureMap: 1n })).review.warnings, /Some actions would fail/)
  warned((await load({ listed: [alice.eoa] })).review.warnings, /differ from the record/)
  assert.deepEqual((await load({ state: 2, allowFailureMap: 1n })).review.warnings, [], 'nothing to decide any more')
})

// ---------------------------------------------------------------- review

test('flags actions that touch the governance setup', () => {
  const { actions, warnings } = reviewActions(record, realActions, real.metadata as Hex)
  assert.equal(actions[0].title, 'Call grant')
  assert.ok(actions[0].details.includes('permissionId: EXECUTE'))
  assert.ok(actions[0].details.some((d) => d.startsWith('who:') && d.endsWith('(the PQ multisig)')))
  warned(warnings, /Action 1 changes the governance setup/)
  warned(warnings, /doesn't show that it is an immutable PQ account/)
  warned(warnings, /no longer have the same members/)
  for (const to of [record.spp, record.sppCondition, record.pqMultisig]) {
    warned(reviewActions(record, [{ to, value: 0n, data: '0x12345678' }], '0x').warnings, /governance setup/)
  }
  const open = encodeFunctionData({
    abi: multisigAbi,
    functionName: 'updateMultisigSettings',
    args: [{ onlyListed: false, minApprovals: 2 }],
  })
  warned(reviewActions(record, [{ to: record.pqMultisig, value: 0n, data: open }], '0x').warnings, /governance setup/)
})

test('describes ordinary actions without a warning', () => {
  const transfer = `0xa9059cbb${'00'.repeat(12)}${bob.eoa.slice(2)}${'00'.repeat(31)}07` as Hex
  const { actions, warnings } = reviewActions(
    record,
    [
      { to: dave.eoa, value: 15n * 10n ** 17n, data: '0x' },
      { to: dave.eoa, value: 0n, data: transfer },
      { to: dave.eoa, value: 0n, data: '0x123456789a' },
      { to: record.dao, value: 1n, data: '0x' },
    ],
    '0x',
  )
  assert.equal(actions[0].title, 'Send 1.5 ETH')
  assert.equal(actions[1].title, 'Call transfer, if the target is a token')
  assert.ok(actions[1].details.includes('amount: 7'))
  assert.equal(actions[2].title, 'Call 0x12345678, an unknown function')
  assert.deepEqual(warnings, [])
})

// ---------------------------------------------------------------- member changes

test('replaces a member in both multisigs', () => {
  const plan = planMemberChange(record, { add: [dave], remove: ['carol'] })
  assert.deepEqual(plan.actions, [
    call('addAddresses', record.conventionalMultisig, dave.eoa),
    call('removeAddresses', record.conventionalMultisig, carol.eoa),
    call('addAddresses', record.pqMultisig, dave.pqAccount),
    call('removeAddresses', record.pqMultisig, carol.pqAccount),
  ])
  assert.deepEqual(plan.record.members, [alice, bob, dave])
  assert.deepEqual(parseRecord(JSON.stringify(plan.record)), plan.record)

  const { warnings } = reviewActions(record, plan.actions, plan.metadata)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Confirm them directly with: dave/)
})

test('changes thresholds in an order the multisig accepts', () => {
  const four = planMemberChange(record, { add: [dave], remove: [], conventionalMinApprovals: 3, pqMinApprovals: 3 })
  const names = (actions: Action[]) =>
    actions.map((a) => decodeFunctionData({ abi: multisigAbi, data: a.data }).functionName)
  assert.deepEqual(names(four.actions).slice(0, 2), ['addAddresses', 'updateMultisigSettings'])
  const back = planMemberChange(four.record, { add: [], remove: ['alice', 'bob'], conventionalMinApprovals: 1, pqMinApprovals: 1 })
  assert.deepEqual(names(back.actions).slice(0, 2), ['updateMultisigSettings', 'removeAddresses'])
  assert.deepEqual(reviewActions(four.record, back.actions, back.metadata).warnings, [])
})

test('refuses member changes that endanger the DAO', () => {
  const plan = (change: Partial<Parameters<typeof planMemberChange>[1]>) => () =>
    planMemberChange(record, { add: [], remove: [], ...change })
  assert.throws(plan({}), /nothing to change/)
  assert.throws(plan({ remove: ['carol'] }), /one lost key freeze/)
  assert.throws(plan({ pqMinApprovals: 3 }), /one lost key freeze/)
  assert.throws(plan({ pqMinApprovals: 0 }), /at least 1/)
  assert.throws(plan({ remove: ['mallory'] }), /isn't a member/)
  assert.throws(plan({ add: [{ ...dave, name: 'bob' }] }), /share/)
  assert.throws(plan({ add: [{ ...dave, eoa: alice.eoa }] }), /share/)
  assert.throws(plan({ add: [{ ...dave, pqAccount: alice.pqAccount }] }), /share/)
  assert.throws(plan({ add: [{ ...dave, eoa: carol.eoa }], remove: ['carol'] }), /two proposals/)
})

test('warns about member changes that were not made with the tool', () => {
  const addDave = [
    call('addAddresses', record.conventionalMultisig, dave.eoa),
    call('addAddresses', record.pqMultisig, dave.pqAccount),
  ]
  const metadata = (m: object) => stringToHex(JSON.stringify({ newMembers: [{ ...dave, ...m }] }))
  const warnings = (actions: Action[], text: Hex) => reviewActions(record, actions, text).warnings

  assert.equal(warnings(addDave, metadata({})).length, 1)
  // A key that doesn't belong to the account: the account could be anything.
  warned(warnings(addDave, metadata({ pqPublicKey: `0x${'22'.repeat(32)}` })), /doesn't show that it is an immutable/)
  warned(warnings(addDave, metadata({ name: 'alice' })), /called alice, like an existing one/)
  // Two entries with one name could pass off two people as one member.
  const twice = stringToHex(JSON.stringify({ newMembers: [dave, { ...dave, eoa: bob.eoa }] }))
  warned(warnings(addDave, twice), /doesn't show that it is an immutable/)
  warned(warnings(addDave.slice(1), metadata({})), /no longer have the same members/)
  warned(warnings([call('removeAddresses', record.pqMultisig, carol.pqAccount)], '0x'), /2 of 2 members/)
  // Removing different people from each
  const swapped = [
    call('removeAddresses', record.conventionalMultisig, bob.eoa),
    call('removeAddresses', record.pqMultisig, carol.pqAccount),
  ]
  warned(warnings(swapped, '0x'), /no longer have the same members/)
})

test('warns when a new conventional member is not a plain EOA', async () => {
  const draft = { actions: [call('addAddresses', record.conventionalMultisig, dave.eoa)], allowFailureMap: 0n }
  const check = (change: Partial<ReturnType<typeof claims>>) => liveWarnings(fakeNode({ ...claims(), ...change }), record, draft)
  assert.deepEqual(await check({}), [])
  warned(await check({ code: new Map([[dave.eoa, '0x6001' as Hex]]) }), /is a contract/)
  warned(await check({ code: new Map([[dave.eoa, `0xef0100${'ab'.repeat(20)}` as Hex]]) }), /delegates to code/)
  warned(await check({ unused: [dave.eoa] }), /never sent a transaction/)
})

// ---------------------------------------------------------------- record

test('refuses a record whose accounts do not belong to the keys', () => {
  const broken = (change: (r: any) => void) => {
    const r = structuredClone(fixture.record) as any
    change(r)
    return () => parseRecord(JSON.stringify(r))
  }
  assert.throws(broken((r) => (r.members[0].pqAccount = r.members[1].pqAccount)), /doesn't belong to their key/)
  assert.throws(broken((r) => (r.pqAccountFactory = r.dao)), /isn't this repo's build/)
  assert.throws(broken((r) => (r.spp = '0x12')), /spp isn't an address/)
  assert.throws(broken((r) => (r.members[0].eoa = alice.eoa.replace('A', 'a'))), /alice's EOA isn't an address/) // typo
  assert.throws(broken((r) => (r.members[0].name = 'a\x1b[2J')), /member name/)
  assert.throws(broken((r) => delete r.chainId), /chainId/)
  assert.throws(() => parseRecord('[]'), /not a deployment record/)
})

// ---------------------------------------------------------------- PQ transactions

test("hashes a UserOperation like EntryPoint's getUserOpHash", () => {
  const { to, data, callGas, nonceKey, hash } = fixture.userOperation
  const op = buildUserOperation({
    publicKey: fromHex(alice.pqPublicKey),
    deployed: false,
    to: to as Address,
    data: data as Hex,
    callGas: BigInt(callGas),
  })
  assert.equal(userOperationHash({ ...op, nonce: BigInt(nonceKey) << 64n }, record.chainId), hash)
  assert.equal(ENTRY_POINT, network.entryPoint)
})

test('signs only for the account of the key, with a fresh nonce key each time', () => {
  const build = (deployed: boolean) =>
    buildUserOperation({ publicKey: fromHex(alice.pqPublicKey), deployed, to: record.pqMultisig, data: '0x', callGas: 1n })
  const op = build(true)
  assert.equal(op.sender, alice.pqAccount)
  assert.equal(op.initCode, '0x')
  assert.notEqual(build(false).initCode, '0x')
  assert.notEqual(op.nonce, build(true).nonce)
  assert.equal(op.nonce & (2n ** 64n - 1n), 0n)
  assert.equal(op.gasFees, `0x${'00'.repeat(32)}`)

  assert.throws(() => signUserOperation(op, record.chainId, new LeanSphincsKey(seed('bob'))), /doesn't control/)
  const signed = signUserOperation(op, record.chainId, new LeanSphincsKey(seed('alice')))
  assert.equal(signed.signature.length, 2 + 2 * 7740)
  assert.equal(submission(signed).to, ENTRY_POINT)
})
