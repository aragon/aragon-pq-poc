# Post-quantum governance on Aragon OSx

A proof of concept of multisig governance that stays safe if either ECDSA or a post-quantum (PQ) signature scheme is broken. Every action needs two approvals:

- the **conventional multisig**, whose members are ordinary Ethereum accounts;
- the **PQ multisig**, with the same people, each represented by a smart account that only a PQ key controls.

Both are standard Aragon Multisigs (audited and used in production since 2023). Aragon's Staged Proposal Processor (SPP) combines them and is the only contract that can execute on Aragon's DAO contract, which holds the assets and permissions. It is meant for the [transition period](#trust-assumptions-and-limits), until Ethereum has its own PQ accounts. An attacker has to break both schemes to pass an action. Breaking one isn't enough to block governance either, which takes [immutable PQ accounts](#why-the-pq-accounts-are-immutable).

```mermaid
flowchart LR
    E["Members' EOAs<br/>ECDSA"] --> C["Conventional multisig<br/>2 of 3"]
    P["Members' PQ accounts<br/>leanSPHINCS, immutable"] --> Q["PQ multisig<br/>2 of 3"]
    C -->|approval| S["SPP<br/>needs both"]
    Q -->|approval| S
    S -->|execute| D["DAO contract"]
```

[docs/pq-aragon.md](docs/pq-aragon.md) explains why and describes the settings. [docs/sepolia.md](docs/sepolia.md) has the live deployment and its runbook. [CLAUDE.md](CLAUDE.md) has the technical notes for changing the code, for people and coding agents alike.

> **Not for production.** The PQ verifier comes from [EthLabs' prototype](https://github.com/ethlabs-org/PQAI-Accounts), and the PQ account is our modified copy of theirs. Both are unaudited, and so is the rest of this repo, including its own PQ signer. A [test deployment runs on Sepolia](docs/sepolia.md).

## Where this fits

The design is one structure with up to two ways to execute. [docs/pq-aragon.md](docs/pq-aragon.md#the-setup) describes it, and [docs/options-tree.md](docs/options-tree.md) helps to choose its settings.

- **Fast path:** the ECDSA multisig and a **PQ approver** both approve, and the action executes at once.
- **Slow path, optional:** the ECDSA multisig approves alone. The proposal then waits out a delay, in which it can be cancelled.

| Setting | Choices | In this repo |
|---|---|---|
| The slow path | None, so that forged ECDSA approvals can't pass anything. Or one, so that the ECDSA multisig can still act when the PQ approver can't, while forged proposals have to be cancelled in time | **None by default.** [Optional](#slow-path) at deployment |
| The PQ approver | A PQ multisig of all members, an account of a few members, or a service. Without a slow path it has to be the first, because it can block everything | **The PQ multisig**, with the same members as the ECDSA one. A lighter one is only [tested](test/Timelock.t.sol) |
| The PQ approver's accounts | The immutable PQ account built here, or a lighter "bunker" account that uses each ECDSA key once. The latter only with a slow path | **The immutable PQ account** |
| Who can cancel a slow proposal | The ECDSA multisig's members, or the PQ approver | **Each member of the ECDSA multisig** |

Without a slow path, this is the **double multisig**, which the rest of this page describes first. With one, it is also known as a timelock with a PQ accelerator.

## Why the PQ accounts are immutable

The setup relies on one fact: breaking a signature scheme lets an attacker sign, but doesn't stop the real members from signing. For an EOA that's always true. **For a typical smart account it isn't.** A single forged signature can rotate the account's key or upgrade it to a dead contract. With enough PQ members locked out, the PQ multisig can never approve anything again, and replacing it needs its own approval. Governance would be frozen for good, even though the attacker can't execute anything.

EthLabs' accounts have both functions, so we use [a local copy without them](src/pq-account/README.md). It is small to review: [the diff](src/pq-account/upstream.patch) only removes code, and `make test` fails if the copy differs from upstream in any other way. [Tests](test/ForgedSignatures.t.sol) run the attack against both versions.

As a consequence, **members can't rotate a PQ key themselves**. A new key means a new account, and a proposal that both multisigs approve swaps the member's address.

**A PQ account is a multisig member and nothing else.** Its key can make it call any contract, so it must hold no assets and have no other role.

The same reasoning applies to the conventional multisig: **its members must be plain EOAs.** That means no Safes or other smart accounts, and no EIP-7702 delegation, which lets other keys act for the account. Unlike a PQ account, an EOA can't be locked in that state. Each member is responsible for keeping theirs plain, and the [check](#check) reports any that isn't.

## Quick start

Open the repo in its devcontainer, or install Foundry, Node 24, pnpm, Python 3 with `pycryptodome`, `jq` and `make`. The TypeScript tests also need Playwright's Chromium. Then:

```sh
git submodule update --init --recursive
pnpm install
make test   # contract, checker, signer and command-line tool tests
make e2e    # the whole flow on a local node, with the command line and the web page
```

Both use a public RPC. Set `SEPOLIA_RPC_URL` if it rate-limits you.

## Create a PQ key

Your PQ key comes from a recovery phrase. Which one depends on your Ethereum wallet:

- **Software wallet:** use the wallet's own phrase, so there is nothing new to back up.
- **Hardware wallet:** use a separate, new phrase and back it up like the first. Never type a hardware wallet's phrase into a computer. `cast wallet new-mnemonic --words 24` creates one.

```sh
scripts/pq key new alice.keystore.json             # for the first account of the phrase
scripts/pq key new alice.keystore.json --index 3   # for the fourth
scripts/pq key show alice.keystore.json            # the public key and account address, no password needed
```

The tool asks for the phrase, shows the Ethereum address it belongs to so you can check it, and saves the PQ key in a file encrypted with a password. To restore a lost file, run the same command again.

- **Sharing a phrase doesn't weaken the PQ side.** Breaking ECDSA reveals the private keys of accounts, not the phrase. The PQ key sits on a separate, fully hardened path (`m/83696968'/128169'/32'/<index>'`, from BIP-85), so no Ethereum private key leads to it.
- **A shared phrase controls both of your keys.** Whoever has it can approve as you in both multisigs. Type any phrase only on a machine you trust, and never into a web page, ours included.
- The tool doesn't support the optional BIP-39 passphrase (the "25th word").
- Key files use scrypt and AES-256-GCM. The phrase and password are never taken as arguments, so they don't end up in shell history. JavaScript can't reliably erase secrets from memory.

## Deploy

1. Copy [config/local.json](config/local.json) and replace every member. **Its keys derive from public strings, so anyone can sign with them.** Each member needs an EOA and the public key from `pq key show`. The EOA must have sent at least one transaction and must not delegate to code: an unused address could still turn out to be a smart wallet. Don't create keys with the Python signer under `lib/`: it takes the secret on the command line.
2. Deploy. This also writes the deployment record and checks the result:

   ```sh
   scripts/deploy.sh config/mine.json deployments/sepolia.json --rpc-url "$SEPOLIA_RPC_URL" --account deployer
   ```

[GovernanceDeployment](src/GovernanceDeployment.sol) does all the Aragon work in one transaction, so there is no half-configured state. The deployer's account never has any permission on the DAO contract.

PQ accounts don't exist yet at this point. Their addresses are known in advance, and each one is deployed by its member's first approval.

**A slow path is optional.** Add `"slowPath": { "delay": <seconds>, "metadata": "" }` to the config, as in [config/local-slow.json](config/local-slow.json), and the deployment gets a second SPP that needs the conventional multisig only. [The design document](docs/pq-aragon.md#the-slow-path) explains the tradeoff: **ECDSA approvals alone can then execute, after the delay.** Leave it out unless you accept that. See [Slow path](#slow-path).

## Check

```sh
scripts/check.sh deployments/sepolia.json --rpc-url "$SEPOLIA_RPC_URL"
```

This compares the chain with the record and fails if any of these doesn't hold:

| | Requirement | Why |
|---|---|---|
| R1 | Neither multisig can execute on the DAO contract | Aragon's standard setup allows it. That multisig could then act alone |
| R2 | Only SPP can execute on the DAO contract, and only that contract has root. A slow path counts only if the record declares it | Any other holder bypasses both multisigs |
| R3 | Only SPP can create proposals in the multisigs | Aragon's standard setup lets members do so |
| R4 | The stage needs both multisigs to approve | |
| R5 | Proposals can't be edited or canceled | An edit swaps the actions but keeps the approvals |
| R6 | Every PQ member is our immutable account with the expected key, and every conventional member is a plain EOA: no code, no delegation, and at least one transaction sent | Otherwise whoever breaks a scheme can lock members out and [freeze governance](#why-the-pq-accounts-are-immutable) |
| R7 | Only the DAO contract can change settings, so every change needs both multisigs, and the contracts are the expected versions | |
| R8 | Each threshold is below the member count | Otherwise one lost key freezes governance |
| R9 | A slow path, if the record has one, needs the conventional multisig's approval and then the recorded delay. During the delay, conventional members can cancel, and nobody else can | It executes without the PQ multisig, so the delay and the right to cancel are all that protects it |

Run it after deploying and after every governance change. After a member or threshold change, switch to the [new record](#replace-a-member-or-change-a-threshold). Until then the check reports the difference.

## Use it

Every action is a proposal. Creating one in SPP also creates one in each multisig. Once both multisigs reach their threshold, anyone can execute it.

```sh
export ETH_RPC_URL="$SEPOLIA_RPC_URL"
record=deployments/sepolia.json

scripts/pq proposal create  $record actions.json --metadata "Pay the auditors" --account alice
scripts/pq proposal list    $record
scripts/pq proposal show    $record <id>
scripts/pq proposal approve $record <id> --account alice                                  # conventional multisig
scripts/pq proposal approve $record <id> --pq-key alice.keystore.json --account anyone    # PQ multisig
scripts/pq proposal execute $record <id> --account anyone
```

`actions.json` lists what should be executed. `value` is in wei and `cast calldata` produces `data`:

```json
[{ "to": "0x…", "value": "1000000000000000000", "data": "0x" }]
```

- **Each member approves twice**, once in each multisig.
- **Ethereum wallets** are used through Foundry: `--account <name>` for an account imported with `cast wallet import`, `--ledger`, `--trezor` or `--keystore <file>`. Use `--private-key` only for test keys.
- **With `--pq-key`, the PQ key decides and the Ethereum account only pays the gas.** The PQ account never needs ETH. The paying account can be anyone's, but must have no code, not even an EIP-7702 delegation. `create` and `change-members` take `--pq-key` too, so PQ members can still propose if ECDSA is broken.

### In the browser

Members can review, approve and execute without the command line:

```sh
make web-serve   # http://localhost:5173, for deployments/sepolia.json
make web         # static files in packages/web/dist, to host anywhere
```

Use `RECORD=<file>` for another deployment. The record is built into the page.

Connect a browser wallet such as MetaMask and choose your PQ key file. The page reads the chain through an RPC you can change, and runs the same checks as the command line. The PQ key is unlocked and used only inside the page. The wallet submits the signature and pays.

- **Run the page yourself, or get it from a host you trust.** A malicious copy could take your key file and password. It still couldn't take your Ethereum key.
- **Create the key file with `pq key new` first.** The page never asks for a recovery phrase, because then a malicious copy could take both keys.
- **If MetaMask has turned your account into a "smart account",** it can't submit PQ approvals, and it fails the check as a conventional member. Turn that off in MetaMask, or use another account.

### In the Aragon app

A small browser extension offers your PQ account to [app.aragon.org](https://app.aragon.org) as a wallet. Approvals you start there open our page, where you review and sign.

1. Run `make web-serve`. It also builds the extension into `packages/web/dist-extension`.
2. In Chrome, open `chrome://extensions`, turn on developer mode, choose "Load unpacked" and select that folder.
3. Open your deployment in the Aragon app, which lists it as a DAO, and connect the wallet called "PQ account". A window of our page opens: choose your key file and confirm.
4. Approve in the app. The window opens again for the review, the password and the Ethereum account that pays.

- **The extension holds no keys** and only runs on app.aragon.org. Our page finds the proposal behind the app's request, checks it and builds the approval itself, so the app can't make you sign anything else.
- **It only supports PQ approvals.** For the conventional multisig, connect your normal wallet to the app.
- **It doesn't use WalletConnect**, whose relay needs an account with Reown. Browser wallets announce themselves directly to the page, following EIP-6963.

### What both check before you approve

Both show every action. They recompute the proposal's IDs from the actions, so an RPC can't show you one thing and have you sign another. They refuse to continue if anything doesn't match, or if the proposal doesn't need both multisigs.

They also warn when:

- an action touches the DAO contract's permissions, SPP or the multisigs' settings;
- a member change leaves the multisigs with different people, or with a threshold that needs everyone;
- a new PQ member isn't shown to be an immutable PQ account, or a new conventional member isn't a plain EOA;
- some actions are allowed to fail, or the actions would fail if executed now.

They still rely on the RPC for these warnings, the approval counts and the list of proposals. They don't look up unknown functions, so check those yourself.

### Replace a member or change a threshold

This changes both multisigs in one proposal:

```sh
scripts/pq proposal change-members $record --new-record deployments/sepolia-next.json \
  --remove carol --add dave:<EOA>:<PQ public key> --account alice
```

Use `--conventional-threshold <n>` and `--pq-threshold <n>` for thresholds. Then:

1. Before approving, everyone confirms the new member's EOA and PQ public key with them directly. The tool can tell that an account belongs to a key, but not whose key it is.
2. After the proposal is executed, replace the old record with the new one and run the check.

**Removed members can still approve proposals created before their removal**, until those expire. If you are replacing a compromised key, look at the open proposals too.

### Slow path

Only in a setup [deployed with one](#deploy). A slow proposal needs the conventional multisig only. It can be executed once its delay is over, unless a conventional member cancels it first.

```sh
scripts/pq proposal create  $record actions.json --slow --metadata "Replace the PQ members" --account alice
scripts/pq proposal approve $record <id> --account alice      # conventional multisig only
scripts/pq proposal advance $record <id> --account anyone     # starts the delay
scripts/pq proposal cancel  $record <id> --account bob        # any conventional member, from then on
scripts/pq proposal execute $record <id> --account anyone     # after the delay
```

- **It is the fallback for a PQ side that no longer works**, for example after lost PQ keys. While both multisigs work, use the normal commands: those proposals execute at once and can't be canceled.
- **Someone has to watch it.** With ECDSA broken, an attacker can pass slow proposals with forged approvals, including ones that change the setup. `pq proposal list` shows them. Each one must be canceled before its delay ends.
- **Any single conventional member can cancel**, and so can whoever forges that member's signature. That blocks only the slow path.
- **The delay starts with `advance`**, not with the last approval. Anyone can send it.
- **A proposal stays on the path it was created on.** To speed one up, create it again without `--slow` and cancel the slow one, or the action runs twice.
- **The web page and the Aragon extension don't show slow proposals.** The page says so when the setup has a slow path.

### Gas

Measured with `make e2e` under the rules of the Amsterdam fork, which Sepolia activated in October 2026. Mainnet hasn't activated it yet.

| Transaction | Gas |
|---|---|
| Create a proposal | 2.85M |
| Create a proposal with a PQ key | 3.24M |
| ECDSA approval | 0.15–0.25M |
| PQ approval | 0.56–0.63M |
| First PQ approval, which deploys the account | 1.2–1.35M |
| Execute a simple transfer | 0.33M |
| Propose replacing a member in both multisigs | 5.3M |
| Execute that replacement | 1.2M |
| Deploy the DAO contract, SPP and both multisigs | 21.3M |
| The same with a slow path | 25.6M |
| Create a slow proposal | 1.81M |
| Start the delay, cancel or execute a slow proposal | 0.08–0.1M |
| Deploy the PQ account factory, once per network | 9.4M |

Nine PQ approvals, as in a 9-of-17 multisig, cost about 5M gas. The cost of a PQ approval is its calldata: Amsterdam charges at least 64 gas per byte and the signature alone is 7,740 bytes.

## Trust assumptions and limits

- **This is for the transition period.** It assumes that ordinary Ethereum accounts keep working: members' EOAs approve in the conventional multisig, and an EOA submits each PQ approval, because the PQ accounts only accept calls through EntryPoint v0.9. If Ethereum disables ECDSA accounts, governance must move to a new setup before that takes effect, in a proposal that both multisigs approve. An emergency fork without notice would freeze it. Ethereum's planned PQ migration (Hegotá) lets an EOA's key be switched off for good, so whoever breaks ECDSA after it could lock members out of their EOAs. That holds for every ECDSA account and is not a risk this setup adds. The fork also brings native PQ accounts, and a setup built on those replaces this one.
- **Losing too many PQ keys freezes governance for good.** The same goes for the ECDSA keys. By default there is deliberately no fallback, because any ECDSA-only way around the PQ multisig weakens it. The optional [slow path](#slow-path) is such a fallback, for lost PQ keys only, and it makes safety after an ECDSA break depend on canceling forged proposals in time. A lost key is replaced by a proposal that both multisigs approve, which works only while enough keys remain.
- **Breaking one scheme still allows nuisance.** The attacker can create spam proposals, use up nonces and, with ECDSA broken, drain the ETH members use for gas. Members can get around this by submitting privately and signing with a fresh nonce.
- **The PQ verifier must keep accepting valid signatures.** A bug that rejects them, or a protocol change that makes verification too expensive, would freeze governance. Immutable accounts can't switch verifiers, so governance has to replace the members before that happens.
- **The two multisigs are only kept aligned by procedure.** Nothing onchain forces the same people into both. Change both in one proposal and run the check.
- **Review the failure map and target separately.** A proposal's ID commits to its actions, so signers can recompute it. It doesn't cover `allowFailureMap`, which the proposer chooses and which lets listed actions fail without reverting the rest.
- **Changes to the stage only affect new proposals.** Open ones keep the rules they were created under.
- **The check trusts its RPC.** It asks for the DAO contract's event history and can detect some gaps but not all. Use an RPC you trust, ideally your own node.
- **Each PQ key is rated for 2^30 signatures**, far more than governance needs.

## What has been tested

- **On a local fork of Sepolia,** by `make test` and `make e2e`: deployment, approvals, execution, member changes, the check, the web page and the extension. The tests also confirm that neither multisig can act alone, and that the check notices broken requirements.
- **The slow path,** by the same two commands: deployment, the delay, canceling, execution and the check.
- **Lighter PQ approvers,** on the fork only: [a test](test/Timelock.t.sol) uses a single PQ account and EthLabs' bunker account next to a slow path, and adds a slow path to a running setup. The tools don't support those.
- **The PQ signer** matches EthLabs' 35 test vectors, and the onchain verifier accepts its signatures.
- **On Sepolia:** [a proposal approved by both multisigs and executed](docs/sepolia.md#first-proposal), and a PQ approval made from the Aragon app with a real browser wallet paying. [A second deployment](docs/sepolia.md#deployment-with-a-slow-path) has a slow path: one slow proposal was executed after its delay, one was canceled by a member, and one took the fast path.

Not tested yet:

- hardware wallets, through either the command line or the browser;
- conventional approvals and execution in the web page with a real wallet. The tests use a simulated one.

## Layout

| Path | Contents |
|---|---|
| [src/](src/) | `GovernanceDeployment` and hand-written interfaces |
| [src/pq-account/](src/pq-account/) | Our immutable copy of EthLabs' account |
| [script/](script/) | Foundry deployment and check logic |
| [scripts/](scripts/) | Commands to run |
| [packages/core/](packages/core/) | TypeScript library: PQ signer, key derivation, key files, proposals and PQ account transactions, for Node and the browser |
| [packages/cli/](packages/cli/) | The `pq` command |
| [packages/web/](packages/web/) | The web page, and the extension for the Aragon app |
| [test/](test/) | Fork tests and the end-to-end script |
| [config/](config/) | Aragon addresses per network, setup configs, and generated constants for account addresses |
| `deployments/` | Deployment records. `deployments/local/` is ignored by git |
| [lib/PQAI-Accounts](lib/PQAI-Accounts) | EthLabs' contracts, pinned and built as their own project |
