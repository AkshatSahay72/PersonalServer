#!/usr/bin/env bash
# Sync read-only GHCR pull token from Mint to phone workers (Vivo Y31, Realme 5 Pro)
# and verify udocker login readiness without printing the token value.
set -euo pipefail

GHCR_USER="${1:-AkshatSahay72}"
TOKEN_FILE="/mnt/DATA/PersonalServer/config/secrets/ghcr_read.token"

if [ ! -s "$TOKEN_FILE" ]; then
  echo "ERROR: Missing $TOKEN_FILE on Mint. Save a read:packages GitHub PAT there (chmod 600) first." >&2
  exit 1
fi

chmod 600 "$TOKEN_FILE"

for target in "u0_a244@100.85.108.5" "u0_a266@100.73.52.72"; do
  echo "Syncing GHCR read token to $target ..."
  ssh -o BatchMode=yes -o ConnectTimeout=8 -p 8022 "$target" \
    "mkdir -p ~/PersonalServer/config/secrets && cat > ~/PersonalServer/config/secrets/ghcr_read.token && chmod 600 ~/PersonalServer/config/secrets/ghcr_read.token" \
    < "$TOKEN_FILE"
  ssh -o BatchMode=yes -o ConnectTimeout=8 -p 8022 "$target" \
    "if command -v udocker >/dev/null 2>&1; then udocker login --username '$GHCR_USER' --password-stdin ghcr.io < ~/PersonalServer/config/secrets/ghcr_read.token >/dev/null 2>&1 && echo '  udocker login: OK' || echo '  udocker login: FAILED'; else echo '  udocker: NOT INSTALLED'; fi"
done

echo "Done."
