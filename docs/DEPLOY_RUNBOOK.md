# DEPLOY RUNBOOK

This runbook implements a repeatable deploy path targeting **<= 30 minutes** after last code change.

> Status note: because `portal_spec.md` is missing, some values are placeholders (`UNKNOWN__FILL_ME`).

## Linux server bootstrap: private GitHub access and first install

Install Git and the OpenSSH client before cloning. On Debian or Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssh-client
```

Use a dedicated, read-only GitHub deploy key for this repository. Keep the private key on the server, do not put a token or password in the clone URL, and verify GitHub's SSH host fingerprint before accepting it. GitHub documents deploy keys as repository-scoped and read-only by default: <https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys>.

On the Linux deployment account, create a key and protect the SSH directory:

```bash
install -d -m 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/amo-portal-deploy -C amo-portal-read-only
```

Add the contents of `~/.ssh/amo-portal-deploy.pub` to this repository's **Settings → Deploy keys** without enabling write access. Fetch GitHub's Ed25519 host key to a temporary file and compare its fingerprint with [GitHub's published SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints):

```bash
host_key_file="$(mktemp)"
ssh-keyscan -t ed25519 github.com > "$host_key_file"
ssh-keygen -lf "$host_key_file"
```

In the same shell, only after the displayed SHA256 fingerprint matches GitHub's published value, trust the key:

```bash
cat "$host_key_file" >> ~/.ssh/known_hosts
rm -f "$host_key_file"
chmod 600 ~/.ssh/amo-portal-deploy ~/.ssh/known_hosts
```

Select the dedicated key for this repository:

```sshconfig
# ~/.ssh/config
Host github-amo-portal
    HostName github.com
    User git
    IdentityFile ~/.ssh/amo-portal-deploy
    IdentitiesOnly yes
    StrictHostKeyChecking yes
```

Protect the SSH configuration and verify the repository connection:

```bash
chmod 600 ~/.ssh/config
ssh -T git@github-amo-portal
```

After GitHub authenticates the dedicated key, clone the protected `main` branch:

```bash
sudo install -d -m 0750 -o "$(id -un)" -g "$(id -gn)" /opt/amo-portal
git clone --branch main git@github-amo-portal:periljames/amo-portal.git /opt/amo-portal
cd /opt/amo-portal
```

Install Docker Engine and the Compose plugin using Docker's instructions for the server's Linux distribution: <https://docs.docker.com/engine/install/>. Verify both `docker info` and `docker compose version` work for the account that will run the installer. Membership in the `docker` group grants root-equivalent access; use an account with that access only for deployment administration.

The bundled-PostgreSQL install builds the backend image from `backend/requirements.txt` and the frontend image from `frontend/package-lock.json`. The backend image also installs the Linux document/OCR/font packages declared in `backend/Dockerfile`, so a separate host Python or Node installation is not needed. For a public HTTPS origin, supply it on the first install:

```bash
sudo env PORTAL_DOMAIN=https://portal.example.com ./scripts/install.sh
```

The installer writes `.env` with mode `0600`, generates application/database/superuser secrets, sets the CORS origin to that domain, and enables secure refresh cookies for HTTPS. If `.env` already exists, the installer preserves it; update `PORTAL_DOMAIN`, `CORS_ALLOWED_ORIGINS`, and `PORTAL_REFRESH_COOKIE_SECURE` in that file before redeploying. Put a TLS-terminating reverse proxy in front of the loopback-only frontend port `3000`; the API and Platform Ops ports are also bound to loopback.

The installer keeps the initial superuser password in `.env` rather than printing it to installer logs. Retrieve it on the server with `sudo sed -n 's/^AMO_SUPERUSER_PASSWORD=//p' .env` and rotate it after the first sign-in.

For subsequent releases, pull only fast-forward updates from `main` and rerun the installer, which builds images, applies Alembic migrations, checks health, and starts the services:

```bash
git pull --ff-only origin main
sudo ./scripts/install.sh
```

Keep `.env` and the private deploy key outside source control. The repository ignores `.env`; verify with `git check-ignore .env` before entering secrets.

## 1) Golden path commands

```bash
cp .env.example .env
# fill values from secret store / infra inventory
make build
make deploy
make health
```

## 2) First-time install

### Prerequisites
1. Docker Engine + Compose plugin installed on APP VM.
2. Network path from APP VM to DB VM works (`5432/tcp`).
3. EDGE VM has NGINX with `infra/nginx/nginx.conf` deployed.
4. `.env` created from `.env.example` with secrets injected from secret store.

### Steps
1. **Prepare directories**
   ```bash
   mkdir -p /opt/amo-portal/releases /opt/amo-portal/shared/{uploads,logs,backups}
   ```
2. **Pull repo and set env**
   ```bash
   git clone <repo-url> /opt/amo-portal/releases/current
   cd /opt/amo-portal/releases/current
   cp .env.example .env
   ```
3. **Validate env placeholders removed**
   ```bash
   if rg -n "PLACEHOLDER__SET_IN_SECRET_STORE|UNKNOWN__FILL_ME" .env; then echo "Fix env" && exit 1; fi
   ```
4. **Build and deploy**
   ```bash
   make build
   make deploy
   ```
5. **Deploy EDGE config**
   ```bash
   sudo cp -r infra/nginx/* /etc/nginx/
   sudo nginx -t
   sudo systemctl reload nginx
   ```
6. **Smoke check**
   ```bash
   make health
   curl -fsS http://127.0.0.1:8080/healthz
   ```

## 3) Update deploy in <= 30 minutes

1. Pull latest code:
   ```bash
   git pull --ff-only
   ```
2. Confirm DB backup before migrations:
   ```bash
   ./scripts/deploy.sh --backup-only
   ```
3. Execute idempotent deployment:
   ```bash
   ./scripts/deploy.sh
   ```
4. Validate:
   ```bash
   make health
   curl -fsS http://127.0.0.1:8080/healthz
   ```
5. Run targeted functional checks (see section 6).

### Automatic Platform deployment marker

After the backend passes `/healthz`, `scripts/deploy.sh` automatically records a `DEPLOYMENT` marker in the Platform change timeline. The marker includes the deployed Git SHA, UTC deploy timestamp, and `scripts/deploy.sh` as its source.

The default execution reference is `<full-git-sha>@<utc-timestamp>`. A release orchestrator may provide `PLATFORM_DEPLOYMENT_REFERENCE` to supply its own stable deployment/run identifier. Retrying the marker write with the same reference updates the same automation-owned marker instead of creating another row.

The marker write is deliberately **best effort**. If the Platform change-marker write fails after the application has passed health validation, the deploy script prints a warning and still completes. Observability/change telemetry must not become a dependency of a healthy tenant deployment.

## 4) Rollback in <= 10 minutes

1. Trigger rollback script:
   ```bash
   ./scripts/rollback.sh
   ```
2. Validate services:
   ```bash
   make health
   curl -fsS http://127.0.0.1:8080/healthz
   ```
3. If migration incompatibility occurred, restore DB from latest backup:
   ```bash
   # Example only; adapt to your backup tooling
   pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_WRITE_URL" /opt/amo-portal/shared/backups/UNKNOWN__FILL_ME.dump
   ```

Rollback limitation:
- Schema-downgrade support is not guaranteed for every Alembic migration. If downgrade is unsafe, restore from pre-deploy DB backup.

## 5) Health checks

- Backend liveness: `GET /health`
- Backend readiness-ish: `GET /healthz` (DB + broker state)
- Frontend reachability: `GET /` via EDGE
- Stream endpoint handshake: `GET /api/events` with auth token should return SSE headers

Commands:
```bash
curl -fsS https://portal.UNKNOWN__FILL_ME/healthz
curl -i -H "Authorization: Bearer <JWT>" https://portal.UNKNOWN__FILL_ME/api/events
curl -fsS https://portal.UNKNOWN__FILL_ME/
```

## 6) Verification test plan

### Functional smoke
- Login flow works with valid credentials.
- API read/write for one tenant succeeds.
- One file upload per major module (manuals/reliability/training) succeeds.

### Upload stress
- Upload file of size `UNKNOWN__FILL_ME`.
- Concurrent uploads: `UNKNOWN__FILL_ME` clients.
- Validate 413 behavior beyond limit.

### Streaming soak (1 hour)
- Keep authenticated SSE client connected for 60 minutes.
- Validate reconnect behavior and `Last-Event-ID` replay.

### Security checks
- Confirm no secrets in repo or image env dumps.
- Run dependency scans (`npm audit`, `pip-audit`) as operational task `ASSUMPTION__REVIEW`.

## 7) Disaster recovery (DB + files + services)

1. **Restore DB**
   - Provision clean PostgreSQL instance on DB VM.
   - Restore latest verified backup.
   - Run `alembic upgrade heads` if backup predates current revision.
2. **Restore files**
   - Reattach NAS backup snapshot.
   - Restore upload directories to APP shared storage.
3. **Restore services**
   - Redeploy with `./scripts/deploy.sh`.
   - Re-run smoke and health checks.
4. **Exit criteria**
   - `/healthz` returns `status=ok` and DB true.
   - Critical workflows complete successfully.
