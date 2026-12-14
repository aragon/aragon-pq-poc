import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { decryptSeed, deriveKeys, LeanSphincsKey, parseKeystore, toHex } from '@pq-aragon/core'
import { newKey, showKey } from '../src/key.ts'
import type { Terminal } from '../src/terminal.ts'

const dir = mkdtempSync(join(tmpdir(), 'pq-key-test-'))
after(() => rmSync(dir, { recursive: true }))

const PASSWORD = 'a long password'
const load = (path: string) => parseKeystore(readFileSync(path, 'utf8'))

/** Answers questions with `answer` and keeps public and private output apart. */
function fakeTerminal(answer: (question: string, privateOutput: string) => string) {
  const out = { public: '', private: '' }
  let isPrivate = false
  const print = (text: string) => void (out[isPrivate ? 'private' : 'public'] += text + '\n')
  const terminal: Terminal = {
    print,
    ask: async (q) => answer(q, out.private),
    askHidden: async (q) => answer(q, out.private),
    async onPrivateScreen(body) {
      isPrivate = true
      try {
        return await body()
      } finally {
        isPrivate = false
      }
    },
  }
  return { terminal, out }
}

const PHRASE = `${'test '.repeat(11)}junk` // anvil's default phrase
const pqKey = (index: number) => toHex(new LeanSphincsKey(deriveKeys(PHRASE.split(' '), index).pqSeed).publicKey)

/** Types these lines at the "Word n:" prompts, and the password and confirmation when asked. */
const typist = (lines: string[], passwords = [PASSWORD, PASSWORD]) =>
  fakeTerminal((q) => {
    if (q.startsWith('Word')) return lines.shift() ?? assert.fail('asked for too many words')
    if (/assword|Repeat/.test(q)) return passwords.shift()!
    return 'yes'
  })

test('derives the key of an account from the wallet phrase', async () => {
  const path = join(dir, 'alice.keystore.json')
  const t = typist([PHRASE.toUpperCase(), ''])
  await newKey(t.terminal, path, 1)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(load(path).publicKey, pqKey(1))
  assert.deepEqual(await decryptSeed(load(path), PASSWORD), deriveKeys(PHRASE.split(' '), 1).pqSeed)
  // Shows which account it is, so that a wrong phrase or index is noticed.
  assert.match(t.out.public, /0x70997970C51812dc3A010C7d01b50e0d17dc79C8/)
  assert.ok(!/junk/.test(t.out.public + t.out.private + readFileSync(path, 'utf8')))
  assert.ok(!t.out.public.includes(PASSWORD))

  const shown = fakeTerminal(() => assert.fail('show must not ask anything'))
  await showKey(shown.terminal, path)
  assert.ok(shown.out.public.includes(load(path).publicKey))
})

test('saves nothing if the account is not the expected one', async () => {
  const path = join(dir, 'wrong.keystore.json')
  const t = fakeTerminal((q) => (q === 'Word 1: ' ? PHRASE : ''))
  await assert.rejects(newKey(t.terminal, path, 0), /not confirmed/)
  assert.ok(!existsSync(path))
})

test('survives typos in the phrase', async () => {
  const words = PHRASE.split(' ')
  const path = join(dir, 'typos.keystore.json')
  const t = typist(['notaword', '', words.slice(0, 5).join(' '), '', words.slice(5).with(0, 'zoo').join('  '), '', ...words, ''])
  await newKey(t.terminal, path, 0)
  assert.equal(load(path).publicKey, pqKey(0))
  assert.match(t.out.private, /isn't in the word list/)
  assert.match(t.out.private, /checksum/)
})

test('insists on a long password, typed twice', async () => {
  const passwords = ['short', PASSWORD, 'different password', PASSWORD, PASSWORD]
  await newKey(typist([PHRASE, ''], passwords).terminal, join(dir, 'password.keystore.json'), 0)
  assert.equal(passwords.length, 0)
})

test('never overwrites a file, and insists on the suffix git ignores', async () => {
  const path = join(dir, 'existing.keystore.json')
  writeFileSync(path, 'precious')
  const t = fakeTerminal(() => assert.fail('must fail before asking'))
  await assert.rejects(newKey(t.terminal, path, 0), /already exists/)
  await assert.rejects(newKey(t.terminal, join(dir, 'key.json'), 0), /must end in/)
  assert.equal(readFileSync(path, 'utf8'), 'precious')
  const ignored = spawnSync('git', ['check-ignore', '-q', 'alice.keystore.json'], { cwd: import.meta.dirname })
  assert.equal(ignored.status, 0)
})

test('refuses to run without a terminal', () => {
  const pq = new URL('../../../scripts/pq', import.meta.url).pathname
  const path = join(dir, 'piped.keystore.json')
  const r = spawnSync(pq, ['key', 'new', path], { input: `${PASSWORD}\n${PASSWORD}\n`, encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /interactive terminal/)
})

test('works in a real terminal without leaking secrets into the scrollback', () => {
  execFileSync('python3', [new URL('terminal_test.py', import.meta.url).pathname, dir], { stdio: 'inherit' })
})
