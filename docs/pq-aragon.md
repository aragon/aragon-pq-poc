# Post-quantum governance with Aragon

## Objective

There is currently no standard solution for post-quantum (PQ) signatures on Ethereum or the EVM. Until one exists, PQ protection for onchain governance has to be added at the application layer. This gap is the reason for this document and the source of its main constraints.

The primary goal is to increase the security of high-value governance actions, such as protocol upgrades, against quantum and AI-driven threats, without materially weakening existing security properties, such as current approval thresholds and recovery paths. The two threats are treated together: quantum computing and AI-assisted cryptanalysis could both shorten the time until ECDSA is broken, and the mitigation is the same. AI-assisted cryptanalysis is also a reason not to rely on a newer PQ scheme alone. This document describes how that could be done for multisigs built on Aragon OSx: the available components, the options and the work needed before production use.

The focus is the near-term risk on EVM chains, and high-value governance actions specifically. Longer-term considerations, such as moving to Ethereum's native PQ support, are noted where relevant but not evaluated in depth. Emergency actions that a single member can trigger, such as pausing, are out of scope; the same dual-signature principle could be applied per member.

**This is a setup for the transition period,** until Ethereum has native PQ accounts. It assumes that ordinary Ethereum accounts still work, for the conventional members and for submitting transactions. If a protocol change disables ECDSA accounts, the multisigs have to move to a new setup before it takes effect, through their own governance. Reacting to an emergency fork is out of scope.

In this document, "broken" means a cryptanalytic break of a signature scheme or a defect in its implementation. Compromise of individual keys is out of scope. A member's PQ key may come from the same recovery phrase as their ECDSA key, because breaking ECDSA reveals private keys and not the phrase. It must not be derived from an ECDSA private key or signature.

## Context and background

### Typical governance setup

The options below target a common pattern: one or more Aragon multisigs on Ethereum, each of which can authorize high-value actions such as upgrading a protocol's contracts. For members using conventional Ethereum accounts, that authority relies on ECDSA signatures.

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
| Bunker account | Prototypes | Rotates one-use ECDSA keys behind a stable smart-account address. EthLabs' `SimpleBunkerModeAccount` [2] is public and unaudited, and [a test here](../test/Timelock.t.sol) uses it as the accelerator. Aragon's AccountBunker [3] has contracts, with its SDK pending. Member tooling and security review remain to be assessed for both. |

[1] [Staged Proposal Processor (SPP)](https://ghdocs.aragon.org/spp/1.x/index.html)

[2] [EthLabs PQAI-Accounts](https://github.com/ethlabs-org/PQAI-Accounts)

[3] [AccountBunker](https://github.com/aragon/account-bunker/tree/develop)

## Options

A team makes three choices. [A decision tree](options-tree.md) leads through them, starting from what the team expects to happen.

1. **The architecture:** a [double multisig](#double-multisig), which prevents forged proposals, or a [timelock with a PQ accelerator](#timelock-with-a-pq-accelerator), which is lighter but relies on reacting to them.
2. **[Who runs the PQ side](#who-runs-the-pq-side):** the multisig's own members, or Aragon as a service.
3. **[The kind of PQ account](#kinds-of-pq-account):** an immutable PQ account, or a lighter bunker account.

Both architectures use the production Aragon Multisig and SPP, and add no new governance logic to them.

| | Double multisig | Timelock with a PQ accelerator |
| --- | --- | --- |
| Principle | Prevents: nothing executes without both schemes | Reacts: forged proposals must be vetoed in time |
| If ECDSA is broken | Forged proposals can't pass | Forged proposals execute unless vetoed within the delay |
| If the PQ side is broken | Nothing passes without the ECDSA multisig. Accounts must be immutable, or governance can be frozen | Harmless if the multisig's members hold the veto: the attacker can only speed up proposals that the multisig approved |
| If the PQ side is unavailable or its keys are lost | Governance is frozen | Proposals wait out the delay |
| Change for members | A second key, and two approvals per proposal | None |
| PQ account needed | Immutable PQ account for every member | One light accelerator; a bunker account is enough |
| New contracts | PQ account and verifier | The accelerator's account |
| Status | Proof of concept on Sepolia, [in this repo](../README.md) | Proof of concept on Sepolia with a PQ multisig as the accelerator, [in this repo](../README.md#slow-path). Lighter accelerators are [tested on a fork](../test/Timelock.t.sol) only |

**We recommend the double multisig as the default**, and the timelock for teams that can't yet ask every member to hold a PQ key. The timelock is best seen as a way to buy time: after an ECDSA break it keeps the setup safe only while someone watches every proposal.

### Double multisig

A team with several multisigs applies the same scheme to each. Each high-value action requires approval from two multisigs with the same members but different signature schemes:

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

### Timelock with a PQ accelerator

The existing multisig, its keys and its signing workflow stay as they are. An action can then execute in two ways:

- **Slow path:** the existing multisig approves alone. The proposal then waits out a fixed delay, during which it can be **vetoed**.
- **Fast path:** the existing multisig and a PQ **accelerator** both approve, and the action executes at once.

In normal operation the accelerator approves every legitimate proposal, so nothing is delayed. Because the accelerator can't authorize anything by itself, it can be much lighter than a multisig: one account or a small group.

```mermaid
flowchart BT
    M["Existing multisig<br/>ECDSA · e.g. 4 of 7"] -->|approval| F["Fast path<br/>needs both approvals"]
    A["PQ accelerator"] -->|approval| F
    M -->|approval| S["Slow path<br/>delay, with veto"]
    V["Whoever holds the veto"] -.->|veto| S
    F -->|"executes at once"| D["DAO contract"]
    S -->|"executes after the delay"| D
```

**It is the double multisig with a fallback.** The fast path is a double multisig whose PQ side may be as small as one account. The slow path adds a way to act without the PQ side, at the price of the delay. A team can therefore start with the timelock and tighten it later: growing the accelerator into a full PQ multisig and then removing the slow path gives the double multisig.

| Who approves | Result |
| --- | --- |
| The ECDSA multisig alone | Executes after the delay, unless vetoed |
| The ECDSA multisig and the accelerator | Executes at once |
| The accelerator alone | Nothing |

**What happens when a scheme is broken.**

- **PQ side broken:** a forged approval of the accelerator only speeds up a proposal that the multisig approved. Members keep their own PQ keys, so the fast path keeps working.
- **PQ side unavailable or its keys lost:** proposals take the slow path, and that includes the proposal that replaces the accelerator. The accelerator therefore doesn't need to be immutable.
- **ECDSA broken:** the attacker can approve on the slow path with forged signatures. Someone must notice and veto each forged proposal before the delay ends. This includes proposals that change the setup itself, for example one that removes the fast path. Legitimate actions still take the fast path, which the attacker can't use.

**Who holds the veto** is set per setup, and decides what a break can block:

| The veto belongs to | If ECDSA is broken | If the PQ side is broken |
| --- | --- | --- |
| The multisig's members, each alone | The attacker can veto legitimate slow proposals, so only the fast path remains | Harmless |
| The PQ side | The attacker can't veto anything | The attacker can veto every slow proposal, so only the fast path remains |

Either way, a veto only stops a proposal on the slow path. The fast path has no veto. **We recommend giving the veto to the multisig's members.** It keeps the promise that a failure of the PQ side costs nothing but time, and an attacker who breaks ECDSA gains only the power to stop slow proposals, which the fast path doesn't need.

**Tradeoffs compared with the double multisig.**

- **Protection depends on detection.** A forged proposal that nobody vetoes in time executes. The double multisig blocks it without anyone having to act. The delay is the security parameter: it must be long enough for someone to react, each time, for as long as the setup is in use.
- **The accelerator must never approve a forged proposal.** After an ECDSA break it is the only thing between a forged proposal and immediate execution, so it has to confirm each proposal with the members through a channel that doesn't rely on ECDSA.
- **Without the accelerator, every action waits,** which needs to be reconciled with emergency actions.

**How it is built.** It needs no contracts beyond those of the double multisig. Each path is its own SPP on the same DAO contract, and both may execute through it:

- **The fast path** has one stage that needs both approvals, like the double multisig. The accelerator is either a PQ multisig or a single PQ account that reports its approval to SPP directly.
- **The slow path** has two stages. In the first, the existing multisig approves. The second needs no approvals and can't pass before the delay. A veto is either SPP's permission to cancel a proposal in that stage, or a body of that stage that vetoes.

**What this repo deploys.** With a slow path in its config, the deployment creates both SPPs at once. The accelerator is the members' PQ multisig, and each member of the ECDSA multisig can cancel a waiting proposal. The command-line tool creates, advances, cancels and executes slow proposals, and the check accepts a slow path only if the record declares it. [A deployment on Sepolia](sepolia.md#deployment-with-a-slow-path) has used both paths. An existing double multisig can also add the slow path with a proposal that both multisigs approve, and [a test](../test/Timelock.t.sol) does so, and tries a PQ veto and lighter accelerators. Three things to know when operating it:

- **The delay starts when someone advances the proposal** to the second stage, not when the multisig approves. Anyone can do that.
- **The path is chosen when a proposal is created.** To accelerate a proposal that is already on the slow path, it is proposed again on the fast path, and the slow one must then be vetoed, or the action runs twice.
- **The tools support the PQ multisig as the accelerator only.** A single PQ account or a bunker account would need its own signing tool. The web page doesn't show slow proposals.

### Who runs the PQ side

In either architecture, the PQ side can be run by the multisig's own members or by Aragon as a service. Aragon then manages the PQ keys, signing infrastructure and proposal monitoring, so the members need no new keys or tools.

| Aragon runs | Aragon can | If Aragon is unavailable | Assessment |
| --- | --- | --- | --- |
| The accelerator | Remove the delay from proposals the multisig approved. It can't pass or block anything | Proposals wait out the delay | A good fit. Aragon must confirm each proposal with the members through a channel that doesn't rely on ECDSA |
| The PQ body of a double multisig | Block every proposal | Governance is frozen | **Risky.** Replacing the PQ body needs the PQ body's approval, so the members can't remove Aragon without Aragon's consent. Any ECDSA-only override would defeat the purpose |

A team that wants the double multisig should therefore run the PQ body itself, or at least hold enough of its seats to reach the threshold without Aragon.

### Kinds of PQ account

| | Immutable PQ account | Bunker account |
| --- | --- | --- |
| How it works | A smart account that accepts only signatures of a hash-based PQ scheme, checked by an onchain verifier | A smart account that uses each ECDSA key once and commits to the next one, so no key is public before it is used |
| Protection | Holds if ECDSA is broken outright | Interim: assumes a key can't be broken between the moment its transaction reveals it and the moment that transaction lands. Submit privately |
| Cost | About 0.56M gas per approval, and a separate signing tool | Close to a normal transaction. Hardware wallets can sign, but a tool must keep track of the keys |
| Risk of lockout | None from signatures: nothing can change the account | A mistake during rotation can lock the owner out. EthLabs' account keeps a spare emergency key for that |
| Use for | Members of the PQ body, and the accelerator | The accelerator only |

A bunker account is the lightweight choice for the accelerator, where losing the account costs only a delay. We don't propose it for the PQ body of a double multisig: there, accounts [must be immutable](#accounts-must-be-immutable), and an account that changes its key on every use needs a separate analysis. EthLabs' bunker account can also be upgraded by its owner, which is acceptable for an accelerator and not for a member of the PQ body.

## Alternatives considered

| Approach | Idea | Why it isn't one of the options |
| --- | --- | --- |
| PQ smart accounts as the only multisig members | Replace the ECDSA members of the existing multisig with PQ accounts | Relies on a PQ scheme that is not yet battle-tested: a flaw in it would compromise governance directly |
| Dual-key account per member | Each member of a single multisig is an account that needs an ECDSA and a PQ signature | Puts new account code in front of both schemes, and each account is controlled by its member. It must be immutable and verified, as below |
| [One multisig of 2-of-2 Safes](#one-multisig-of-2-of-2-safes) | The same, built from existing contracts | Each member can remove the PQ requirement from their own Safe, and the multisig can only react |
| Combined signature checks in a custom plugin | One plugin counts a member only when they provide both signatures, so membership and approvals stay aligned by design | Requires contract development, signing integration and security review of new governance code |
| Veto-only PQ stage | A PQ body that can veto but not accelerate | Every action waits for the full window, and whoever breaks the PQ scheme can veto everything, including the proposal that removes the vetoer |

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
