/**
 * Builds the page for one DAO into packages/web/dist: static files with the deployment record inside.
 * Also builds the browser extension that offers PQ accounts to the Aragon app, into dist-extension/.
 *
 *   node packages/web/build.ts <record.json> [--rpc-url <url>] [--page-url <url>] [--serve]
 *
 * The RPC URL becomes the default and is public, so don't use one with a secret API key. The page URL is
 * where the extension will find the page, by default `make web-serve`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { build as esbuild, context } from 'esbuild'
import { parseRecord } from '@pq-aragon/core'

const PUBLIC_RPCS: Record<number, string> = { 11155111: 'https://ethereum-sepolia-rpc.publicnode.com' }
const PORT = 5173
const ARAGON_APP = 'https://app.aragon.org'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'rpc-url': { type: 'string' }, 'page-url': { type: 'string' }, 'app-url': { type: 'string' }, outdir: { type: 'string' }, serve: { type: 'boolean' },
  },
})
if (positionals.length !== 1) throw new Error('usage: build.ts <record.json> [--rpc-url <url>] [--outdir <folder>] [--serve]')
const record = parseRecord(readFileSync(positionals[0], 'utf8'))

const here = (path: string) => new URL(path, import.meta.url).pathname
const outdir = values.outdir ?? here('dist')
mkdirSync(outdir, { recursive: true })
for (const file of ['index.html', 'style.css']) writeFileSync(`${outdir}/${file}`, readFileSync(here(file)))

const pageUrl = new URL(values['page-url'] ?? `http://localhost:${PORT}/`)
const appUrl = new URL(values['app-url'] ?? ARAGON_APP) // another one only in tests

const extension = `${outdir}-extension`
mkdirSync(extension, { recursive: true })
await esbuild({
  entryPoints: [here('extension/provider.ts')],
  outdir: extension,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  define: { PAGE_URL: JSON.stringify(pageUrl.href), CHAIN_ID: JSON.stringify(`0x${record.chainId.toString(16)}`) },
})
const manifest = {
  manifest_version: 3,
  name: 'PQ account for the Aragon app',
  version: '0.1',
  description: `Approve proposals on ${appUrl.host} with a post-quantum key. Signing happens on ${pageUrl.host}.`,
  // No permissions: it adds one script to one site.
  content_scripts: [
    {
      matches: [`${appUrl.protocol}//${appUrl.hostname}/*`],
      js: ['provider.js'],
      run_at: 'document_start',
      world: 'MAIN',
    },
  ],
}
writeFileSync(`${extension}/manifest.json`, JSON.stringify(manifest, null, 2))

const build = await context({
  entryPoints: [here('src/main.ts'), here('src/worker.ts')],
  outdir,
  bundle: true,
  minify: !values.serve,
  format: 'esm',
  target: 'es2022',
  define: {
    RECORD: JSON.stringify(JSON.stringify(record)),
    APP_ORIGIN: JSON.stringify(appUrl.origin),
    DEFAULT_RPC: JSON.stringify(values['rpc-url'] ?? PUBLIC_RPCS[record.chainId] ?? ''),
  },
})
await build.rebuild()
if (values.serve) {
  await build.watch()
  await build.serve({ servedir: outdir, host: '127.0.0.1', port: PORT })
  console.log(`Serving the DAO ${record.dao} on http://localhost:${PORT}`)
} else {
  await build.dispose()
  console.log(`Built the page for the DAO ${record.dao} in ${outdir}`)
}
console.log(`The browser extension for ${appUrl.host} is in ${extension}`)
