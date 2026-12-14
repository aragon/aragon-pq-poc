#!/usr/bin/env bash
# Runs ONCE, after the container is created (devcontainer.json postCreateCommand).
#
# It does almost nothing itself: every real step lives in a numbered snippet
# under postCreate.d/, so an overlay adds behaviour by dropping in a file rather
# than by patching this script. Keep it that way — merge conflicts in a shared
# shell script are exactly what the overlay model exists to avoid.
#
# Anything that must run on EVERY container start (the egress firewall, for
# instance) belongs in postStart.d/ instead — see overlays/firewall/.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# postCreateCommand runs with cwd = workspaceFolder, which is the only reliable
# way to learn it: no devcontainer-provided env var holds it inside the
# container. Snippets read $WORKSPACE_FOLDER rather than assuming their own cwd,
# since a snippet may `cd` elsewhere.
WORKSPACE_FOLDER="${WORKSPACE_FOLDER:-$PWD}"
export SCRIPT_DIR WORKSPACE_FOLDER

shopt -s nullglob
for snippet in "$SCRIPT_DIR"/postCreate.d/*.sh; do
  echo "==> postCreate: $(basename "$snippet")"
  # Sourced, not executed: snippets share exported state (SCRIPT_DIR,
  # WORKSPACE_FOLDER) and a failure in one must abort container creation
  # loudly rather than be swallowed by a subshell's exit code.
  # shellcheck source=/dev/null
  source "$snippet"
done
shopt -u nullglob

echo "==> postCreate: done"
