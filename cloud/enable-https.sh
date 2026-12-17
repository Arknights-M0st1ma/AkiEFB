#!/usr/bin/env bash
# For the private Docker installation only. The operator must accept the
# Let's Encrypt subscriber agreement and public IP certificate logging.
set -euo pipefail
umask 077
base=/opt/akiefb-cloud
root=$base/gateway
proxy=akiefb-cloud-https
network=akiefb-cloud-private
unit=akiefb-cloud-renew
units=/etc/systemd/system
live=$root/acme/live/akiefb-ip

fail() { printf 'STOP: %s\n' "$1" >&2; exit 1; }

valid_ipv4() {
  local a b c d part
  [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -r a b c d <<< "$1"
  for part in "$a" "$b" "$c" "$d"; do
    [[ $part == 0 || $part != 0* ]] && ((part <= 255)) || return 1
  done
  ((a > 0 && a < 224 && a != 10 && a != 127 &&
    !(a == 100 && b >= 64 && b <= 127) && !(a == 169 && b == 254) &&
    !(a == 172 && b >= 16 && b <= 31) && !(a == 192 && b == 168)))
}

nginx_config() {
  cat <<'NGINX'
worker_processes 1;
pid /tmp/nginx.pid;
error_log stderr warn;
events { worker_connections 256; }
http {
    access_log off;
    server_tokens off;
    client_body_temp_path /tmp/body;
    proxy_temp_path /tmp/proxy;
    fastcgi_temp_path /tmp/fastcgi;
    scgi_temp_path /tmp/scgi;
    uwsgi_temp_path /tmp/uwsgi;
    limit_req_zone $binary_remote_addr zone=rate:1m rate=5r/s;
    limit_conn_zone $binary_remote_addr zone=connections:1m;
    resolver 127.0.0.11 valid=15s ipv6=off;
    resolver_timeout 3s;
    server {
        listen 8443 ssl default_server;
        server_name _;
        ssl_certificate /tls/fullchain.pem;
        ssl_certificate_key /tls/privkey.pem;
        ssl_protocols TLSv1.2 TLSv1.3;
        ssl_session_tickets off;
        keepalive_timeout 10s;
        client_header_timeout 10s;
        add_header Strict-Transport-Security "max-age=86400" always;
        location /v1/ {
            limit_req zone=rate burst=10 nodelay;
            limit_req_status 429;
            limit_conn connections 8;
            limit_conn_status 429;
            client_max_body_size 73m;
            client_body_timeout 30s;
            proxy_http_version 1.1;
            proxy_set_header Connection "";
            proxy_set_header Authorization $http_authorization;
            proxy_request_buffering off;
            proxy_buffering off;
            proxy_connect_timeout 5s;
            proxy_read_timeout 180s;
            proxy_send_timeout 180s;
            set $storage akiefb-cloud:8787;
            proxy_pass http://$storage;
        }
        location / { return 404; }
    }
}
NGINX
}

# No ACME account directory or Docker socket is mounted in the public proxy.
proxy_run() {
  docker run --network "$network" --user 101:101 --read-only --cap-drop ALL \
    --security-opt=no-new-privileges --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
    --pids-limit 32 --memory 96m --cpus 0.5 --log-opt max-size=2m --log-opt max-file=2 \
    --mount "type=bind,src=$root/nginx.conf,dst=/etc/nginx/nginx.conf,readonly" \
    --mount "type=bind,src=$root/tls,dst=/tls,readonly" \
    --entrypoint nginx "$@"
}
certbot() {
  # Bind HTTP only for the lifetime of the ACME standalone client.
  docker run --rm --publish 0.0.0.0:80:80 --security-opt=no-new-privileges \
    --mount "type=bind,src=$root/acme,dst=/etc/letsencrypt" \
    "$cert_image" "$@" --non-interactive --agree-tos --no-eff-email
}
image_id() {
  if ! docker image inspect "$1" >/dev/null 2>&1; then
    timeout 240 docker pull "$1" >&2 || fail "Cannot download $1."
  fi
  docker image inspect --format '{{.Id}}' "$1"
}
write_unit() {
  local path="$units/$1" text
  text=$(cat)
  if [[ -e $path || -L $path ]]; then
    [[ ! -L $path && -f $path && $(cat "$path") == "$text" ]] || fail "Existing $1 differs. Left untouched."
  else
    printf '%s\n' "$text" > "$path"
    chmod 0644 "$path"
  fi
}
install_timer() {
  write_unit "$unit.service" <<'SERVICE'
[Unit]
Description=Check the AkiEFB Cloud IP certificate
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash /opt/akiefb-cloud/gateway/https.sh --renew
TimeoutStartSec=30min
UMask=0077
SERVICE
  write_unit "$unit.timer" <<'TIMER'
[Unit]
Description=Check AkiEFB HTTPS twice a day

[Timer]
OnCalendar=*-*-* 03,15:15:00
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
TIMER
  systemctl daemon-reload
  systemctl enable --now "$unit.timer"
}
probe() {
  local code
  for i in {1..20}; do
    code=$(curl --noproxy '*' --connect-to "$ip:443:127.0.0.1:443" -s --max-time 5 -o /dev/null \
      -w '%{http_code}' "https://$ip/v1/backups") || code=000
    [[ $code == 401 ]] && return 0
    sleep 1
  done
  fail 'Trusted HTTPS check failed. Check the gateway, certificate and storage container.'
}

if [[ $* == --check ]]; then
  valid_ipv4 192.0.2.123 && ! valid_ipv4 127.0.0.1 && ! valid_ipv4 10.0.0.1 &&
    ! valid_ipv4 192.168.1.2 && ! valid_ipv4 1.2.3.256 || fail 'Address checker failed.'
  echo 'PASS: script loaded. No changes made.'
  exit 0
fi
[[ $EUID == 0 ]] || fail 'Run in a root terminal on the selected ECS.'
[[ $# == 0 || ($# == 1 && $1 == --renew) ]] || fail 'Unexpected arguments.'
for cmd in docker systemctl curl openssl ss flock timeout; do
  command -v "$cmd" >/dev/null || fail "Missing $cmd."
done
[[ -d $base/data && -f $base/server.mjs && ! -L $base ]] || fail 'Storage installation missing.'
[[ $(docker inspect -f '{{.State.Running}}' akiefb-cloud) == true ]] || fail 'Storage is stopped.'
[[ $(docker port akiefb-cloud 8787/tcp) == 127.0.0.1:8787 ]] || fail 'Unexpected storage port mapping.'
[[ $(curl --noproxy '*' -s --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/v1/backups) == 401 ]] ||
  fail 'Storage health check failed.'
docker network inspect "$network" >/dev/null
exec 9>"$base/https.lock"
flock -n 9 || fail 'Certificate check already in progress.'
digest=$(sha256sum "$0" | cut -d' ' -f1)
running=false
if docker container inspect "$proxy" >/dev/null 2>&1; then
  [[ $(docker inspect -f '{{ index .Config.Labels "app.akiefb.gateway" }}' "$proxy") == "$digest" &&
     $(docker inspect -f '{{.State.Running}}' "$proxy") == true ]] || fail 'Gateway name already used or stopped. No container replaced.'
  running=true
fi
if [[ -e $root || -L $root ]]; then
  [[ -d $root && ! -L $root && -f $root/https.sh ]] && cmp -s "$0" "$root/https.sh" ||
    fail 'Existing gateway directory differs. No files replaced.'
else
  [[ $# == 0 && $running == false ]] || fail 'Gateway setup is incomplete.'
  for suffix in service timer; do
    if systemctl cat "$unit.$suffix" >/dev/null 2>&1; then fail 'Systemd name already in use.'; fi
  done
  [[ -z $(ss -H -lnt 'sport = :443') ]] || fail 'Port 443 is already in use.'
  echo "Use only your ECS public IPv4. Issuance accepts the Let's Encrypt subscriber agreement"
  echo 'and records the IP in public certificate logs. Press Ctrl+C to cancel.'
  read -rp 'ECS public IPv4: ' ip
  valid_ipv4 "$ip" || fail 'Enter the public IPv4 only, without https:// or a port.'
  [[ -z $(ss -H -lnt 'sport = :80') ]] || fail 'Port 80 is already in use.'
  cert_image=$(image_id certbot/certbot:latest)
  web_image=$(image_id nginx:stable-alpine)
  version=$(docker run --rm --network none "$cert_image" --version 2>&1)
  [[ $version =~ certbot[[:space:]]+([0-9]+)\.([0-9]+) ]] &&
    ((BASH_REMATCH[1] > 5 || (BASH_REMATCH[1] == 5 && BASH_REMATCH[2] >= 4))) || fail 'Certbot 5.4 or newer is required.'
  install -d -m 0700 "$root" "$root/acme"
  install -m 0700 "$0" "$root/https.sh"
  install -d -o 0 -g 101 -m 0750 "$root/tls"
  printf '%s\n' "$ip" > "$root/ip"
  printf '%s\n' "$cert_image" > "$root/acme-image"
  printf '%s\n' "$web_image" > "$root/web-image"
  nginx_config > "$root/nginx.conf"
  chmod 0444 "$root/nginx.conf"
fi

ip=$(cat "$root/ip")
valid_ipv4 "$ip" || fail 'Invalid saved address.'
cert_image=$(cat "$root/acme-image")
web_image=$(cat "$root/web-image")
[[ $cert_image =~ ^sha256:[0-9a-f]{64}$ && $web_image =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'Invalid saved image ID.'
if [[ ! -s $live/fullchain.pem ]]; then
  [[ $# == 0 ]] || fail 'Missing certificate. Check installation.'
  args=(certonly --standalone --preferred-challenges http --preferred-profile shortlived
        --cert-name akiefb-ip --ip-address "$ip")
  echo 'Checking port 80 with the staging CA…'
  certbot "${args[@]}" --dry-run || fail 'Test validation failed. No production certificate requested.'
  echo 'Requesting the trusted IP certificate…'
  certbot "${args[@]}" || fail 'Production certificate request failed.'
elif ! openssl x509 -checkend 302400 -noout -in "$live/fullchain.pem" >/dev/null; then
  certbot renew --cert-name akiefb-ip --no-random-sleep-on-renew || fail 'Certificate renewal failed.'
fi

if ! cmp -s "$live/fullchain.pem" "$root/tls/fullchain.pem" || ! cmp -s "$live/privkey.pem" "$root/tls/privkey.pem"; then
  for f in fullchain.pem privkey.pem; do
    install -m 0440 -o 0 -g 101 "$live/$f" "$root/tls/$f.next"
    mv -f "$root/tls/$f.next" "$root/tls/$f"
  done
fi
if [[ $running == false ]]; then
  [[ $# == 0 ]] || fail 'Gateway is missing.'
  proxy_run --rm "$web_image" -t
  proxy_run -d --name "$proxy" --label "app.akiefb.gateway=$digest" --restart unless-stopped \
    --publish 0.0.0.0:443:8443 "$web_image" -g 'daemon off;' >/dev/null
elif ! cmp -s "$live/fullchain.pem" "$root/loaded.pem"; then
  docker exec "$proxy" nginx -t
  docker exec "$proxy" nginx -s reload
fi
if [[ $# == 0 ]]; then install_timer; fi
systemctl is-active --quiet "$unit.timer" || fail 'Automatic timer not active.'
probe
if ! cmp -s "$live/fullchain.pem" "$root/loaded.pem"; then
  install -m 0600 "$live/fullchain.pem" "$root/loaded.pem"
fi
echo 'PASS: trusted HTTPS responded 401. Automatic certificate checks are active.'
