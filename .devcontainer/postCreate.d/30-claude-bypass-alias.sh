# Make the CLI skip per-command approval prompts in the integrated terminal.
#
# The container is the security boundary; inside it, prompting for every `ls`
# only trains you to hit "yes". This covers the CLI only — the VS Code
# extension spawns its own bundled binary and never sources ~/.bashrc, which is
# what customizations.vscode.settings in devcontainer.json is for.
#
# HARD CONSTRAINT: Claude Code refuses --dangerously-skip-permissions when it
# is running as root (uid 0). If this container runs as root — the usual reason
# is docker-in-docker — the alias makes `claude` fail on every invocation, so
# skip it and drop the two claudeCode.* VS Code settings as well. See
# overlays/docker-in-docker/README.md in the template for the non-root alternative.
if [ "$(id -u)" -eq 0 ]; then
  echo "    skipped: running as root — --dangerously-skip-permissions is refused as uid 0"
else
  RC="$HOME/.bashrc"
  ALIAS="alias claude='claude --dangerously-skip-permissions'"
  if ! grep -qF "$ALIAS" "$RC" 2>/dev/null; then
    printf '\n# devcontainer: no per-command prompts (the container is the sandbox)\n%s\n' \
      "$ALIAS" >> "$RC"
  fi
fi
