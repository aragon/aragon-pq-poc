# Working on this repo

A proof of concept of multisig governance where every action needs approval from both an ECDSA multisig and a post-quantum (PQ) one, the "PQ approver". An optional slow path lets the ECDSA multisig act alone after a delay. Read [README.md](README.md) first: it covers the design, the security requirements (R1 to R9), the commands and the layout. [docs/pq-aragon.md](docs/pq-aragon.md) explains why this design was chosen. This file holds what you need to change the code safely.

## Commands

```sh
make test      # type check, TypeScript tests, contract tests on a Sepolia fork
make e2e       # full flow on a local node: CLI, web page and extension. Prints gas
make test-ts   # TypeScript only
make pq-config # regenerate config/pq-account.json after changing the PQ account or its factory
forge test --match-test <name>
node --test packages/core/test/phrase.test.ts
bash .devcontainer/smoke.sh   # is the container's toolchain working?
```

Run `make test` after any change. Also run `make e2e` after changing the CLI, web page, extension, scripts or transactions.

## Rules that keep the setup secure

- **PQ accounts stay immutable.** Don't add upgrades, key rotation or a recovery key. Whoever breaks leanSPHINCS could use them to lock members out and freeze governance. Keep `src/pq-account` as close to upstream as possible; see [its README](src/pq-account/README.md).
- **No ECDSA-only way around the PQ multisig**, including for recovery. The one exception is the slow path, which exists only when the config asks for it and the record declares it. Never turn it on by default, shorten its delay or let anyone but conventional members cancel. Conventional members must be plain EOAs: no Safes, no EIP-7702 delegation, and an address that has sent a transaction, since an unused one could still become a smart wallet.
- **The PQ seed comes from the recovery phrase**, never from an Ethereum private key or signature, which an ECDSA break gives away.
- **Don't change the derivation path**, `m/83696968'/128169'/32'/<index>'`. Members would lose their accounts. Don't move it under `m/44'/60'` either: the last steps there aren't hardened, so one private key and the xpub give the sibling keys. A test pins the result.
- **A PQ signature authorizes an approval and nothing more.** Keep `tryExecution = false`.
- **Signers recompute proposal IDs** and never trust the RPC for what they approve. `loadProposal()` refuses a proposal whose IDs don't match. It hashes the stored actions, which are what would run, not those in the creation event.
- **The web page never asks for a recovery phrase.** A malicious host could then take both keys of every member.
- **Escape text from the chain before showing it:** `printable()` in the CLI, text nodes only on the page.
- **Secrets never go into arguments, logs or the repo**, and never into the repo folder unencrypted. The one exception is the ignored `.env`, for test keys. Use only test keys in the devcontainer, where Claude runs without permission prompts and with network access.
- **New security requirements need a check** in `script/lib/Checker.sol`, plus a test that breaks them on purpose.

Commit, push or deploy to a public network only when asked to.

## Contracts

### Deployment

`GovernanceDeployment` does everything in its constructor, so in one transaction. OSx creates DAOs and plugins with CREATE from shared factories, so over several transactions the simulated addresses could be wrong once broadcast. It creates the DAO without plugins, prepares both multisigs and then SPP, whose install data needs their addresses. Then, in one `dao.execute`:

1. Grant the PluginSetupProcessor (PSP) root on the DAO, apply the three installations and revoke root.
2. Revoke `EXECUTE_PERMISSION` from both multisigs. Aragon's standard setup grants it.
3. Let only SPP create proposals in the multisigs. Aragon's standard setup lets any listed member do so.
4. Revoke the deployment contract's own `EXECUTE_PERMISSION`, last.

With `slowDelay` set, it also prepares and applies a second SPP, the slow path, and in step 3 lets it create proposals in the conventional multisig only. Its first stage is the conventional multisig's approval. Its second has no bodies, `minAdvance` equal to the delay and `cancelable` set. `CANCEL_PERMISSION` on it goes to anyone, under the conventional multisig's `ListedCheckCondition`, so the right to cancel follows that multisig's member list without extra steps. The setup's standard grants let anyone advance and execute.

Install data, ABI-encoded:

- **Multisig:** `(address[] members, (bool onlyListed, uint16 minApprovals), (address target, uint8 operation), bytes metadata)`. The target is `(GlobalExecutor, DelegateCall = 1)`, so a multisig's report reaches SPP with the multisig as `msg.sender`.
- **SPP:** `(bytes metadata, Stage[] stages, Rule[] rules, (address target, uint8 operation))`, with target `(dao, Call = 0)`.
- **SPP rules** decide who can create proposals. An empty list means anyone. Ours is an `OR` over both multisigs' `ListedCheckCondition`, which each `prepareInstallation` returns as `helpers[0]`. See `RuledCondition.sol` in OSx for the encoding.
- **Stage timing** must satisfy `minAdvance < maxAdvance` and `voteDuration < maxAdvance`.

### Proposal IDs

```
sppId  = keccak256(abi.encode(chainid, blockNumber, spp,
           keccak256(abi.encode(actions, metadata, creator))))
bodyId = keccak256(abi.encode(chainid, blockNumber, body,
           keccak256(abi.encode(bodyActions, abi.encode(spp, sppId, stageId)))))
```

`bodyActions` is the single call `spp.reportProposalResult(sppId, stageId, Approval, tryAdvance)`, and `blockNumber` is the creation block. The IDs don't cover `allowFailureMap` or the target config, so read and show those separately.

A slow proposal's IDs use the slow SPP's address, so a proposal can't be mistaken for one on the other path. `pathOf()` finds which SPP holds an ID, and `loadSlowProposal()` verifies it like `loadProposal()` does, including that its delay is the recorded one.

SPP reads each multisig's `hasSucceeded`, so the multisigs' own proposals never need to be executed. A multisig rejects proposals in the block of its last settings change: advance a block after deploying in tests.

### PQ accounts

- ERC-4337 accounts for EntryPoint v0.9. The signature is the raw 7,740-byte leanSPHINCS signature over `userOpHash`, with no type byte. There is no EIP-1271, so accounts can't sign messages.
- The factory's `createAccount(bytes32 publicKey, uint256 salt)` only accepts calls from the EntryPoint's SenderCreator, i.e. through `initCode`. We always use salt 0. The address commits to the key and the code.
- The verifier and factory are deployed through the standard CREATE2 deployer with a zero salt, so their addresses commit to their bytecode.
- `config/pq-account.json` lets the TypeScript code compute account addresses offline. A Forge test fails when it is stale.

### UserOperations

No bundler or paymaster is needed: both gas prices are zero and any EOA calls `EntryPoint.handleOps`.

- **Use a random nonce key** (the upper 192 bits). Whoever breaks leanSPHINCS could use up predictable nonces.
- **If someone else deploys the account first,** rebuild the operation without `initCode`.
- **The submitter must have no code.** EntryPoint v0.9 rejects EIP-7702-delegated EOAs.
- **Check `UserOperationEvent.success`.** `handleOps` can succeed while the inner call fails.
- **Be generous with gas limits.** State creation counts against them: 1M verification gas can't deploy an account. We use 3M for verification and twice the estimate for the call, between 2M and 12M. Keep the sum below 16.7M, the most regular gas a transaction can have.

## TypeScript

- **Node runs the source directly**, with no build step. Use only syntax that can be stripped: no enums or parameter properties.
- **`packages/core` holds reading, reviewing, signing and submitting**, shared by the CLI and the page. It must run in both Node and the browser.
- **Dependencies** are pinned exactly and at least a week old. pnpm adds exceptions to that rule by itself when asked for a newer version: remove them and pick an older version.
- **Ethereum signing is left to `cast send`** in the CLI, so no code here touches an ECDSA key and hardware wallets can work.
- **Signing takes about 0.75 seconds,** and so does unlocking a key file. `@noble/hashes` 2.5.0 cuts that to about 0.2, so it is worth upgrading from 2.4.0.
- **Metadata:** the CLI stores plain text onchain, while the Aragon app expects an IPFS link. Member changes store JSON with the new members' public keys, so reviewers can check that each new PQ address is an immutable account.

### Web page and extension

- No framework and no backend. A content security policy blocks foreign scripts, and signing runs in a Web Worker.
- The connected wallet only sends transactions. All reading goes through the RPC in the page's settings, so wallets don't need to support log queries.
- The page can't create proposals. That stays in the CLI, and so does everything about the slow path.
- The extension offers the PQ account to app.aragon.org as an EIP-6963 wallet. The app sends `approve(id, false)`, which only selects the proposal: our page loads it, checks it and builds the approval itself. The transaction hash goes back once the approval is confirmed, because the transaction can succeed while the approval inside it fails.
- We avoid WalletConnect because its relay needs a Reown project ID and its SDK's licence requires Reown's gateway. It would only be needed for other devices or browsers without extensions.

## Testing

- **Don't take gas figures from Forge.** It leaves out Amsterdam's state gas and reports far too little. Read receipts from anvil, as `make e2e` does.
- **Don't use anvil's default accounts on a fork.** They have EIP-7702 code on Sepolia, so they can't submit UserOperations.
- **`test/SlowPath.t.sol` tests a deployment with a slow path**, and `test/e2e.sh` runs one through the CLI. On anvil, pass the delay with `evm_increaseTime` and mine a block.
- **`test/Timelock.t.sol` tests other settings of the setup:** a slow path added to a running setup, the PQ multisig as the one that stops slow proposals, and a single PQ account or EthLabs' bunker account as the PQ approver. Its record doesn't declare the slow path, so the check rejects it on purpose. Don't carry anything from it into the deployment.
- **The Python signer under `lib/` is for tests only.** It takes the seed on the command line. Our signer is tested against it and its 35 vectors.
- The default RPC is `https://ethereum-sepolia-rpc.publicnode.com`. Its nodes can be a block or two apart, so scripts that read right after a write must wait or retry.
- The container's home folder is lost on rebuild, including `~/.foundry/keystores`.
- In the devcontainer, Node's `cpSync` can leave unreadable files on the mounted repo folder. Use `writeFileSync`.

## Upstream sources

| What | Where |
|---|---|
| Aragon OSx 1.4, including shared code in `src/common/` | [aragon/osx](https://github.com/aragon/osx) at `2c60f12` |
| SPP, release 1 build 3 | [aragon/staged-proposal-processor-plugin](https://github.com/aragon/staged-proposal-processor-plugin), tag `v1.3.0` |
| Multisig, release 1 build 3 | [aragon/multisig-plugin](https://github.com/aragon/multisig-plugin) at `c1b0e04`, under `packages/contracts/src` |
| Aragon addresses in `config/networks/` | [aragon/artifacts-hub](https://github.com/aragon/artifacts-hub), `addresses/<chain ID>.json` |
| leanSPHINCS verifier, upstream account, reference signer | [ethlabs-org/PQAI-Accounts](https://github.com/ethlabs-org/PQAI-Accounts) at `d4d93bc`, a submodule |

- Aragon's contracts are reached through small hand-written interfaces in `src/interfaces`, instead of compiling OSx.
- EthLabs' repo builds as its own Foundry project, because it needs other compiler settings. We deploy its compiled verifier. It also uses OpenZeppelin 5, while Aragon uses 4.9.
