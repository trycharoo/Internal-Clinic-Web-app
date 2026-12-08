#!/bin/sh
# Exercise a fresh, isolated stack; never reuse the developer's database volumes.
set -eu
cd "$(dirname "$0")/.."

test_project="clinic-tests-$$"
response_file=$(mktemp)
export POSTGRES_DB=clinic_test POSTGRES_USER=clinic_test
export POSTGRES_PASSWORD=isolated-postgres-test-password
export REDIS_PASSWORD=isolated-redis-test-password
# A documentation-range address stands in for the LAN URL, so the API's checkInUrl can be asserted.
export PUBLIC_APP_URL=http://192.0.2.10:5173 CLINIC_TIMEZONE=Asia/Manila
export FRONTEND_PORT=0 API_PORT=0 POSTGRES_PORT=0 REDIS_PORT=0

compose() {
  docker compose --file docker-compose.yml --project-name "$test_project" --env-file /dev/null "$@"
}

cleanup() {
  result=$?
  trap - EXIT
  if [ "$result" -ne 0 ]; then compose logs --no-color || true; fi
  compose down --volumes --remove-orphans >/dev/null || true
  rm -f "$response_file"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose config --quiet
compose up --detach --wait --wait-timeout 240
compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 < apps/api/db/tests/regression.sql
compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping' | grep -qx PONG
api_address=$(compose port api 3000)
curl --fail --silent --show-error "http://$api_address/health" > "$response_file"
grep -q '"clinic-api"' "$response_file"
frontend_address=$(compose port frontend 5173)
# LAN exposure is opt-in: without FRONTEND_BIND_HOST the dev server is published on loopback only.
case "$frontend_address" in 127.0.0.1:*) ;; *) echo "Frontend published beyond loopback by default: $frontend_address" >&2; exit 1 ;; esac
curl --fail --silent --show-error "http://$frontend_address/" > "$response_file"
grep -q '<div id="root"></div>' "$response_file"
proxy_status=$(curl --silent --output "$response_file" --write-out '%{http_code}' --request POST "http://$frontend_address/api/documents/parse")
test "$proxy_status" -eq 503
grep -q 'Document parsing is not configured' "$response_file"
# The clinic API routes are reachable through the frontend dev proxy, which is how a phone reaches them.
curl --fail --silent --show-error "http://$frontend_address/api/booking-days" > "$response_file"
grep -q '"dates"' "$response_file"
# API integration tests run against the real PostgreSQL in this disposable stack.
(cd apps/api && API_BASE_URL="http://$api_address" EXPECT_PUBLIC_APP_URL="$PUBLIC_APP_URL" node --test --test-concurrency=1 integration.test.mjs)
# Cross-device journeys: separate browser contexts drive this stack's frontend, which reaches the real API and PostgreSQL.
# Needs the frontend's Playwright Chromium (pnpm --filter @clinic/frontend exec playwright install chromium).
PLAYWRIGHT_BASE_URL="http://$frontend_address" CLINIC_PUBLIC_APP_URL="$PUBLIC_APP_URL" pnpm --filter @clinic/frontend test:e2e:stack
printf '%s\n' 'Compose, PostgreSQL regressions, Redis, API health, API integration, cross-device browser and frontend/API proxy smoke checks passed.'
