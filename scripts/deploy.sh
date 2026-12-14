#!/usr/bin/env bash
# Deploy a setup, write its record from the chain, and check it.
#
#   scripts/deploy.sh <config.json> <record.json> --rpc-url <url> [wallet flags]
#
# Wallet flags go to `forge script` unchanged, e.g. --account <name>, --ledger or, for throwaway
# test keys only, --private-key <key>. The deployer needs ETH but ends up with no authority.
set -euo pipefail
cd "$(dirname "$0")/.."

[ $# -ge 4 ] && [ "$3" = --rpc-url ] || { sed -n '2,8s/^# \{0,1\}//p' "$0" >&2; exit 2; }
config="$1" record="$2" rpc="$4"
shift 4
[ ! -e "$record" ] || { echo "$record already exists. Move it away first." >&2; exit 1; }

make -s build
chain="$(cast chain-id --rpc-url "$rpc")"

forge script script/Deploy.s.sol:Deploy --sig 'run(string)' "$config" --rpc-url "$rpc" --broadcast --slow "$@"

# The address and block come from the receipt of what was mined, not from the simulation.
run="broadcast/Deploy.s.sol/$chain/run-latest.json"
hash="$(jq -er '.transactions[] | select(.contractName == "GovernanceDeployment") | .hash' "$run")"
receipt="$(cast receipt "$hash" --json --rpc-url "$rpc")"
[ "$(jq -r .status <<<"$receipt")" = 0x1 ] || { echo "deployment transaction $hash failed" >&2; exit 1; }
deployment="$(jq -er .contractAddress <<<"$receipt")"
block="$(cast to-dec "$(jq -er .blockNumber <<<"$receipt")")"

# Behind a load balancer, the next node asked may not have the deployment's block yet.
for _ in $(seq 30); do
  [ "$(cast block-number --rpc-url "$rpc")" -ge "$block" ] && [ "$(cast code "$deployment" --rpc-url "$rpc")" != 0x ] && break
  sleep 2
done
mkdir -p "$(dirname "$record")"
forge script script/Deploy.s.sol:WriteRecord --sig 'run(string,address,uint256,string)' \
  "$config" "$deployment" "$block" "$record" --rpc-url "$rpc"
for _ in 1 2 3 4; do
  scripts/check.sh "$record" --rpc-url "$rpc" && exit
  [ $? -eq 2 ] || exit 1 # a violated requirement, not a lagging node
  sleep 6
done
echo "$record was written, but couldn't be checked. Run scripts/check.sh again." >&2
exit 2
