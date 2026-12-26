# PersonalServer — Simple Render-Like Deployment Setup

## 1. Per-App Repository Workflow (GHCR Multi-Arch Build)
Copy [ghcr-build.yml](templates/ghcr-build.yml) into each app repo at:
```text
.github/workflows/ghcr-build.yml
```
If the Dockerfile lives in a subfolder (e.g. `AkshatSahay72/PrayasNex` uses `./backend/Dockerfile`), update `context:` and `file:` in that repo's workflow.

## 2. Private GHCR Pull Token (Optional — Private Repos Only)
Create a **read-only** GitHub fine-grained or classic PAT with only `read:packages`, and save it on Mint (and phone workers if needed) outside Git:
```bash
mkdir -p /mnt/DATA/PersonalServer/config/secrets
printf '%s' '<READ_ONLY_GHCR_TOKEN>' > /mnt/DATA/PersonalServer/config/secrets/ghcr_read.token
chmod 600 /mnt/DATA/PersonalServer/config/secrets/ghcr_read.token
```
Never bake this token into images, env vars logged by CI, or Git.

## 3. GitHub Webhook Setup (Deploy Only After Build Succeeds)
In each app repo → **Settings → Webhooks → Add webhook**:
- **Payload URL:** `https://server.akshatsahay.in/api/apps/github/webhook?app_id=<YOUR_APP_ID>`
- **Content type:** `application/json`
- **Secret:** the webhook secret generated for that app in PersonalServer (`X-Hub-Signature-256`)
- **Events:** select **Let me select individual events** → **`Workflow runs`** (triggers deploy only when `conclusion == "success"`).

Unsigned or wrongly signed requests are rejected with **`HTTP 401`**, and repeated `X-GitHub-Delivery` IDs are ignored safely.

## 4. Cloudflare Wildcard Subdomains & Access Bypass (Manual Steps)
1. **DNS (Cloudflare Dashboard):** add a proxied CNAME `*` → `<YOUR_TUNNEL_ID>.cfargotunnel.com` so `<app>.akshatsahay.in` routes through the tunnel.
2. **Tunnel Ingress:** add a catch-all hostname rule `*.akshatsahay.in` → `http://127.0.0.1:8088` (before the default `404` rule). Existing `/app/<name>` paths remain active as backward-compatible aliases.
3. **Cloudflare Zero Trust Access Bypass (Webhook ONLY):**
   - Create an Access Application scoped strictly to:
     `server.akshatsahay.in/api/apps/github/webhook`
   - Set policy action to **Bypass** (`Everyone`).
   - Do **not** bypass any other path — the dashboard and all other APIs remain protected by Cloudflare Access JWT verification, and the webhook itself enforces HMAC-SHA256.
