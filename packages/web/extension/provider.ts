/**
 * Runs inside the Aragon app's page and offers the member's PQ account as a browser wallet (EIP-6963).
 * It holds no key and sends nothing itself. Each request opens our own page, which does the work.
 */
import { type AppAnswer, type AppRequest, requestHash } from '../src/app-link.ts'

/** Filled in by build.ts */
declare const PAGE_URL: string
declare const CHAIN_ID: string

type Listener = (value: unknown) => void

const ACCOUNT_KEY = 'pq-aragon account'
const ICON =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1f5fbf"/>' +
      '<text x="16" y="21" font-family="sans-serif" font-size="14" font-weight="700" fill="#fff" text-anchor="middle">PQ</text></svg>',
  )

class ProviderError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const listeners = new Map<string, Set<Listener>>()
const emit = (event: string, value: unknown) => listeners.get(event)?.forEach((listener) => listener(value))

const accounts = () => {
  const saved = localStorage.getItem(ACCOUNT_KEY)
  return saved ? [saved] : []
}

async function connect() {
  if (accounts().length === 0) {
    localStorage.setItem(ACCOUNT_KEY, await ask({ kind: 'connect', id: crypto.randomUUID() }))
    emit('accountsChanged', accounts())
  }
  return accounts()
}

/** Opens our page with the request and waits for the answer. Closing the window declines. */
function ask(request: AppRequest): Promise<string> {
  const popup = window.open(PAGE_URL + requestHash(request), 'pq-aragon', 'popup,width=760,height=900')
  if (!popup) throw new ProviderError(4001, 'Allow popups for this site, then try again.')
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearInterval(timer)
      window.removeEventListener('message', onMessage)
      settle()
    }
    const onMessage = ({ source, origin, data }: MessageEvent<AppAnswer>) => {
      if (source !== popup || origin !== new URL(PAGE_URL).origin) return
      if (data?.pqAragon === true && data.id === request.id) finish(() => resolve(data.result))
    }
    const timer = setInterval(() => {
      if (popup.closed) finish(() => reject(new ProviderError(4001, 'You closed the window without approving.')))
    }, 500)
    window.addEventListener('message', onMessage)
  })
}

const provider = {
  on(event: string, listener: Listener) {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(listener)
    return provider
  },
  removeListener(event: string, listener: Listener) {
    listeners.get(event)?.delete(listener)
    return provider
  },
  async request({ method, params = [] }: { method: string; params?: any }): Promise<unknown> {
    switch (method) {
      case 'eth_accounts':
        return accounts()
      case 'eth_requestAccounts':
        return connect()
      case 'wallet_requestPermissions':
        await connect()
        return [{ parentCapability: 'eth_accounts' }]
      case 'wallet_getPermissions':
        return accounts().length ? [{ parentCapability: 'eth_accounts' }] : []
      case 'wallet_revokePermissions':
        localStorage.removeItem(ACCOUNT_KEY)
        emit('accountsChanged', [])
        return null
      case 'eth_chainId':
        return CHAIN_ID
      case 'net_version':
        return String(Number(CHAIN_ID))
      case 'wallet_switchEthereumChain':
        if (Number(params[0]?.chainId) === Number(CHAIN_ID)) return null
        throw new ProviderError(4902, `This account only exists on chain ${Number(CHAIN_ID)}.`)
      case 'eth_sendTransaction': {
        const { from, to = '', data = '0x', value = '0x0' } = params[0] ?? {}
        if (String(from).toLowerCase() !== accounts()[0]?.toLowerCase()) throw new ProviderError(4100, 'Not connected.')
        return ask({ kind: 'transaction', id: crypto.randomUUID(), from, to, data, value })
      }
      default:
        // Among others signing messages, which the account can't do: it has no EIP-1271.
        throw new ProviderError(4200, `The PQ account doesn't support ${method}.`)
    }
  },
}

const detail = Object.freeze({
  info: { uuid: crypto.randomUUID(), name: 'PQ account', icon: ICON, rdns: 'local.pq-aragon' },
  provider,
})
const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
window.addEventListener('eip6963:requestProvider', announce)
announce()
