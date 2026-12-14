# Toolchain image for pq-aragon. Everything the project needs to build, test and
# run is baked in here and pinned; per-user state (Claude config, shell history,
# caches) is handled by devcontainer.json and postCreate.d/ instead.
#
# Already has Node 24, which the claude-code feature requires (it installs via npm).
FROM mcr.microsoft.com/devcontainers/javascript-node:5.2.7-24-trixie

ARG FOUNDRY_VERSION=v1.10.1
ARG FOUNDRY_SHA256_AMD64=577ba5548f74748c7e75bd324a98084b8812b1a34001b5c9527c832975ad06bc
ARG FOUNDRY_SHA256_ARM64=a040ac0f6ec0953ede57a7a130d46b43f185a5167feb69856e37ef03710b230d
ARG PNPM_VERSION=12.28.0
ARG PYCRYPTODOME_VERSION=3.23.0
# Must match the `playwright` version the web package depends on: each release
# only drives its own browser build ("Executable doesn't exist at ...").
ARG PLAYWRIGHT_VERSION=1.65.2

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git jq python3 python3-pip \
  && rm -rf /var/lib/apt/lists/*

# Foundry goes in /usr/local/bin, not ~/.foundry/bin: ~/.foundry/cache is a
# volume, and a binary dir beside it invites someone to mount over both.
RUN set -eu; \
  arch="$(dpkg --print-architecture)"; \
  case "$arch" in \
    amd64) sha="$FOUNDRY_SHA256_AMD64" ;; \
    arm64) sha="$FOUNDRY_SHA256_ARM64" ;; \
    *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
  esac; \
  curl -fsSL -o /tmp/foundry.tgz "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_${arch}.tar.gz"; \
  echo "$sha  /tmp/foundry.tgz" | sha256sum -c -; \
  tar -xzf /tmp/foundry.tgz -C /usr/local/bin forge cast anvil chisel; \
  rm /tmp/foundry.tgz

RUN npm install -g "pnpm@${PNPM_VERSION}"

# EthLabs' reference leanSPHINCS signer is Python and imports Crypto.Hash.keccak.
# Their Forge tests run it as plain `python3` over vm.ffi, so it has to be in the
# system interpreter: a venv would only work in shells that activated it. Without
# it 46 of their tests fail with ZeroPublicKey(), which looks like a contract bug.
RUN pip3 install --no-cache-dir --break-system-packages "pycryptodome==${PYCRYPTODOME_VERSION}"

# Chromium for testing the web signer, with the OS libraries it needs.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
  && chmod -R a+rX /opt/ms-playwright \
  && rm -rf /var/lib/apt/lists/* /root/.npm

USER node
# Pre-fetch the compiler EthLabs pins, so the first build doesn't need the network.
RUN mkdir -p /tmp/warm/src && cd /tmp/warm \
  && printf 'pragma solidity 0.8.33;\ncontract W {}\n' > src/W.sol \
  && forge build --use 0.8.33 && rm -rf /tmp/warm
# The store is a volume, i.e. a different filesystem from the workspace. Left to
# its default, pnpm then puts a .pnpm-store/ inside the repo instead.
RUN pnpm config set --global store-dir /home/node/.local/share/pnpm/store
USER root
