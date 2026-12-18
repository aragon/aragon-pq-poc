import { parseArgs } from 'node:util'
import { createPublicClient, http } from 'viem'
import { newKey, showKey } from './key.ts'
import * as proposal from './proposal.ts'
import { castWallet } from './send.ts'
import { realTerminal } from './terminal.ts'

const USAGE = `Usage:
  pq key new <name>.keystore.json [--index <n>]
                                    derive a PQ key from your Ethereum wallet's recovery phrase,
                                    for account number n (default 0, the wallet's first account)
  pq key show <name>.keystore.json  show the public key and account address

  pq proposal list <record.json>
  pq proposal show <record.json> <id>
  pq proposal create <record.json> <actions.json> [--metadata <text>] [--slow] <wallet>
  pq proposal change-members <record.json> --new-record <file> <changes> <wallet>
  pq proposal approve <record.json> <id> <wallet>
  pq proposal execute <record.json> <id> <wallet>

Only in a setup with a slow path, for proposals created with --slow. They need the conventional multisig
only, and then wait out a delay:
  pq proposal advance <record.json> <id> <wallet>   start the delay of an approved proposal
  pq proposal cancel <record.json> <id> <wallet>    stop it, as a conventional member

<record.json> is the deployment record. Proposal commands also need --rpc-url <url>, or ETH_RPC_URL.

<wallet> is the Ethereum account that sends the transaction, used through Foundry's cast:
  --account <name> | --ledger | --trezor | --keystore <file> | --private-key <test key>
  optionally with --password-file or --mnemonic-derivation-path
Add --pq-key <name>.keystore.json to approve, create or change-members to act with your PQ key. The
Ethereum account then only pays the gas. It can be anyone's, as long as it has no code.

<actions.json> is a list like [{"to": "0x...", "value": "0", "data": "0x..."}], with value in wei.

<changes> apply to both multisigs. Use at least one, and repeat --add and --remove as needed:
  --add <name>:<EOA>:<PQ public key>   --remove <name>
  --conventional-threshold <n>         --pq-threshold <n>

Passwords and recovery phrases are only ever asked for, never passed as arguments.`

class UsageError extends Error {}

const text = { type: 'string' } as const
const flag = { type: 'boolean' } as const

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { ...flag, short: 'h' },
        index: text,
        'rpc-url': text,
        'pq-key': text,
        metadata: text,
        slow: flag,
        add: { ...text, multiple: true },
        remove: { ...text, multiple: true },
        'conventional-threshold': text,
        'pq-threshold': text,
        'new-record': text,
        account: text,
        ledger: flag,
        trezor: flag,
        keystore: text,
        'private-key': text,
        'password-file': text,
        'mnemonic-derivation-path': text,
      },
    })
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}

type Options = ReturnType<typeof parse>['values']
type Option = keyof Options

/** Passed on to cast under the same names. */
const WALLETS: Option[] = ['account', 'ledger', 'trezor', 'keystore', 'private-key']
const WALLET: Option[] = [...WALLETS, 'password-file', 'mnemonic-derivation-path']

/** How many arguments follow the command, and which options it takes. */
const COMMANDS: Record<string, { args: number; options: Option[]; run(args: string[], o: Options): Promise<unknown> }> = {
  'key new': { args: 1, options: ['index'], run: ([path], o) => newKey(realTerminal(), path, accountIndex(o)) },
  'key show': { args: 1, options: [], run: ([path]) => showKey(realTerminal(), path) },
  'proposal list': { args: 1, options: ['rpc-url'], run: async ([r], o) => proposal.list(await context(r, o)) },
  'proposal show': {
    args: 2,
    options: ['rpc-url'],
    run: async ([r, id], o) => proposal.show(await context(r, o), proposal.parseId(id)),
  },
  'proposal create': {
    args: 2,
    options: ['rpc-url', 'pq-key', 'metadata', 'slow', ...WALLET],
    run: async ([r, file], o) =>
      proposal.create(await context(r, o), sender(o), {
        actions: await proposal.readActions(file),
        metadata: proposal.textMetadata(o.metadata ?? ''),
        slow: o.slow,
      }),
  },
  'proposal change-members': {
    args: 1,
    options: ['rpc-url', 'pq-key', 'add', 'remove', 'conventional-threshold', 'pq-threshold', 'new-record', ...WALLET],
    run: async ([r], o) => {
      if (!o['new-record']) throw new UsageError('--new-record is missing')
      return proposal.changeMembers(await context(r, o), sender(o), {
        add: o.add ?? [],
        remove: o.remove ?? [],
        conventionalThreshold: o['conventional-threshold'],
        pqThreshold: o['pq-threshold'],
        newRecord: o['new-record'],
      })
    },
  },
  'proposal approve': {
    args: 2,
    options: ['rpc-url', 'pq-key', ...WALLET],
    run: async ([r, id], o) => proposal.approve(await context(r, o), sender(o), proposal.parseId(id)),
  },
  'proposal advance': {
    args: 2,
    options: ['rpc-url', ...WALLET],
    run: async ([r, id], o) => proposal.advance(await context(r, o), sender(o).wallet, proposal.parseId(id)),
  },
  'proposal cancel': {
    args: 2,
    options: ['rpc-url', ...WALLET],
    run: async ([r, id], o) => proposal.cancel(await context(r, o), sender(o).wallet, proposal.parseId(id)),
  },
  'proposal execute': {
    args: 2,
    options: ['rpc-url', ...WALLET],
    run: async ([r, id], o) => proposal.execute(await context(r, o), sender(o).wallet, proposal.parseId(id)),
  },
}

async function context(recordPath: string, o: Options): Promise<proposal.Context> {
  const client = createPublicClient({ transport: http(rpcUrl(o)), pollingInterval: 2_000 })
  return { terminal: realTerminal(), client, record: await proposal.readRecord(recordPath) }
}

function accountIndex({ index = '0' }: Options): number {
  if (!/^\d{1,9}$/.test(index)) throw new UsageError('--index must be an account number, starting at 0')
  return Number(index)
}

function rpcUrl(o: Options): string {
  const url = o['rpc-url'] ?? process.env.ETH_RPC_URL
  if (!url) throw new UsageError('--rpc-url or ETH_RPC_URL is missing')
  return url
}

function sender(o: Options): proposal.Sender {
  if (WALLETS.filter((name) => name in o).length !== 1) {
    throw new UsageError('choose one wallet, e.g. --account <name> or --ledger')
  }
  const flags = WALLET.filter((name) => name in o).flatMap((name) => [`--${name}`, ...(o[name] === true ? [] : [String(o[name])])])
  return { wallet: castWallet(rpcUrl(o), flags), pqKey: o['pq-key'] }
}

async function main() {
  const { values, positionals } = parse(process.argv.slice(2))
  if (values.help) return console.log(USAGE)
  const [group, name, ...args] = positionals
  const command = Object.hasOwn(COMMANDS, `${group} ${name}`) ? COMMANDS[`${group} ${name}`] : undefined
  if (!command || args.length !== command.args) throw new UsageError(USAGE)
  const extra = (Object.keys(values) as Option[]).find((option) => !command.options.includes(option))
  if (extra) throw new UsageError(`pq ${group} ${name} doesn't take --${extra}`)
  await command.run(args, values)
}

try {
  await main()
} catch (error) {
  const isUsage = error instanceof UsageError
  // viem puts a one-line version of its long messages in shortMessage.
  const { shortMessage, message } = error as Error & { shortMessage?: string }
  console.error(message === USAGE ? USAGE : `Error: ${shortMessage ?? message}`)
  process.exitCode = isUsage ? 2 : 1
}
