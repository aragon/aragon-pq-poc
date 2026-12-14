# Pre-accept the workspace trust dialog.
#
# Without this, Claude Code silently drops every project-scoped
# permissions.allow entry from .claude/settings.local.json and re-asks on
# first launch — which, in an unattended run, means it just hangs.
#
# The entry is keyed by the workspace's ABSOLUTE path, which is why
# devcontainer.json pins `workspaceFolder` instead of letting it be derived.
#
# Idempotent: merges into whatever is already in the file rather than
# rewriting it, so a persisted host config dir keeps its history and settings.
#
# Note what this does NOT do: it does not log you in. `claude auth login` (or
# `claude setup-token`) is interactive and deliberately not scripted here. That
# login survives rebuilds because the whole config dir is bind-mounted from the
# host, not because of anything this snippet does.
WORKSPACE="${WORKSPACE_FOLDER:-$PWD}"

if command -v node >/dev/null 2>&1; then
  WORKSPACE="$WORKSPACE" node -e '
    const fs = require("fs"), path = require("path");
    const dir = process.env.CLAUDE_CONFIG_DIR || process.env.HOME;
    const p = path.join(dir, ".claude.json");
    let j = {};
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { /* first run */ }
    j.projects ??= {};
    const w = process.env.WORKSPACE;
    j.projects[w] = { ...j.projects[w], hasTrustDialogAccepted: true };
    fs.writeFileSync(p, JSON.stringify(j, null, 2));
    console.log("    trusted workspace:", w);
  '
else
  echo "    skipped: no node in the image (this snippet needs one to edit .claude.json)"
fi
