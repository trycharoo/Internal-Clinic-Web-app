# Internal Clinic Web App

A clinic operations demo structured as a `pnpm` monorepo with a React frontend, a Node.js API proxy, a PostgreSQL schema, a standalone document-parser service, and a Docker Compose development environment. The API provides a document-parser proxy and a first, **unauthenticated** demo backend for bookings, online booking days, today's QR check-in and today's queue (see [docs/API.md](docs/API.md)). Those are shared across devices through the API; charts, triage, consultations and prescriptions remain sample data stored in the current browser.

## Repository layout

- [`apps/frontend`](apps/frontend) (`@clinic/frontend`) — React + TypeScript + Vite SPA, Vitest suite, Playwright E2E suite, and Nginx production container
- [`apps/api`](apps/api) (`@clinic/api`) — Node.js HTTP server (`server.mjs`, `lib/`) and [`apps/api/db`](apps/api/db) PostgreSQL schema + SQL regression tests
- [`apps/doc-parser`](apps/doc-parser) — Standalone Python/FastAPI OCR & PDF text-extraction service with its own [`apps/doc-parser/mise.toml`](apps/doc-parser/mise.toml) (excluded from `pnpm` workspaces)
- [`packages`](packages/README.md) — Placeholder for future shared internal workspace packages
- Root shared config: [`package.json`](package.json), [`pnpm-workspace.yaml`](pnpm-workspace.yaml), [`mise.toml`](mise.toml), [`tsconfig.base.json`](tsconfig.base.json), [`docker-compose.yml`](docker-compose.yml), [`.env.example`](.env.example), [`scripts/`](scripts), and [`docs/`](docs/SRS.md)

## Prerequisites

For the full local stack:

- Git
- Docker Desktop with Docker Compose v2, or Docker Engine with the Compose plugin
- Free local ports `5173` (frontend), `3000` (API), and `5432` (PostgreSQL)

For running only the workspace apps without Docker:

- Node.js `22.22.2+` in the Node 22 line, Node.js `24.15+` in the Node 24 line, or Node.js `26+` (see [`package.json`](package.json))
- `pnpm` `12+` (`packageManager: pnpm@12.18.0`)

If you use [`mise`](https://mise.jdx.dev/), run `mise install` at the repository root to install the pinned Node.js, `pnpm`, and `actionlint` versions from [`mise.toml`](mise.toml), and `cd apps/doc-parser && mise install` to set up Python 3.13 and `.venv`. Otherwise, install Git from [git-scm.com](https://git-scm.com/downloads), Node.js from [nodejs.org](https://nodejs.org/en/download), pnpm from [pnpm.io](https://pnpm.io/installation), or Docker Desktop from [docker.com](https://www.docker.com/products/docker-desktop/). Check the installations with:

```sh
git --version
node --version
pnpm --version
docker --version
docker compose version
```

## Run the full stack with Docker Compose

Clone the repository and enter its directory:

```sh
git clone https://github.com/trycharoo/Internal-Clinic-Web-app.git
cd Internal-Clinic-Web-app
```

Create a local environment file and replace the example passwords with local development values:

```sh
cp .env.example .env
```

Start the services:

```sh
docker compose up -d
docker compose logs -f frontend
```

When Vite reports that it is ready, open [http://localhost:5173](http://localhost:5173). The frontend, API proxy, PostgreSQL, and Redis run in Compose. PostgreSQL and Redis data persist in Docker volumes when the services stop. The API proxy forwards uploads to the parser service configured by `DOC_PARSER_URL` and `DOC_PARSER_API_KEY` in `.env`; these values stay on the server and must never use a `VITE_` prefix.

To stop the services:

```sh
docker compose down
```

To also delete the local database, Redis, and frontend dependency volumes, run `docker compose down -v`. The database schema is applied only to an empty volume, so run `docker compose down -v` after pulling schema changes (this deletes the demo data). The API image is built from the workspace; add `--build` to `docker compose up` after editing the API.

The default host ports are `5173`, `3000`, and `5432`. If one is already in use, change `FRONTEND_PORT`, `API_PORT`, or `POSTGRES_PORT` in `.env`.

## Demo on a phone over Wi-Fi

Use this to show the full flow with a real phone: the patient scans the doctor's QR code, gets a queue number, and the number appears on the doctor's queue; a patient's online booking appears on the doctor's calendar. Everything runs on your computer's Compose stack. This is opt-in: by default everything is published on `127.0.0.1` only.

1. Find your computer's LAN IP, for example `ipconfig getifaddr en0` on macOS or `hostname -I` on Linux (say `192.168.1.20`). The phone and computer must be on the same Wi-Fi.
2. In `.env` (copy it from `.env.example` first) set:
   - `FRONTEND_BIND_HOST=0.0.0.0`
   - `PUBLIC_APP_URL=http://192.168.1.20:5173` (your IP and `FRONTEND_PORT`). The QR encodes this address; the API reports it as `checkInUrl`.
   - Optionally `CLINIC_TIMEZONE` (default `Asia/Manila`), which decides what "today" means for the queue and the calendar.
3. Start from a fresh database, because the schema is applied only to an empty volume: `docker compose down -v && docker compose up --build`. This deletes the demo bookings and queue. Wait until `docker compose logs frontend` reports that Vite is ready.
4. On the computer, open `http://localhost:5173/login`, choose **Doctor** and use the sample credentials from [Demo login](#demo-login). Open **Daily queue** and choose **Generate today’s QR**.
5. On the phone, scan the QR code (or open the link shown under it). Enter the synthetic details and choose **Get my queue number**. The ticket number appears on the doctor's queue within a few seconds, without a reload.
6. For a booking: as the doctor, open **Appointments**, choose a date under *Online booking date*, and choose **Accept online bookings for this day**. On the phone (or a second browser), sign in as **Patient**, pick that date and a free time, and confirm. The booking appears on the doctor's calendar within a few seconds.
7. Allow incoming connections if the firewall asks. If the phone cannot open the link, check that it is on the same Wi-Fi and that port `5173` is allowed, and that `PUBLIC_APP_URL` matches the computer's current address. After changing `.env`, run `docker compose up -d` so the API picks up the new value.
8. When you have finished, set `FRONTEND_BIND_HOST` back to `127.0.0.1` and run `docker compose up -d`.

If the API restarts during the demo, the data is kept in the PostgreSQL volume and the screens recover on their own: while the server is unreachable each view shows a banner with **Try again**, and it refreshes when the server returns.

**Synthetic data only, no authentication.** While `FRONTEND_BIND_HOST=0.0.0.0`, anyone on the same network can reach the demo app and the API behind it, and the API returns the names on bookings and queue tickets to any client. Use a network you trust, enter no real patient data, and set `FRONTEND_BIND_HOST` back to `127.0.0.1` afterwards. Only the frontend is published on the LAN; PostgreSQL, Redis and the API stay on loopback (the phone reaches the API through the frontend's `/api` proxy).

## Run without Docker

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev:frontend
```

Open [http://localhost:5173](http://localhost:5173). Document uploads also need the API proxy running with `pnpm start:api` (or `pnpm dev:api`) from the repository root; the root `.env` must contain the parser URL and server-only key. To create and preview a production build:

```sh
pnpm build
pnpm --filter @clinic/frontend preview
```

## Demo login

With the default frontend dev server, open [http://localhost:5173/login](http://localhost:5173/login). If the server uses another port, use that port with `/login`.

The current Conductor workspace preview is [http://127.0.0.1:55020/login](http://127.0.0.1:55020/login). It runs on a dedicated port because another local service is using `5173`. To launch this workspace on that alternate port, run from the repository root:

```sh
pnpm --filter @clinic/frontend dev -- --host 127.0.0.1 --port 55020 --strictPort
```

Select the matching role and enter its public sample credentials:

| Role | Email | Password | Demo route |
| --- | --- | --- | --- |
| Doctor | `doctor@northstar.demo` | `DoctorDemo123!` | `/demo/doctor` |
| Attendant / Secretary | `secretary@northstar.demo` | `StaffDemo123!` | `/demo/attendant` |
| Patient | `patient@northstar.demo` | `PatientDemo123!` | `/demo/patient` |

Email comparison ignores case and surrounding whitespace; passwords must match exactly. Incorrect credentials or a role mismatch stay on `/login`. **Explore demo workspace** is an explicit shortcut to the Doctor sandbox.

These are public demo credentials, not real accounts. Doctor opens the clinical workspace; Attendant opens reception, registration, booking, optional triage, and existing-intake controls; Patient opens welcome/check-in guidance without staff or other-patient data. The demo selection exists only in memory: refreshing or opening a demo route directly without an active selection returns to `/login`. **Log in as** returns to `/login`; public `?queue=` check-in links remain accountless. The credentials and demo selection are not saved in browser storage, while synthetic clinic records retain their existing browser-local persistence.

On wide screens the sign-in hero slides through the clinic interior and three consultation photos every 6 seconds; on tablets and phones the three consultation photos instead stack statically to fill the whole background. See the [hero asset guide](apps/frontend/public/images/README.md) for the bundled images.

## Requirements and workflow

The [software requirements specification](docs/SRS.md) defines the proposed walk-in workflow: reception confirms or registers a patient, optionally records triage, queues the visit for the doctor, and retains the consultation and prescriptions in the patient history. It includes requirement IDs, acceptance scenarios, and a matrix showing which behaviors exist in the demo, which are represented only in SQL, and which need API implementation. The document parser's service contract and deployment notes are in [apps/doc-parser](apps/doc-parser/README.md).

The [Philippines EHR deployment readiness plan](docs/DEPLOYMENT_READINESS.md) reviews current blockers, adds clinical and privacy standards as release criteria, and orders the work needed before the clinic can use real patient records.

## Tests and CI/CD

Contributions must follow the repository-wide [testing policy in AGENTS.md](AGENTS.md): every new feature or behavior change includes meaningful unit tests, and every bug fix includes a regression test. Documentation-only changes do not require runtime tests. [Testing and delivery](docs/TESTING.md) provides the check commands and prerequisites.

Run the workspace checks from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:coverage
pnpm --filter @clinic/frontend exec playwright install chromium
pnpm test:e2e
pnpm test:api
```

The browser suite builds and type-checks the frontend, then tests desktop and mobile Chromium against a production preview. From the repository root, test the disposable development stack and production image with Docker:

```sh
sh scripts/test-stack.sh
sh scripts/test-image.sh
```

The stack script also runs the cross-device browser journeys on the host, so it needs the frontend's Playwright Chromium (`pnpm --filter @clinic/frontend exec playwright install chromium`) as well as `pnpm install --frozen-lockfile`. See [docs/TESTING.md](docs/TESTING.md) for what each level covers.

GitHub Actions validates the workflow/scripts, runs API, parser, unit/component, and browser tests, checks PostgreSQL constraints on a fresh database, and smoke-tests the production image. After all checks pass on a `main` push, it publishes that tested demo image to `ghcr.io/<owner>/<repository>/frontend` with the commit SHA and `main` tags. No live application deployment is configured.

See [testing and delivery](docs/TESTING.md) for commands, reports, CI jobs, and the review–resolve–iterate process. Configure repository branch protection to require the CI checks before merging.

## Current demo limitations

- Bookings, the days open for online booking, today's intake session, public QR check-in and today's queue are served from PostgreSQL ([docs/API.md](docs/API.md)) and used by the frontend, which refreshes them every few seconds while a view is open. The API **has no authentication or authorization**. QR check-in issues a numbered ticket immediately, with no staff-acceptance step (a documented demo simplification of SRS INT-03/04), and the public check-in page shows only the caller's own ticket, not the queue standing. Charts, triage, consultations, prescriptions and documents are not server-backed. Synthetic data only.
- The document parser runs on the supplied InstaBox and may pause under its free-plan runtime limits. Its URL can wake an idle box, but this is a trial integration, not an always-on production deployment.
- **Charts work offline and sync to the cloud.** Each chart change is saved in the browser first; the doctor's and attendant's workspaces upload it when the server can be reached and download other devices' charts. The **Cloud sync** button shows what is waiting, and charts changed on two devices are flagged for the doctor to choose a version (they are not merged). Charts stay on the device after syncing, unencrypted, and are not cleared on sign-out: see the open decision in [docs/SRS.md](docs/SRS.md#remaining-product-decisions).
- The app is installable (PWA). After it has loaded once it opens without internet, but only on `https://` or `localhost`: a phone using the plain-http Wi-Fi demo address still syncs, but cannot start the app offline.
- **Reset demo** replaces this browser's charts with the sample set, then downloads the charts saved in the cloud again. It is refused while a chart change has not reached the cloud. Bookings, booking days, today's queue and cloud charts are shared on the clinic server and are cleared with `docker compose down -v`.
- Patients can book online in the demo Patient view on days the doctor has opened, but that view is signed in with a sample account. The sign-in is not authentication, and patients cannot yet cancel or reschedule online.
- `apps/api/db/init.sql` runs when Docker creates a new, empty PostgreSQL data volume. Existing volumes are not reinitialized on subsequent starts.
- Public sample credentials select browser-only role views; real authentication, server-enforced roles, server-backed triage/visit transitions, and audit history remain planned. The local connected encounter and its prescription output remain a demo draft, not a finalized clinical record.

Do not use real patient data or production credentials in this demo.
