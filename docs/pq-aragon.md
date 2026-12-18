# Post-quantum governance with Aragon

## Objective

There is currently no standard solution for post-quantum (PQ) signatures on Ethereum or the EVM. Until one exists, PQ protection for onchain governance has to be added at the application layer. This gap is the reason for this document and the source of its main constraints.

The primary goal is to increase the security of high-value governance actions, such as protocol upgrades, against quantum and AI-driven threats, without materially weakening existing security properties, such as current approval thresholds and recovery paths. The two threats are treated together: quantum computing and AI-assisted cryptanalysis could both shorten the time until ECDSA is broken, and the mitigation is the same. AI-assisted cryptanalysis is also a reason not to rely on a newer PQ scheme alone. This document describes how that could be done for multisigs built on Aragon OSx: the available components, the options and the work needed before production use.

The focus is the near-term risk on EVM chains, and high-value governance actions specifically. Longer-term considerations, such as moving to Ethereum's native PQ support, are noted where relevant but not evaluated in depth. Emergency actions that a single member can trigger, such as pausing, are out of scope; the same dual-signature principle could be applied per member.

**This is a setup for the transition period,** until Ethereum has native PQ accounts. It assumes that ordinary Ethereum accounts still work, for the conventional members and for submitting transactions. If a protocol change disables ECDSA accounts, the multisigs have to move to a new setup before it takes effect, through their own governance. Reacting to an emergency fork is out of scope.

In this document, "broken" means a cryptanalytic break of a signature scheme or a defect in its implementation. Compromise of individual keys is out of scope. A member's PQ key may come from the same recovery phrase as their ECDSA key, because breaking ECDSA reveals private keys and not the phrase. It must not be derived from an ECDSA private key or signature.

## Context and background

### Typical governance setup

The setup below targets a common pattern: one or more Aragon multisigs on Ethereum, each of which can authorize high-value actions such as upgrading a protocol's contracts. For members using conventional Ethereum accounts, that authority relies on ECDSA signatures.

<aside>
💡

**The same idea applies to a Safe**, without changing its address. The Safe becomes a 2-of-2 whose two owners are multisigs with the same people, one with ECDSA accounts and one with PQ smart accounts. Neither owner may be able to change its own members: whoever breaks its signature scheme could otherwise replace them and freeze the Safe for good (see [Accounts must be immutable](#accounts-must-be-immutable)). A standard nested Safe can change its own owners, so it doesn't qualify as is. We haven't built this.

</aside>

### Why application-layer PQ protection is worth its cost

Native onchain PQ signature verification depends on each chain's own migration, and verifying PQ signatures in contracts is costly. For most transactions this cost is not justified yet. High-value governance actions are the exception: they are infrequent, and the value they protect is high, so the additional gas and operational effort are acceptable. Any approach should remain adaptable as Ethereum's own migration progresses.

## What we have now

| Component | Status | Capability and remaining work |
| --- | --- | --- |
| Aragon Multisig | Production | Records onchain approvals from member addresses, including smart accounts with their own authentication rules. |
| Staged Proposal Processor (SPP) [1] | Production | Combines multiple approval bodies and stages. Its UI supports the governance flows below. |
| Onchain PQ verifier | Prototype | EthLabs' leanSPHINCS verifier [2], a hash-based scheme. Unaudited. |
| Immutable PQ account and signer | Proof of concept | [This repo](../README.md): an ERC-4337 account controlled only by a PQ key, with a command-line tool, a web page and a browser extension for the Aragon app. Tested on Sepolia. Unaudited, and hardware wallets can't produce PQ signatures yet. |
| Bunker account | Prototypes | Rotates one-use ECDSA keys behind a stable smart-account address. EthLabs' `SimpleBunkerModeAccount` [2] is public and unaudited, and [a test here](../test/Timelock.t.sol) uses it as the PQ approver. Aragon's AccountBunker [3] has contracts, with its SDK pending. Member tooling and security review remain to be assessed for both. |

[1] [Staged Proposal Processor (SPP)](https://ghdocs.aragon.org/spp/1.x/index.html)

[2] [EthLabs PQAI-Accounts](https://github.com/ethlabs-org/PQAI-Accounts)

[3] [AccountBunker](https://github.com/aragon/account-bunker/tree/develop)

## The setup

Everything we recommend is one structure, in which an action can execute in up to two ways:

- **Fast path:** the ECDSA multisig and a **PQ approver** both approve, and the action executes at once.
- **Slow path, optional:** the ECDSA multisig approves alone. The proposal then waits out a fixed delay, in which it can be cancelled.

```mermaid
flowchart BT
    M["ECDSA multisig<br/>e.g. 4 of 7"] -->|approval| F["Fast path<br/>needs both approvals"]
    A["PQ approver"] -->|approval| F
    M -.->|approval| S["Slow path, optional<br/>delay, can be cancelled"]
    F -->|"executes at once"| D["DAO contract"]
    S -.->|"executes after the delay"| D
```

| Who approves | Result |
| --- | --- |
| The ECDSA multisig and the PQ approver | Executes at once |
| The ECDSA multisig alone | Nothing. With a slow path: executes after the delay, unless cancelled |
| The PQ approver alone | Nothing |

A team sets three things. [A decision tree](options-tree.md) leads through them, starting from what the team expects to happen.

1. **[Whether there is a slow path](#the-slow-path).** Without one, nothing executes without the PQ approver. With one, the ECDSA multisig can still act when the PQ approver can't, and forged ECDSA approvals have to be cancelled in time.
2. **[The PQ approver](#the-pq-approver):** who runs it, and on what kind of account.
3. **[Who can cancel](#who-can-cancel)** a proposal on the slow path.

The first setting decides how much freedom the second has:

| | Without a slow path | With a slow path |
| --- | --- | --- |
| Also known as | [Double multisig](#double-multisig) | Timelock with a PQ accelerator |
| Principle | Prevents: nothing executes without both schemes | Reacts: forged proposals must be cancelled in time |
| If ECDSA is broken | Forged proposals can't pass | Forged proposals execute unless cancelled within the delay |
| If the PQ approver's scheme is broken | Nothing passes without the ECDSA multisig | Harmless if the multisig's members cancel: the attacker can only speed up proposals that the multisig approved |
| If the PQ approver is unavailable or its keys are lost | Governance is frozen | Proposals wait out the delay |
| So the PQ approver must be | A multisig of immutable PQ accounts that the members hold themselves | Anything: that multisig, a single account, a bunker account or a service |
| Change for members | A second key, and two approvals per proposal | None, if someone else runs the PQ approver |
| Status | Proof of concept on Sepolia, [in this repo](../README.md) | Proof of concept on Sepolia with the members' PQ multisig as the PQ approver, [in this repo](../README.md#slow-path). Lighter PQ approvers are [tested on a fork](../test/Timelock.t.sol) only |

Both use the production Aragon Multisig and SPP, and add no new governance logic to them. The only new contracts are the PQ account and its verifier.

**We recommend no slow path as the default**, with the members' own PQ multisig as the PQ approver: the double multisig. A slow path is for teams that can't yet ask every member to hold a PQ key, or that fear losing the PQ side more than a forged proposal. It is best seen as a way to buy time: after an ECDSA break it keeps the setup safe only while someone watches every proposal. A team can start with a slow path and a light PQ approver, grow the PQ approver into a multisig of the members, and then remove the slow path.

### Double multisig

This is the setup without a slow path, where the PQ approver is a second multisig. A team with several multisigs applies the same scheme to each. Each high-value action requires approval from two multisigs with the same members but different signature schemes:

- **Conventional body:** an Aragon Multisig whose members approve from their current ECDSA accounts, as they do today.
- **PQ body:** a second Aragon Multisig with the same participants, each represented by a PQ smart account. The smart account authorizes an approval only after an onchain PQ verifier has checked the member's PQ signature. PQ smart accounts must be controlled only by PQ keys, with no ECDSA owner, recovery or upgrade path. They must also be immutable, for the reason given in [Accounts must be immutable](#accounts-must-be-immutable). The transaction itself can be submitted by any regular account, since submission carries no authority.

SPP combines the two bodies in one proposal flow, so an action executes only when both reach their threshold. SPP is the only contract allowed to execute through Aragon's DAO contract, which holds the assets and permissions. Both bodies sit in the same stage and approve in parallel. In the proof of concept, members approve with their PQ account from the Aragon app through a browser extension.

Adoption requires installing SPP and moving execution rights from the current multisigs to it, so that neither multisig can execute alone. This change is approved through current governance. No ECDSA-only permission may remain that could remove or bypass the PQ requirement, including recovery paths.

```mermaid
flowchart BT
    subgraph ECDSA["ECDSA keys"]
        A1["Alice · EOA"]
        B1["Bob · EOA"]
    end
    subgraph PQ["PQ keys"]
        A2["Alice · PQ smart account"]
        B2["Bob · PQ smart account"]
    end
    A1 --> M1["Conventional multisig<br/>e.g. 4 of 7"]
    B1 --> M1
    A2 --> M2["PQ multisig<br/>e.g. 4 of 7"]
    B2 --> M2
    M1 -->|approval| S["Staged Proposal Processor"]
    M2 -->|approval| S
    S -->|"executes when both bodies approve"| D["DAO contract"]
```

**Why a weakness in one scheme does not break the setup.** A vulnerability in a signature scheme lets an attacker produce valid signatures for keys they do not hold. It does not prevent legitimate members from producing valid signatures themselves, **provided that a signature cannot change who controls the member's account**. With both bodies required, and that condition met:

- If ECDSA is broken, an attacker can satisfy the conventional body but still needs the PQ threshold. Members can continue to approve legitimate proposals through both bodies.
- If the PQ scheme or its implementation is flawed, an attacker can satisfy the PQ body but still needs the ECDSA threshold. Security is then no lower than in the current setup, and members can still approve.

An attacker therefore needs to break both schemes to authorize an action. This is why the PQ body can use a PQ verifier that is not yet battle-tested: a defect that lets signatures be forged affects only the added layer, not the existing protection. A defect that makes the verifier reject valid signatures is different: it would stop the PQ body from approving anything.

#### Accounts must be immutable

<aside>
⚠️

**With a typical smart account, breaking the PQ scheme is enough to freeze governance permanently.**

</aside>

The argument above holds for ECDSA because, under today's protocol rules, an EOA's key can never be taken away from it. Smart accounts are different. Most let their owner rotate the key, add a recovery key or upgrade the code, and all it takes is one valid signature. An attacker who can forge PQ signatures could therefore:

1. Rotate each member's key or upgrade the account to a dead contract, with one transaction per account and no warning.
2. Once enough members are locked out, leave the PQ body unable to reach its threshold.
3. Leave governance frozen for good. Replacing the PQ body needs the PQ body's own approval, and there is deliberately no ECDSA-only way around it.

The attacker still can't execute anything, but governance and everything it protects would be stuck. [A test in this repo](../test/ForgedSignatures.t.sol) runs the attack against an existing PQ account implementation.

**Requirement: a member's signature must not be able to change the member's account.** This means no upgrades, no key rotation and no recovery key. A forged signature can then only:

- **approve**, which needs no defense: Aragon Multisig has no vote against, and a forged approval only counts towards the threshold;
- **create proposals**, which is spam;
- **use up a nonce**, which delays a member but can't lock them out. The member signs again with another nonce and can submit privately.

This assumes that a PQ account is a multisig member and nothing else. A PQ signature can make the account call any contract, so the account must hold no assets and have no other role.

To replace a key, a proposal that both bodies approve replaces the member's address in the PQ body. Members can no longer rotate a key alone. Losing too many keys still freezes governance, so thresholds should leave room for that.

The same applies to the conventional body. Its members should be plain EOAs, not Safes or other smart accounts, because whoever breaks ECDSA could change those accounts' owners. An EOA that delegates to code doesn't qualify either, because the code can let other keys act for it. Keeping an EOA plain is each member's responsibility: it can be checked, but not enforced onchain.

**What needs assurance before production.** The property that matters most is that a valid key can always act: the account must be immutable, and the verifier must accept every valid signature. The first is small enough to verify formally. The second can be tested extensively, but proving it means verifying the verifier against the scheme's specification. Forged signatures are the lesser concern, because the conventional body still stands.

**Future-proofing.** The PQ body is a separate component, so it can be replaced through dual-approved governance as Ethereum's native support develops, without changing the conventional body. Immutable accounts can't switch verifiers, so a new verifier or scheme means a new account for every member. That replacement needs the PQ body's approval, so it works only while the old verifier still accepts valid signatures. The setup assumes that it always does.

**Costs.** Each member needs a PQ smart account and a second key, approves twice, and needs a governance proposal to replace the PQ key. The two multisigs must also be kept in sync operationally: membership changes, key replacements and threshold updates have to be applied to both, and each change needs approval through both bodies so that neither can be altered alone. Nothing onchain enforces this alignment. In the proof of concept, a PQ approval costs about 0.56M gas on Sepolia, and a member's first one about 1.3M because it deploys their account. Four PQ approvals cost about 2.2M gas, which is acceptable for infrequent, high-value actions.

### The slow path

A slow path lets the ECDSA multisig act without the PQ approver, at the price of a delay. The multisig approves alone, the proposal waits, and it executes unless someone cancels it first.

In normal operation the PQ approver approves every legitimate proposal on the fast path, so nothing is delayed. The slow path is the fallback. Because of it the PQ approver can't block anything, so it can be much lighter than a multisig: one account, a small group or a service.

**What happens when a scheme is broken.**

- **PQ scheme broken:** a forged approval only speeds up a proposal that the ECDSA multisig approved. The real PQ keys still work, so the fast path keeps working.
- **PQ approver unavailable or its keys lost:** proposals take the slow path, and that includes the proposal that replaces the PQ approver. It therefore doesn't need to be immutable.
- **ECDSA broken:** the attacker can approve on the slow path with forged signatures. Someone must notice and cancel each forged proposal before the delay ends. This includes proposals that change the setup itself, for example one that removes the fast path. Legitimate actions still take the fast path, which the attacker can't use.

**Tradeoffs compared with having no slow path.**

- **Protection depends on detection.** A forged proposal that nobody cancels in time executes. Without a slow path it is blocked without anyone having to act. The delay is the security parameter: it must be long enough for someone to react, each time, for as long as the setup is in use.
- **The PQ approver must never approve a forged proposal.** After an ECDSA break it is the only thing between a forged proposal and immediate execution, so it has to confirm each proposal with the members through a channel that doesn't rely on ECDSA.
- **Without the PQ approver, every action waits,** which needs to be reconciled with emergency actions.

#### Who can cancel

This is set per setup, and decides what a break can block:

| Proposals can be cancelled by | If ECDSA is broken | If the PQ scheme is broken |
| --- | --- | --- |
| The ECDSA multisig's members, each alone | The attacker can cancel legitimate slow proposals, so only the fast path remains | Harmless |
| The PQ approver | The attacker can't cancel anything | The attacker can cancel every slow proposal, so only the fast path remains |

Either way, cancelling only stops a proposal on the slow path. Proposals on the fast path can't be cancelled. **We recommend that the ECDSA multisig's members cancel.** It keeps the promise that a failure of the PQ side costs nothing but time, and an attacker who breaks ECDSA gains only the power to stop slow proposals, which the fast path doesn't need.

#### How it is built

It needs no contracts beyond those of the double multisig. Each path is its own SPP on the same DAO contract, and both may execute through it:

- **The fast path** has one stage that needs both approvals. The PQ approver is either a PQ multisig or a single account that reports its approval to SPP directly.
- **The slow path** has two stages. In the first, the ECDSA multisig approves. The second needs no approvals and can't pass before the delay. Cancelling is either SPP's permission to cancel a proposal in that stage, or a body of that stage that vetoes.

**What this repo deploys.** With a slow path in its config, the deployment creates both SPPs at once. The PQ approver is the members' PQ multisig, and each member of the ECDSA multisig can cancel a waiting proposal. The command-line tool creates, advances, cancels and executes slow proposals, and the check accepts a slow path only if the record declares it. [A deployment on Sepolia](sepolia.md#deployment-with-a-slow-path) has used both paths. A setup without a slow path can also add one later, with a proposal on the fast path. [A test](../test/Timelock.t.sol) does so, and tries the PQ approver as the one who cancels, and lighter PQ approvers. Three things to know when operating it:

- **The delay starts when someone advances the proposal** to the second stage, not when the multisig approves. Anyone can do that.
- **The path is chosen when a proposal is created.** To speed up a proposal that is already on the slow path, it is proposed again on the fast path, and the slow one must then be cancelled, or the action runs twice.
- **The tools support the PQ multisig as the PQ approver only.** A single PQ account or a bunker account would need its own signing tool. The web page doesn't show slow proposals.

### The PQ approver

The PQ approver is whatever gives the second approval on the fast path. Two things are open: who runs it, and what kind of account it signs with. Without a slow path both are fixed, because the PQ approver can then block everything.

**Who runs it.**

| The PQ approver is | Without a slow path | With a slow path |
| --- | --- | --- |
| A multisig of all members, each with their own PQ account | The [double multisig](#double-multisig) | The safest fast path, and what this repo deploys |
| One account, or a small multisig, held by a few members | Not suitable: those few could block everything, and losing their keys freezes governance | A good fit. Fewer people need a PQ key |
| A service, such as Aragon, that manages the PQ keys, the signing and the monitoring of proposals | **Risky.** Replacing the PQ approver needs its own approval, so the members can't remove the service without its consent. Any ECDSA-only override would defeat the purpose | A good fit: the members need no new keys or tools. The service can only remove the delay from proposals the multisig approved. If it is unavailable, proposals wait out the delay |

Whoever runs it must confirm each proposal with the members through a channel that doesn't rely on ECDSA. A team that wants no slow path should run the PQ multisig itself, or at least hold enough of its seats to reach the threshold without a service.

**What kind of account.**

| | Immutable PQ account | Bunker account |
| --- | --- | --- |
| How it works | A smart account that accepts only signatures of a hash-based PQ scheme, checked by an onchain verifier | A smart account that uses each ECDSA key once and commits to the next one, so no key is public before it is used |
| Protection | Holds if ECDSA is broken outright | Interim: assumes a key can't be broken between the moment its transaction reveals it and the moment that transaction lands. Submit privately |
| Cost | About 0.56M gas per approval, and a separate signing tool | Close to a normal transaction. Hardware wallets can sign, but a tool must keep track of the keys |
| Risk of lockout | None from signatures: nothing can change the account | A mistake during rotation can lock the owner out. EthLabs' account keeps a spare emergency key for that |
| Use for | Any PQ approver | A PQ approver in a setup with a slow path only |

A bunker account is the lightweight choice where losing the account costs only a delay. We don't propose it without a slow path: there, accounts [must be immutable](#accounts-must-be-immutable), and an account that changes its key on every use needs a separate analysis. EthLabs' bunker account can also be upgraded by its owner, which is acceptable with a slow path and not without one.

## Alternatives considered

| Approach | Idea | Why we don't recommend it |
| --- | --- | --- |
| PQ smart accounts as the only multisig members | Replace the ECDSA members of the existing multisig with PQ accounts | Relies on a PQ scheme that is not yet battle-tested: a flaw in it would compromise governance directly |
| Dual-key account per member | Each member of a single multisig is an account that needs an ECDSA and a PQ signature | Puts new account code in front of both schemes, and each account is controlled by its member. It must be immutable and verified, as below |
| [One multisig of 2-of-2 Safes](#one-multisig-of-2-of-2-safes) | The same, built from existing contracts | Each member can remove the PQ requirement from their own Safe, and the multisig can only react |
| Combined signature checks in a custom plugin | One plugin counts a member only when they provide both signatures, so membership and approvals stay aligned by design | Requires contract development, signing integration and security review of new governance code |
| A slow path only, which the PQ side can cancel | No fast path: a PQ body can stop proposals but not approve them | Every action waits for the full delay, and whoever breaks the PQ scheme can cancel everything, including the proposal that removes the PQ body |

### One multisig of 2-of-2 Safes

The parts of the double multisig can be arranged the other way around. Instead of a 2-of-2 of two multisigs, there is a single multisig whose members are 2-of-2 Safes, one per person. Each Safe is owned by the member's ECDSA account and their PQ smart account. This has not been built or tested.

```mermaid
flowchart BT
    A1["Alice · EOA"] --> SA["Alice's Safe<br/>2 of 2"]
    A2["Alice · PQ smart account"] --> SA
    B1["Bob · EOA"] --> SB["Bob's Safe<br/>2 of 2"]
    B2["Bob · PQ smart account"] --> SB
    SA --> M["Single multisig<br/>e.g. 4 of 7"]
    SB --> M
    M -->|executes| D["DAO contract"]
```

An attacker still has to break both schemes to authorize an action. The main difference is **who controls the PQ requirement**.

| | Double multisig | One multisig of 2-of-2 Safes |
| --- | --- | --- |
| The PQ requirement is set by | The structure of the setup | Each member's Safe |
| It can be changed by | A proposal that both multisigs approve | Each member alone, using both their keys |
| If a member wants to skip PQ | They can't. The PQ multisig still needs its full threshold | They can switch their Safe to 1-of-2, and their vote still counts |
| The multisig as a whole can | Prevent the change, by rejecting the proposal | Only react, by replacing the member |

We think this decision belongs to the multisig as a whole, because reacting is weak protection:

- **A weakened vote counts until the member is replaced**, which takes a proposal. A member can also change their Safe just before voting.
- **Protection erodes gradually.** If ECDSA is broken, each Safe that no longer needs PQ is one PQ key fewer for the attacker to obtain. With a threshold of 4, four such Safes remove the PQ protection entirely. This takes no malice, only members who find PQ signing inconvenient.

Prevention has a limit in the double multisig too. Aragon's multisig doesn't check what kind of account a member is, so whoever approves a membership change must verify that the new PQ address is an immutable PQ account. One check is enough, because the account can't change afterwards. A Safe can, so checking it once proves nothing about later. Neither design stops members from sharing or leaking their keys.

The other differences, for a threshold of 4 of 7:

| | Double multisig | One multisig of 2-of-2 Safes |
| --- | --- | --- |
| Keys needed to pass an action | Any 4 ECDSA keys and any 4 PQ keys | Both keys of the same 4 members |
| Attacker who breaks one scheme | Can't execute, but can create spam proposals | Can't execute or create proposals |
| Lost keys tolerated | 3 ECDSA and 3 PQ keys, even from 6 different people | Any keys of up to 3 people |
| Replacing a key | Proposal that both multisigs approve | The member alone, if they still have both keys |
| Separate PQ threshold | Possible | Not possible |
| Member lists | Two, aligned by procedure | One |
| Transactions per approval | 2 | 1 |
| Hardware wallet prompts per approval | 1, or 2 if it also pays for the PQ approval | 1, or 2 if it also pays for the transaction |
| Migration of an existing multisig | Install SPP and move execution rights | Replace the members' addresses |

Replacing one's own key and weakening one's own Safe are the same power, so a standard Safe can't offer the first without the second. A custom Safe guard could lock the configuration, so that checking each Safe once would be enough. That adds code to audit and removes self-service key replacement.

The PQ accounts must be [immutable](#accounts-must-be-immutable) here as well. Otherwise whoever breaks the PQ scheme could take over the PQ owner of each Safe and block the members. The Safes themselves are not exposed to this, because changing one takes both signatures.

**When to prefer it:** when the team trusts its members to manage their own security, or can't install SPP. Otherwise the double multisig is the better fit. Its main drawback, approving twice, can be reduced with signing tools that handle both approvals in one flow.
