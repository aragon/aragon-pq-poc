import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { printable } from '@pq-aragon/core'
import { formatReview } from '../src/print.ts'
import { parseId, readActions } from '../src/proposal.ts'

// test/e2e.sh runs the commands themselves against a real node.

const dir = mkdtempSync(join(tmpdir(), 'pq-proposal-test-'))
after(() => rmSync(dir, { recursive: true }))

test("a proposer's text can't rewrite the screen", () => {
  const attack = 'ok\x1b[2J\r\n‮gnp.exe​ \x9b1A'
  assert.equal(printable(attack), 'ok\\u{1b}[2J\\u{d}\\u{a}\\u{202e}gnp.exe\\u{200b}\\u{2028}\\u{9b}1A')
  assert.equal(printable('Grüße, 東京 👍'), 'Grüße, 東京 👍')
  const nasty = { title: 'a\nb', details: ['c\x1b[1A'] }
  const text = formatReview(`0x${Buffer.from(attack).toString('hex')}`, { actions: [nasty], warnings: ['d\x1b[1A'] })
  assert.ok(!/[\x1b\r‮]/.test(text))
})

test('reads actions strictly', async () => {
  const read = (content: string) => {
    const path = join(dir, 'actions.json')
    writeFileSync(path, content)
    return readActions(path)
  }
  const to = '0x004CAbd06D5a8C3bA6A50B66Ab5f486Df75041c6'
  assert.deepEqual(await read(JSON.stringify([{ to, value: '7' }, { to, data: '0x1234' }])), [
    { to, value: 7n, data: '0x' },
    { to, value: 0n, data: '0x1234' },
  ])
  const refused: [unknown, RegExp][] = [
    [[], /non-empty/],
    [{ to }, /non-empty/],
    [[{ to, value: 1e18 }], /in quotes/],
    [[{ to, value: '1.5' }], /in wei/],
    [[{ to, data: '0x123' }], /data must/],
    [[{ to: to.replace('A', 'a') }], /isn't an address/], // a typo, according to the checksum
    [[{ to, values: '1' }], /unknown field values/],
    [[null], /isn't an address/],
  ]
  for (const [actions, why] of refused) await assert.rejects(read(JSON.stringify(actions)), why)
  await assert.rejects(read('{'), /can't read/)
})

test('parses IDs in hex and decimal', () => {
  assert.equal(parseId('0x10'), 16n)
  assert.equal(parseId('16'), 16n)
  for (const bad of ['', '0x', 'abc', '-1', '0x' + '1'.repeat(65)]) assert.throws(() => parseId(bad))
})

test('rejects wrong usage before doing anything', () => {
  const pq = new URL('../../../scripts/pq', import.meta.url).pathname
  const { ETH_RPC_URL: _, ...env } = process.env
  const run = (...args: string[]) => spawnSync(pq, args, { encoding: 'utf8', env })
  const refused: [string[], RegExp][] = [
    [[], /Usage/],
    [['proposal', 'approve', 'r.json'], /Usage/],
    [['toString', 'x'], /Usage/],
    [['key', 'new', 'a.keystore.json', '--password', 'x'], /Unknown option/],
    [['key', 'show', 'a.keystore.json', '--ledger'], /doesn't take --ledger/],
    [['proposal', 'list', 'r.json'], /ETH_RPC_URL is missing/],
  ]
  for (const [args, why] of refused) {
    const r = run(...args)
    assert.equal(r.status, 2, args.join(' '))
    assert.match(r.stderr, why)
  }
})
