# AkiEFB Cloud storage

Run one copy of `server.mjs` on the operator's host using Node.js 22.13 or newer with built-in `node:sqlite`. No npm installation is required. The Windows release runs the client. It has no default public destination.

## Try it locally

From the repository root, run `node --test test/cloud-server.test.mjs`. This starts temporary loopback listeners, creates synthetic accounts and encrypted data, exercises the Bridge transport and removes its temporary directories. It requires neither an ECS connection nor real flight data.

For a manual trial in PowerShell, run the following. Keep this directory outside any repository or web root.

```powershell
$trial = Join-Path ([IO.Path]::GetTempPath()) ("akiefb-cloud-" + [guid]::NewGuid())
$trial
node cloud/server.mjs serve $trial 8787
```

In a second terminal run `curl.exe -i http://127.0.0.1:8787/v1/backups`. A `401` response is expected without a credential. Use the printed directory for the management commands below. Ctrl+C stops the listener. A manual trial leaves the directory in place. The production Bridge requires HTTPS even for a private deployment. The automated test injects a loopback transport for that test alone.

## Install with Docker on Ubuntu

For a server with Docker Engine 28 or newer, build a single Workbench upload from the repository root on the PC. The output directory must already exist. Pick a fresh filename for each build. The builder refuses to overwrite a file.

```powershell
node cloud/build-installer.mjs dist/akiefb-cloud-install.sh
```

Upload just the generated script. Use the exact absolute path shown in the remote file tree. For example, a file beside the `root` directory is at `/akiefb-cloud-install.sh`, while a file inside that directory is at `/root/akiefb-cloud-install.sh`. In a root shell, substitute the digest printed on the PC and verify the upload before running it.

```sh
file=/akiefb-cloud-install.sh
printf '%s  %s\n' 'REPLACE_WITH_PC_SHA256' "$file" | sha256sum -c - &&
  bash "$file" --check &&
  bash "$file"
```

The installer checks for conflicts, pulls the official Node image if missing and starts an isolated container. It stores data in `/opt/akiefb-cloud/data` and publishes only on `127.0.0.1:8787`. A successful local check means the unauthenticated request returned HTTP 401. It does not configure public TLS or firewall rules. Leave 8787 closed to the Internet. If the image pull fails, the script stops before creating the service. Do not change the Docker daemon or restart other containers to retry.

### Optional public IPv4 gateway for the Docker installation

Use this only on a host with a stable public IPv4 address, systemd, free TCP ports 80 and 443 and permission to expose the service. Review the [Let's Encrypt subscriber agreement](https://letsencrypt.org/repository/) before proceeding. The script accepts the agreement and the certificate exposes the IP in [public logs](https://letsencrypt.org/docs/ct-logs/). Allow inbound TCP 80 for the HTTP challenge, including future renewals, and TCP 443 for the API. Do not change unrelated rules or publish 8787.

Prepare an LF copy of the optional script and compute its checksum on the operator PC.

```powershell
node -e "const f=require('node:fs'); f.writeFileSync('dist/akiefb-https.sh', f.readFileSync('cloud/enable-https.sh','utf8').replaceAll('\r\n','\n'), {flag:'wx'})"
Get-FileHash -Algorithm SHA256 -LiteralPath dist/akiefb-https.sh
```

Upload the copy, check its SHA-256 as above, then run `bash /akiefb-https.sh` at the corresponding path. Enter the public IPv4 in the terminal. The script verifies the local listener, tests [IP certificate issuance](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) against staging and then requests a trusted certificate. It uses the official Certbot and Nginx images. Only the temporary Certbot container binds port 80. Nginx accepts HTTPS on 443 and can read the active certificate and key. Keep the entire `/opt/akiefb-cloud/gateway` directory private. Keep the pinned Docker image IDs available for renewals.

If the staging CA reports a connection timeout, open the target instance by its public IPv4 in the correct region. Follow the instance's security group link and verify its effective inbound rules. Editing a different group has no effect on that instance. Check which other instances and network interfaces share the group before changing rules. Once the issue is corrected, rerun `bash /opt/akiefb-cloud/gateway/https.sh` on the same instance. The script reuses the initial settings and tests the challenge again. A closed port 80 between validation attempts is expected.

The service checks its short-lived certificate twice daily. Monitor the timer and last execution. If a renewal fails, investigate promptly. A successful initial check cannot guarantee future connectivity to the CA.

```sh
systemctl list-timers akiefb-cloud-renew.timer
journalctl -u akiefb-cloud-renew.service -n 20 --no-pager
openssl x509 -noout -dates -in /opt/akiefb-cloud/gateway/tls/fullchain.pem
```

On the Windows PC running this checkout, double-click `cloud/setup-pc.cmd` and enter the same public IPv4. The tool makes an anonymous HTTPS request from outside ECS. It checks the certificate and the expected authorization error, then writes only the origin to `.local/cloud-url.txt`. It cannot switch an existing destination. Restart Bridge. For portable installations supply the same origin through one of the configuration options below.

### Docker account management

After setting up and testing the HTTPS proxy, use the container's management commands. Run only the command needed. The invite output is confidential.

```sh
docker exec akiefb-cloud node /server.mjs invite /data 24
docker exec akiefb-cloud node /server.mjs list /data
docker exec akiefb-cloud node /server.mjs revoke /data ACCOUNT_UUID
```

## Alternative Ubuntu installation with systemd

Use a dedicated unprivileged service account, a private persistent data directory and a separate HTTPS virtual host. Keep existing sites and services on the machine separate. Only the reverse proxy needs inbound TCP 443. Leave port 8787 closed in both the ECS security group and host firewall.

The following assumes Node.js is installed at `/usr/bin/node` and the working directory contains `cloud/server.mjs`. Adjust the path after checking `node --version` and `command -v node`. Create the account only on first install.

```sh
sudo useradd --system --user-group --home-dir /var/lib/akiefb-cloud --shell /usr/sbin/nologin akiefb-cloud
sudo install -d -m 0755 /opt/akiefb-cloud
sudo install -m 0644 cloud/server.mjs /opt/akiefb-cloud/server.mjs
sudo install -d -m 0700 -o akiefb-cloud -g akiefb-cloud /var/lib/akiefb-cloud
```

Example `/etc/systemd/system/akiefb-cloud.service`

```ini
[Unit]
Description=AkiEFB encrypted backup storage
After=network.target

[Service]
User=akiefb-cloud
Group=akiefb-cloud
UMask=0077
ExecStart=/usr/bin/node /opt/akiefb-cloud/server.mjs serve /var/lib/akiefb-cloud 8787
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/akiefb-cloud

[Install]
WantedBy=multi-user.target
```

Run `sudo systemctl daemon-reload` and `sudo systemctl enable --now akiefb-cloud`. Check `sudo systemctl status akiefb-cloud` and `curl -i http://127.0.0.1:8787/v1/backups`. The loopback request should return `401`. Run exactly one service process per data directory. Do not use a cluster, network share or multiple replicas.

## Reverse proxy

Use a dedicated origin with a trusted certificate matching its public address. Replace the example hostname and certificate paths. This Nginx snippet belongs in the `http` context alongside the existing sites.

```nginx
limit_req_zone $binary_remote_addr zone=akiefb_rate:1m rate=5r/s;

server {
    listen 443 ssl;
    server_name backup.example.org;
    ssl_certificate     /etc/letsencrypt/live/backup.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/backup.example.org/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;

    location /v1/ {
        limit_req zone=akiefb_rate burst=10 nodelay;
        limit_req_status 429;
        client_max_body_size 73m;
        client_body_timeout 30s;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Authorization $http_authorization;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 180s;
        proxy_send_timeout 180s;
        proxy_pass http://127.0.0.1:8787;
    }
    location / { return 404; }
}
```

Validate with `sudo nginx -t` before `sudo systemctl reload nginx`. Check `curl -i https://backup.example.org/v1/backups` from outside the server. Expect `401` with a valid certificate and no redirect. Keep header, request-body and debug logging disabled throughout the proxy chain. Never send credentials over public HTTP or disable certificate checks.

On Windows, set `AKIEFB_CLOUD_URL` or put a single origin such as `https://backup.example.org` in `.local/cloud-url.txt` and restart Bridge. The distributor can also supply `akiEfbCloudUrl` in `package.json`. Use the origin alone, without `/v1`, a query or credentials.

## Invite and revoke

Run these commands interactively as the service account. For example, prefix the deployed commands with `sudo -u akiefb-cloud`.

```sh
node /opt/akiefb-cloud/server.mjs invite /var/lib/akiefb-cloud 24
node /opt/akiefb-cloud/server.mjs list /var/lib/akiefb-cloud
node /opt/akiefb-cloud/server.mjs revoke /var/lib/akiefb-cloud ACCOUNT_UUID
```

- `invite DIR [hours]` prints a random account ID, a one-time code and its expiry. The default is 24 hours and the maximum is 720 hours. Keep the ID for administration and send only the code through a private channel to the intended user. Do not capture invite output in logs.
- `list DIR` reports IDs and expiry, activation and revocation times in Unix milliseconds. Expiry applies only to unused invitations. Users keep their recovery keys privately and use them to reconnect on another PC. If the activation response is lost, try reconnecting with the saved key first.
- `revoke DIR ACCOUNT_UUID` invalidates the pending invitation or blocks further requests for that account on every PC. An upload is checked again before publication. An already started download can finish. Revocation retains the stored files. For a fresh enrollment issue a new code and have the user generate a new recovery key.

## Data and limits

The client compresses and encrypts the backup before transmission. The service receives a separate bearer credential over HTTPS and stores SHA-256 hashes of credentials and unused invitations in `accounts.sqlite`. The recovery key and decryption key stay on the PC. The operator sees account IDs, transfer times, sizes and ciphertext digests. Losing the recovery key can make backups unrecoverable.

The service checks the `AKC1` prefix, 12-byte IV, 16-byte tag space and nonempty payload by envelope length. It rejects ordinary plaintext files. Only the client can authenticate the ciphertext and verify its contents. The server cannot prove that a custom client encrypted an arbitrary payload with a valid-looking prefix.

Each account retains five distinct versions of at most 73 MiB each. The service streams up to two uploads concurrently. Budget 365 MiB per full account plus 146 MiB of upload space, database space and headroom for interrupted transfers. Monitor disk use. Incomplete files are invisible. Stale temporary files older than a day are swept on a subsequent upload for that account.

Uploads use the previous version's SHA-256 ID or `none` for a new account. A conflicting upload returns `409`. Check the newer version before reconnecting and retrying. Retrying the same latest ciphertext returns its original receipt. Each upload is flushed and renamed before older versions rotate. For an independent server backup, stop the service and copy the entire data directory, including the account database, to private storage before restarting it.
