#!/usr/bin/env bash
# Gives a disposable PostgreSQL container a self-signed certificate so TLS can be tested.
# Usage: scripts/pg-enable-tls.sh <container>
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
(cd "$dir" && MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=devnex-test \
  -keyout server.key -out server.crt 2>/dev/null)
for file in server.key server.crt; do
  MSYS_NO_PATHCONV=1 docker exec -i "$1" sh -c "cat > /var/lib/postgresql/$file" < "$dir/$file"
done
MSYS_NO_PATHCONV=1 docker exec "$1" sh -c 'cd /var/lib/postgresql && chown postgres server.key server.crt && chmod 600 server.key'
for sql in "ALTER SYSTEM SET ssl_cert_file = '/var/lib/postgresql/server.crt'" \
           "ALTER SYSTEM SET ssl_key_file = '/var/lib/postgresql/server.key'" \
           "ALTER SYSTEM SET ssl = on" "SELECT pg_reload_conf()"; do
  MSYS_NO_PATHCONV=1 docker exec "$1" psql -q -U postgres -c "$sql" >/dev/null
done
