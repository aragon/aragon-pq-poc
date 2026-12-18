# Sepolia deployment

A test deployment, live since 10 December 2026, and [a second one with a slow path](#deployment-with-a-slow-path). All three members are test keys held by one person, so neither protects anything. [deployments/sepolia.json](../deployments/sepolia.json) is the full record of the first.

| Contract | Address |
|---|---|
| DAO contract | [`0x13570dee593531ea301B46CC86dc755678cBa28b`](https://sepolia.etherscan.io/address/0x13570dee593531ea301B46CC86dc755678cBa28b) |
| SPP | [`0x38229BFbB2cE2d62b4c9798ECF25c08957651bB0`](https://sepolia.etherscan.io/address/0x38229BFbB2cE2d62b4c9798ECF25c08957651bB0) |
| Conventional multisig, 2 of 3 | [`0x215f33ac2946ecf1EBc374fc7a7c017c2F680506`](https://sepolia.etherscan.io/address/0x215f33ac2946ecf1EBc374fc7a7c017c2F680506) |
| PQ multisig, 2 of 3 | [`0x872155D6bd4064472aE76947A16D5Bd2d1cDC18E`](https://sepolia.etherscan.io/address/0x872155D6bd4064472aE76947A16D5Bd2d1cDC18E) |
| PQ account factory | [`0xB917867150554582071EFeb9e82665463F6E354C`](https://sepolia.etherscan.io/address/0xB917867150554582071EFeb9e82665463F6E354C) |
| GovernanceDeployment | [`0x10820d0a3ec99955d8534E3e18a44d39cE792476`](https://sepolia.etherscan.io/address/0x10820d0a3ec99955d8534E3e18a44d39cE792476) |

## First proposal

It returned 0.001 ETH from the DAO contract to the deployer, after two ECDSA and two PQ approvals. PQ approvals were submitted and paid for by the deployer's account.

| Step | Transaction | Gas |
|---|---|---|
| Deploy the PQ account factory | [`0x7bf558a9…`](https://sepolia.etherscan.io/tx/0x7bf558a97dcc4abd36446dab669cecdb5df6453459a0865a4dca84b40f81099e) | 9,388,351 |
| Deploy the DAO contract, SPP and both multisigs | [`0x5bb237ad…`](https://sepolia.etherscan.io/tx/0x5bb237ad1660fe943e4b1a2e24d5cd23b192d5c3fca6b276a78f2c61b864f029) | 21,074,728 |
| Create the proposal | [`0x92306435…`](https://sepolia.etherscan.io/tx/0x92306435f6350d33b319d2ba13de24b7d93e449823a1dc0b52492e67307433de) | 2,848,640 |
| ECDSA approval, alice | [`0x5a566368…`](https://sepolia.etherscan.io/tx/0x5a5663681386a1eb246210159d75adf7d592fdb8bd0fdf08caa64209e8d26400) | 251,848 |
| ECDSA approval, bob | [`0xe15e3457…`](https://sepolia.etherscan.io/tx/0xe15e3457a65a600eaca2bc73835949b7b847ed121853e7d052610f6794019d37) | 153,928 |
| PQ approval, alice, deploying the account | [`0x94b5da4a…`](https://sepolia.etherscan.io/tx/0x94b5da4a55082042246ba72ef23a7c50da7ca65785f1db6f709e34b00240683a) | 1,342,728 |
| PQ approval, carol, deploying the account | [`0x56cf9f58…`](https://sepolia.etherscan.io/tx/0x56cf9f58747f8836a8c763654e793a18e4b592ec2d7d1791206fd918dd28603c) | 1,244,788 |
| Execute | [`0x8ac84693…`](https://sepolia.etherscan.io/tx/0x8ac84693d9a9bb132a2f278c6e052431f555626e590f68fba9871804901b7bbb) | 141,669 |

Executing cost less than on the fork (328K) because the recipient already existed.

A second proposal, `0xe6c0657e6aeb386219a09293940be4ab687203f4968efd59603552818256b3ea`, was left open until 17 December 2026 to try the web page with. Alice's PQ approval of it was [made from the Aragon app](https://sepolia.etherscan.io/tx/0xbcda76cd3fb4222895663056c05ffa76ae184c9d4e0a37815bc636a5049306d2).

An earlier deployment, [`0x585A…D84F`](https://sepolia.etherscan.io/address/0x585Adb7F57542D70A8BE48a114182D1cA2bbD84F), had random PQ keys. It is empty and abandoned.

## Deployment with a slow path

A second test deployment, live since 18 December 2026, with the same members and keys. It is the double multisig plus a [slow path](../README.md#slow-path): proposals created on it need the conventional multisig only and can be executed 10 minutes later, unless a conventional member cancels them. That makes it a [timelock with a PQ accelerator](pq-aragon.md#timelock-with-a-pq-accelerator), where the PQ multisig is the accelerator. The delay is short so that it can be tried out. [deployments/sepolia-slow.json](../deployments/sepolia-slow.json) is the full record, made from [config/sepolia-slow.json](../config/sepolia-slow.json).

| Contract | Address |
|---|---|
| DAO contract | [`0x52Aad5C87Fcc4575164b9B87eBC2104f7515d9c2`](https://sepolia.etherscan.io/address/0x52Aad5C87Fcc4575164b9B87eBC2104f7515d9c2) |
| SPP, the fast path | [`0x7A0a01B31B1fd644477b23a3D1f65B0E603198d1`](https://sepolia.etherscan.io/address/0x7A0a01B31B1fd644477b23a3D1f65B0E603198d1) |
| SPP, the slow path | [`0x52b69Bc1DF6f3Db214216bA0Bf0dd4EB8ee5703f`](https://sepolia.etherscan.io/address/0x52b69Bc1DF6f3Db214216bA0Bf0dd4EB8ee5703f) |
| Conventional multisig, 2 of 3 | [`0xF6B9cf4EC526EfeA0B578AF069a547f130be92BD`](https://sepolia.etherscan.io/address/0xF6B9cf4EC526EfeA0B578AF069a547f130be92BD) |
| PQ multisig, 2 of 3 | [`0xE3Ee78945eB96fA4acd9Cc2BB70D2ae07fC9572b`](https://sepolia.etherscan.io/address/0xE3Ee78945eB96fA4acd9Cc2BB70D2ae07fC9572b) |
| GovernanceDeployment | [`0x4011CdE67fC263C2B0aC8Bfed4684Fc73F87A345`](https://sepolia.etherscan.io/address/0x4011CdE67fC263C2B0aC8Bfed4684Fc73F87A345) |

The PQ account factory and the members' PQ accounts are those of the first deployment.

Three proposals show the ways a proposal can go. Each would return 0.001 ETH from the DAO contract to the deployer.

| Step | Transaction | Gas |
|---|---|---|
| Deploy the DAO contract, both SPPs and both multisigs | [`0x32560aa0…`](https://sepolia.etherscan.io/tx/0x32560aa0378afba1c6b45af21b8e70bc09a75ad33f5f510edcbd577590738fc7) | 25,554,826 |
| **Slow path, executed.** Create the proposal | [`0xb76ffd32…`](https://sepolia.etherscan.io/tx/0xb76ffd32ef00a5b921e9c4362c37462ac00258d10ed9cba0cdf56a022a5928cb) | 1,809,413 |
| ECDSA approval, alice | [`0x600177e1…`](https://sepolia.etherscan.io/tx/0x600177e18fd608285a9635b5b4d85534902dc598cef3cb5015123bb6ddd71911) | 251,848 |
| ECDSA approval, bob | [`0x52f5a355…`](https://sepolia.etherscan.io/tx/0x52f5a3550dde3cc21983c4fbb2eeb1c88aa4d6772940448ecad58a36d85118ce) | 153,928 |
| Start the delay | [`0x7f2e45f6…`](https://sepolia.etherscan.io/tx/0x7f2e45f6a46d78230a47b3afcd1bc065606a9f1ea73bf323c1afa52785a55f33) | 91,391 |
| Execute, 10 minutes later and without a PQ approval | [`0x06fa53dd…`](https://sepolia.etherscan.io/tx/0x06fa53dd6a3473f76e2eea7c3b7d419f4a047bcfad3ce236954d01f068b61fcd) | 101,208 |
| **Slow path, canceled.** Create the proposal | [`0x1a0f81a8…`](https://sepolia.etherscan.io/tx/0x1a0f81a834818252257c600ed4c40296479b7fe093066755be7d36713726d51c) | 1,808,766 |
| ECDSA approval, alice | [`0x909864aa…`](https://sepolia.etherscan.io/tx/0x909864aa405047e05aba0dd564702f93f0300de88635d2c276a3a8ca3544a5d9) | 251,836 |
| ECDSA approval, bob | [`0x403eeaa6…`](https://sepolia.etherscan.io/tx/0x403eeaa621bc6c9a94ac10dfd5d1f9712686b699f1d10f753c4e1ffc24b880df) | 153,916 |
| Start the delay | [`0x404e6816…`](https://sepolia.etherscan.io/tx/0x404e6816342c6d43bdbd8533ff935e45515f6a7514c0d4ecfc5461813d8e6392) | 91,379 |
| Cancel, carol | [`0x27e28e33…`](https://sepolia.etherscan.io/tx/0x27e28e3328386bf3b65500f90838a4805fdef3a7875787e16f6aaa0da3fb67a0) | 83,663 |
| **Fast path.** Create the proposal | [`0x77631722…`](https://sepolia.etherscan.io/tx/0x77631722b34f85a54a1a62a56cd1b626be6e69e6266fd78d0993ce79e863aad4) | 2,849,274 |
| ECDSA approval, alice | [`0xe21a1b22…`](https://sepolia.etherscan.io/tx/0xe21a1b22ee86745b654e6920f8dc1862639bcfc61fc3df87ccd29d0bc23d9311) | 251,848 |
| ECDSA approval, bob | [`0x68b5e084…`](https://sepolia.etherscan.io/tx/0x68b5e0841ad116aa74b346c66893eb77147c6539f82917045a648f8657661172) | 153,928 |
| PQ approval, alice | [`0x8c8f70bd…`](https://sepolia.etherscan.io/tx/0x8c8f70bdef793b333f17a84192eb5c6ca2f736706edf641e0f83b035ffe36eec) | 633,261 |
| PQ approval, carol | [`0xbd8e51d6…`](https://sepolia.etherscan.io/tx/0xbd8e51d649e05cd7684ff8632b96ed20348bf1638f54a20454c072248b61cb8d) | 562,072 |
| Execute, at once | [`0xf560d99b…`](https://sepolia.etherscan.io/tx/0xf560d99b9f4030d63db238d3863ab5c8dc690d10de409b4bc8f16f3250649ec7) | 141,669 |

## The test keys

These are for whoever runs this deployment and aren't in the repo. To try the setup yourself, [deploy your own](../README.md#deploy). All keys come from the seed phrase in `.env`, which git ignores. Account 0 is the deployer, 1 alice, 2 bob and 3 carol.

- **Ethereum keys** are at `m/44'/60'/0'/0/<n>`.
- **PQ keys** are at `m/83696968'/128169'/32'/<n>'`. Their encrypted files are in `keys/`, also ignored by git, with the password `TEST_KEYS_PASSWORD` from `.env`. `scripts/pq key new keys/alice.keystore.json --index 1` recreates one.

Foundry keeps its accounts in the container's home folder, which is lost on rebuild. Import them again, typing the key when asked:

```sh
cast wallet import pq-sepolia-alice --interactive
```

To skip the password prompts, add `--password-file <file>` to the commands below, with a file outside the repo.

## Runbook

```sh
export ETH_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
record=deployments/sepolia.json

scripts/check.sh $record --rpc-url "$ETH_RPC_URL"
scripts/pq proposal list    $record
scripts/pq proposal create  $record actions.json --metadata "What this is for" --account pq-sepolia-alice
scripts/pq proposal approve $record <id> --account pq-sepolia-alice
scripts/pq proposal approve $record <id> --pq-key keys/alice.keystore.json --account pq-sepolia-deployer
scripts/pq proposal execute $record <id> --account pq-sepolia-deployer
```

For the slow path, use `record=deployments/sepolia-slow.json`:

```sh
scripts/pq proposal create  $record actions.json --slow --metadata "What this is for" --account pq-sepolia-alice
scripts/pq proposal approve $record <id> --account pq-sepolia-alice
scripts/pq proposal advance $record <id> --account pq-sepolia-deployer   # starts the 10 minutes
scripts/pq proposal cancel  $record <id> --account pq-sepolia-carol      # or
scripts/pq proposal execute $record <id> --account pq-sepolia-deployer   # once they are over
```

Repeat the approvals as a second member before executing. To do all this in a browser, run `make web-serve` and open <http://localhost:5173>. The [README](../README.md#use-it) explains the commands.

- **"block range extends beyond current head block"**, or a step that doesn't see the previous one: the public RPC's nodes are a block or two apart. Wait a few seconds and try again.
- **To deploy another setup,** copy `config/sepolia.json` and choose a new record file. The PQ account factory is reused. The same PQ keys give the same PQ accounts.
