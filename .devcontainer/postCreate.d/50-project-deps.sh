# Install the project's own dependencies INSIDE the container.
#
# Not optional in practice: a host-installed node_modules/ on a bind mount
# carries the host platform's native binaries.
cd "${WORKSPACE_FOLDER:-$PWD}" || return 1

if [ -f .gitmodules ]; then
  git submodule update --init --recursive
else
  echo "    skipped: no .gitmodules yet"
fi

if [ -f pnpm-lock.yaml ]; then
  pnpm install --frozen-lockfile
else
  echo "    skipped: no pnpm-lock.yaml yet"
fi
