#!/bin/sh
# Starts a disposable OpenSSH server in Docker for the SSH integration tests.
# Usage: sh scripts/ssh-test-server.sh <empty directory for test keys> [port]
# Stop it with: docker stop devnex-ssh
set -eu
keys=$1
port=${2:-2222}
mkdir -p "$keys"
ssh-keygen -q -t ed25519 -N '' -f "$keys/ed25519"
ssh-keygen -q -t ecdsa -b 256 -N '' -f "$keys/ecdsa"
ssh-keygen -q -t rsa -b 3072 -N '' -f "$keys/rsa"
ssh-keygen -q -t rsa -b 3072 -m PEM -N 'key-passphrase' -f "$keys/rsa-pem"
ssh-keygen -q -t ed25519 -N 'key-passphrase' -f "$keys/ed25519-encrypted"

MSYS_NO_PATHCONV=1 docker run -d --rm --name devnex-ssh -p "127.0.0.1:$port:22" \
  --entrypoint sh redis:7-alpine -c '
    apk add -q openssh openssh-sftp-server &&
    ssh-keygen -A &&
    adduser -D -s /bin/sh tester && echo tester:local-test-only | chpasswd &&
    mkdir -p /home/tester/.ssh && sleep 1 &&
    exec /usr/sbin/sshd -D -e -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=yes -o RekeyLimit=1M -o PerSourcePenalties=no -o AllowTcpForwarding=yes
  '
tries=0
until MSYS_NO_PATHCONV=1 docker exec devnex-ssh sh -c 'pidof sshd >/dev/null'; do
  tries=$((tries + 1))
  [ "$tries" -lt 90 ] || { echo 'sshd did not start' >&2; exit 1; }
  sleep 1
done
cat "$keys"/*.pub | docker exec -i devnex-ssh sh -c 'cat > /home/tester/.ssh/authorized_keys'
MSYS_NO_PATHCONV=1 docker exec devnex-ssh sh -c 'chown -R tester /home/tester/.ssh && chmod 700 /home/tester/.ssh && chmod 600 /home/tester/.ssh/authorized_keys'
echo "SSH test server on 127.0.0.1:$port (user tester, password local-test-only)"
