#!/usr/bin/env bash
set -euo pipefail
# Disable vendor CLI telemetry as well as the backend beacon.
export CI=true
unset VERCEL
export ASTRO_TELEMETRY_DISABLED=1
# Never source existing .env files or deploy to the shared project.
shopt -s nullglob
for file in packages/backend/.env* apps/web/.env* apps/business/.env*; do
  [[ "$file" == *.example ]] && continue
  if [[ -e "$file" ]]; then
    echo "E2E requiere checkout limpio sin archivos de entorno: $file" >&2
    exit 1
  fi
done
for port in 33210 33211 33212 33213 4327 4328; do
  if curl -s --max-time 1 "http://localhost:$port" >/dev/null || curl -s --max-time 1 "http://127.0.0.1:$port" >/dev/null; then
    echo "Puerto reservado ocupado: $port" >&2
    exit 1
  fi
done
export COMPOSE_PROJECT_NAME="entregado-e2e-$$"
compose=(docker compose -f scripts/operations/compose.yml)
scratch=$(mktemp -d /tmp/entregado-e2e.XXXXXX)
chmod 700 "$scratch"
cleanup() { "${compose[@]}" --profile recovery down --volumes --remove-orphans >/dev/null; rm -rf "$scratch"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${compose[@]}" up -d --wait
unset CONVEX_DEPLOYMENT CONVEX_DEPLOY_KEY CONVEX_URL CONVEX_SITE_URL
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:33210
CONVEX_SELF_HOSTED_ADMIN_KEY=$("${compose[@]}" exec -T backend ./generate_admin_key.sh)
export CONVEX_SELF_HOSTED_ADMIN_KEY
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then echo "::add-mask::$CONVEX_SELF_HOSTED_ADMIN_KEY"; fi
export PUBLIC_CONVEX_URL=http://127.0.0.1:33210
export PUBLIC_CONVEX_SITE_URL=http://127.0.0.1:33211
export SITE_URL=http://localhost:4328
export PUBLIC_BUSINESS_URL=http://localhost:4328
export PUBLIC_WEB_URL=http://localhost:4327
export E2E_ISOLATED=1 E2E_WEB_PORT=4327 E2E_BUSINESS_PORT=4328
pnpm --filter @entregado/backend exec convex deploy --yes --codegen disable
pnpm --filter @entregado/backend exec convex env set SITE_URL "$SITE_URL"
pnpm --filter @entregado/backend exec convex env set BETTER_AUTH_SECRET "$(openssl rand -hex 32)"
# Seed a public business explicitly; directory specs must not depend on shared data.
cat > "$scratch/businesses.json" <<'JSON'
[{"slug":"e2e-directory","name":"E2E Directory","kind":"food","description":"Synthetic directory fixture","advantages":"Synthetic","scope":"Synthetic","productPitch":"Synthetic"}]
JSON
pnpm --filter @entregado/backend exec convex import --table businesses "$scratch/businesses.json"
# Recovery rehearsal uses only this run's synthetic data and a second empty backend.
pnpm --filter @entregado/backend exec convex export --path "$scratch/source.zip" --include-file-storage
"${compose[@]}" --profile recovery up -d --wait recovery
source_key=$CONVEX_SELF_HOSTED_ADMIN_KEY
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:33212
CONVEX_SELF_HOSTED_ADMIN_KEY=$("${compose[@]}" exec -T recovery ./generate_admin_key.sh)
export CONVEX_SELF_HOSTED_ADMIN_KEY
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then echo "::add-mask::$CONVEX_SELF_HOSTED_ADMIN_KEY"; fi
pnpm --filter @entregado/backend exec convex deploy --yes --codegen disable
pnpm --filter @entregado/backend exec convex import "$scratch/source.zip"
pnpm --filter @entregado/backend exec convex export --path "$scratch/restored.zip" --include-file-storage
python3 scripts/operations/compare-backups.py "$scratch/source.zip" "$scratch/restored.zip"
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:33210
export CONVEX_SELF_HOSTED_ADMIN_KEY=$source_key
pnpm exec playwright test "$@"
