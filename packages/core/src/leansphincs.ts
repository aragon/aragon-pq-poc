/**
 * leanSPHINCS key generation, signing and verification.
 *
 * Follows EthLabs' readable reference, lib/PQAI-Accounts/signers/leansphincs-ethlib/leansphincs.py,
 * function by function. Read that first. This version differs in one way: 16-byte values live as
 * four little-endian 32-bit words inside larger Uint32Arrays, which is what Keccak works on.
 * Converting to bytes for each of the ~500,000 hashes in a signature would dominate the run time.
 *
 * No branch or array index here depends on a secret. JavaScript still gives no constant-time
 * guarantee, and it can't reliably erase secrets from memory.
 */
import { keccak_256, keccakP } from '@noble/hashes/sha3.js'

export const SEED_LENGTH = 32
export const PUBLIC_KEY_LENGTH = 32
export const MESSAGE_LENGTH = 32
export const SIGNATURE_LENGTH = 7740

const N = 16 // bytes in a hash value
const W = N / 4 // the same in words
const CHAINS = 64
const CHAIN_STEPS = 3
const TARGET_SUM = 128
const FORS_TREES = 24
const FORS_HEIGHT = 10
const LAYER_HEIGHT = [8, 8, 10] // bottom, middle, top
const LAYER_BELOW = [0, 8, 16]
const TOP = 2

// Address types
const WOTS_HASH = 0
const WOTS_PK = 1
const TREE = 2
const FORS_TREE = 3
const FORS_ROOTS = 4
const WOTS_PRF = 5
const FORS_PRF = 6
const WOTS_ENC = 7

// ---------------------------------------------------------------- Keccak-256 over words

const RATE = 34 // words per block
const state = new Uint32Array(50)

const swap = (x: number) =>
  ((x >>> 24) | ((x >>> 8) & 0xff00) | ((x << 8) & 0xff0000) | (x << 24)) >>> 0

/** Absorbs `words` into `state` from word `at` on, pads, and leaves the digest in `state`. */
function absorb(at: number, input: Uint32Array, offset: number, words: number) {
  for (let i = 0; i < words; i++) {
    state[at++] ^= input[offset + i]
    if (at === RATE) {
      keccakP(state)
      at = 0
    }
  }
  state[at] ^= 0x01 // the original Keccak padding, as in the EVM
  state[RATE - 1] ^= 0x80000000
  keccakP(state)
}

/**
 * The tweakable hash: Keccak-256(PK.seed | ADRS | input), truncated to 16 bytes.
 * ADRS is big-endian: layer (4) | tree (12) | type (4) | key pair (4) | word 2 (4) | word 3 (4).
 */
function th(
  pkSeed: Uint32Array,
  layer: number,
  tree: number,
  type: number,
  keyPair: number,
  word2: number,
  word3: number,
  input: Uint32Array,
  offset: number,
  words: number,
  out: Uint32Array,
  outOffset: number,
) {
  state.fill(0)
  state[0] = pkSeed[0]
  state[1] = pkSeed[1]
  state[2] = pkSeed[2]
  state[3] = pkSeed[3]
  state[4] = swap(layer)
  state[7] = swap(tree) // at most 18 bits
  state[8] = swap(type)
  state[9] = swap(keyPair)
  state[10] = swap(word2)
  state[11] = swap(word3)
  absorb(12, input, offset, words)
  out[outOffset] = state[0]
  out[outOffset + 1] = state[1]
  out[outOffset + 2] = state[2]
  out[outOffset + 3] = state[3]
}

// ---------------------------------------------------------------- bytes and words

function toWords(bytes: Uint8Array): Uint32Array {
  const words = new Uint32Array(bytes.length / 4)
  for (let i = 0; i < words.length; i++) {
    words[i] = bytes[4 * i] | (bytes[4 * i + 1] << 8) | (bytes[4 * i + 2] << 16) | (bytes[4 * i + 3] << 24)
  }
  return words
}

function writeBytes(words: Uint32Array, from: number, count: number, out: Uint8Array, at: number): number {
  for (let i = 0; i < count; i++) {
    const w = words[from + i]
    out[at++] = w
    out[at++] = w >>> 8
    out[at++] = w >>> 16
    out[at++] = w >>> 24
  }
  return at
}

function requireLength(name: string, bytes: Uint8Array, length: number) {
  if (bytes.length !== length) throw new RangeError(`${name} must be ${length} bytes, got ${bytes.length}`)
}

// ---------------------------------------------------------------- Merkle trees

/** Hashes two adjacent children at `input[offset]` into the node (height z, index j). */
type NodeHash = (z: number, j: number, input: Uint32Array, offset: number, out: Uint32Array, outOffset: number) => void

/**
 * A full tree as one array: all leaves, then each level above, then the root.
 * `nodes` comes in with its leaves filled in.
 */
function buildTree(height: number, nodes: Uint32Array, hash: NodeHash) {
  let below = 0
  let at = W << height
  for (let z = 1; z <= height; z++) {
    const count = 1 << (height - z)
    for (let j = 0; j < count; j++) hash(z, j, nodes, below + 2 * W * j, nodes, at + W * j)
    below = at
    at += W * count
  }
}

const treeWords = (height: number) => W * ((2 << height) - 1)

function writePath(height: number, nodes: Uint32Array, leaf: number, out: Uint8Array, at: number): number {
  let level = 0
  for (let z = 0; z < height; z++) {
    at = writeBytes(nodes, level + W * ((leaf >> z) ^ 1), W, out, at)
    level += W << (height - z)
  }
  return at
}

/** Recomputes a root from a leaf and its siblings. `current` is updated in place. */
function climb(height: number, leaf: number, current: Uint32Array, sig: Uint32Array, siblings: number, hash: NodeHash) {
  const pair = new Uint32Array(2 * W)
  for (let z = 0; z < height; z++) {
    const right = (leaf >> z) & 1
    pair.set(current, right * W)
    pair.set(sig.subarray(siblings + W * z, siblings + W * (z + 1)), (1 - right) * W)
    hash(z + 1, leaf >> (z + 1), pair, 0, current, 0)
  }
}

const layerHash =
  (pkSeed: Uint32Array, layer: number, tree: number): NodeHash =>
  (z, j, input, offset, out, outOffset) =>
    th(pkSeed, layer, tree, TREE, 0, z, j, input, offset, 2 * W, out, outOffset)

// ---------------------------------------------------------------- one-time signatures (WOTS+C)

interface OtsKey {
  layer: number
  tree: number
  leaf: number
}

function otsKey(layer: number, index: number): OtsKey {
  const height = LAYER_HEIGHT[layer]
  return { layer, tree: index >>> (LAYER_BELOW[layer] + height), leaf: (index >>> LAYER_BELOW[layer]) % (1 << height) }
}

/** Advances a chain value in place. */
function chain(pkSeed: Uint32Array, key: OtsKey, i: number, start: number, steps: number, v: Uint32Array, at: number) {
  for (let s = 0; s < steps; s++) {
    th(pkSeed, key.layer, key.tree, WOTS_HASH, key.leaf, i, start + s, v, at, W, v, at)
  }
}

function chainStart(pkSeed: Uint32Array, skSeed: Uint32Array, key: OtsKey, i: number, out: Uint32Array, at: number) {
  th(pkSeed, key.layer, key.tree, WOTS_PRF, key.leaf, i, 0, skSeed, 0, 8, out, at)
}

function buildLayerTree(pkSeed: Uint32Array, skSeed: Uint32Array, layer: number, tree: number): Uint32Array {
  const height = LAYER_HEIGHT[layer]
  const nodes = new Uint32Array(treeWords(height))
  const ends = new Uint32Array(CHAINS * W)
  for (let leaf = 0; leaf < 1 << height; leaf++) {
    const key = { layer, tree, leaf }
    for (let i = 0; i < CHAINS; i++) {
      chainStart(pkSeed, skSeed, key, i, ends, i * W)
      chain(pkSeed, key, i, 0, CHAIN_STEPS, ends, i * W)
    }
    th(pkSeed, layer, tree, WOTS_PK, leaf, 0, 0, ends, 0, ends.length, nodes, leaf * W)
  }
  buildTree(height, nodes, layerHash(pkSeed, layer, tree))
  return nodes
}

/** The 64 base-4 digits that sign `message` with this counter, or null if they don't sum to the target. */
function encode(pkSeed: Uint32Array, key: OtsKey, message: Uint32Array, counter: number): Uint8Array | null {
  const input = encodeInput
  input.set(message)
  input[W] = swap(counter)
  th(pkSeed, key.layer, key.tree, WOTS_ENC, key.leaf, 0, 0, input, 0, W + 1, encoded, 0)
  let sum = 0
  for (let i = 0; i < W; i++) {
    let x = encoded[i]
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
    x = (x & 0x0f0f0f0f) + ((x >>> 4) & 0x0f0f0f0f)
    sum += (x & 0xff) + ((x >>> 8) & 0xff) + ((x >>> 16) & 0xff) + (x >>> 24)
  }
  if (sum !== TARGET_SUM) return null
  const digits = new Uint8Array(CHAINS)
  for (let i = 0; i < CHAINS; i++) {
    const byte = encoded[i >> 4] >>> (8 * ((i >> 2) & 3)) // bytes in memory order
    digits[i] = (byte >>> (6 - 2 * (i & 3))) & 3 // digits from the top of each byte
  }
  return digits
}
const encodeInput = new Uint32Array(W + 1)
const encoded = new Uint32Array(W)

// ---------------------------------------------------------------- few-time signatures (FORS)

const forsIndex = (tree: number, z: number, j: number) => (tree << (FORS_HEIGHT - z)) + j

const forsHash =
  (pkSeed: Uint32Array, bottom: OtsKey, forsTree: number): NodeHash =>
  (z, j, input, offset, out, outOffset) => {
    const node = forsIndex(forsTree, z, j)
    th(pkSeed, bottom.layer, bottom.tree, FORS_TREE, bottom.leaf, z, node, input, offset, z === 0 ? W : 2 * W, out, outOffset)
  }

const forsRoots = (pkSeed: Uint32Array, bottom: OtsKey, roots: Uint32Array, out: Uint32Array) =>
  th(pkSeed, bottom.layer, bottom.tree, FORS_ROOTS, bottom.leaf, 0, 0, roots, 0, roots.length, out, 0)

// ---------------------------------------------------------------- message digest

const NAME = new TextEncoder().encode('leanSPHINCS')

function keccakBytes(...parts: Uint8Array[]): Uint8Array {
  // Not word-aligned, so go through bytes. Only used a handful of times per signature.
  const input = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    input.set(p, at)
    at += p.length
  }
  const digest = keccak_256(input)
  input.fill(0)
  return digest
}

/** Which one-time key signs (`index`) and which leaf of each FORS tree is opened. */
function digest(randomizer: Uint8Array, publicKey: Uint8Array, message: Uint8Array) {
  const counter = (c: number) => new Uint8Array([0, 0, 0, c])
  const d = new Uint8Array(64)
  d.set(keccakBytes(randomizer, publicKey, message, counter(0)))
  d.set(keccakBytes(randomizer, publicKey, message, counter(1)), 32)
  const leaves: number[] = []
  for (let k = 0; k < FORS_TREES; k++) {
    const bit = FORS_HEIGHT * k
    const window = (d[bit >> 3] << 16) | (d[(bit >> 3) + 1] << 8) | d[(bit >> 3) + 2]
    leaves.push((window >> (24 - FORS_HEIGHT - (bit & 7))) & 0x3ff)
  }
  const tree = ((d[30] << 16) | (d[31] << 8) | d[32]) & 0x3ffff
  return { index: tree * 256 + d[33], leaves }
}

// ---------------------------------------------------------------- public API

/** A key pair ready to sign. Creating one takes most of a second; keep it while signing repeatedly. */
export class LeanSphincsKey {
  readonly publicKey: Uint8Array
  #pkSeed: Uint32Array
  #skSeed: Uint32Array
  #skPrf: Uint8Array
  #top: Uint32Array
  #destroyed = false

  /** @param seed the 32-byte secret. It is copied, so the caller can erase its own. */
  constructor(seed: Uint8Array) {
    requireLength('seed', seed, SEED_LENGTH)
    const pkSeed = keccakBytes(NAME, seed, new Uint8Array([0])).slice(0, N)
    this.#skPrf = keccakBytes(NAME, seed, new Uint8Array([1]))
    this.#pkSeed = toWords(pkSeed)
    this.#skSeed = toWords(seed)
    this.#top = buildLayerTree(this.#pkSeed, this.#skSeed, TOP, 0)
    this.publicKey = new Uint8Array(PUBLIC_KEY_LENGTH)
    this.publicKey.set(pkSeed)
    writeBytes(this.#top, this.#top.length - W, W, this.publicKey, N)
  }

  /** Signs a 32-byte message. Deterministic: the same message always gives the same signature. */
  sign(message: Uint8Array): Uint8Array {
    if (this.#destroyed) throw new Error('this key was destroyed')
    requireLength('message', message, MESSAGE_LENGTH)
    const pkSeed = this.#pkSeed
    const skSeed = this.#skSeed
    const sig = new Uint8Array(SIGNATURE_LENGTH)

    const framed = new Uint8Array([0, NAME.length, ...NAME, ...message])
    const randomizer = keccakBytes(this.#skPrf, this.publicKey.slice(0, N), framed).slice(0, N)
    sig.set(randomizer)
    let at = N

    const { index, leaves } = digest(randomizer, this.publicKey, message)
    const bottom = otsKey(0, index)
    const roots = new Uint32Array(FORS_TREES * W)
    const secrets = new Uint32Array(W << FORS_HEIGHT)
    const nodes = new Uint32Array(treeWords(FORS_HEIGHT))
    for (let k = 0; k < FORS_TREES; k++) {
      const hash = forsHash(pkSeed, bottom, k)
      for (let s = 0; s < 1 << FORS_HEIGHT; s++) {
        th(pkSeed, bottom.layer, bottom.tree, FORS_PRF, bottom.leaf, 0, forsIndex(k, 0, s), skSeed, 0, 8, secrets, s * W)
        hash(0, s, secrets, s * W, nodes, s * W)
      }
      buildTree(FORS_HEIGHT, nodes, hash)
      at = writeBytes(secrets, leaves[k] * W, W, sig, at)
      at = writePath(FORS_HEIGHT, nodes, leaves[k], sig, at)
      roots.set(nodes.subarray(nodes.length - W), k * W)
    }
    secrets.fill(0)

    const signed = new Uint32Array(W) // what the current layer signs
    forsRoots(pkSeed, bottom, roots, signed)
    const value = new Uint32Array(W)
    for (let layer = 0; layer <= TOP; layer++) {
      const key = otsKey(layer, index)
      const tree = layer === TOP ? this.#top : buildLayerTree(pkSeed, skSeed, layer, key.tree)
      let counter = 0
      let digits = encode(pkSeed, key, signed, counter)
      while (digits === null) digits = encode(pkSeed, key, signed, ++counter)
      sig.set([counter >>> 24, counter >>> 16, counter >>> 8, counter], at)
      at += 4
      for (let i = 0; i < CHAINS; i++) {
        chainStart(pkSeed, skSeed, key, i, value, 0)
        chain(pkSeed, key, i, 0, digits[i], value, 0)
        at = writeBytes(value, 0, W, sig, at)
      }
      at = writePath(LAYER_HEIGHT[layer], tree, key.leaf, sig, at)
      signed.set(tree.subarray(tree.length - W))
    }
    state.fill(0)

    // A faulty signature would be rejected onchain, and could leak key material. Never return one.
    if (!verify(this.publicKey, message, sig)) throw new Error('signing produced an invalid signature')
    return sig
  }

  /** Erases the secret as far as JavaScript allows. The key can't sign afterwards. */
  destroy() {
    this.#destroyed = true
    this.#skSeed.fill(0)
    this.#skPrf.fill(0)
  }
}

/** Throws if an input has the wrong length, like the reference. Otherwise says if the signature is valid. */
export function verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  requireLength('public key', publicKey, PUBLIC_KEY_LENGTH)
  requireLength('message', message, MESSAGE_LENGTH)
  requireLength('signature', signature, SIGNATURE_LENGTH)
  const pkSeed = toWords(publicKey.slice(0, N))
  const sig = toWords(signature)
  const { index, leaves } = digest(signature.slice(0, N), publicKey, message)
  const bottom = otsKey(0, index)
  let at = W

  const roots = new Uint32Array(FORS_TREES * W)
  const current = new Uint32Array(W)
  for (let k = 0; k < FORS_TREES; k++) {
    const hash = forsHash(pkSeed, bottom, k)
    hash(0, leaves[k], sig, at, current, 0)
    climb(FORS_HEIGHT, leaves[k], current, sig, at + W, hash)
    roots.set(current, k * W)
    at += W * (1 + FORS_HEIGHT)
  }
  forsRoots(pkSeed, bottom, roots, current)

  for (let layer = 0; layer <= TOP; layer++) {
    const key = otsKey(layer, index)
    const digits = encode(pkSeed, key, current, swap(sig[at++]))
    if (digits === null) return false
    const ends = sig.slice(at, at + CHAINS * W)
    at += CHAINS * W
    for (let i = 0; i < CHAINS; i++) chain(pkSeed, key, i, digits[i], CHAIN_STEPS - digits[i], ends, i * W)
    th(pkSeed, layer, key.tree, WOTS_PK, key.leaf, 0, 0, ends, 0, ends.length, current, 0)
    climb(LAYER_HEIGHT[layer], key.leaf, current, sig, at, layerHash(pkSeed, layer, key.tree))
    at += LAYER_HEIGHT[layer] * W
  }
  const root = toWords(publicKey.slice(N))
  return current.every((word, i) => word === root[i])
}
