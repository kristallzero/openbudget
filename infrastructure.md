# Running OpenBudget on a Linux VPS

Use this guide for a **new installation from Git** on one server. You prepare
the host once. The Bash scripts build and run OpenBudget with Docker Compose.
Run them as the same user from the same checkout each time.

| Task | Command from the repository root |
| --- | --- |
| Install for private access over SSH | `./deployments/install.sh` |
| Install with a public domain | `./deployments/install.sh budget.example.com` |
| Update an existing Git installation | `./deployments/update.sh` |
| Check the local API and database connection | `curl -fsS http://127.0.0.1:8088/health/ready` |

Choose one installation mode. Substitute your own domain and SSH address
throughout. The examples use `~/openbudget` for the checkout.

## Prepare the host

Use a maintained Linux distribution. A practical starting point for building
on the VPS is 2 vCPUs, 2–4 GiB of RAM and 20 GiB of disk. These are planning
estimates. Allow space for Docker's build cache, the live database, a new dump
alongside five existing dumps, and a second database during recovery. On a
small VPS, check available memory and swap before building.

The following commands target a fresh **Ubuntu 24.04 LTS** host. If Docker
Engine, the Compose plugin and Buildx already work, skip the Docker repository
and package setup. For other releases or existing installations, follow
[Docker's installation guide](https://docs.docker.com/engine/install/ubuntu/).

```bash
sudo apt-get update
sudo apt-get install -y bash ca-certificates curl git openssl util-linux
sudo install -d -m 0755 /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod 0644 /etc/apt/keyrings/docker.asc
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable\n' \
  "$(dpkg --print-architecture)" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

Use a trusted deployment account with access to the local Docker daemon.
[Docker group membership grants root-level access](https://docs.docker.com/engine/install/linux-postinstall/).
If you choose this method, run `sudo usermod -aG docker "$USER"` as that
account, then sign out and reconnect before checking access.

```bash
docker info >/dev/null
docker compose version
docker buildx version
command -v bash git openssl curl flock
df -h /
free -h
```

The server needs outbound access to Git, container registries and build
dependencies. A private repository also needs read access for the deployment
account. Keep credentials out of Git URLs and scripts.

## Choose how clients connect

Both modes publish nginx at `127.0.0.1:8088`. The API and PostgreSQL stay
on Docker networks. Keep port 8088 free and reserve the Compose project
`openbudget-vps` for this installation. The frontend network uses
`172.30.82.0/24`. Check for conflicts with existing Docker or VPN routes.

### Private access

Keep inbound access limited to SSH from trusted clients. After installing
without a domain, run this command **on your computer** and leave it open.

```bash
ssh -N -L 127.0.0.1:8088:127.0.0.1:8088 user@server
```

Open [http://localhost:8088](http://localhost:8088). Use this exact browser
origin for session refresh. The private installation skips Caddy.

### Public HTTPS

Point the domain's DNS A record to the server. Publish an AAAA record only
if the server also accepts traffic at that IPv6 address. Check the provider
firewall and the host's [Docker firewall rules](https://docs.docker.com/engine/network/packet-filtering-firewalls/).
Keep SSH access available while changing network rules.

| Inbound port | Purpose |
| --- | --- |
| TCP 80 | HTTP redirects and certificate validation |
| TCP 443 | HTTPS over HTTP/1.1 and HTTP/2 |
| UDP 443 | HTTP/3 over QUIC |

Caddy manages certificates, redirects HTTP to HTTPS, and compresses eligible
responses with Zstandard or gzip. Clients can use TCP if UDP is blocked.
The VPS must be able to reach its own public HTTPS URL for the final check.

## Install

Clone the trusted repository as the deployment user. Keep the parent
directory writable. The scripts use a private sibling directory for state.

```bash
git clone --branch main https://github.com/kristallzero/openbudget.git "$HOME/openbudget"
cd "$HOME/openbudget"
```

Run **one** of the following commands.

```bash
./deployments/install.sh                     # SSH tunnel
./deployments/install.sh budget.example.com  # Public HTTPS
```

The installer creates credentials, builds the API and web images, waits for
PostgreSQL, runs migrations as the database owner, then starts the API and
nginx. The API uses a separate database role. For HTTPS it also validates
the Caddy configuration, starts the proxy and checks the public endpoint.
Certificate issuance may take a little time.

If the first install fails, fix the reported problem and rerun the same command
with the same access mode. Keep the original credentials. After a successful
install, use `./deployments/update.sh` for subsequent releases.

### Keep these files and volumes

For a checkout at `~/openbudget`, the scripts use the following locations.

| Location | Contents |
| --- | --- |
| `~/openbudget.vps/.env.vps.local` | Database passwords, JWT secret, domain and web origin |
| `~/openbudget.vps/deployed` | Last successful Git revision and, during an update, the pending revision and backup name |
| `~/openbudget.vps/backups/` | PostgreSQL custom-format dumps named by UTC time and the previous deployed revision |
| `openbudget-vps_postgres-data` | Live PostgreSQL data |
| `openbudget-vps_tls-data` | Caddy certificates and keys for HTTPS |

Keep the state directory private. Save the original secrets and encrypted
copies of the dumps off the VPS. A database dump alone does not include
cluster roles, their passwords or TLS keys. Never regenerate credentials for
an existing volume. Avoid `docker compose down -v` and volume pruning on a
live installation.

## Update from main

Schedule a short maintenance window. Ask clients to finish syncing and
pause edits. Review incoming changes first, especially database migrations
and changes to the deployment scripts.

```bash
cd "$HOME/openbudget"
git status --short --branch
git fetch origin main
git log --oneline HEAD..origin/main
./deployments/update.sh
```

The review commands are optional. The update script fetches `origin/main`
itself. It requires a clean checkout on `main` and a fast-forward history.
It never commits, stashes or discards your changes. The saved domain and
credentials carry over without arguments.

1. The script checks the configuration, fetches the new revision and builds
   the images while the current application is running.
2. It stops the API to pause writes, dumps PostgreSQL and checks that
   `pg_restore` can read the entire archive. If this fails, it attempts to
   restart the existing API and stops before migrations.
3. It applies migrations and recreates the application services. It checks
   local readiness and, for public installations, the HTTPS endpoint.
4. Only after these checks pass does it record the new revision and keep
   the five newest automatic dumps. Failed attempts can leave extra copies.

If a build fails, Git may already have advanced. Once a backup is recorded,
a retry finishes that specific revision using the verified pre-update dump.
Fix the underlying error and run `./deployments/update.sh` again. A later
run can then pick up newer changes. A failed migration can leave the API
offline. Inspect the migration error before retrying. Do not mark a dirty
schema clean without verifying the actual schema and data.

## Verify and troubleshoot

Define this shortcut in your Bash session from the repository root. Use
the same shell for the commands below. Leave deployment variables unset in
your shell so Compose reads the saved settings.

```bash
cd "$HOME/openbudget"
state="$PWD.vps"
ob_compose() {
  docker compose --env-file "$state/.env.vps.local" -f compose.vps.yml "$@"
}
ob_compose --profile https ps
ob_compose logs --tail 80 backend web postgres
curl -fsS http://127.0.0.1:8088/health/ready
```

A ready API returns HTTP 200 and `{"status":"ready"}`. Also open the web
client and verify that the expected account and records load. For public
HTTPS, check the domain from a client outside the server.

```bash
curl -fsS https://budget.example.com/health/ready
curl -fsS -H 'Accept-Encoding: zstd, gzip' -D - -o /dev/null https://budget.example.com/records
curl --http3-only -fsS -o /dev/null -w '%{http_version}\n' https://budget.example.com/health/ready
```

The last command requires a curl build with HTTP/3 support. A result of
`3` confirms QUIC connectivity. An `Alt-Svc` header alone only advertises it.

| Symptom | First checks |
| --- | --- |
| Certificate or public check fails | Check DNS, port forwarding and `ob_compose --profile https logs --tail 80 tls`. |
| Private access works but public access stalls | Compare the local and public checks. Check TCP and UDP 443 separately and compare the client's network routes. |
| Session refresh returns 403 | Compare the browser origin with the saved `WEB_ORIGIN`, including scheme and port. |
| Compose reports missing credentials | Restore the original private environment file from secure storage. |
| Git rejects the update | Inspect `git status` and `git log --oneline --left-right HEAD...origin/main`. Resolve local work and divergence before retrying. |
| Build exits early | Check free disk, RAM, swap and `docker system df`. Look for out-of-memory events in the kernel log. |

## Restore PostgreSQL manually

These steps cover a trusted dump on the **same installation** with its
original roles and secrets. Use a maintenance window. Pause client sync,
preserve unsynced work and ensure no deployment is running. A restore
replaces all server data, including accounts and sessions. Changes made
after the dump will be absent.

### Check the backup in a separate database

Use the `ob_compose` function above. Choose a dump explicitly. Its last
filename component is the Git revision that was running before the update.
Ensure the API you plan to start supports that schema. Review the matching
revision and migrations before switching databases. Some migrations cannot
be reversed safely. These steps do not change the running code.

```bash
ls -lh "$state/backups"
read -r -p 'Backup filename: ' filename
archive="$state/backups/$filename"
backup_id=${filename%.dump}
git show --no-patch --oneline "${backup_id##*-}"
ob_compose exec -T postgres pg_restore --list < "$archive" | sed -n '1,15p'
```

Use a fresh database called `openbudget_restore`. If it already exists,
stop and inspect it before proceeding. Run each step only after the previous
one succeeds. [PostgreSQL warns that restoring a dump executes SQL from its source](https://www.postgresql.org/docs/18/app-pgrestore.html).

```bash
ob_compose exec -T postgres createdb -U postgres --owner=openbudget_owner --template=template0 openbudget_restore
ob_compose exec -T postgres pg_restore -U postgres --exit-on-error --single-transaction \
  -d openbudget_restore < "$archive"
ob_compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
REVOKE CONNECT ON DATABASE openbudget_restore FROM PUBLIC;
GRANT CONNECT ON DATABASE openbudget_restore TO openbudget_api;
SQL
ob_compose exec -T postgres psql -U openbudget_api -d openbudget_restore -v ON_ERROR_STOP=1 <<'SQL'
SELECT version, dirty FROM schema_migrations;
SELECT count(*) FROM users;
SELECT count(*) FROM records;
SQL
```

Confirm the schema version, a false `dirty` flag and the expected row counts.
If any check fails, leave the live database in place.

### Switch only after verification

Stop the API and make a final safety copy. Keep this manual copy separate
from the five automatic dumps. If the dump fails, restart the original
backend and investigate before continuing.

```bash
umask 077
ob_compose stop backend
safety="$state/before-restore-$(date -u +%Y%m%dT%H%M%SZ).dump"
ob_compose exec -T postgres pg_dump -U postgres -Fc openbudget > "$safety"
ob_compose exec -T postgres pg_restore --exit-on-error --file=/dev/null < "$safety"
```

Confirm that the safety copy passed verification. Close any other database
connections. The following transaction keeps the old database under
`openbudget_before_restore`. If that name already exists, stop and resolve
the conflict first.

```bash
ob_compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
ALTER DATABASE openbudget RENAME TO openbudget_before_restore;
ALTER DATABASE openbudget_restore RENAME TO openbudget;
COMMIT;
SQL
```

After a successful switch, start the compatible API and check readiness.

```bash
ob_compose start backend
curl --fail --silent --show-error --retry 8 --retry-all-errors --retry-delay 2 \
  http://127.0.0.1:8088/health/ready
```

Check account access, transaction totals and offline clients before
resuming sync. Pending edits on a client can be replayed after recovery.
Keep the previous database until you have verified the restored one.
