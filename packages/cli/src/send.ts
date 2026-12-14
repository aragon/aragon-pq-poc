/** Sends transactions, either from the user's Ethereum wallet or from their PQ account through it. */
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import {
  describeRevert,
  fromHex,
  type Keystore,
  parseKeystore,
  prepareSubmission,
  prepareUserOperation,
  requireOperationSuccess,
  revertReason,
  signUserOperation,
  unlock,
  type UserOperation,
} from '@pq-aragon/core'
import type { Address, Hex, PublicClient, TransactionReceipt } from 'viem'
import type { Terminal } from './terminal.ts'

export interface Transaction {
  to: Address
  data: Hex
  /** Estimated by the wallet if missing. */
  gas?: bigint
}

/** Signs and broadcasts with the Ethereum wallet. */
export type Wallet = (tx: Transaction) => Promise<Hex>

/**
 * Foundry's `cast` does the ECDSA signing. It supports hardware wallets and encrypted keystores and asks
 * for passwords itself, so Ethereum keys never pass through this code.
 */
export function castWallet(rpcUrl: string, walletFlags: string[]): Wallet {
  return async ({ to, data, gas }) => {
    const args = ['send', '--async', to, '--data', data, ...(gas ? ['--gas-limit', String(gas)] : []), ...walletFlags]
    const child = spawn('cast', args, {
      stdio: ['inherit', 'pipe', 'pipe'],
      // Not an argument: RPC URLs often contain an API key.
      env: { ...process.env, ETH_RPC_URL: rpcUrl },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => {
      err += chunk
      process.stderr.write(chunk)
    })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(new Error("couldn't run Foundry's `cast`, which signs the transaction")))
      child.once('close', resolve)
    })
    const hash = out.match(/^0x[0-9a-f]{64}$/m)?.[0]
    if (code === 0 && hash) return hash as Hex
    const reason = [...err.matchAll(/0x[0-9a-f]{8,}/gi)].map(([hex]) => describeRevert(hex as Hex)).find(Boolean)
    throw new Error(`the transaction was not sent${reason ? `: ${reason}` : ''}`)
  }
}

export async function sendTransaction(t: Terminal, client: PublicClient, wallet: Wallet, tx: Transaction) {
  const hash = await wallet(tx)
  t.print(`Sent ${hash}, waiting for it to be mined.`)
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') {
    // Receipts don't say why. Running it again does, if the cause is still there.
    const reason = await client.call({ account: receipt.from, ...tx }).then(() => 'unknown reason', revertReason)
    throw new Error(`the transaction was mined but reverted: ${reason}`)
  }
  t.print(`Mined in block ${receipt.blockNumber}, gas used: ${receipt.gasUsed}`)
  return receipt
}

// ---------------------------------------------------------------- PQ account

export const readKeyFile = async (path: string): Promise<Keystore> => parseKeystore(await readFile(path, 'utf8'))

/** Has the PQ account call `tx.to`. The Ethereum wallet submits that and pays, but gets no say. */
export async function sendFromPQAccount(
  t: Terminal,
  client: PublicClient,
  wallet: Wallet,
  keystore: Keystore,
  { to, data }: Transaction,
): Promise<TransactionReceipt> {
  const chainId = await client.getChainId()
  const op = await prepareUserOperation(client, fromHex(keystore.publicKey), { to, data })
  const key = await unlock(keystore, await t.askHidden(`Password of your PQ key "${keystore.name}": `))
  let signed: UserOperation
  try {
    t.print('Signing with your PQ key.')
    signed = signUserOperation(op, chainId, key)
  } finally {
    key.destroy()
  }
  const submission = await prepareSubmission(client, signed)
  t.print('Now your Ethereum wallet submits it and pays the gas.')
  const receipt = await sendTransaction(t, client, wallet, submission)
  requireOperationSuccess(receipt.logs, signed, chainId)
  return receipt
}
