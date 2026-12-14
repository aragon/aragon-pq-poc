import { existsSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  accountAddress,
  deriveKeys,
  type DerivedKeys,
  encryptSeed,
  ethereumPath,
  fromHex,
  isPhraseWord,
  type Keystore,
  MIN_PASSWORD_LENGTH,
  parseKeystore,
  PHRASE_LENGTHS,
} from '@pq-aragon/core'
import type { Terminal } from './terminal.ts'

/** Git ignores this suffix in this repo. */
const SUFFIX = '.keystore.json'

/** `pq key new <file>`. Also restores a lost key file, as the phrase always gives the same key. */
export async function newKey(t: Terminal, path: string, index: number) {
  requireNewPath(path)
  const { eoa, pqSeed } = await t.onPrivateScreen(() => askForPhrase(t, index))
  t.print(`This phrase's Ethereum account number ${index} (${ethereumPath(index)}) is:\n\n  ${eoa}\n`)
  t.print("If it isn't your account, the phrase or --index is wrong, and so would be the PQ key.")
  if ((await t.ask('Is it yours? Type yes: ')).toLowerCase() !== 'yes') throw new Error('not confirmed')
  await save(t, path, pqSeed, await choosePassword(t))
}

/** `pq key show <file>` */
export async function showKey(t: Terminal, path: string) {
  describe(t, parseKeystore(await readFile(path, 'utf8')))
}

async function askForPhrase(t: Terminal, index: number): Promise<DerivedKeys> {
  t.print('Your PQ key is derived from the recovery phrase of your Ethereum wallet.')
  t.print('Whoever sees the phrase controls everything in that wallet, so only type it on a machine you trust.')
  t.print('It is not saved, and this screen is cleared afterwards.\n')
  t.print('Enter the words one at a time or all at once. Press Enter on an empty line after the last one.\n')
  for (;;) {
    const words: string[] = []
    for (;;) {
      const typed = (await t.ask(`Word ${words.length + 1}: `)).toLowerCase().split(/\s+/).filter(Boolean)
      if (typed.length === 0 && PHRASE_LENGTHS.includes(words.length)) break
      const unknown = typed.findIndex((w) => !isPhraseWord(w))
      if (unknown === -1) words.push(...typed)
      else t.print(`Word ${words.length + unknown + 1} isn't in the word list. Try again from word ${words.length + 1}.`)
      if (words.length >= Math.max(...PHRASE_LENGTHS)) break
    }
    try {
      return deriveKeys(words, index)
    } catch (error) {
      t.print(`\n${(error as Error).message}. Start again.\n`)
    }
  }
}

async function choosePassword(t: Terminal): Promise<string> {
  t.print(`Choose a password for the key file, at least ${MIN_PASSWORD_LENGTH} characters.`)
  for (;;) {
    const password = await t.askHidden('Password: ')
    if (password.length < MIN_PASSWORD_LENGTH) t.print('Too short.')
    else if ((await t.askHidden('Repeat it: ')) !== password) t.print("They don't match.")
    else return password
  }
}

function requireNewPath(path: string) {
  if (!basename(path).endsWith(SUFFIX) || basename(path) === SUFFIX) {
    throw new Error(`the file name must end in ${SUFFIX}, e.g. alice${SUFFIX}`)
  }
  if (existsSync(path)) throw new Error(`${path} already exists`)
}

async function save(t: Terminal, path: string, seed: Uint8Array, password: string) {
  const keystore = await encryptSeed(seed, basename(path, SUFFIX), password)
  seed.fill(0)
  const file = await open(path, 'wx', 0o600) // never overwrites
  try {
    await file.writeFile(JSON.stringify(keystore, null, 2) + '\n')
    await file.sync()
  } finally {
    await file.close()
  }
  t.print(`\nSaved ${path}\n`)
  describe(t, keystore)
}

function describe(t: Terminal, k: Keystore) {
  t.print(`Name:        ${k.name}`)
  t.print(`Public key:  ${k.publicKey}`)
  t.print(`PQ account:  ${accountAddress(fromHex(k.publicKey))}`)
}
