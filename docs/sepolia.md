# Sepolia deployment

A test deployment, live since 10 December 2026. All three members are test keys held by one person, so it protects nothing. [deployments/sepolia.json](../deployments/sepolia.json) is the full record.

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

## The test keys

These are for whoever runs this deployment and aren't in the repo. To try the setup yourself, [deploy your own](../README.md#deploy). All keys come from the seed phrase in `.env`, which git ignores. Account 0 is the deployer, 1 alice, 2 bob and 3 carol.

- **Ethereum keys** are at `m/44'/60'/0'/0/<n>`.
- **PQ keys** are at `m/83696968'/128169'/32'/<n>'`. Their encrypted files are in `keys/`, also ignored by git, with the password `TEST_KEYS_PASSWORD` from `.env`. `scripts/pq key new keys/alice.keystore.json --index 1` recreates one.

Foundry keeps its accounts in the container's home folder, which is lost on rebuild. Import them again, typing the key when asked:

```sh
cast wallet import pq-sepolia-alice --interactive
```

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

Repeat the approvals as a second member before executing. To do all this in a browser, run `make web-serve` and open <http://localhost:5173>. The [README](../README.md#use-it) explains the commands.

- **"block range extends beyond current head block"**, or a step that doesn't see the previous one: the public RPC's nodes are a block or two apart. Wait a few seconds and try again.
- **To deploy another setup,** copy `config/sepolia.json` and choose a new record file. The PQ account factory is reused. The same PQ keys give the same PQ accounts.
