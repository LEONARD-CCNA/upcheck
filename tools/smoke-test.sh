#!/usr/bin/env bash
# Starts upcheck and MongoDB with Docker Compose and checks the whole thing works: the app answers, a monitor added
# through the API gets checked and comes up, and it is still there after the app restarts.
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="smoke-$(openssl rand -hex 16)"
cat > .env <<ENV
ADMIN_PASSWORD=$(openssl rand -hex 12)
SESSION_SECRET=$(openssl rand -hex 32)
API_TOKEN=$TOKEN
ENV
trap 'docker compose logs --no-color app | tail -n 50; docker compose down -v; rm -f .env' EXIT

docker compose up -d --build
for i in $(seq 1 60); do
  curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1 && break
  [ "$i" = 60 ] && { echo "upcheck didn't start"; exit 1; }
  sleep 2
done
echo "upcheck answers"

curl -fsS http://127.0.0.1:3000/status | grep -q "All systems operational\|No services" 
curl -fsS -o /dev/null http://127.0.0.1:3000/login

auth=(-H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json")
id=$(curl -fsS "${auth[@]}" -d '{"name":"upcheck itself","type":"http","target":"http://127.0.0.1:3000/health","keyword":"ok"}' \
  http://127.0.0.1:3000/api/monitors | node -e 'process.stdin.on("data", d => console.log(JSON.parse(d).id))')
echo "added monitor $id"

for i in $(seq 1 40); do
  status=$(curl -fsS "${auth[@]}" "http://127.0.0.1:3000/api/monitors/$id" | node -e 'process.stdin.on("data", d => console.log(JSON.parse(d).status))')
  [ "$status" = up ] && break
  [ "$i" = 40 ] && { echo "the monitor never came up (last status: $status)"; exit 1; }
  sleep 3
done
echo "the monitor was checked and is up"

docker compose restart app
sleep 2
for i in $(seq 1 60); do
  curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1 && break
  sleep 2
done
name=$(curl -fsS "${auth[@]}" "http://127.0.0.1:3000/api/monitors/$id" | node -e 'process.stdin.on("data", d => console.log(JSON.parse(d).name))')
[ "$name" = "upcheck itself" ] || { echo "the monitor is gone after a restart"; exit 1; }
echo "the monitor is still there after a restart, so it was saved in MongoDB"
