#!/usr/bin/env bash
# Verify that src/pq-account differs from EthLabs' pinned source only by the reviewed patch.
# Renames are normalized away, so the patch shows just the real changes.
#
#   scripts/check-fork.sh           fail if the diff isn't exactly src/pq-account/upstream.patch
#   scripts/check-fork.sh --update  rewrite the patch, after reviewing the new diff
set -euo pipefail
cd "$(dirname "$0")/.."

patch=src/pq-account/upstream.patch
current="$(mktemp)"; trap 'rm -f "$current"' EXIT
for f in Account AccountFactory; do
  sed 's/LeanSphincsSimpleAccount/LeanSphincsImmutableAccount/g' "lib/PQAI-Accounts/src/LeanSphincsSimple$f.sol" \
    | diff -u --label "upstream/$f.sol" --label "local/$f.sol" - "src/pq-account/LeanSphincsImmutable$f.sol" >>"$current" \
    || [ $? -eq 1 ]
done

if [ "${1:-}" = --update ]; then cp "$current" "$patch"; echo "Updated $patch. Review it."; exit; fi
diff -u "$patch" "$current" || { echo "src/pq-account no longer differs from upstream by exactly $patch" >&2; exit 1; }
