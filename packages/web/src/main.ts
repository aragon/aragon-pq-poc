import {
  type BodyProposal,
  formatAccount,
  formatApprovals,
  formatId,
  formatTime,
  fromHex,
  isOpen,
  type Keystore,
  formatDelay,
  listProposals,
  loadProposal,
  multisigAbi,
  parseKeystore,
  parseRecord,
  prepareSubmission,
  prepareUserOperation,
  type Proposal,
  requireOperationSuccess,
  revertReason,
  slowPath,
  sppAbi,
  STATE_TEXT,
} from '@pq-aragon/core'
import { type Address, createPublicClient, decodeFunctionData, encodeFunctionData, getAddress, type Hex, hexToString, http, isAddress, isAddressEqual } from 'viem'
import { type AppAnswer, type AppRequest, parseRequest } from './app-link.ts'
import { h } from './dom.ts'
import { signInWorker } from './sign.ts'
import { connect, requireWalletChain, send, type Wallet, type WalletOption, watchWallets } from './wallet.ts'

/** Filled in by build.ts */
declare const RECORD: string
declare const DEFAULT_RPC: string
/** Where the browser extension runs, see app-link.ts */
declare const APP_ORIGIN: string

const record = parseRecord(RECORD)
const slow = slowPath(record)
const RPC_KEY = 'pq-aragon rpc'
const KEY_FILE_KEY = 'pq-aragon key file'

type Listed = Awaited<ReturnType<typeof listProposals>>[number]
type Notice = { kind: 'info' | 'error' | 'success'; text: string }

const state = {
  rpcUrl: localStorage.getItem(RPC_KEY) ?? DEFAULT_RPC,
  list: undefined as Listed[] | undefined,
  listError: '',
  id: undefined as bigint | undefined,
  proposal: undefined as Proposal | undefined,
  proposalError: '',
  wallets: [] as WalletOption[],
  wallet: undefined as Wallet | undefined,
  keystore: rememberedKeyFile(),
  /** What the Aragon app asked for, if it opened this window. */
  request: undefined as AppRequest | undefined,
  notice: undefined as Notice | undefined,
  busy: false,
  /** The warnings shown were ticked as read, for this proposal. */
  acknowledged: false,
}

let client = newClient()
function newClient() {
  return createPublicClient({ transport: http(state.rpcUrl || 'http://localhost:8545'), pollingInterval: 2_000 })
}

// ---------------------------------------------------------------- loading

async function loadList() {
  state.listError = ''
  const from = client
  try {
    const list = await listProposals(from, record)
    if (from === client) state.list = list
  } catch (error) {
    if (from === client) state.listError = messageOf(error)
  }
  render()
}

async function loadSelected() {
  const request = parseRequest(location.hash)
  if (request?.id !== state.request?.id) Object.assign(state, { request, id: undefined, proposal: undefined, notice: undefined })
  let id = /^#0x[0-9a-f]{1,64}$/i.test(location.hash) ? BigInt(location.hash.slice(1)) : undefined
  if (request?.kind === 'transaction') {
    try {
      id = state.id ?? (await proposalToApprove(request))
    } catch (error) {
      if (state.request?.id === request.id) state.proposalError = messageOf(error)
      return render()
    }
    if (state.request?.id !== request.id) return
  }
  if (id !== state.id) Object.assign(state, { proposal: undefined, acknowledged: false, notice: undefined })
  Object.assign(state, { id, proposalError: '' })
  render()
  if (id === undefined) return
  const from = client
  const isCurrent = () => from === client && id === state.id
  try {
    const proposal = await loadProposal(from, record, id)
    if (!isCurrent()) return
    // New warnings haven't been read yet.
    if (proposal.review.warnings.join() !== state.proposal?.review.warnings.join()) state.acknowledged = false
    state.proposal = proposal
  } catch (error) {
    if (!isCurrent()) return
    Object.assign(state, { proposal: undefined, proposalError: messageOf(error) })
  }
  render()
}

/**
 * Finds the proposal that the app's transaction approves. The transaction itself is not used any further:
 * the approval is built here from the checked proposal, like any other.
 */
async function proposalToApprove({ from, to, data, value }: Extract<AppRequest, { kind: 'transaction' }>): Promise<bigint> {
  const unsupported = new Error('the app asked for something else than a PQ approval. This account only approves proposals here')
  if (![from, to].every((a) => isAddress(a, { strict: false })) || Number(value) !== 0) throw unsupported
  if (!isAddressEqual(to as Address, record.pqMultisig)) throw unsupported
  let bodyId: bigint
  try {
    const call = decodeFunctionData({ abi: multisigAbi, data: data as Hex })
    if (call.functionName !== 'approve') throw unsupported
    bodyId = call.args[0]
  } catch {
    throw unsupported
  }
  const [, , , actions] = await client.readContract({
    address: record.pqMultisig,
    abi: multisigAbi,
    functionName: 'getProposal',
    args: [bodyId],
  })
  if (actions.length !== 1) throw new Error('no such proposal')
  const report = decodeFunctionData({ abi: sppAbi, data: actions[0].data })
  if (report.functionName !== 'reportProposalResult') throw new Error('no such proposal')
  const id = report.args[0]
  // Loading recomputes the PQ proposal's ID. This makes sure that it is the one the app meant.
  if ((await loadProposal(client, record, id)).pq.id !== bodyId) throw new Error("the app's request doesn't match the proposal")
  return id
}

function answerApp(request: AppRequest, result: string) {
  const answer: AppAnswer = { pqAragon: true, id: request.id, result }
  window.opener?.postMessage(answer, APP_ORIGIN)
}

const reload = () => Promise.all([loadList(), loadSelected()])

/** One action at a time, reporting progress and errors. */
async function run(action: (progress: (text: string) => void) => Promise<string>) {
  if (state.busy) return
  const notify = (kind: Notice['kind'], text: string) => {
    state.notice = { kind, text }
    render()
  }
  state.busy = true
  try {
    const result = await action((text) => notify('info', text))
    await reload()
    state.notice = { kind: 'success', text: result }
  } catch (error) {
    state.notice = { kind: 'error', text: messageOf(error) }
  } finally {
    state.busy = false
    render()
  }
}

function messageOf(error: unknown): string {
  const { shortMessage, message } = error as { shortMessage?: string; message?: string }
  const text = shortMessage ?? message ?? String(error)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ---------------------------------------------------------------- transactions

type Transaction = { to: Address; data: Hex; gas: bigint }

async function sendAndWait(wallet: Wallet, tx: Transaction, progress: (text: string) => void) {
  await requireWalletChain(wallet, record.chainId)
  progress(`Confirm the transaction in ${wallet.name}.`)
  const hash = await send(wallet, tx)
  progress(`Sent ${hash}. Waiting for it to be mined.`)
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') {
    const reason = await client.call({ account: wallet.account, ...tx }).then(() => 'unknown reason', revertReason)
    throw new Error(`the transaction was mined but reverted: ${reason}`)
  }
  return receipt
}

/** A transaction the wallet's own account makes, after checking that it would work. */
async function sendDirectly(wallet: Wallet, to: Address, data: Hex, progress: (text: string) => void) {
  progress('Checking the transaction.')
  const estimate = await client.estimateGas({ account: wallet.account, to, data }).catch((error) => {
    throw new Error(`this would fail: ${revertReason(error)}`)
  })
  return sendAndWait(wallet, { to, data, gas: (estimate * 12n) / 10n }, progress)
}

const approval = (body: BodyProposal) =>
  // Not trying to execute, so that this signature approves and does nothing else.
  encodeFunctionData({ abi: multisigAbi, functionName: 'approve', args: [body.id, false] })

const approveWithWallet = (wallet: Wallet, { conventional }: Proposal) =>
  run(async (progress) => {
    await sendDirectly(wallet, conventional.body, approval(conventional), progress)
    return 'Approved in the conventional multisig.'
  })

const approveWithPQKey = (wallet: Wallet, keystore: Keystore, { pq }: Proposal, password: string) =>
  run(async (progress) => {
    progress('Checking the approval.')
    const code = await client.getCode({ address: wallet.account })
    if (code && code !== '0x') {
      throw new Error(
        `${wallet.account} has code, such as a "smart account" upgrade, so it can't submit PQ approvals. ` +
          'Any other account can: switch accounts, or turn the upgrade off.',
      )
    }
    const operation = await prepareUserOperation(client, fromHex(keystore.publicKey), { to: pq.body, data: approval(pq) })
    progress('Signing with your PQ key.')
    const signed = await signInWorker({ keystore, password, operation, chainId: record.chainId })
    const receipt = await sendAndWait(wallet, await prepareSubmission(client, signed), progress)
    requireOperationSuccess(receipt.logs, signed, record.chainId)
    if (state.request?.kind === 'transaction') {
      answerApp(state.request, receipt.transactionHash)
      return 'Approved in the PQ multisig. You can go back to the Aragon app and close this window.'
    }
    return 'Approved in the PQ multisig.'
  })

const execute = (wallet: Wallet, { id }: Proposal) =>
  run(async (progress) => {
    const data = encodeFunctionData({ abi: sppAbi, functionName: 'execute', args: [id] })
    await sendDirectly(wallet, record.spp, data, progress)
    return 'Executed.'
  })

// ---------------------------------------------------------------- key file and settings

function rememberedKeyFile(): Keystore | undefined {
  try {
    const saved = localStorage.getItem(KEY_FILE_KEY)
    return saved ? parseKeystore(saved) : undefined
  } catch {
    return undefined
  }
}

async function chooseKeyFile(file: File | undefined) {
  if (!file) return
  try {
    state.keystore = parseKeystore(await file.text())
    if (localStorage.getItem(KEY_FILE_KEY) !== null) localStorage.setItem(KEY_FILE_KEY, JSON.stringify(state.keystore))
    state.notice = undefined
  } catch (error) {
    state.notice = { kind: 'error', text: messageOf(error) }
  }
  render()
}

function setRpc(url: string) {
  state.rpcUrl = url.trim()
  if (state.rpcUrl && state.rpcUrl !== DEFAULT_RPC) localStorage.setItem(RPC_KEY, state.rpcUrl)
  else {
    localStorage.removeItem(RPC_KEY)
    state.rpcUrl = DEFAULT_RPC
  }
  client = newClient()
  Object.assign(state, { list: undefined, proposal: undefined })
  void reload()
}

// ---------------------------------------------------------------- view

function render() {
  const app = document.getElementById('app')!
  // Rendering replaces everything, so keep what the user is doing.
  const focused = document.activeElement?.id
  const password = (document.getElementById('password') as HTMLInputElement | null)?.value
  const settingsOpen = document.querySelector<HTMLDetailsElement>('#settings')?.open

  app.replaceChildren(
    h(
      'header',
      {},
      h('h1', {}, 'DAO approvals'),
      h('p', { className: 'muted' }, `DAO ${record.dao}, chain ${record.chainId}`),
      slow &&
        h(
          'p',
          { id: 'slow-path', className: 'notice' },
          `This setup has a slow path. Proposals on it need the conventional multisig only, and can be executed ` +
            `${formatDelay(slow.delay)} later unless a member cancels them. This page doesn't show them: use the command line.`,
        ),
    ),
    viewIdentity(),
    viewMain(),
    viewSettings(settingsOpen ?? false),
  )

  const input = document.getElementById('password') as HTMLInputElement | null
  if (input && password && !state.busy) input.value = password
  if (focused) document.getElementById(focused)?.focus()
}

function viewMain() {
  const { request, id, proposalError } = state
  if (request?.kind === 'connect') return viewConnect(request)
  if (id !== undefined) return viewSelected()
  if (!request) return viewList()
  return h(
    'section',
    {},
    h('h2', {}, `${new URL(APP_ORIGIN).host} asks for an approval`),
    proposalError ? h('p', { className: 'notice error' }, proposalError) : h('p', { className: 'muted' }, 'Finding the proposal…'),
  )
}

function viewConnect(request: AppRequest) {
  const { keystore } = state
  const host = new URL(APP_ORIGIN).host
  const member = keystore && record.members.find((m) => m.pqPublicKey === keystore.publicKey)
  const share = () => {
    answerApp(request, member!.pqAccount)
    state.notice = { kind: 'success', text: `Connected. You can go back to ${host} and close this window.` }
    render()
  }
  return h(
    'section',
    {},
    h('h2', {}, `${host} wants to connect to your PQ account`),
    h('p', {}, 'It will see the address and can ask for approvals. Each one still needs your review and password here.'),
    member
      ? h('button', { id: 'share', onclick: share }, `Connect as ${member.name}`)
      : h('p', { className: 'muted' }, 'Choose your key file above first.'),
    viewNotice(),
  )
}

function viewIdentity() {
  const { wallet, wallets, keystore } = state
  const member = keystore && record.members.find((m) => m.pqPublicKey === keystore.publicKey)
  const connectTo = (option: WalletOption) => async () => {
    try {
      state.wallet = await connect(option)
      option.provider.on?.('accountsChanged', (accounts: string[]) => {
        if (state.wallet?.provider !== option.provider) return
        if (!state.busy) state.notice = undefined
        state.wallet = accounts.length ? { ...state.wallet, account: getAddress(accounts[0]) } : undefined
        render()
      })
      state.notice = undefined
    } catch (error) {
      state.notice = { kind: 'error', text: messageOf(error) }
    }
    render()
  }
  const file = h('input', { type: 'file', id: 'key-file', accept: '.json', disabled: state.busy })
  file.onchange = () => void chooseKeyFile(file.files?.[0])
  const remember = h('input', {
    type: 'checkbox',
    id: 'remember',
    checked: localStorage.getItem(KEY_FILE_KEY) !== null,
    disabled: state.busy,
  })
  remember.onchange = () => {
    if (remember.checked && keystore) localStorage.setItem(KEY_FILE_KEY, JSON.stringify(keystore))
    else localStorage.removeItem(KEY_FILE_KEY)
  }

  return h(
    'section',
    { className: 'identity' },
    h(
      'div',
      { className: 'card' },
      h('h2', {}, 'Ethereum wallet'),
      wallet
        ? h('p', { id: 'wallet' }, `${formatAccount(record, wallet.account)}`)
        : h('p', { className: 'muted' }, wallets.length ? 'Approves in the conventional multisig, and pays for PQ approvals.' : 'No browser wallet found.'),
      !wallet &&
        h(
          'p',
          {},
          ...wallets.map((w) => h('button', { onclick: connectTo(w), disabled: state.busy }, `Connect ${w.name}`)),
        ),
    ),
    h(
      'div',
      { className: 'card' },
      h('h2', {}, 'PQ key'),
      keystore
        ? h('p', { id: 'key' }, member ? `${member.name}, ${member.pqAccount}` : `"${keystore.name}" belongs to no member of this DAO.`)
        : h('p', { className: 'muted' }, 'Choose your .keystore.json file. Create it with "pq key new". This page never asks for a recovery phrase.'),
      h('label', { className: 'file' }, keystore ? 'Use another key file ' : 'Key file ', file),
      keystore && h('label', { className: 'check' }, remember, 'Remember the encrypted file in this browser'),
    ),
  )
}

function viewList() {
  const { list, listError } = state
  return h(
    'section',
    {},
    h('h2', {}, 'Proposals'),
    viewNotice(),
    listError && h('p', { className: 'notice error' }, listError),
    !list && !listError && h('p', { className: 'muted' }, 'Loading…'),
    list?.length === 0 && h('p', { className: 'muted' }, 'No proposals yet.'),
    h(
      'ul',
      { className: 'proposals' },
      ...(list ?? []).map((p) =>
        h(
          'li',
          {},
          h(
            'a',
            { href: `#${formatId(p.id)}`, className: 'card' },
            h('span', { className: `badge ${p.state}` }, STATE_TEXT[p.state]),
            h('code', {}, formatId(p.id)),
            h('span', { className: 'muted' }, `By ${formatAccount(record, p.creator)}, in block ${p.block}`),
          ),
        ),
      ),
    ),
  )
}

function viewSelected() {
  const { proposal: p, proposalError, id } = state
  const back = state.request
    ? h('p', { id: 'asked' }, `${new URL(APP_ORIGIN).host} asks for your approval with the PQ key.`)
    : h('p', {}, h('a', { href: '#' }, '← All proposals'))
  const title = h('h2', {}, 'Proposal ', h('code', {}, formatId(id!)))
  if (proposalError) return h('section', {}, back, title, viewNotice(), h('p', { className: 'notice error' }, proposalError))
  if (!p) return h('section', {}, back, title, h('p', { className: 'muted' }, 'Loading and checking…'))

  const facts: [string, string][] = [
    ['Created by', `${formatAccount(record, p.creator)}, in block ${p.block}`],
    ...(isOpen(p)
      ? ([
          ['Approve until', formatTime(p.pq.closes)],
          ['Execute until', formatTime(p.expires)],
        ] as [string, string][])
      : []),
    ['Conventional multisig', formatApprovals(p.conventional)],
    ['PQ multisig', formatApprovals(p.pq)],
    ['Metadata, written by the proposer', p.metadata === '0x' ? 'none' : hexToString(p.metadata)],
  ]
  return h(
    'section',
    {},
    back,
    title,
    h('p', {}, h('span', { id: 'state', className: `badge ${p.state}` }, STATE_TEXT[p.state])),
    h('dl', {}, ...facts.flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value)])),
    h('h3', {}, isOpen(p) ? 'The DAO would do this, in order' : 'What the DAO was asked to do, in order'),
    p.actions.length === 0 && h('p', {}, 'Nothing: there are no actions.'),
    h(
      'ol',
      { className: 'actions' },
      ...p.review.actions.map(({ title, details }) =>
        h('li', { className: 'card' }, h('strong', {}, title), ...details.map((d) => h('div', { className: 'detail' }, d))),
      ),
    ),
    ...p.review.warnings.map((w) => h('p', { className: 'notice warning' }, h('strong', {}, 'Warning: '), w)),
    isOpen(p) &&
      h(
        'p',
        { className: 'muted' },
        'The IDs were recomputed here from these actions, so an approval covers exactly them. Approval counts and some warnings rely on the RPC.',
      ),
    isOpen(p) && viewDecision(p),
    viewNotice(),
  )
}

function viewDecision(p: Proposal) {
  const { wallet, keystore, busy } = state
  const now = Date.now() / 1000
  const closed = now > p.pq.closes ? 'The time to approve is over.' : ''
  const member = wallet && record.members.find((m) => isAddressEqual(m.eoa, wallet.account))
  const pqMember = keystore && record.members.find((m) => m.pqPublicKey === keystore.publicKey)
  const fromApp = state.request?.kind === 'transaction' ? (state.request.from as Address) : undefined
  const mustRead = p.review.warnings.length > 0
  const blocked = busy || (mustRead && !state.acknowledged)

  // Former members can still approve older proposals, but this page only knows those in the record.
  const why = !wallet
    ? 'Connect your wallet first.'
    : closed || (!member ? "The connected account isn't a member." : '') || (p.conventional.approvedBy.includes(member!) ? 'You have approved.' : '')
  const whyPQ =
    closed ||
    (!keystore ? 'Choose your key file first.' : '') ||
    (!pqMember ? 'This key belongs to no member.' : '') ||
    (p.pq.approvedBy.includes(pqMember!) ? 'You have approved.' : '') ||
    (fromApp && !isAddressEqual(pqMember!.pqAccount, fromApp) ? `The app is connected to ${formatAccount(record, fromApp)}. Choose that key file, or reconnect the app.` : '') ||
    (!wallet ? 'Connect a wallet to submit it. Any account without code will do, and only pays the gas.' : '')

  const password = h('input', { type: 'password', id: 'password', placeholder: 'Password of the key file', autocomplete: 'off', disabled: busy })
  const approvePQ = h('form', { className: 'inline' }, password, h('button', { id: 'approve-pq', disabled: blocked }, 'Approve with PQ key'))
  approvePQ.onsubmit = (event) => {
    event.preventDefault()
    const typed = password.value
    password.value = ''
    if (typed) void approveWithPQKey(wallet!, keystore!, p, typed)
  }
  const acknowledge = h('input', { type: 'checkbox', id: 'acknowledge', checked: state.acknowledged, disabled: busy })
  acknowledge.onchange = () => {
    state.acknowledged = acknowledge.checked
    render()
  }

  return h(
    'div',
    { className: 'decision' },
    mustRead && h('label', { className: 'check' }, acknowledge, 'I have read the warnings'),
    h(
      'div',
      { className: 'card' },
      h('h3', {}, 'Conventional multisig'),
      why
        ? h('p', { className: 'muted' }, why)
        : h('button', { id: 'approve', disabled: blocked, onclick: () => void approveWithWallet(wallet!, p) }, 'Approve with wallet'),
    ),
    h('div', { className: 'card' }, h('h3', {}, 'PQ multisig'), whyPQ ? h('p', { className: 'muted' }, whyPQ) : approvePQ),
    p.state === 'ready' &&
      h(
        'div',
        { className: 'card' },
        h('h3', {}, 'Both multisigs have approved'),
        wallet
          ? h('button', { id: 'execute', disabled: blocked, onclick: () => void execute(wallet, p) }, 'Execute')
          : h('p', { className: 'muted' }, 'Connect any wallet to execute it.'),
      ),
  )
}

const viewNotice = () =>
  state.notice && h('p', { id: 'notice', className: `notice ${state.notice.kind}`, role: 'status' }, state.notice.text)

function viewSettings(open: boolean) {
  const url = h('input', { type: 'url', id: 'rpc', value: state.rpcUrl, disabled: state.busy })
  const form = h('form', { className: 'inline' }, url, h('button', { disabled: state.busy }, 'Use'))
  form.onsubmit = (event) => {
    event.preventDefault()
    setRpc(url.value)
  }
  return h(
    'details',
    { id: 'settings', open },
    h('summary', {}, 'RPC'),
    h('p', { className: 'muted' }, 'Where this page reads the chain. Use your own node if you can.'),
    form,
  )
}

// ---------------------------------------------------------------- start

if (window.top !== window.self) {
  // Another site could place its own page over ours and trick users into clicking.
  document.getElementById('app')!.textContent = "This page doesn't work inside another page."
} else {
  watchWallets((wallets) => {
    state.wallets = wallets
    render()
  })
  window.addEventListener('hashchange', () => void loadSelected())
  render()
  void reload()
}
