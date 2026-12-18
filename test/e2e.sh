#!/usr/bin/env bash
# Full flow against a real node (anvil forking Sepolia): deploy with the operator scripts, propose,
# approve with both bodies, execute, check, then break a requirement and expect the check to fail.
# Prints gas from receipts. Forge's own gas figures leave out Amsterdam's state gas.
#
# Keys derive from public strings. They match config/local.json and must never hold anything.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${E2E_PORT:-8546}"
export ETH_RPC_URL="http://127.0.0.1:$PORT"
FORK_URL="${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"
PASSWORD='e2e test password' # of the key files below, whose seeds are public anyway
tmp="$(mktemp -d)"
record=deployments/local/e2e.json
slow_record=deployments/local/e2e-slow.json

fail() { echo "E2E FAILED: $*" >&2; exit 1; }
key() { cast keccak "pq-aragon test $1"; }
field() { jq -er "$1" "$record"; }
call() { cast call "$@" | awk '{print $1}'; }
fund() { cast rpc anvil_setBalance "$1" 0x8ac7230489e80000 >/dev/null; }

# pq <label> <pq arguments...>: runs the tool in a terminal, prints the gas used, leaves its output in $tmp/pq
pq() {
  local label="$1"; shift
  python3 test/answer.py "$PASSWORD" scripts/pq proposal "$@" >"$tmp/pq" || { cat "$tmp/pq" >&2; fail "$label"; }
  local gas; gas="$(sed -n 's/.*gas used: //p' "$tmp/pq")"
  [ -z "$gas" ] || printf '%12s  %s\n' "$gas" "$label"
}

# refuse <expected message> <pq arguments...>
refuse() {
  local expected="$1"; shift
  if python3 test/answer.py "$PASSWORD" scripts/pq proposal "$@" >"$tmp/pq"; then fail "should refuse: $*"; fi
  grep -q "$expected" "$tmp/pq" || { cat "$tmp/pq" >&2; fail "refused for another reason: $*"; }
}

expect() { grep -qF -- "$1" "$tmp/pq" || { cat "$tmp/pq" >&2; fail "the tool should have printed: $1"; }; }
created() { ID="$(sed -n 's/^Created proposal //p' "$tmp/pq")"; [ -n "$ID" ] || fail "no proposal ID"; }

# The PQ key decides, and an unrelated account submits and pays.
as_pq() { echo --pq-key "$tmp/$1.keystore.json" --private-key "$SUBMITTER"; }
transfer() { echo "[{\"to\": \"$RECIPIENT\", \"value\": \"$1\"}]" >"$tmp/actions.json"; }
can_execute() { call "$SPP" 'canExecute(uint256)(bool)' "$ID"; }

# ---------------------------------------------------------------- setup
anvil --port "$PORT" --fork-url "$FORK_URL" >"$tmp/anvil.log" 2>&1 &
trap 'kill %1 2>/dev/null || true; rm -rf "$tmp" "$record" "$slow_record"' EXIT
for _ in $(seq 60); do cast block-number >/dev/null 2>&1 && break; sleep 0.5; done
cast block-number >/dev/null || { cat "$tmp/anvil.log" >&2; fail "anvil didn't start"; }

# Fresh accounts: anvil's well-known ones have EIP-7702 code on Sepolia, which EntryPoint rejects.
DEPLOYER="$(cast keccak 'pq-aragon local deployer')"
SUBMITTER="$(cast keccak 'pq-aragon local submitter')"
for k in "$DEPLOYER" "$SUBMITTER" "$(key alice)" "$(key bob)" "$(key dave)"; do fund "$(cast wallet address "$k")"; done

for name in alice bob dave; do
  node packages/core/test/keyfile.ts "$(cast keccak "pq-aragon test seed $name")" "$name" "$PASSWORD" >"$tmp/$name.keystore.json"
done

# The check wants conventional members that have sent a transaction. Dave gets his later.
for eoa in $(jq -r '.members[].eoa' config/local.json); do cast rpc anvil_setNonce "$eoa" 0x1 >/dev/null; done

rm -f "$record"
scripts/deploy.sh config/local.json "$record" --rpc-url "$ETH_RPC_URL" --private-key "$DEPLOYER" >"$tmp/deploy.log" 2>&1 \
  || { cat "$tmp/deploy.log" >&2; fail "deployment"; }
SPP="$(field .spp)" PQ="$(field .pqMultisig)" DAO="$(field .dao)"
RECIPIENT="$(cast wallet address "$(cast keccak 'pq-aragon local recipient')")"
fund "$DAO"

echo "         gas"
for hash in $(jq -r '.transactions[].hash' broadcast/Deploy.s.sol/11155111/run-latest.json); do
  printf '%12s  %s\n' "$(cast receipt "$hash" gasUsed)" "deployment transaction"
done

# ---------------------------------------------------------------- flow
transfer 1000
pq "create proposal" create "$record" "$tmp/actions.json" --metadata "Pay the recipient" --private-key "$(key alice)"
created
pq "ECDSA approval (alice)" approve "$record" "$ID" --private-key "$(key alice)"
refuse "can't execute" execute "$record" "$ID" --private-key "$SUBMITTER"
refuse "ApprovalCastForbidden" approve "$record" "$ID" --private-key "$SUBMITTER"
pq "ECDSA approval (bob)" approve "$record" "$ID" --private-key "$(key bob)"
[ "$(can_execute)" = false ] || fail "executable with the conventional body alone"
pq "PQ approval (alice), deploying the account" approve "$record" "$ID" $(as_pq alice)
refuse "already approved" approve "$record" "$ID" $(as_pq alice)
refuse "belongs to no member" approve "$record" "$ID" $(as_pq dave)
[ "$(can_execute)" = false ] || fail "executable one PQ approval short"
# EntryPoint refuses submitters with code. Anvil's first default account has an EIP-7702 delegation on Sepolia.
delegated=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
cast rpc anvil_setCode "$(cast wallet address "$delegated")" "0xef0100$(cut -c3- <<<"$DAO")" >/dev/null
refuse "submitting account has code" approve "$record" "$ID" --pq-key "$tmp/bob.keystore.json" --private-key "$delegated"
pq "PQ approval (bob), deploying the account" approve "$record" "$ID" $(as_pq bob)
expect "anyone can execute it now"
pq "execute" execute "$record" "$ID" --private-key "$SUBMITTER"
[ "$(cast balance "$RECIPIENT")" = 1000 ] || fail "the action had no effect"

# A PQ key can propose too. Approvals are cheaper now that the accounts exist.
transfer 2000
pq "create proposal with a PQ key" create "$record" "$tmp/actions.json" $(as_pq alice)
created
pq "PQ approval (alice)" approve "$record" "$ID" $(as_pq alice)
pq "PQ approval (bob)" approve "$record" "$ID" $(as_pq bob)
[ "$(can_execute)" = false ] || fail "executable with the PQ body alone"

# ---------------------------------------------------------------- replace carol with dave, in both multisigs
next="$tmp/next.json"
dave="dave:$(cast wallet address "$(key dave)"):$(jq -r .publicKey "$tmp/dave.keystore.json")"
refuse "never sent a transaction" change-members "$record" --new-record "$next" --add "$dave" --remove carol --private-key "$(key alice)"
cast rpc anvil_setNonce "$(cast wallet address "$(key dave)")" 0x1 >/dev/null
pq "propose replacing a member" change-members "$record" --new-record "$next" --add "$dave" --remove carol --private-key "$(key alice)"
created
pq "show" show "$record" "$ID"
expect "Add to the PQ multisig"
expect "Confirm them directly with: dave"
for name in alice bob; do
  pq "ECDSA approval ($name)" approve "$record" "$ID" --private-key "$(key $name)"
  pq "PQ approval ($name)" approve "$record" "$ID" $(as_pq $name)
done
pq "execute the replacement" execute "$record" "$ID" --private-key "$SUBMITTER"
if scripts/check.sh "$record" --rpc-url "$ETH_RPC_URL" >/dev/null 2>&1; then fail "the old record should no longer pass"; fi
mv "$next" "$record"
scripts/check.sh "$record" --rpc-url "$ETH_RPC_URL" >"$tmp/check.log" 2>&1 || { cat "$tmp/check.log" >&2; fail "the new record should pass"; }

transfer 3000
pq "create proposal (dave)" create "$record" "$tmp/actions.json" --metadata '<img src=x onerror=alert(1)>' --private-key "$(key dave)"
created
pq "PQ approval (dave), deploying the account" approve "$record" "$ID" $(as_pq dave)
pq "list" list "$record"
[ "$(grep -c ^0x "$tmp/pq")" = 4 ] || fail "there should be four proposals"

# ---------------------------------------------------------------- the rest of that proposal, in the web page
node packages/web/test/e2e.ts "$record" "$ETH_RPC_URL" "$tmp" "$PASSWORD" "$ID" "${E2E_SCREENSHOTS:-}" || fail "web page"
[ "$(cast balance "$RECIPIENT")" = 4000 ] || fail "the web page didn't execute the proposal"
echo "The web page works"

# ---------------------------------------------------------------- a second setup, with a slow path
rm -f "$slow_record"
scripts/deploy.sh config/local-slow.json "$slow_record" --rpc-url "$ETH_RPC_URL" --private-key "$DEPLOYER" >"$tmp/deploy.log" 2>&1 \
  || { cat "$tmp/deploy.log" >&2; fail "deployment with a slow path"; }
SLOW="$(jq -er .slowSpp "$slow_record")" SLOW_DAO="$(jq -er .dao "$slow_record")"
fund "$SLOW_DAO"
hash="$(jq -r '.transactions[] | select(.contractName == "GovernanceDeployment") | .hash' broadcast/Deploy.s.sol/11155111/run-latest.json)"
printf '%12s  %s\n' "$(cast receipt "$hash" gasUsed)" "deployment transaction, with a slow path"

slow_proposal() {
  transfer "$1"
  pq "create slow proposal" create "$slow_record" "$tmp/actions.json" --slow --metadata "Slow payment" --private-key "$(key alice)"
  expect "needs the conventional multisig only"
  created
}
refuse "no slow path" create "$record" "$tmp/actions.json" --slow --private-key "$(key alice)"
slow_proposal 5000
pq "ECDSA approval of a slow proposal (alice)" approve "$slow_record" "$ID" --private-key "$(key alice)"
refuse "can't advance" advance "$slow_record" "$ID" --private-key "$SUBMITTER"
refuse "takes no PQ approvals" approve "$slow_record" "$ID" $(as_pq bob)
pq "ECDSA approval of a slow proposal (bob)" approve "$slow_record" "$ID" --private-key "$(key bob)"
expect "Start the delay"
refuse "can't execute" execute "$slow_record" "$ID" --private-key "$SUBMITTER"
refuse "can't be canceled yet" cancel "$slow_record" "$ID" --private-key "$(key bob)"
pq "start the delay" advance "$slow_record" "$ID" --private-key "$SUBMITTER"
refuse "in its delay" execute "$slow_record" "$ID" --private-key "$SUBMITTER"
PAID="$ID"

slow_proposal 7000
for name in alice bob; do pq "ECDSA approval ($name)" approve "$slow_record" "$ID" --private-key "$(key $name)"; done
pq "start the delay" advance "$slow_record" "$ID" --private-key "$SUBMITTER"
refuse "DaoUnauthorized" cancel "$slow_record" "$ID" --private-key "$SUBMITTER"
pq "cancel (bob)" cancel "$slow_record" "$ID" --private-key "$(key bob)"
CANCELED="$ID"

# Both multisigs can still act at once.
transfer 6000
pq "create proposal on the fast path" create "$slow_record" "$tmp/actions.json" --private-key "$(key alice)"
created
for name in alice bob; do
  pq "ECDSA approval ($name)" approve "$slow_record" "$ID" --private-key "$(key $name)"
  pq "PQ approval ($name)" approve "$slow_record" "$ID" $(as_pq $name)
done
pq "execute on the fast path" execute "$slow_record" "$ID" --private-key "$SUBMITTER"
[ "$(cast balance "$RECIPIENT")" = 10000 ] || fail "the fast path of the second setup had no effect"

cast rpc evm_increaseTime 600 >/dev/null; cast rpc anvil_mine >/dev/null
pq "execute after the delay" execute "$slow_record" "$PAID" --private-key "$SUBMITTER"
[ "$(cast balance "$RECIPIENT")" = 15000 ] || fail "the slow proposal had no effect"
refuse "canceled" execute "$slow_record" "$CANCELED" --private-key "$SUBMITTER"
pq "list" list "$slow_record"
[ "$(grep -c 'slow path:' "$tmp/pq")" = 2 ] || fail "there should be two slow proposals"

scripts/check.sh "$slow_record" --rpc-url "$ETH_RPC_URL" >"$tmp/check.log" 2>&1 || { cat "$tmp/check.log" >&2; fail "the setup with a slow path should pass"; }
cast rpc anvil_impersonateAccount "$SLOW_DAO" >/dev/null
cast send "$SLOW_DAO" 'grant(address,address,bytes32)' "$SLOW" "$(cast wallet address "$SUBMITTER")" "$(cast keccak CANCEL_PERMISSION)" --from "$SLOW_DAO" --unlocked >/dev/null
if scripts/check.sh "$slow_record" --rpc-url "$ETH_RPC_URL" >"$tmp/check.log" 2>&1; then fail "the check missed another canceler"; fi
grep -q 'FAIL \[R9\]' "$tmp/check.log" || { tail -5 "$tmp/check.log" >&2; fail "the check failed for another reason"; }
echo "The slow path works"

# ---------------------------------------------------------------- check
cast rpc anvil_impersonateAccount "$DAO" >/dev/null
cast send "$DAO" 'grant(address,address,bytes32)' "$DAO" "$PQ" "$(cast keccak EXECUTE_PERMISSION)" --from "$DAO" --unlocked >/dev/null
if scripts/check.sh "$record" --rpc-url "$ETH_RPC_URL" >"$tmp/check.log" 2>&1; then fail "the check missed a broken requirement"; fi
grep -q 'FAIL \[R1\]' "$tmp/check.log" || { tail -5 "$tmp/check.log" >&2; fail "the check failed for another reason"; }
echo "The check caught the break:"; cat "$tmp/check.log"
echo "E2E passed"
