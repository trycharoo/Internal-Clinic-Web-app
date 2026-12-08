# Testing and delivery

The test suite covers the browser demo (charts, triage, consultations, prescriptions), the clinic server for bookings, the daily QR, public check-in and today's queue, PostgreSQL integrity, the local development stack, and the built frontend artifact. Read the [SRS](SRS.md) for intended requirements and the distinction between implemented and planned behavior.

## Required testing policy

The root [AGENTS.md](../AGENTS.md) applies across the repository. Every new feature or behavior change must include meaningful unit tests, and every bug fix must include a regression test that fails without the fix. Cover relevant boundaries, invalid inputs, failures, and state transitions; add component/integration, browser, or PostgreSQL tests when the affected behavior requires them. Do not skip or weaken tests, assertions, coverage thresholds, or CI checks to make a change pass.

This document is the source of check commands and prerequisites. Documentation-only changes need documentation/diff checks, not runtime tests or placeholder test cases. Report unavailable checks as unverified, with the missing prerequisite.

## Run the checks

Use Node.js 22.22.2 or later in the Node 22 line, Node.js 24.15 or later in the Node 24 line, or Node.js 26+ with `pnpm` 12+, matching [`package.json`](../package.json) and [`apps/frontend/package.json`](../apps/frontend/package.json). Contributors using [`mise`](https://mise.jdx.dev/) can run `mise install` at the repository root (and inside `apps/doc-parser`) to match the CI-pinned Node.js, `pnpm`, `actionlint`, and Python 3.13 toolchain automatically. Docker tests require a running Docker engine and Docker Compose v2.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:coverage
pnpm --filter @clinic/frontend exec playwright install chromium
pnpm test:e2e
sh scripts/test-stack.sh
sh scripts/test-image.sh
pnpm test:api
pnpm --filter @clinic/api test:integration   # needs API_BASE_URL of a disposable stack; scripts/test-stack.sh runs it
actionlint -color
sh -n scripts/test-stack.sh scripts/test-image.sh apps/doc-parser/install-debian.sh
python3 -m pip install -r apps/doc-parser/requirements-dev.txt
python3 -m pytest apps/doc-parser/test_app.py
```

`scripts/test-stack.sh` runs the cross-device browser journeys on the host, so it needs the frontend's Playwright Chromium (`pnpm --filter @clinic/frontend exec playwright install chromium`) and the workspace dependencies (`pnpm install --frozen-lockfile`). Without them the stack script stops at that step; the stack checks before it still run.

On Linux, install Chromium's operating-system dependencies with `pnpm --filter @clinic/frontend exec playwright install --with-deps chromium` when needed. The browser suite builds the application and starts a production preview on port 4173; that port must be available. It fails if another process is already serving the configured port.

For a shorter feedback loop from the repository root:

```sh
pnpm test:frontend
pnpm --filter @clinic/frontend test:watch
pnpm test:e2e -- --project=chromium
```

The image test accepts an optional image tag, for example `sh scripts/test-image.sh clinic-frontend:review`. It builds from the monorepo root using [`apps/frontend/Dockerfile`](../apps/frontend/Dockerfile) and serves a static frontend container, checking the delivered index/assets. The stack script uses a separate Compose project and disposable volumes, initializes PostgreSQL, runs SQL regression assertions, checks the Redis/frontend services, runs the API integration tests against the real PostgreSQL in that stack, and then runs the cross-device browser journeys against the same stack. Neither script should run against a real patient database.

## The clinic test double

The frontend's server-backed flows (bookings, booking days, the daily intake session, public check-in and today's queue) are tested against [`apps/frontend/src/test/fakeClinicApi.ts`](../apps/frontend/src/test/fakeClinicApi.ts). It is an in-memory implementation of [API.md](API.md) that applies the same rules as [`apps/api/lib/rules.mjs`](../apps/api/lib/rules.mjs) (overlap, online booking window, one booking a day, intake states, queue transitions). Component tests stub `fetch` with it; the legacy browser suite routes `/api` requests to it. It is **not** the server: the real API and PostgreSQL are covered by the integration tests and the cross-device journeys below. A fake that diverges from the contract would pass here and fail there, so any change to the contract changes all three.

## What each level verifies

| Level | Files | Evidence |
| --- | --- | --- |
| Unit | [`apps/frontend/src/clinic.test.ts`](../apps/frontend/src/clinic.test.ts), [`demoLogin.test.ts`](../apps/frontend/src/demoLogin.test.ts), [`workflow.test.ts`](../apps/frontend/src/workflow.test.ts), [`api.test.ts`](../apps/frontend/src/api.test.ts), [`queueOverlay.test.ts`](../apps/frontend/src/queueOverlay.test.ts), [`ink.test.ts`](../apps/frontend/src/ink.test.ts) | Pure date, booking, stored-data, and queue rules, plus demo-credential matching. `workflow.test.ts` covers registration, check-in validation and identity matching, queue states and row actions, encounter construction, edits to saved visits, appointment validation, allergy reconciliation, intake status, online booking availability and rules, parser response validation. `api.test.ts` covers the typed client: the documented `{code, detail, field}` error shape, the user-facing message for every documented conflict code, unreachable and 5xx handling, response parsing that rejects unexpected data, and request shapes (relative `/api` paths, the source and patient details sent for bookings, the PATCH body). `queueOverlay.test.ts` covers the browser-local overlay keyed by ticket id and how it merges with server tickets. |
| Component / integration | [`login.test.tsx`](../apps/frontend/src/login.test.tsx), [`chart.test.tsx`](../apps/frontend/src/chart.test.tsx), [`booking.test.tsx`](../apps/frontend/src/booking.test.tsx), [`queue.test.tsx`](../apps/frontend/src/queue.test.tsx), [`publicCheckIn.test.tsx`](../apps/frontend/src/publicCheckIn.test.tsx), [`serverState.test.tsx`](../apps/frontend/src/serverState.test.tsx) | Real React screens with the clinic test double. Booking success and each conflict (`slot_taken`, `booking_not_open`, `already_booked_that_day`), the calendar rendering server appointments by patient name, the QR encoding the server's `checkInUrl` (and the origin fallback), queue rendering and the PATCH each action sends (call, seen, consultation, continue later, visit completion), polling that picks up another device's changes, the visible banner with retry when the server is unreachable (queue, calendar, booking days, booked times, check-in), public check-in success with the ticket number and lane, invalid or rotated links, paused, ended and closed-by-time states, inline errors for rejected submissions, and that the public page never reads the queue. Also: staff and online booking flows, intake controls, QR rotation, closing times, triage and allergy reconciliation, the doctor's consultation, editing a saved visit from the medical history with its last-edited time, patient isolation, storage-full warnings, and demo sign-in boundaries. Browser APIs and `fetch` can be mocked here. |
| Browser (legacy journeys) | [`apps/frontend/e2e/clinic-day.spec.ts`](../apps/frontend/e2e/clinic-day.spec.ts), [`mobile.spec.ts`](../apps/frontend/e2e/mobile.spec.ts), [`queue-lanes.spec.ts`](../apps/frontend/e2e/queue-lanes.spec.ts), [`manual-queue-entry.spec.ts`](../apps/frontend/e2e/manual-queue-entry.spec.ts), [`online-booking.spec.ts`](../apps/frontend/e2e/online-booking.spec.ts), [`intake-session.spec.ts`](../apps/frontend/e2e/intake-session.spec.ts), [`notebook.spec.ts`](../apps/frontend/e2e/notebook.spec.ts) | Desktop Chromium and mobile Chromium (`Pixel 7`) journeys; `notebook.spec.ts` runs at tablet size with touch input, including drawing on the notebook's Write page against the production preview. `/api` is answered by the clinic test double through `context.route`, one per test, so no two tests share state. The browser clock is frozen to 9 November 2026 09:00 in Manila; the test double reads the same instant, so “today” and closing times agree on both sides. The public check-in is checked for no horizontal overflow on a phone-width screen. Shared helpers are in [`apps/frontend/e2e/support.ts`](../apps/frontend/e2e/support.ts). |
| Browser (cross-device, real stack) | [`apps/frontend/e2e-stack/cross-device.spec.ts`](../apps/frontend/e2e-stack/cross-device.spec.ts), configured by [`playwright.stack.config.ts`](../apps/frontend/playwright.stack.config.ts) | Runs in `scripts/test-stack.sh` against the real API and PostgreSQL behind the frontend's `/api` proxy, with **no** mocking and **no** frozen clock. Each device is a separate browser context, so nothing is shared through `localStorage`. The three journeys: (a) a patient books online and the doctor's calendar on another device shows the booking without a reload; (b) the doctor opens intake, a phone opens the server's `checkInUrl`, submits, and sees ticket `R-001` (or `P-001` for a senior) appear in the doctor's queue through polling; (c) after the doctor replaces the QR, the old link is refused (`404 invalid_token` on the API and the “not valid” page) and today's ticket is kept. The stack's `PUBLIC_APP_URL` is a documentation address, so the phone opens the same path and token on the test's frontend origin, and the spec checks the server reports the exact address. |
| Database | [`apps/api/db/tests/regression.sql`](../apps/api/db/tests/regression.sql) | Real PostgreSQL 16 constraints, foreign keys, slot exclusions, timestamp consistency, and completed-visit/prescription aggregation. It also covers the demo backend tables: seeded demo users, appointment source, booking days, one intake session per date with unique tokens, per-date/lane queue counters, per-date ticket-number uniqueness, valid lane/status/stage/added-by values, text limits, and the one-called/one-consulting rule. Test fixtures and helpers are rolled back. |
| Development stack | [`scripts/test-stack.sh`](../scripts/test-stack.sh) | Compose configuration, service startup, fresh database initialization/regressions, Redis, API health, frontend + `/api` proxy HTTP responses (including the clinic routes through the proxy), that the frontend is published on loopback by default (LAN exposure is opt-in), the API integration tests, and the cross-device browser journeys above. |
| Delivery artifact | [`scripts/test-image.sh`](../scripts/test-image.sh) | Production frontend image builds and serves its index and bundled assets, and the check-in route. |
| Parser API | [`apps/doc-parser/test_app.py`](../apps/doc-parser/test_app.py) | Health (including unavailable Tesseract), API-key rejection, extension/upload-size errors, path-traversal filename sanitization, digital multi-page PDF extraction, encrypted/empty PDF rejection, decoded-image and PDF raster limits, image/scanned-page OCR, temp-file cleanup, and a real Tesseract/Poppler smoke check when installed (required in CI). |
| API proxy | [`apps/api/server.test.mjs`](../apps/api/server.test.mjs) | Secret-header forwarding, multipart response handling, 404 method/route rejection, upstream error status passthrough, retrying while a paused parser host wakes (Retry-After, wait limit, cooldown message), unavailable-service errors, missing configuration, upload limits, and recovery after cancelled uploads. |
| API rules (unit) | [`apps/api/lib/rules.test.mjs`](../apps/api/lib/rules.test.mjs) | Pure helpers with no database: clinic-timezone date/minutes, age and lane assignment, ticket numbers, name/phone normalization, check-in, manual-entry, booking and booking-day validation (boundaries and invalid input), the online-booking window/slot rules, intake status derivation and actions, the `?queue=` link builder, and appointment/queue transition rules. Run by `pnpm test:api`. |
| API integration | [`apps/api/integration.test.mjs`](../apps/api/integration.test.mjs) | The HTTP API against real PostgreSQL: booking create/list/range, overlap `409` (including simultaneous requests), invalid input `400`, patient matching by name and date of birth (never phone alone), status changes, online booking rules and booking days; intake open/pause/close/end/rotate/closing time; public check-in with sequential, lane-prefixed numbers, 10 simultaneous check-ins getting distinct consecutive numbers, repeat check-in idempotency, rejection of wrong, rotated, paused, closed and expired sessions, no patient data in the public response; and the queue list, manual/urgent add, call/consultation/complete transitions and rejected invalid transitions. Run by `scripts/test-stack.sh`; to run it by hand against a stack started from a fresh volume, use `API_BASE_URL=http://127.0.0.1:<api port> pnpm --filter @clinic/api test:integration`. It uses synthetic names and is safe to rerun, but it needs a disposable database. |

Vitest reports coverage for application sources through `pnpm test:coverage`. Coverage reports are evidence of exercised code, not proof that every requirement or branch is correct. TypeScript checks are part of the frontend build. The legacy browser suite freezes time for repeatable dates and exercises both desktop and narrow-screen navigation; the application itself still uses the user's local date.

CI enforces an initial coverage floor of 75% lines, 70% branches, 65% statements, and 60% functions across the application, plus 90% for the extracted date, booking, validation, and storage helpers in `clinic.ts` and the clinical-workflow rules in `workflow.ts`. These thresholds prevent coverage from silently declining; they do not substitute for behavioral assertions.

Useful local reports are `apps/frontend/coverage/index.html` and `apps/frontend/playwright-report/index.html`. Browser failures retain traces and screenshots under `.context/test-results/` (and `.context/test-results-stack/` for the cross-device journeys). These outputs are ignored by Git. Run `pnpm --filter @clinic/frontend exec playwright show-report` from the repository root to inspect the browser report.

## CI and continuous delivery

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on pull requests and main-branch pushes:

| Job | Required checks / output |
| --- | --- |
| `workflow` | Validate GitHub Actions with actionlint and check shell script syntax. |
| `api` | Test multipart proxy forwarding, configuration/errors, upload limits, cancelled uploads, and the pure API rules. |
| `parser` | Test the document-parser API, extraction, resource limits, and cleanup. |
| `frontend` | Install from the pnpm lockfile, run typecheck and unit/component coverage, and execute the desktop/mobile browser suite against a production build. Preserve reports for review. |
| `stack` | Install the workspace and Playwright Chromium on the runner, then run the Compose stack smoke test, PostgreSQL regressions, the API integration tests, and the cross-device browser journeys against the real API. |
| `container` | Build and smoke-test the frontend image, then save that tested image as a workflow artifact. |
| `deliver` | Only on a main-branch push and only after all check jobs succeed: download the already-tested image and publish it to GHCR with the commit SHA and `main` tags. |

Pull requests do not publish images. Delivery uses the workflow's GitHub token with package-write permission; repository/organization package policies must permit it. No server credentials or live deployment target are configured. Publishing a frontend image is continuous delivery of the demo, not deployment of a functioning API and EHR.

Repository maintainers should configure branch protection to require the test jobs before merge. Workflow files define checks and job dependencies; they do not configure repository branch protection themselves.

## Review, resolve, and iterate

1. Read the failing assertion and relevant implementation together. Reproduce the smallest meaningful failing case before changing code.
2. Fix the underlying behavior and add a regression assertion that fails without the fix. Keep patient identity and historical content in view when reviewing clinical-chart changes.
3. Rerun the affected suite, then the broader checks affected by the change. A schema change needs fresh PostgreSQL initialization and database regressions; a frontend change needs unit/component, build, and browser checks; a contract change needs the API integration tests, the clinic test double, and the cross-device journeys; image or Compose changes need their respective smoke script.
4. Review the resulting diff for new problems, incorrect assumptions, and accidentally weakened assertions. If that review exposes another issue, fix it and rerun the relevant checks again.
5. Finish only when required checks pass. Record a genuinely unavailable external check as unverified, rather than calling it passed or suppressing it.

Use behavioral assertions and negative cases: a rejected booking must leave existing appointments intact; a note save must retain its historical text; a patient switch must never reuse another patient's draft or print preview. Do not make a failing test pass by removing the assertion, adding arbitrary waits, skipping the case, or masking errors with retries. The polling tests advance a faked interval rather than waiting in real time, and the cross-device journeys wait for the server's state with bounded timeouts, not fixed sleeps.

## Limits and future tests

The public sample credentials and browser-only demo views do not establish authentication or API authorization. The API serves bookings, booking days, today's intake session and queue from PostgreSQL, and the frontend now reads and writes them, but the API is unauthenticated and demo-only: these checks cannot establish API authorization, staff identity, rate limiting of the public check-in, permitted visit transitions, atomic appointment/visit completion, audit history, migrations, or backup recovery. Charts, triage, consultations and prescriptions remain browser-local and are not tested against a server.

The legacy browser suite answers `/api` from the clinic test double, so it does not exercise the real server; the cross-device journeys do, but only for the flows they cover. Polling is every 3 seconds while a view is visible, so a change from another device can take up to that long to appear. The public check-in page does not yet show the queue standing (the number ahead or the number being served). The names-free `GET /api/queue/today/summary` it would need exists and is used by the patient demo view. Add API integration and browser tests for those capabilities as they are implemented, using the requirement IDs in the SRS. Run future migrations against an existing schema as well as a fresh database. Keep all test fixtures synthetic, and verify workload, security, accessibility, and recovery requirements separately before handling real patient records.
