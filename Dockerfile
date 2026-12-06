# HUSH, deployed. See docs/DEPLOY.md for what this does and does not protect.
#
# A Dockerfile rather than letting the host's buildpack guess, for two reasons:
# `better-sqlite3` is a native module and wants a toolchain if no prebuilt binary
# matches, and this is a pnpm workspace, which buildpacks install in ways that
# differ between versions. Both are the kind of thing that fails once, at the
# wrong time.
FROM node:22-bookworm-slim

# Only needed if prebuild-install finds no matching binary for better-sqlite3.
# Cheaper to have them than to debug a build at 2am.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

WORKDIR /app

# Manifests first so a code change does not reinstall the world.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/agentd/package.json       apps/agentd/
COPY packages/protocol/package.json packages/protocol/
COPY packages/hedera/package.json   packages/hedera/
COPY packages/ens/package.json      packages/ens/
COPY packages/uniswap/package.json  packages/uniswap/
RUN pnpm install --frozen-lockfile

COPY . .

# The server binds HUSH_WEB_HOST and defaults to loopback, which is right on a
# laptop and useless in a container: the platform's proxy could not reach it.
# Binding 0.0.0.0 is NOT what decides who may do anything — the CSRF allowlist
# needs HUSH_PUBLIC_HOST set to the deployed hostname, and every money path still
# demands a wallet signature from the address ENS names as the flat's owner.
ENV HUSH_WEB_HOST=0.0.0.0
ENV NODE_ENV=production

# The store is `:memory:` and is rebuilt from the HCS topic on boot, so this
# container holds no state worth keeping and an ephemeral filesystem is correct.
# Boot replays ~3,700 messages and takes about a minute; it is not hung.
CMD ["pnpm", "agentd"]
