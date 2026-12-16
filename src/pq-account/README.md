# Immutable PQ account

A local copy of EthLabs' `LeanSphincsSimpleAccount` and its factory, from [PQAI-Accounts](../../lib/PQAI-Accounts) at the pinned commit. The only functional change is that **nothing can modify an account after it is created**: UUPS upgrades and `rotateOwnerKey` are removed.

## Why

The governance setup must survive a break of leanSPHINCS. Someone who can forge signatures must not gain control, and must not be able to stop the real members from signing either.

With the upstream account, a single forged signature can upgrade a member's account to a dead contract or rotate its key. Once enough members are locked out, the PQ multisig can't reach its threshold. Nothing can repair that, because replacing members needs the PQ multisig's approval. Governance is frozen for good.

An immutable account behaves like an EOA: the key always works. A forger can still approve, propose, or use up a nonce, none of which locks the member out. This assumes the account is a multisig member and nothing else: it can call any contract, so it must hold no assets and have no other role. `test/ForgedSignatures.t.sol` runs the attack against both versions.

The price is that a member can't rotate a key alone. Instead, a proposal that both multisigs approve replaces the member's address.

## Reviewing and updating

[upstream.patch](upstream.patch) is the complete difference from upstream, apart from renaming `LeanSphincsSimpleAccount` to `LeanSphincsImmutableAccount`. The factory has no other change. `make test` fails if the code and the patch disagree.

To move to a newer upstream version:

1. Update the submodule.
2. Run `scripts/check-fork.sh`. If it passes, the copied files haven't changed upstream.
3. Otherwise port the upstream changes, keep out anything that lets an account change itself, and run `scripts/check-fork.sh --update`.
4. Review the new patch, then run `make test`.

New code gives new account addresses. An existing deployment keeps its accounts until governance replaces them.

The account is still an ERC-1967 proxy, as upstream. The proxy has no upgrade function of its own, and the implementation neither has one nor uses `DELEGATECALL`.
