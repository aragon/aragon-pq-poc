# Claim the bind-mounted Claude config dir.
#
# devcontainer.json's initializeCommand creates the host directory as the host
# user, so the usual case is already correct. This stays as a repair for the
# ones it can't cover: a directory left root-owned by an earlier root container,
# or by a `-v`-style mount that invented it (gotchas #12). Whatever the cause,
# the symptom is that every later write (credentials, history, .claude.json)
# fails with EACCES. Best-effort: on an already-correct virtiofs mount chown
# legitimately fails, and postCreate.sh runs under `set -e`, so a harmless
# failure must not abort container creation.
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

if [ ! -d "$CLAUDE_DIR" ]; then
  echo "    warning: $CLAUDE_DIR does not exist — is the host bind mount configured?"
else
  sudo chown -R "$(id -u):$(id -g)" "$CLAUDE_DIR" 2>/dev/null || true
fi
