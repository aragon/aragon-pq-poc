import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fromHex, LeanSphincsKey, toHex, verify } from '../src/index.ts'

const SIGNER = new URL('../../../lib/PQAI-Accounts/signers/leansphincs-ethlib/', import.meta.url)

/** The official vectors. "null" means the input must be rejected. */
function vectors(operation: string) {
  const dir = new URL(`vectors/${operation}/`, SIGNER)
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map(({ name }) => {
      const yaml = readFileSync(new URL(`${name}/data.yaml`, dir), 'utf8')
      const fields = Object.fromEntries([...yaml.matchAll(/^\s*(\w+): '?(0x[0-9a-f]*|null|true|false)'?$/gm)].map((m) => [m[1], m[2]]))
      return { name, fields }
    })
}

function check(output: string, run: () => string) {
  if (output === 'null') assert.throws(run, RangeError)
  else assert.equal(run(), output)
}

test('all 35 official vectors are present', () => {
  assert.equal(vectors('key_gen').length + vectors('sign').length + vectors('verify').length, 35)
})

for (const { name, fields } of vectors('key_gen')) {
  test(`vector ${name}`, () => check(fields.output, () => toHex(new LeanSphincsKey(fromHex(fields.seed)).publicKey)))
}
for (const { name, fields } of vectors('sign')) {
  test(`vector ${name}`, () =>
    check(fields.output, () => toHex(new LeanSphincsKey(fromHex(fields.seed)).sign(fromHex(fields.message)))))
}
for (const { name, fields } of vectors('verify')) {
  test(`vector ${name}`, () =>
    check(fields.output, () =>
      String(verify(fromHex(fields.public_key), fromHex(fields.message), fromHex(fields.signature)))))
}

test('matches the Python reference on random inputs', () => {
  const python = (...args: string[]) =>
    execFileSync('python3', [new URL('leansphincs.py', SIGNER).pathname, ...args], { encoding: 'utf8' })
  for (let i = 0; i < 3; i++) {
    const seed = crypto.getRandomValues(new Uint8Array(32))
    const message = crypto.getRandomValues(new Uint8Array(32))
    const key = new LeanSphincsKey(seed)
    // abi.encode(bytes32 publicKey, bytes signature): the signature starts after three words
    const encoded = fromHex(python('sign', toHex(seed), toHex(message)))
    const context = `seed ${toHex(seed)} message ${toHex(message)}`
    assert.equal(toHex(key.publicKey), toHex(encoded.slice(0, 32)), context)
    assert.equal(toHex(key.sign(message)), toHex(encoded.slice(96, 96 + 7740)), context)
  }
})

test('one key signs many messages, independently of order', () => {
  const key = new LeanSphincsKey(new Uint8Array(32).fill(1))
  const messages = Array.from({ length: 20 }, (_, i) => new Uint8Array(32).fill(i))
  const signatures = messages.map((m) => key.sign(m))
  messages.forEach((m, i) => {
    assert.ok(verify(key.publicKey, m, signatures[i]))
    assert.ok(!verify(key.publicKey, messages[(i + 1) % 20], signatures[i]))
  })
  assert.deepEqual(key.sign(messages[0]), signatures[0])
})

test('a destroyed key refuses to sign', () => {
  const key = new LeanSphincsKey(new Uint8Array(32).fill(1))
  key.destroy()
  assert.throws(() => key.sign(new Uint8Array(32)), /destroyed/)
})

test("doesn't modify the caller's seed", () => {
  const seed = new Uint8Array(32).fill(1)
  new LeanSphincsKey(seed).destroy()
  assert.deepEqual(seed, new Uint8Array(32).fill(1))
})
