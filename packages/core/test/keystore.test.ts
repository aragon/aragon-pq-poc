import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decryptSeed,
  encryptSeed,
  type Keystore,
  LeanSphincsKey,
  parseKeystore,
  toHex,
  unlock,
  verify,
  WrongPasswordError,
} from '../src/index.ts'

const PASSWORD = 'correct horse battery'
const seed = crypto.getRandomValues(new Uint8Array(32))
const keystore = await encryptSeed(seed, 'alice', PASSWORD)
const clone = (): any => structuredClone(keystore)

test('survives a round trip through a file', async () => {
  const loaded = parseKeystore(JSON.stringify(keystore))
  assert.deepEqual(await decryptSeed(loaded, PASSWORD), seed)
  const key = await unlock(loaded, PASSWORD)
  const message = new Uint8Array(32).fill(9)
  assert.ok(verify(new LeanSphincsKey(seed).publicKey, message, key.sign(message)))
})

test("doesn't contain the seed, and never repeats a salt or nonce", async () => {
  assert.ok(!JSON.stringify(keystore).includes(toHex(seed).slice(2)))
  const again = await encryptSeed(seed, 'alice', PASSWORD)
  assert.notEqual(again.kdf.salt, keystore.kdf.salt)
  assert.notEqual(again.cipher.nonce, keystore.cipher.nonce)
})

test('rejects a wrong password', async () => {
  await assert.rejects(decryptSeed(keystore, PASSWORD + '!'), WrongPasswordError)
})

test('accepts the same password in another Unicode form', async () => {
  const k = await encryptSeed(seed, 'alice', 'café café café')
  assert.deepEqual(await decryptSeed(k, 'café café café'), seed)
})

test('rejects a short password', async () => {
  await assert.rejects(encryptSeed(seed, 'alice', 'short'), /at least 12/)
})

test('detects any modified field', async () => {
  const other = new LeanSphincsKey(new Uint8Array(32)).publicKey
  const changes: ((k: Keystore) => void)[] = [
    (k) => (k.name = 'mallory'),
    (k) => (k.publicKey = toHex(other)),
    (k) => (k.kdf.salt = `0x${'00'.repeat(32)}`),
    (k) => (k.cipher.nonce = `0x${'00'.repeat(12)}`),
    (k) => (k.cipher.ciphertext = `0x${'00'.repeat(48)}`),
  ]
  for (const change of changes) {
    const k = clone()
    change(k)
    await assert.rejects(decryptSeed(parseKeystore(JSON.stringify(k)), PASSWORD), WrongPasswordError)
  }
})

test('refuses malformed files and foreign parameters', () => {
  const broken: [(k: any) => void, RegExp][] = [
    [(k) => (k.type = 'ethereum'), /not a PQ key file/],
    [(k) => (k.version = 2), /version/],
    [(k) => (k.kdf.N = 2), /damaged/], // weak
    [(k) => (k.kdf.N = 2 ** 30), /damaged/], // would exhaust memory
    [(k) => (k.publicKey = '0x12'), /damaged/],
    [(k) => delete k.cipher, /damaged/],
  ]
  for (const [change, error] of broken) {
    const k = clone()
    change(k)
    assert.throws(() => parseKeystore(JSON.stringify(k)), error)
  }
  assert.throws(() => parseKeystore('{'), /invalid JSON/)
  assert.throws(() => parseKeystore('null'), /not a PQ key file/)
})
