/**
 * Derives a member's PQ key from the recovery phrase of their Ethereum wallet, so there is one secret to
 * back up.
 *
 * This keeps the two schemes independent. Whoever breaks ECDSA gets the private keys of accounts that
 * have sent a transaction, not the phrase. The last two steps of Ethereum's path aren't hardened, so those
 * keys can also give away their siblings and parent. BIP-85 starts a separate branch and hardens every
 * step, and no public key on it is ever published, so nothing leads from there to the PQ key.
 *
 * The phrase itself is a single point of failure: whoever has it, has both keys.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { type Address, HDKey, hdKeyToAccount } from 'viem/accounts'
import { SEED_LENGTH } from './leansphincs.ts'

export const PHRASE_LENGTHS = [12, 15, 18, 21, 24]

export const isPhraseWord = (word: string) => wordlist.includes(word)

/** Where MetaMask and most other wallets keep account number `index`. */
export const ethereumPath = (index: number) => `m/44'/60'/0'/0/${index}` as const
/** BIP-85's application for plain bytes. */
export const pqPath = (index: number, bytes = SEED_LENGTH) => `m/83696968'/128169'/${bytes}'/${index}'`

export interface DerivedKeys {
  /** Lets the user check that they typed the right phrase. */
  eoa: Address
  /** The caller should erase it when done. */
  pqSeed: Uint8Array
}

/** Errors never repeat the words. */
export function deriveKeys(words: string[], index: number): DerivedKeys {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error('not an account index')
  if (!PHRASE_LENGTHS.includes(words.length)) throw new Error(`a recovery phrase has 12 to 24 words, got ${words.length}`)
  const unknown = words.findIndex((w) => !isPhraseWord(w))
  if (unknown !== -1) throw new Error(`word ${unknown + 1} isn't in the word list`)
  const phrase = words.join(' ')
  if (!validateMnemonic(phrase, wordlist)) {
    throw new Error("the words don't match their checksum: one of them is wrong, or two are swapped")
  }
  const seed = mnemonicToSeedSync(phrase)
  const master = HDKey.fromMasterSeed(seed)
  seed.fill(0)
  const keys = { eoa: hdKeyToAccount(master, { path: ethereumPath(index) }).address, pqSeed: bip85(master, pqPath(index)) }
  master.wipePrivateData()
  return keys
}

/** BIP-85 entropy, cut to the length a 32-byte key needs. */
export function bip85(master: HDKey, path: string, bytes = SEED_LENGTH): Uint8Array {
  const child = master.derive(path)
  const entropy = hmac(sha512, new TextEncoder().encode('bip-entropy-from-k'), child.privateKey!)
  child.wipePrivateData()
  const result = entropy.slice(0, bytes)
  entropy.fill(0)
  return result
}
