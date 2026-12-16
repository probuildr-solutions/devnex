# Testing

```powershell
npm run build
```

```powershell
npm test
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
npm run e2e
```

`npm run e2e` drives the real UI. Set `DEVNEX_APP` to a packaged executable to test that instead.

```powershell
docker stop devnex-it
```
