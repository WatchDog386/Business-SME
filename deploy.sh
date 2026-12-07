#!/usr/bin/env bash
# Deploy with: bash deploy.sh [branch]
# The default target is main. Merging preserves server-specific commits when
# the server checkout and the remote branch have diverged.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
REMOTE="origin"
BRANCH="${1:-main}"

echo "==> Backing up the database"
sudo -u postgres pg_dump -Fc kenya_sme > "$HOME/before-update.dump"

echo "==> Fetching latest code"
git fetch "$REMOTE"

echo "==> Merging $REMOTE/$BRANCH into the server checkout"
git merge --no-edit "$REMOTE/$BRANCH"

echo "==> Installing and building"
npm ci
npm run build

echo "==> Restarting the API"
sudo systemctl restart business-sme

echo "==> Waiting for the API"
ok=""
for _ in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4100/api/v1/auth/me || true)"
  if [ "$code" != "000" ]; then ok=1; break; fi
  sleep 2
done

if [ -z "$ok" ]; then
  echo "!!  The API did not start. Last log lines:" >&2
  sudo journalctl -u business-sme -n 60 --no-pager >&2
  exit 1
fi

echo "==> Deployment complete"
