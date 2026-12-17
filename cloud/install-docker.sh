#!/usr/bin/env bash
# Build the single-file version with cloud/build-installer.mjs before upload.
set -euo pipefail
umask 077
app=akiefb-cloud
root=/opt/akiefb-cloud
net=akiefb-cloud-private
image=node:24-bookworm-slim
label=app.akiefb.cloud
digest=AKIEFB_SERVER_DIGEST
fail() { printf 'STOP: %s\n' "$1" >&2; exit 1; }
source_code() {
  cat <<'AKIEFB_NODE_SOURCE'
AKIEFB_EMBED_SERVER
AKIEFB_NODE_SOURCE
}
health() {
  for i in {1..25}; do
    if [[ $(curl --noproxy '*' -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/v1/backups) == 401 ]]; then
      echo "PASS: storage is running on localhost:8787. Authorization is required. No public ports opened."
      exit 0
    fi
    sleep 1
  done
  fail 'Local service did not become ready. Check docker logs --tail 20 akiefb-cloud.'
}
[[ $(source_code | sha256sum | cut -d' ' -f1) == "$digest" ]] || fail 'Installer incomplete. Use the generated file.'
if [[ $* == --check ]]; then echo 'PASS: embedded storage service matches its checksum.'; exit 0; fi
[[ $# == 0 ]] || fail 'Unexpected command options.'
[[ $EUID == 0 ]] || fail 'Run in a root terminal on the selected ECS.'
for command in docker curl ss timeout; do command -v "$command" >/dev/null || fail "Missing $command"; done
docker info >/dev/null 2>&1 || fail 'Docker is unavailable. No changes made.'
version=$(docker version --format '{{.Server.Version}}')
major=$(printf '%s' "$version" | cut -d. -f1)
[[ $major =~ ^[0-9]+$ && $major -ge 28 ]] || fail 'This localhost setup requires Docker Engine 28+.'
if docker container inspect "$app" >/dev/null 2>&1; then
  tag=$(docker container inspect --format '{{ index .Config.Labels "app.akiefb.cloud" }}' "$app")
  [[ $tag == "$digest" ]] || fail 'Name already in use. Existing container untouched.'
  [[ $(docker inspect -f '{{.State.Running}}' "$app") == true ]] || fail 'AkiEFB Cloud exists but is stopped. No changes made.'
  health
fi
[[ -z $(ss -H -lnt 'sport = :8787') ]] || fail 'Port 8787 is occupied. No changes made.'
[[ ! -e $root && ! -L $root ]] || fail 'Installation directory already exists. No files changed.'
if docker network inspect "$net" >/dev/null 2>&1; then fail 'Network name already in use. No changes made.'; fi
if ! docker image inspect "$image" >/dev/null 2>&1; then
  echo 'Fetching the official Node.js container image…'
  timeout 180 docker pull "$image" || fail 'Docker could not fetch Node.js. No service installed.'
fi
image_id=$(docker image inspect --format '{{.Id}}' "$image")
docker run --rm --network none --user 10001:10001 --read-only --cap-drop ALL --security-opt=no-new-privileges \
  "$image_id" node --disable-warning=ExperimentalWarning -e 'require("node:sqlite")' || fail 'Node runtime check failed.'
install -d -m 0700 "$root"
install -d -m 0700 -o 10001 -g 10001 "$root/data"
source_code > "$root/server.mjs"
chmod 0444 "$root/server.mjs"
docker network create --driver bridge --label "$label=$digest" "$net" >/dev/null
docker run -d --name "$app" --label "$label=$digest" --restart unless-stopped \
  --network "$net" --publish 127.0.0.1:8787:8787 \
  --user 10001:10001 --read-only --cap-drop ALL --security-opt=no-new-privileges \
  --pids-limit 64 --memory 256m --cpus 0.5 --log-opt max-size=5m --log-opt max-file=2 \
  --mount "type=bind,src=$root/server.mjs,dst=/server.mjs,readonly" \
  --mount "type=bind,src=$root/data,dst=/data" \
  "$image_id" node --input-type=module -e \
  'import {createCloudServer} from "/server.mjs"; process.umask(0o077); createCloudServer({dir:"/data"}).listen(8787,"0.0.0.0")' >/dev/null
health
