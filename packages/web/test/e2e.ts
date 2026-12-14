/**
 * Approves and executes a proposal in Chromium, with a fake wallet in front of a local node. Run by
 * test/e2e.sh: e2e.ts <record.json> <rpc url> <folder with key files> <password> <proposal id> <screenshots>
 *
 * Expects an open proposal with HTML in its metadata and one PQ approval, by dave.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { loadProposal, multisigAbi, parseRecord } from '@pq-aragon/core'
import { type BrowserContext, chromium, type Page } from 'playwright'
import { createPublicClient, encodeFunctionData, http } from 'viem'

const [recordPath, rpcUrl, keys, password, id, screenshots] = process.argv.slice(2)
const record = parseRecord(readFileSync(recordPath, 'utf8'))
const [alice, bob] = record.members
const DELEGATED = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' // has code on this node, see e2e.sh


const scratch = mkdtempSync(join(tmpdir(), 'pq-web-'))
const dist = join(scratch, 'dist')
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((request, response) => {
  if (request.headers.host?.startsWith('localhost')) return void response.end('<!doctype html><title>App</title>')
  const name = new URL(request.url!, 'http://x').pathname.slice(1) || 'index.html'
  response.setHeader('content-type', TYPES[extname(name)] ?? 'text/plain').end(readFileSync(join(dist, name)))
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address() as AddressInfo
const SITE = `http://127.0.0.1:${port}`
// The same server under another name, and so another origin, plays the Aragon app.
const APP = `http://localhost:${port}`
const buildOptions = ['--rpc-url', rpcUrl, '--outdir', dist, '--page-url', SITE, '--app-url', APP]
execFileSync('node', [new URL('../build.ts', import.meta.url).pathname, recordPath, ...buildOptions])

/** A wallet that signs whatever it is asked to, for an account the test chooses. */
function fakeWallet({ rpcUrl, account }: { rpcUrl: string; account: string }) {
  const rpc = async (method: string, params: unknown[]) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    const { result, error } = await (await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).json()
    if (error) throw new Error(error.message)
    return result
  }
  let current = account
  let chain = '0x1'
  const listeners: ((accounts: string[]) => void)[] = []
  const provider = {
    on: (event: string, listener: (accounts: string[]) => void) => void (event === 'accountsChanged' && listeners.push(listener)),
    async request({ method, params = [] }: { method: string; params?: any[] }) {
      if (method === 'eth_requestAccounts') return [current]
      if (method === 'eth_chainId') return chain
      if (method === 'wallet_switchEthereumChain') return void (chain = params[0].chainId)
      if (method !== 'eth_sendTransaction') throw new Error(`the page shouldn't call ${method}`)
      if (chain === '0x1') throw new Error('sent on the wrong chain')
      await rpc('anvil_impersonateAccount', [params[0].from])
      return rpc(method, params)
    },
  }
  Object.assign(window, { switchAccount: (a: string) => ((current = a), listeners.forEach((l) => l([a]))) })
  const announce = () =>
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid: '1', name: 'Test Wallet' }, provider } }))
  window.addEventListener('eip6963:requestProvider', announce)
}

const browser = await chromium.launch()
const problems: string[] = []
let latest: Page | undefined

async function open(path: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 1200 } })
  await context.addInitScript(fakeWallet, { rpcUrl, account: alice.eoa })
  const page = (latest = await context.newPage())
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
  page.on('dialog', () => problems.push('the metadata ran as code'))
  await page.goto(`${SITE}/${path}`)
  return page
}

const notice = async (page: Page, pattern: RegExp) => {
  const start = Date.now()
  for (;;) {
    const text = (await page.locator('#notice').count()) ? await page.locator('#notice').innerText() : ''
    if (pattern.test(text)) return
    assert.ok(Date.now() - start < 60_000, `expected ${pattern}, the page says "${text}"`)
    await page.waitForTimeout(100)
  }
}
const switchTo = (page: Page, account: string) => page.evaluate((a) => (window as any).switchAccount(a), account)

/** The real extension, in a page that uses it like the Aragon app does. */
async function testExtension() {
  const client = createPublicClient({ transport: http(rpcUrl) })
  const proposal = await loadProposal(client, record, BigInt(id))
  const approve = encodeFunctionData({ abi: multisigAbi, functionName: 'approve', args: [proposal.pq.id, false] })

  const extension = `${dist}-extension`
  const context: BrowserContext = await chromium.launchPersistentContext(join(scratch, 'profile'), {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    await context.addInitScript(`if (location.origin === '${SITE}') (${fakeWallet})(${JSON.stringify({ rpcUrl, account: alice.eoa })})`)
    const app = await context.newPage()
    latest = app
    await app.goto(APP)
    const wallet = (method: string, params: unknown[] = []) =>
      app.evaluate(
        async ({ method, params }) => {
          const provider = await new Promise<any>((resolve) => {
            const onAnnounce = (event: Event) => {
              const { info, provider } = (event as CustomEvent).detail
              if (info.name === 'PQ account') resolve(provider)
            }
            window.addEventListener('eip6963:announceProvider', onAnnounce)
            window.dispatchEvent(new Event('eip6963:requestProvider'))
          })
          return provider.request({ method, params }).catch((error: any) => ({ code: error.code, message: error.message }))
        },
        { method, params },
      )
    /** Starts a request that opens our page. */
    const ask = async (method: string, params: unknown[] = []) => {
      const opened = context.waitForEvent('page')
      const answer = wallet(method, params)
      const page = (latest = await opened)
      return { answer, page }
    }

    assert.deepEqual(await wallet('eth_accounts'), [])
    const connecting = await ask('eth_requestAccounts')
    await connecting.page.locator('#key-file').setInputFiles(join(keys, 'bob.keystore.json'))
    await connecting.page.locator('#remember').check()
    await connecting.page.getByRole('button', { name: 'Connect as bob' }).click()
    assert.deepEqual(await connecting.answer, [bob.pqAccount])
    await connecting.page.close()
    assert.equal(Number(await wallet('eth_chainId')), record.chainId)
    assert.equal(((await wallet('personal_sign')) as any).code, 4200)
    assert.equal(((await wallet('wallet_switchEthereumChain', [{ chainId: '0x1' }])) as any).code, 4902)

    const transaction = (to: string, data: string) => [{ from: bob.pqAccount, to, data }]

    // Anything but an approval is refused, and closing the window declines.
    const other = await ask('eth_sendTransaction', transaction(record.spp, '0x12345678'))
    await other.page.getByText('something else than a PQ approval').waitFor()
    await other.page.close()
    assert.equal(((await other.answer) as any).code, 4001)

    const approving = await ask('eth_sendTransaction', transaction(record.pqMultisig, approve))
    await approving.page.locator('#asked').waitFor()
    await approving.page.getByRole('button', { name: 'Connect Test Wallet' }).click()
    await approving.page.locator('#password').fill(password)
    if (screenshots) await approving.page.screenshot({ path: join(screenshots, 'extension.png'), fullPage: true })
    await approving.page.locator('#approve-pq').click()
    await notice(approving.page, /go back to the Aragon app/)
    const hash = (await approving.answer) as `0x${string}`
    const { logs } = await client.getTransactionReceipt({ hash })
    assert.ok(logs.some((log) => log.address === record.pqMultisig.toLowerCase()), 'the app got the approval transaction')
    assert.ok((await loadProposal(client, record, BigInt(id))).pq.approvedBy.includes(bob))
  } finally {
    await context.close()
  }
}

try {
  await testExtension()
  const page = await open('')
  await page.locator(`a[href="#${id}"]`).click()
  await page.locator('#state').waitFor()

  // The proposer's HTML is shown as text, and nothing in it ran.
  assert.equal(await page.locator('dd img').count(), 0)
  assert.match(await page.locator('dl').innerText(), /<img src=x onerror=/)
  assert.equal(await page.locator('#approve').count(), 0, "can't approve before connecting")

  await page.getByRole('button', { name: 'Connect Test Wallet' }).click()
  await page.locator('#approve').click()
  await notice(page, /Approved in the conventional multisig/)
  assert.equal(await page.locator('#approve').count(), 0, "can't approve twice")

  // Alice's PQ key, with another account paying
  await page.locator('#key-file').setInputFiles(join(keys, 'alice.keystore.json'))
  await page.locator('#remember').check()
  const approvePQ = async (typed: string) => {
    await page.locator('#password').fill(typed)
    await page.locator('#approve-pq').click()
  }
  await approvePQ('not the password')
  await notice(page, /Wrong password/)
  assert.equal(await page.locator('#password').inputValue(), '', 'the password was left in the page')
  await switchTo(page, DELEGATED)
  await approvePQ(password)
  await notice(page, /has code/)
  await switchTo(page, bob.eoa)
  if (screenshots) await page.screenshot({ path: join(screenshots, 'approve.png'), fullPage: true })
  await approvePQ(password)
  await notice(page, /Approved in the PQ multisig/)
  assert.match(await page.locator('dl').innerText(), /3 of 2 approvals \(alice, bob, dave\)/)
  assert.equal(await page.locator('#execute').count(), 0)

  await page.locator('#approve').click()
  await notice(page, /Approved in the conventional multisig/)
  await page.locator('#execute').click()
  await notice(page, /Executed/)
  assert.equal(await page.locator('#state').innerText(), 'executed')

  // The encrypted key file survives a reload; the password was never stored.
  await page.reload()
  assert.match(await page.locator('#key').innerText(), /alice/)
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(password))
  await page.locator('#remember').uncheck()
  assert.equal(await page.evaluate(() => localStorage.length), 0)

  await page.goto(`${SITE}/#0x05`)
  await page.getByText('No such proposal').waitFor()
  if (screenshots) {
    await page.getByText('All proposals').click()
    await page.locator('.proposals').waitFor()
    await page.screenshot({ path: join(screenshots, 'list.png'), fullPage: true })
  }

  assert.deepEqual(problems, [])
} catch (error) {
  console.error('The page said:', await latest?.locator('body').innerText(), problems)
  throw error
} finally {
  await browser.close()
  server.close()
  rmSync(scratch, { recursive: true })
}
