#!/usr/bin/env bash
# Run INSIDE the container to check that the toolchain actually works, not just
# that it is installed. Needs network for the Sepolia check only.
set -uo pipefail
FAILED=0
check() {
  local desc="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  ok    $desc"; else echo "  FAIL  $desc" >&2; FAILED=1; fi
}
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

compile() {
  mkdir -p "$TMP/c/src" && cd "$TMP/c" || return 1
  printf 'pragma solidity 0.8.33;\ncontract C { uint256 public x = 1; }\n' > src/C.sol
  forge build --use 0.8.33 --offline
}
keccak() { python3 -c 'from Crypto.Hash import keccak; assert keccak.new(digest_bits=256, data=b"").hexdigest().startswith("c5d24601")'; }
pnpm_store() { case "$(pnpm store path)" in "$HOME"/.local/share/pnpm/store*) ;; *) return 1 ;; esac; }
chromium() {
  local bin
  bin="$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f \( -name headless_shell -o -name chrome-headless-shell \) | head -n1)"
  [ -n "$bin" ] && "$bin" --headless --no-sandbox --dump-dom 'data:text/html,<p>hi</p>' | grep -q hi
}
# Overridable: the public endpoint is rate-limited.
sepolia() { [ "$(cast chain-id --rpc-url "${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}")" = 11155111 ]; }

echo "smoke test: user=$(whoami) arch=$(uname -m)"
for tool in claude node pnpm git jq forge cast anvil python3; do check "$tool runs" "$tool" --version; done
check "solc 0.8.33 compiles offline" compile
check "python3 has keccak (EthLabs signer)" keccak
check "pnpm store is on its volume" pnpm_store
check "headless Chromium renders" chromium
check "Claude config dir is writable" test -w "${CLAUDE_CONFIG_DIR:-/nonexistent}"
check ".claude.json is on the mount" test -f "${CLAUDE_CONFIG_DIR:-/nonexistent}/.claude.json"
check "shell history is writable" test -w "${HISTFILE:-/nonexistent}"
check "Foundry cache is writable" test -w "$HOME/.foundry/cache"
check "Sepolia is reachable" sepolia
[ "$FAILED" -eq 0 ] && echo "smoke test passed" || { echo "smoke test FAILED" >&2; exit 1; }
