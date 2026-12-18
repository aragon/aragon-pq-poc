import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Address,
  createClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  type Hex,
  parseAbiParameters,
  toHex,
} from 'viem'
import {
  type Action,
  bodyProposalId,
  daoAbi,
  formatDelay,
  loadSlowProposal,
  MismatchError,
  multisigAbi,
  parseRecord,
  pathOf,
  proposalId,
  reviewActions,
  slowPath,
  sppAbi,
} from '../src/index.ts'
import fixture from './proposal.fixture.json' with { type: 'json' }

const slowSpp: Address = '0x5106000000000000000000000000000000000001'
const slowSppCondition: Address = '0x5106000000000000000000000000000000000002'
const plain = parseRecord(JSON.stringify(fixture.record))
const record = parseRecord(JSON.stringify({ ...fixture.record, slowSpp, slowSppCondition, slowDelay: 600 }))
const [alice, bob] = record.members
const actions: Action[] = [{ to: bob.eoa, value: 5n, data: '0x' }]
const content = { chainId: record.chainId, block: 77n, actions, metadata: '0x1234' as Hex, creator: alice.eoa }
const id = proposalId(slowSpp, content)
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase()

/** What the node claims about the slow proposal. Tests change it to lie. */
function claims() {
  return {
    actions,
    conventionalId: bodyProposalId(slowSpp, record.conventionalMultisig, id, content),
    target: { target: record.dao, operation: 0 },
    state: 0,
    currentStage: 0,
    approvalThreshold: 1,
    approver: { addr: record.conventionalMultisig, isManual: false, tryAdvance: false, resultType: 1 },
    delay: 600n,
    waitBodies: [] as Address[],
    cancelable: true,
  }
}

function fakeNode(c: ReturnType<typeof claims>) {
  const answer = (abi: any, functionName: string, result: unknown) => encodeFunctionResult({ abi, functionName, result } as any)
  const ethCall = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (same(to, record.dao)) return answer(daoAbi, 'execute', [[], 0n])
    if (same(to, slowSpp)) {
      const { functionName, args } = decodeFunctionData({ abi: sppAbi, data })
      const known = args?.[0] === id
      switch (functionName) {
        case 'getProposal':
          return answer(sppAbi, functionName, {
            allowFailureMap: 0n,
            lastStageTransition: known ? 1_000n : 0n,
            currentStage: c.currentStage,
            stageConfigIndex: 1,
            executed: false,
            canceled: false,
            creator: content.creator,
            actions: c.actions,
            targetConfig: c.target,
          })
        case 'getBodyProposalId':
          return answer(sppAbi, functionName, known && same(args[2], record.conventionalMultisig) ? c.conventionalId : 0n)
        case 'state':
          return answer(sppAbi, functionName, c.state)
        case 'getStages': {
          const off = { vetoThreshold: 0, editable: false }
          const approval = { bodies: [c.approver], maxAdvance: 30n, minAdvance: 0n, voteDuration: 7n }
          const wait = {
            bodies: c.waitBodies.map((addr) => ({ addr, isManual: true, tryAdvance: false, resultType: 1 })),
            maxAdvance: c.delay + 30n,
            minAdvance: c.delay,
            voteDuration: 0n,
          }
          return answer(sppAbi, functionName, [
            { ...approval, ...off, approvalThreshold: c.approvalThreshold, cancelable: false },
            { ...wait, ...off, approvalThreshold: 0, cancelable: c.cancelable },
          ])
        }
      }
    }
    const { functionName } = decodeFunctionData({ abi: multisigAbi, data })
    switch (functionName) {
      case 'getProposal': {
        const parameters = { minApprovals: 2, snapshotBlock: content.block - 1n, startDate: 1_000n, endDate: 1_007n }
        return answer(multisigAbi, functionName, [false, 1, parameters, [], 0n, { target: to, operation: 1 }])
      }
      case 'hasApproved':
        return answer(multisigAbi, functionName, false)
      case 'isListed':
        return answer(multisigAbi, functionName, true)
      case 'multisigSettings':
        return answer(multisigAbi, functionName, [true, 2])
      case 'addresslistLength':
        return answer(multisigAbi, functionName, 3n)
    }
    throw new Error(`unexpected call to ${functionName}`)
  }

  const request = async ({ method, params }: { method: string; params?: any }) => {
    if (method === 'eth_chainId') return toHex(record.chainId)
    if (method === 'eth_call') return ethCall(params[0])
    if (method === 'eth_getLogs') {
      assert.ok(same(params[0].address, slowSpp), 'reads the slow SPP')
      const types = parseAbiParameters('uint64, uint64, bytes, (address to, uint256 value, bytes data)[], uint256')
      return [
        {
          address: slowSpp,
          topics: encodeEventTopics({ abi: sppAbi, eventName: 'ProposalCreated', args: { proposalId: id, creator: content.creator } }),
          data: encodeAbiParameters(types, [1_000n, 0n, content.metadata, c.actions, 0n]),
          blockNumber: toHex(content.block),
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

const load = (change: Partial<ReturnType<typeof claims>> = {}) => loadSlowProposal(fakeNode({ ...claims(), ...change }), record, id)

test('a record has a slow path only if it is complete', () => {
  assert.equal(slowPath(plain), undefined)
  assert.deepEqual(slowPath(record), { spp: slowSpp, condition: slowSppCondition, delay: 600 })
  const broken = (change: object) => () => parseRecord(JSON.stringify({ ...fixture.record, slowSpp, slowSppCondition, slowDelay: 600, ...change }))
  assert.throws(broken({ slowSpp: undefined }), /slowSpp isn't an address/)
  assert.throws(broken({ slowSppCondition: '0x12' }), /slowSppCondition isn't an address/)
  assert.throws(broken({ slowDelay: 0 }), /slowDelay/)
  assert.throws(broken({ slowDelay: undefined }), /slowDelay/)
})

test('finds the path a proposal is on', async () => {
  assert.equal(await pathOf(fakeNode(claims()), record, id), 'slow')
  assert.equal(await pathOf(fakeNode(claims()), record, id + 1n), 'fast')
  assert.equal(await pathOf(fakeNode(claims()), plain, id), 'fast', 'never asks without a slow path')
})

test('loads a slow proposal and tells where it stands', async () => {
  const p = await load()
  assert.equal(p.state, 'active')
  assert.deepEqual(p.actions, actions)
  assert.equal(p.conventional.approvals, 1)
  assert.equal(p.delayEnds, undefined)
  assert.equal(p.expires, 1_030)
  assert.equal((await load({ state: 3 })).state, 'approved')

  const waiting = await load({ currentStage: 1 })
  assert.equal(waiting.state, 'waiting')
  assert.equal(waiting.delayEnds, 1_600)
  assert.equal(waiting.expires, 1_630)
  assert.equal((await load({ currentStage: 1, state: 3 })).state, 'ready')
  assert.equal((await load({ currentStage: 1, state: 1 })).state, 'canceled')
  assert.equal((await load({ currentStage: 1, state: 2 })).state, 'executed')
  assert.equal((await load({ state: 4 })).state, 'expired')
})

test('refuses a slow proposal the node lies about', async () => {
  const lies: Record<string, Partial<ReturnType<typeof claims>>> = {
    'other actions': { actions: [{ to: alice.eoa, value: 5n, data: '0x' }] },
    'another multisig proposal': { conventionalId: 1n },
    'a shorter delay': { delay: 1n },
    'a longer delay': { delay: 601n },
    'no approval needed': { approvalThreshold: 0 },
    'another approver': { approver: { ...claims().approver, addr: bob.eoa } },
    'a manual approver': { approver: { ...claims().approver, isManual: true } },
    'an approver that vetoes': { approver: { ...claims().approver, resultType: 2 } },
    'a body in the delay stage': { waitBodies: [bob.eoa] },
    "a delay that can't be canceled": { cancelable: false },
    'another target': { target: { target: bob.eoa, operation: 0 } },
    'a delegatecall': { target: { target: record.dao, operation: 1 } },
  }
  for (const [lie, change] of Object.entries(lies)) await assert.rejects(load(change), MismatchError, lie)
  await assert.rejects(loadSlowProposal(fakeNode(claims()), record, id + 1n), /no such proposal/)
  await assert.rejects(loadSlowProposal(fakeNode(claims()), plain, id), /no slow path/)
})

test('flags actions that touch the slow path', () => {
  for (const to of [slowSpp, slowSppCondition]) {
    const review = reviewActions(record, [{ to, value: 0n, data: '0x12345678' }], '0x')
    assert.ok(review.warnings.some((w) => /governance setup/.test(w)))
    assert.match(review.actions[0].details[0], /slow SPP/)
  }
  assert.deepEqual(reviewActions(plain, [{ to: slowSpp, value: 0n, data: '0x12345678' }], '0x').warnings, [])
})

test('formats delays', () => {
  assert.equal(formatDelay(600), '10 minutes')
  assert.equal(formatDelay(3 * 86400 + 3600 + 1), '3 days 1 hour 1 second')
  assert.equal(formatDelay(0), '0 seconds')
})
