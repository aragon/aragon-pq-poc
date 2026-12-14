import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HDKey } from 'viem/accounts'
import { bip85, deriveKeys, pqPath, toHex } from '../src/index.ts'

const PHRASE = `${'test '.repeat(11)}junk`.split(' ') // anvil's default phrase

test('derives plain bytes like BIP-85 does', () => {
  // The test vector of the "HEX" application in the BIP
  const master = HDKey.fromExtendedKey(
    'xprv9s21ZrQH143K2LBWUUQRFXhucrQqBpKdRRxNVq2zBqsx8HVqFk2uYo8kmbaLLHRdqtQpUm98uKfu3vca1LqdGhUtyoFnCNkfmXRyPXLjbKb',
  )
  assert.equal(
    toHex(bip85(master, pqPath(0, 64), 64)),
    '0x492db4698cf3b73a5a24998aa3e9d7fa96275d85724a91e71aa2d645442f878555d078fd1f1f67e368976f04137b1f7a0d19232136ca50c44614af72b5582a5c',
  )
})

test('hardens every step, so that no Ethereum key leads to a PQ key', () => {
  assert.match(pqPath(7), /^m(\/\d+')+$/)
  assert.equal(pqPath(7), "m/83696968'/128169'/32'/7'")
})

test('gives the same keys every time, and others for each account', () => {
  const first = deriveKeys(PHRASE, 0)
  assert.equal(first.eoa, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
  assert.equal(deriveKeys(PHRASE, 1).eoa, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8')
  // Pinned: a change here would strand everyone who relies on their phrase.
  assert.equal(toHex(first.pqSeed), '0x44fcf9ae0e3969127e84fd83554a0aa85f213e8356bb027d24597b290b8c7b0d')
  assert.deepEqual(deriveKeys(PHRASE, 0), first)
  assert.notDeepEqual(deriveKeys(PHRASE, 1).pqSeed, first.pqSeed)
})

test('rejects a wrong phrase without repeating it', () => {
  const refuses = (words: string[], pattern: RegExp) =>
    assert.throws(
      () => deriveKeys(words, 0),
      (e: Error) => pattern.test(e.message) && !/\btest\b|junk|secretword/.test(e.message),
    )
  refuses(PHRASE.slice(1), /got 11/)
  refuses(PHRASE.with(4, 'secretword'), /word 5/)
  refuses(PHRASE.with(4, 'zoo'), /checksum/)
  for (const index of [-1, 1.5, 2 ** 31]) assert.throws(() => deriveKeys(PHRASE, index), /account index/)
})
