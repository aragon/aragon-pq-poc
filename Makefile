SEPOLIA_RPC_URL ?= https://ethereum-sepolia-rpc.publicnode.com
export SEPOLIA_RPC_URL

.PHONY: build build-pq check-fork pq-config test test-ts e2e fork web web-serve

build: build-pq
	@forge build

# EthLabs' contracts need their own compiler settings, so they build as their own project.
build-pq:
	@forge build --root lib/PQAI-Accounts --quiet

# src/pq-account must differ from EthLabs' source only by the reviewed patch.
check-fork:
	@scripts/check-fork.sh

# Regenerates the constants the TypeScript code uses to compute account addresses.
pq-config: build
	forge script script/PQAccountConfig.s.sol --sig 'run()' --rpc-url $(SEPOLIA_RPC_URL)

# The contract tests run against a fork of the latest Sepolia block.
test: build check-fork test-ts
	forge test

test-ts: node_modules
	pnpm -s typecheck
	pnpm -s test

node_modules: pnpm-lock.yaml
	pnpm install --frozen-lockfile
	@touch node_modules

# The operator scripts and a full proposal against a local node. Prints gas per transaction.
e2e: build node_modules
	test/e2e.sh

# A local Sepolia fork on port 8545.
fork:
	anvil --fork-url $(SEPOLIA_RPC_URL)

# The web page for one DAO, as static files in packages/web/dist.
RECORD ?= deployments/sepolia.json
web: node_modules
	node packages/web/build.ts $(RECORD)

# The same page on http://localhost:5173, rebuilt on changes.
web-serve: node_modules
	node packages/web/build.ts $(RECORD) --serve
