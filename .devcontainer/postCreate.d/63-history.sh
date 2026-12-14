# Persistent shell history.
#
# The volume mounts root-owned on first create, and $HISTFILE pointing at an
# unwritable path fails silently — bash just never saves anything. Claim it,
# then configure append-on-every-command so a container that is stopped rather
# than exited cleanly still keeps its history.
sudo mkdir -p /commandhistory
sudo chown -R "$(id -u):$(id -g)" /commandhistory 2>/dev/null || true
touch /commandhistory/.bash_history

SNIPPET='export PROMPT_COMMAND="history -a"'
if ! grep -qF "$SNIPPET" "$HOME/.bashrc" 2>/dev/null; then
  printf '\n# devcontainer: flush history after every command, not just on clean exit\n%s\n' \
    "$SNIPPET" >> "$HOME/.bashrc"
fi

# The cache volumes have the same first-create ownership problem. Parents are
# included because Docker creates missing ones as root, and then pnpm or forge
# cannot write its other state beside the volume.
for dir in "$HOME/.local" "$HOME/.local/share" "$HOME/.local/share/pnpm" "$HOME/.foundry"; do
  sudo mkdir -p "$dir"
  sudo chown "$(id -u):$(id -g)" "$dir"
done
sudo chown -R "$(id -u):$(id -g)" "$HOME/.local/share/pnpm/store" "$HOME/.foundry/cache"
