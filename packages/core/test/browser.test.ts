/** Runs the library in Chromium, since members will use it from a web page. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { accountAddress, decryptSeed, fromHex, parseKeystore, toHex } from '../src/index.ts'

const vector = readFileSync(
  new URL('../../../lib/PQAI-Accounts/signers/leansphincs-ethlib/vectors/sign/sign_known_answer/data.yaml', import.meta.url),
  'utf8',
)
const field = (name: string) => vector.match(new RegExp(`${name}: '(0x[0-9a-f]+)'`))![1]

test('signs and encrypts in Chromium', async () => {
  const bundle = await build({
    entryPoints: [new URL('../src/index.ts', import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'pq',
    platform: 'browser',
  })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    // WebCrypto needs a secure context, which localhost is.
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })

    const result = await page.evaluate(
      async ({ seed, message }) => {
        const pq = (globalThis as any).pq
        const keystore = await pq.encryptSeed(pq.fromHex(seed), 'alice', 'browser password')
        const key = await pq.unlock(keystore, 'browser password')
        const start = performance.now()
        const signature = pq.toHex(key.sign(pq.fromHex(message)))
        return {
          signature,
          milliseconds: performance.now() - start,
          keystore: JSON.stringify(keystore),
          address: pq.accountAddress(key.publicKey),
        }
      },
      { seed: field('seed'), message: field('message') },
    )

    console.log(`signing in Chromium took ${result.milliseconds.toFixed(0)} ms`)
    assert.equal(result.signature, field('output'))
    // A key file from the browser works in Node.
    const keystore = parseKeystore(result.keystore)
    assert.equal(toHex(await decryptSeed(keystore, 'browser password')), field('seed'))
    assert.equal(result.address, accountAddress(fromHex(keystore.publicKey)))
  } finally {
    await browser.close()
  }
})
