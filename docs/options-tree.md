# Which setup fits what you believe?

[The design document](pq-aragon.md) describes the setups one by one. This page helps to choose between them. The questions ask what you expect to happen and what you are afraid of, not which solution you prefer. The first part picks a family of setups, and the other two pick a setup within it. Each outcome is coloured by how much work it still needs.

| Colour | Meaning |
|---|---|
| 🟩 Green | Can be set up today with contracts and tools that exist. For anything with a PQ account, that means the unaudited proof of concept in this repo |
| 🟨 Yellow | The contracts exist. The deployment and signing tools or the UI need work |
| 🟥 Red | Needs new smart contracts |
| ⬜ Grey | Not an outcome: continues elsewhere |

## Part 1: what are you afraid of?

```mermaid
flowchart TD
    Q1{"<b>1. ECDSA</b><br/>Will someone be able to forge<br/>signatures, by any means, while your<br/>multisig still depends on it?"}
    Q2{"<b>2. Your migration</b><br/>Once Hegotá brings native PQ<br/>accounts, how long until your<br/>multisig runs on them?"}
    Q3{"<b>3. The PQ code</b><br/>One verifier and one account exist,<br/>unaudited and barely tested.<br/>What is the worst you expect of them?"}
    Q4{"<b>4. The PQ scheme</b><br/>leanSPHINCS was adopted recently<br/>and its parameters still change.<br/>Could the scheme itself fail?"}

    STAY["<b>Stay as you are</b><br/>and prepare the move to<br/>native PQ accounts"]
    REACT(["<b>React</b>: a delay in which<br/>forged proposals are stopped<br/>→ part 2"])
    PREVENT(["<b>Prevent</b>: every action<br/>needs both schemes<br/>→ part 3"])
    PQONLY["<b>PQ-only members</b><br/>replace the ECDSA keys"]

    Q1 -- "No" --> STAY
    Q1 -- "Yes, but every key will cost the<br/>attacker real time and money,<br/>whatever the method" --> Q2
    Q1 -- "Yes, and a key may fall cheaply<br/>and at once. Or: I can't rule it out" --> Q3

    Q2 -- "Months: our tools<br/>will support them early" --> REACT
    Q2 -- "A year or more,<br/>or nobody knows" --> Q3

    Q3 -- "They reject a valid signature<br/>or lock an account: we are stuck" --> REACT
    Q3 -- "They accept a forged signature" --> PREVENT
    Q3 -- "Neither, once audited" --> Q4

    Q4 -- "Yes, it is too new<br/>to stand alone" --> PREVENT
    Q4 -- "No, I trust it<br/>more than ECDSA" --> PQONLY

    classDef green fill:#c8e6c9,stroke:#2e7d32,color:#000
    classDef yellow fill:#fff3c4,stroke:#f9a825,color:#000
    classDef red fill:#ffcdd2,stroke:#c62828,color:#000
    classDef grey fill:#eeeeee,stroke:#757575,color:#000
    class STAY green
    class PQONLY yellow
    class REACT,PREVENT grey
```

## Part 2: react

```mermaid
flowchart TD
    R1{"<b>5. The delay</b><br/>A fast path saves you in an emergency,<br/>but it is one more way for a forgery<br/>to get through. Which scares you more?"}
    R2{"<b>6. The fast path</b><br/>Whose mistake or absence<br/>would you rather depend on?"}
    R3{"<b>7. Speed of the attack</b><br/>Could a key be broken in the<br/>seconds between its first use<br/>and the transaction landing?"}

    VETO["<b>Timelock with a PQ veto</b><br/>no fast path"]
    SVC["<b>Timelock, accelerator<br/>run by a service</b><br/>members change nothing"]
    BUNKER["<b>Timelock, members' accelerator<br/>on a bunker account</b><br/>existing ECDSA tools"]
    IMM["<b>Timelock, members' accelerator<br/>on an immutable PQ account</b>"]

    R1 -- "A forgery rushed through: one<br/>tricked signer or stolen key is enough" --> VETO
    R1 -- "Being too slow: an exploit runs<br/>while our fix waits in the queue" --> R2
    R2 -- "A service's: we don't want<br/>new keys or tools" --> SVC
    R2 -- "Our own: one or<br/>a few members" --> R3
    R3 -- "No, a key takes<br/>hours or more" --> BUNKER
    R3 -- "Possibly" --> IMM

    classDef green fill:#c8e6c9,stroke:#2e7d32,color:#000
    classDef yellow fill:#fff3c4,stroke:#f9a825,color:#000
    class VETO,SVC,BUNKER yellow
    class IMM green
```

## Part 3: prevent

```mermaid
flowchart TD
    P1{"<b>8. Discipline</b><br/>Who makes sure every member<br/>really needs both keys?"}
    P2{"<b>9. Bugs or fatigue</b><br/>Which is more likely<br/>to break your setup?"}
    P3{"<b>10. New code</b><br/>Where would a bug<br/>hurt you less?"}
    P4{"<b>11. Keys</b><br/>What stops your members<br/>from holding a PQ key?"}

    SAFES["<b>One multisig of 2-of-2 Safes</b>"]
    DUAL["<b>One multisig of<br/>dual-key accounts</b>"]
    PLUGIN["<b>Custom plugin</b><br/>counts a member only<br/>with both signatures"]
    DM["<b>Double multisig</b><br/><i>this repo</i>"]
    MIXED["<b>Double multisig with<br/>a service in some PQ seats</b>"]
    LOCKIN(["<b>Stop: a service running the<br/>whole PQ multisig can't be removed</b><br/>→ part 2"])

    P1 -- "I rely on each member to keep<br/>their own account in shape" --> SAFES
    P1 -- "The group, by rules<br/>no member can change" --> P2
    P2 -- "People: members tired of approving<br/>twice, two lists drifting apart" --> P3
    P2 -- "Code: a bug in contracts that<br/>have never been in production" --> P4
    P3 -- "In one small account<br/>per member" --> DUAL
    P3 -- "In one plugin<br/>for the whole group" --> PLUGIN
    P4 -- "Nothing" --> DM
    P4 -- "A few can't or won't" --> MIXED
    P4 -- "Most can't: hardware<br/>wallets, tools, effort" --> LOCKIN

    classDef green fill:#c8e6c9,stroke:#2e7d32,color:#000
    classDef yellow fill:#fff3c4,stroke:#f9a825,color:#000
    classDef red fill:#ffcdd2,stroke:#c62828,color:#000
    classDef grey fill:#eeeeee,stroke:#757575,color:#000
    class DM green
    class SAFES,MIXED yellow
    class DUAL,PLUGIN red
    class LOCKIN grey
```

## Why each answer leads where it does

| Question | Answer | What follows from it |
|---|---|---|
| **1. ECDSA** | No | Nothing needs to change before native PQ accounts arrive. A timelock is the cheapest insurance if you want some anyway. |
| | Every key costs time and money | This covers an early quantum computer, and equally a mathematical weakness or backdoor whose attack is feasible but heavy. Your multisig needs several keys, so you are unlikely to be among the first targets, and a forged proposal would sit onchain, visible, for the whole delay. A light setup may be in proportion. |
| | Cheap and at once, or it can't be ruled out | Forged proposals can come at any time and as often as the attacker likes. Stopping each one in time, forever, is not a plan. |
| **2. Your migration** | Months | The setup only has to hold for a short time, so reacting is acceptable and a larger setup wouldn't pay off. |
| | A year or more | The fork only adds the option. Your multisig contracts, wallets and signing tools must support it, and every member must move. Until then, members would have to catch every forged proposal while the attack gets cheaper. Treat it like a cheap break. |
| **3. The PQ code** | It rejects valid signatures or locks accounts | Where PQ is required, that freezes governance. Keep PQ where its failure costs only time. |
| | It accepts forged signatures | Harmless as long as ECDSA is required too. This is the case the double multisig is built for. |
| | Neither, once audited | The code is no reason to hold back. The scheme decides. |
| **4. The PQ scheme** | It could fail | Hash-based signatures rest only on a hash function, but this variant and its parameters are new. Require both schemes, so an attacker has to break both. |
| | I trust it more than ECDSA | Drop ECDSA. We advise against it: any flaw on the PQ side would then compromise the multisig directly. |
| **5. The delay** | A forgery rushed through | Have no fast path. Every action waits, and that is the price of this fear. Someone must still be able to stop a forged proposal, and it must be a PQ signer, because whoever breaks ECDSA could forge ECDSA vetoes and block everything. |
| | Being too slow | A PQ accelerator lets approved proposals skip the delay. It becomes the one thing between a forged proposal and immediate execution. |
| **6. The fast path** | A service's | The accelerator can't pass or block anything by itself, so handing it over costs little. If the service disappears, proposals wait out the delay. If it is tricked, a forgery executes at once. |
| | Our own | One or a few members hold the accelerator's key. |
| **7. Speed of the attack** | Hours or more | A bunker account is enough: it uses each ECDSA key once, so no key is public before its transaction is sent. |
| | Possibly seconds | The accelerator needs a real PQ signature, so an immutable PQ account. |
| **8. Discipline** | Each member | Each member's own 2-of-2 Safe requires both keys. A member can change their Safe, and the group can only notice and replace them. |
| | The group | The requirement sits where no member can change it alone. |
| **9. Bugs or fatigue** | People | Accept new code to get one member list and one approval step. |
| | Code | Build only from production contracts, and accept two lists and two approvals. |
| **10. New code** | Per member | An immutable account that needs an ECDSA and a PQ signature. A bug affects that member, and whoever admits a member checks the account once. |
| | For the group | A plugin that checks both signatures. One audit, but a bug affects everything. |
| **11. Keys** | Nothing | The double multisig as built here. |
| | A few can't or won't | A service takes their PQ seats. The other members must be able to reach the PQ threshold without it, or they can never remove it. |
| | Most can't | A required PQ multisig that others run is a lock-in. Only reacting is left. |

## All outcomes

| | Outcome | If ECDSA is broken | If the PQ side is broken | What can freeze it | What is missing |
|---|---|---|---|---|---|
| 🟩 | Stay as you are | Compromised | — | Losing keys | Nothing |
| 🟩 | **Double multisig** | Safe | Safe | Losing keys, or a verifier that rejects valid signatures | Audit. The contracts and tools are the proof of concept [in this repo](../README.md) |
| 🟨 | Double multisig with a service in some PQ seats | Safe | Safe | The same | The service, and its way to confirm proposals with members |
| 🟨 | One multisig of 2-of-2 Safes | Safe while members keep their Safes at 2 of 2 | Safe | Losing either key of too many members | Tools for a PQ account to approve as a Safe owner. [Described here](pq-aragon.md#one-multisig-of-2-of-2-safes) |
| 🟨 | PQ-only members | Safe | Compromised | Losing keys | Tools for a setup with one multisig. Not recommended |
| 🟨 | Timelock with a PQ veto | Safe if every forged proposal is vetoed in time | Attacker can veto everything | A PQ break | Tools to veto with a PQ account. SPP already has veto stages. [Why we set it aside](pq-aragon.md#alternatives-considered) |
| 🟩 | Timelock, members' accelerator on an immutable PQ account | Safe if vetoed in time | Harmless | Nothing: proposals wait out the delay | Audit. With the members' PQ multisig as the accelerator it is the proof of concept [in this repo](../README.md#slow-path), deployed on Sepolia. A single account as the accelerator is [tested on a fork](pq-aragon.md#timelock-with-a-pq-accelerator) only |
| 🟨 | Timelock, accelerator run by a service | Safe if vetoed in time, and if the service never accelerates a forgery | Harmless | Nothing | Deployment, check and signing tools for an accelerator that is one account, and the service |
| 🟨 | Timelock, members' accelerator on a bunker account | Same, while keys can't be broken within seconds | Harmless | Nothing | The same tools, and a wallet that keeps track of the one-time keys. EthLabs' unaudited bunker account is tested as the accelerator |
| 🟥 | One multisig of dual-key accounts | Safe | Safe | Losing keys, or a bug in the account | A new account, its audit, and tools |
| 🟥 | Custom plugin | Safe | Safe | Losing keys, or a bug in the plugin | A new plugin, its audit, and tools |

## Where Ethereum stands (18 December 2026)

Taken from the Ethereum Foundation's [post-quantum pages](https://pq.ethereum.org/transition/), which change weekly:

- **Native PQ accounts are planned for Hegotá**, through frame transactions (EIP-8141) with leanSPHINCS verified natively. The Foundation favours mainnet in the first quarter of 2027. Other estimates say mid-2027, and no date is set. The specification is not frozen.
- **Migration is voluntary.** The protocol adds the option, and wallets and account owners adopt it. The pages ask multisig and wallet teams to act now, and count admin multisigs among the most exposed keys.
- **The quantum estimate is the calm part.** Most roadmaps place a machine that breaks ECDSA in the early to mid 2030s, and early machines are expected to be too slow to attack a transaction in the seconds before it is included.
- **That estimate is not the whole risk, and it can't be relied on.** A quantum computer is one way to break ECDSA. A weakness in the mathematics or a backdoor is another. AI may speed up both the machines and the attacks. The Foundation says AI adds uncertainty about how long cryptographic assumptions hold, already treats one curve (BN254) as insecure against classical attackers, and calls its current programme "war mode".

## What the questions leave out

- **A cheap ECDSA break also hits Ethereum itself.** This project assumes ordinary accounts can still send transactions during the transition. If you expect otherwise, no setup at this level helps.
- **After Hegotá, an ECDSA break can lock members out of their ordinary accounts.** The draft EIP-7851 lets an account's ECDSA key be switched off for good, by whoever can sign for it. That holds for every ECDSA account, so none of these setups adds the risk. They are meant for the time before native PQ accounts are available and trusted, and those replace them.
- **In part 2, who may veto** is set per setup. "Harmless" in the table assumes that the multisig's members hold the veto. A veto only stops the delayed proposal, so legitimate actions can always take the fast path.
- **A service can also choose its account** by question 7.
- **In part 3, every PQ account must be immutable**, so there is no question about it.
