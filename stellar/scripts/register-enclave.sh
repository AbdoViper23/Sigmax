#!/usr/bin/env bash
# Register the enclave's public keys in the Enclave Registry (Testnet, software mode).
#
# Reads the keys from the enclave key file (creating it on first run), proposes them as the registry
# admin, waits out the registry's timelock and applies them. Vaults trust the signing key from the
# ledger of the apply on; leaders seal signals to the encryption key. Does nothing when the same
# signing key is already registered.
#
#   SIGMAX_ADMIN      stellar-cli identity of the registry admin (default: sigmax-admin)
#   ENCLAVE_KEY_FILE  enclave key file (default: stellar/enclave/.enclave/keys.json)
set -euo pipefail
cd "$(dirname "$0")/.."

ADMIN=${SIGMAX_ADMIN:-sigmax-admin}
export ENCLAVE_KEY_FILE=${ENCLAVE_KEY_FILE:-$PWD/enclave/.enclave/keys.json}
REGISTRY=$(python3 -c "import json;print(json.load(open('deployments/testnet.json'))['contracts']['enclaveRegistry'])")

(cd enclave && cargo build --release -q)
KEYS=$(enclave/target/release/sigmax-enclave keys)
field() { echo "$KEYS" | python3 -c "import json,sys;print(json.load(sys.stdin)['$1'])"; }
SIGNING=$(field signing_key)
ENCRYPTION=$(field encryption_key)
STRKEY=$(field signing_key_strkey)

# Call the registry as the admin. Prints the call's result; on failure prints what the CLI said.
registry() {
  local err out
  err=$(mktemp)
  if ! out=$(stellar contract invoke --id "$REGISTRY" --source "$ADMIN" --network testnet -- "$@" 2>"$err"); then
    echo "registry call failed: $*" >&2
    cat "$err" >&2
    rm -f "$err"
    return 1
  fi
  rm -f "$err"
  echo "$out"
}

CURRENT=$(registry signing_key | tr -d '"')
if [ "$CURRENT" = "$SIGNING" ]; then
  echo "enclave signing key $STRKEY is already registered in $REGISTRY"
  exit 0
fi

registry propose_keys --signing_key "$SIGNING" --encryption_key "$ENCRYPTION" >/dev/null
TIMELOCK=$(registry timelock_secs | tr -d '"')
echo "proposed enclave keys; waiting out the registry's ${TIMELOCK}s timelock"
# The timelock runs on ledger close times. Allow two ledgers of slack.
sleep $((TIMELOCK + 12))
registry apply_keys >/dev/null
echo "registered enclave signing key $STRKEY in $REGISTRY"
