/**
 * Password-encrypted key files: scrypt, then AES-256-GCM (WebCrypto).
 *
 * The public key is readable without the password. It is authenticated along with everything else,
 * and unlocking also checks that it belongs to the seed.
 */
import { scryptAsync } from '@noble/hashes/scrypt.js'
import { fromHex, toHex } from './bytes.ts'
import { LeanSphincsKey, SEED_LENGTH } from './leansphincs.ts'

const TYPE = 'pq-aragon/leansphincs-key'
const VERSION = 1
/** OWASP's recommendation: 128 MiB and some 300 ms. Version 1 files always use exactly this. */
const SCRYPT = { N: 2 ** 17, r: 8, p: 1 }
export const MIN_PASSWORD_LENGTH = 12

export interface Keystore {
  type: typeof TYPE
  version: typeof VERSION
  name: string
  publicKey: `0x${string}`
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: `0x${string}` }
  cipher: { name: 'aes-256-gcm'; nonce: `0x${string}`; ciphertext: `0x${string}` }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('wrong password, or the key file was modified')
  }
}

export async function encryptSeed(seed: Uint8Array, name: string, password: string): Promise<Keystore> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`the password must have at least ${MIN_PASSWORD_LENGTH} characters`)
  }
  const key = new LeanSphincsKey(seed)
  key.destroy()
  const salt = crypto.getRandomValues(new Uint8Array(32))
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const header = {
    type: TYPE,
    version: VERSION,
    name,
    publicKey: toHex(key.publicKey),
    kdf: { name: 'scrypt', ...SCRYPT, salt: toHex(salt) },
  } as const
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: authenticated(header) },
    await deriveKey(password, salt, 'encrypt'),
    Uint8Array.from(seed),
  )
  return { ...header, cipher: { name: 'aes-256-gcm', nonce: toHex(nonce), ciphertext: toHex(new Uint8Array(ciphertext)) } }
}

/** The caller should erase the seed when done with it. */
export async function decryptSeed(keystore: Keystore, password: string): Promise<Uint8Array> {
  let seed: Uint8Array
  try {
    seed = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromHex(keystore.cipher.nonce), additionalData: authenticated(keystore) },
        await deriveKey(password, fromHex(keystore.kdf.salt), 'decrypt'),
        fromHex(keystore.cipher.ciphertext),
      ),
    )
  } catch (error) {
    if (error instanceof DOMException && error.name === 'OperationError') throw new WrongPasswordError()
    throw error
  }
  return seed
}

/** Unlocks a key file for signing. */
export async function unlock(keystore: Keystore, password: string): Promise<LeanSphincsKey> {
  const seed = await decryptSeed(keystore, password)
  const key = new LeanSphincsKey(seed)
  seed.fill(0)
  if (toHex(key.publicKey) !== keystore.publicKey) {
    key.destroy()
    throw new Error("the key file's public key doesn't belong to its secret")
  }
  return key
}

/** Validates the structure of untrusted JSON. Doesn't need the password. */
export function parseKeystore(json: string): Keystore {
  let k: Keystore
  try {
    k = JSON.parse(json)
  } catch {
    throw new Error('not a key file: invalid JSON')
  }
  if (k?.type !== TYPE) throw new Error('not a PQ key file')
  if (k.version !== VERSION) throw new Error(`unsupported key file version ${k.version}`)
  const ok =
    typeof k.name === 'string' &&
    isHex(k.publicKey, 32) &&
    k.kdf?.name === 'scrypt' &&
    // Other parameters could be weak, or exhaust memory.
    k.kdf.N === SCRYPT.N &&
    k.kdf.r === SCRYPT.r &&
    k.kdf.p === SCRYPT.p &&
    isHex(k.kdf.salt, 32) &&
    k.cipher?.name === 'aes-256-gcm' &&
    isHex(k.cipher.nonce, 12) &&
    isHex(k.cipher.ciphertext, SEED_LENGTH + 16)
  if (!ok) throw new Error('damaged key file')
  return k
}

const isHex = (value: unknown, bytes: number) =>
  typeof value === 'string' && value.length === 2 + 2 * bytes && /^0x[0-9a-f]*$/.test(value)

/** Everything but the cipher section, in a fixed order whatever order the file has. */
function authenticated(k: Omit<Keystore, 'cipher'>): Uint8Array<ArrayBuffer> {
  const { N, r, p, salt } = k.kdf
  return new TextEncoder().encode(JSON.stringify([k.type, k.version, k.name, k.publicKey, k.kdf.name, N, r, p, salt]))
}

async function deriveKey(password: string, salt: Uint8Array, usage: 'encrypt' | 'decrypt') {
  // NFKC, so the same password typed on another system gives the same bytes.
  const bytes = new TextEncoder().encode(password.normalize('NFKC'))
  const raw = Uint8Array.from(await scryptAsync(bytes, salt, { ...SCRYPT, dkLen: 32, maxmem: 2 ** 28 }))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage])
  bytes.fill(0)
  raw.fill(0)
  return key
}
