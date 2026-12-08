#!/bin/bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
export LANDINGPAGE_DEPLOY_CONFIG="${LANDINGPAGE_DEPLOY_CONFIG:-${HOME}/.config/pms-release/landingpage.env}"

if [[ ! -f "$LANDINGPAGE_DEPLOY_CONFIG" ]]; then
  printf 'Missing hosting configuration: %s\nSee docs/runbooks/vietnix-landingpage.md\n' "$LANDINGPAGE_DEPLOY_CONFIG" >&2
  exit 1
fi

# This account-owned configuration lives outside the Git checkout.
set -a
source "$LANDINGPAGE_DEPLOY_CONFIG"
set +a

node_bin="${LANDINGPAGE_NODE_BIN:-node}"
if ! command -v "$node_bin" >/dev/null 2>&1; then
  printf 'Node.js is unavailable. Configure LANDINGPAGE_NODE_BIN on the hosting account.\n' >&2
  exit 1
fi
export PATH="$(dirname -- "$(command -v "$node_bin")"):$PATH"
exec "$node_bin" "$script_dir/deploy-landingpage.mjs" "$@"
