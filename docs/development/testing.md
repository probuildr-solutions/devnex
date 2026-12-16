# Testing

```powershell
npm run build
```

```powershell
npm test
```

## API Studio in the real UI

Starts its own local server, so nothing else is needed:

```powershell
npm run e2e:api
```

## SSH against a real OpenSSH server

Needs Docker. The script creates test keys and starts a disposable server on port 2222; it also
downloads OpenSSH from the Alpine mirror into that container. From Git Bash or a Unix shell:

```bash
sh scripts/ssh-test-server.sh /tmp/devnex-ssh-keys
```

```bash
DEVNEX_SSH_HOST=127.0.0.1 DEVNEX_SSH_KEYS=/tmp/devnex-ssh-keys npx vitest run tests/integration/ssh
```

```bash
npm run e2e:ssh
```

Set `DEVNEX_TUNNEL_DB` to the address of a MySQL server the SSH container can reach, and
`DEVNEX_PASSWORD`, to also test a database connection through the tunnel.

```bash
docker stop devnex-ssh
```

## Against a real MySQL server

The integration tests create and drop a database `devnex_it` and a user `devnex_it`, so use a
disposable server. PowerShell:

```powershell
docker run -d --rm --name devnex-it -e MYSQL_ROOT_PASSWORD=local-test-only -p 127.0.0.1:33306:3306 mysql:latest
```

```powershell
$env:DEVNEX_MYSQL_HOST='127.0.0.1'; $env:DEVNEX_MYSQL_PORT='33306'; $env:DEVNEX_MYSQL_PASSWORD='local-test-only'
```

```powershell
npm run test:integration
```

```powershell
$env:DEVNEX_PASSWORD='local-test-only'; $env:DEVNEX_PORT='33306'
```

```powershell
npm run e2e
```

`npm run e2e` drives the real UI. Set `DEVNEX_ENGINE=postgresql` to test PostgreSQL, and
`DEVNEX_APP` to a packaged executable to test that instead.

```powershell
docker stop devnex-it
```

## Against a real PostgreSQL server

The tests create and drop the schema `devnex_it` and the role `devnex_it`.

```powershell
docker run -d --rm --name devnex-pg -e POSTGRES_PASSWORD=local-test-only -e POSTGRES_HOST_AUTH_METHOD=md5 -p 127.0.0.1:35432:5432 postgres:18-alpine
```

To cover TLS too, run this from Git Bash, then set `DEVNEX_PG_TLS=1`:

```bash
bash scripts/pg-enable-tls.sh devnex-pg
```

```powershell
$env:DEVNEX_PG_HOST='127.0.0.1'; $env:DEVNEX_PG_PORT='35432'; $env:DEVNEX_PG_PASSWORD='local-test-only'
```

```powershell
npm run test:integration
```
