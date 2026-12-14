#!/usr/bin/env bash
# Check a live setup against its record. Read-only.
# Exits with 1 if a requirement is violated, and 2 if the check couldn't run.
#
#   scripts/check.sh <record.json> --rpc-url <url>
set -euo pipefail
cd "$(dirname "$0")/.."

[ $# -eq 3 ] && [ "$2" = --rpc-url ] || { sed -n '2,5s/^# \{0,1\}//p' "$0" >&2; exit 2; }
make -s build

# On failure forge prints every trace, which buries the findings. Show just those.
if output="$(forge script script/Check.s.sol:Check --sig 'run(string)' "$1" --rpc-url "$3" 2>&1)"; then
  grep 'All security requirements hold' <<<"$output" && exit 0
fi
grep -E '^ +FAIL \[' <<<"$output" >&2 && exit 1
echo "The check itself failed:" >&2
tail -n 20 <<<"$output" | cut -c1-300 >&2
exit 2
