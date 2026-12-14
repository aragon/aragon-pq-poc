# Git sanity for a bind-mounted repo.
#
# 1. safe.directory — with updateRemoteUserUID off, or on a host whose uid
#    doesn't match, git refuses to operate on a repo owned by another user
#    ("detected dubious ownership"). Every git call an agent makes then fails
#    with an error that reads like a permissions bug in your code.
# 2. Identity — the devcontainer CLI copies the host's ~/.gitconfig in most
#    setups, but not all (Codespaces, CI, a fresh named-volume home). A commit
#    with no user.email fails outright, and an agent that commits on your
#    behalf will surface that as a confusing tool error. Warn loudly at create
#    time instead, where it is one `git config --global` away from fixed.
WORKSPACE="${WORKSPACE_FOLDER:-$PWD}"

git config --global --add safe.directory "$WORKSPACE" 2>/dev/null || true

if ! git -C "$WORKSPACE" config user.email >/dev/null 2>&1; then
  echo "    warning: git user.email is unset in this container."
  echo "             Commits (including any an agent makes) will fail until you run:"
  echo "               git config --global user.name  'Your Name'"
  echo "               git config --global user.email 'you@example.com'"
fi
