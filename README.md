# AMO Portal

AMO Portal is a multi-tenant maintenance and quality management application. The backend is a FastAPI service; the frontend is a React, TypeScript, and Vite application.

## Deploy on a Linux server

For a single-server installation with bundled PostgreSQL, use Docker Engine and the Docker Compose plugin. The backend image installs Python dependencies from `backend/requirements.txt` plus its required Linux document, font, and OCR packages. The frontend image installs the locked npm dependencies from `frontend/package-lock.json`. Python and Node do not need to be installed on the host.

1. Clone `main` using a repository-scoped, read-only GitHub deploy key. Follow [the secure GitHub SSH and Linux setup](docs/DEPLOY_RUNBOOK.md#linux-server-bootstrap-private-github-access-and-first-install).
2. Install Docker Engine and the Compose plugin using [Docker's instructions for your Linux distribution](https://docs.docker.com/engine/install/).
3. From the cloned repository, install with your public origin:

   ```bash
   sudo env PORTAL_DOMAIN=https://portal.example.com ./scripts/install.sh
   ```

The installer generates `.env` secrets with owner-only permissions, builds the images, initializes PostgreSQL, runs migrations, creates the first platform superuser, and starts the services. Put a TLS-terminating reverse proxy in front of the frontend on `127.0.0.1:3000`. The API and Platform Ops gateway are also bound to loopback. Set `PORTAL_DOMAIN` to the portal's HTTPS origin on first install; the installer uses it for CORS and secure refresh cookies.

The initial superuser password stays in the owner-only `.env` file instead of being printed into installer logs. Retrieve it on the server with `sudo sed -n 's/^AMO_SUPERUSER_PASSWORD=//p' .env`, then rotate it after the first sign-in.

To update an existing server:

```bash
git pull --ff-only origin main
sudo ./scripts/install.sh
```

Keep `.env`, SSH private keys, and credentials outside Git. The installer leaves an existing `.env` in place; review its domain and secrets before an update.

## Local development

Install Python 3.12 and Node.js 22, install backend dependencies from `backend/requirements.txt`, and run `npm ci` in `frontend/`. Create an ignored `.env.development` file with development secrets and a reachable PostgreSQL `DATABASE_WRITE_URL`, then start the supervised runtime:

```bash
python scripts/dev_runtime.py --env-file .env.development
```

The frontend is at `http://localhost:5173`, the API at `http://localhost:8080`, and the Platform Ops gateway at `http://localhost:8090`. The API readiness endpoint is `/healthz`; it returns 503 until database migrations match the checked-out code.

## Verification

- Frontend production build: `npm run build` from `frontend/`.
- Frontend unit tests: `npx vitest run` from `frontend/`.
- Backend tests: `python -m pytest -q` from `backend/`.

See [the deployment runbook](docs/DEPLOY_RUNBOOK.md) for backup, update, rollback, and health-check procedures.
