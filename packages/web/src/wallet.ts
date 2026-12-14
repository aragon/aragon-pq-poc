/** Browser wallets, found through EIP-6963. They only ever send transactions: all reading uses the RPC. */
import { type Address, getAddress, type Hex, numberToHex } from 'viem'

interface Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on?(event: string, listener: (value: never) => void): void
}

export interface WalletOption {
  id: string
  name: string
  provider: Provider
}

export interface Wallet {
  name: string
  account: Address
  provider: Provider
}

export function watchWallets(onChange: (options: WalletOption[]) => void) {
  const found = new Map<string, WalletOption>()
  window.addEventListener('eip6963:announceProvider', (event) => {
    const { info, provider } = (event as CustomEvent).detail
    found.set(info.uuid, { id: info.uuid, name: String(info.name), provider })
    onChange([...found.values()])
  })
  window.dispatchEvent(new Event('eip6963:requestProvider'))
}

export async function connect({ name, provider }: WalletOption): Promise<Wallet> {
  const [account] = (await provider.request({ method: 'eth_requestAccounts' })) as string[]
  if (!account) throw new Error('the wallet shared no account')
  return { name, provider, account: getAddress(account) }
}

/** Asks the wallet to switch if needed, and doesn't believe it without looking. */
export async function requireWalletChain({ provider }: Wallet, chainId: number) {
  const current = async () => Number(await provider.request({ method: 'eth_chainId' }))
  if ((await current()) === chainId) return
  await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chainId) }] })
  if ((await current()) !== chainId) throw new Error(`switch your wallet to chain ${chainId}`)
}

export async function send(wallet: Wallet, tx: { to: Address; data: Hex; gas: bigint }): Promise<Hex> {
  const params = [{ from: wallet.account, to: tx.to, data: tx.data, gas: numberToHex(tx.gas), value: '0x0' }]
  return (await wallet.provider.request({ method: 'eth_sendTransaction', params })) as Hex
}
