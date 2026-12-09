# Deployment

How to host AI Code Change Reviewer publicly with Bring Your Own Key (ADR-057, ADR-058). Nothing
here has been deployed yet: choosing a host, a domain, and creating accounts are the owner's
steps. The container build has not been run locally (no Docker on the build machine); its exact
runtime stage was reproduced natively and smoke-tested (`docs/RELEASE_READINESS.md`).

## Architecture

```
Browser ──HTTPS──▶ TLS proxy / host ──HTTP──▶ one container (Node 26)
                                               ├─ GET /           built web app (static, CSP)
                                               └─ /api/*          Fastify API (stateless)
                                                    └──HTTPS──▶ Gemini or Anthropic, with the
                                                                user's own key, per request
Browser ──HTTPS──▶ api.github.com   (pull requests, read-only, optional token; never via us)
```

- **One origin:** the API serves the web app, so there is no CORS configuration.
- **Stateless:** no database, no disk writes, no sessions. Nothing to back up.
- **No server AI key:** `AI_KEY_SOURCE=user` makes every user bring their own key; the server
  refuses to start if `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` is set.

## Requirements

- A container host (any platform that runs a Docker image), or a VM with Node 26.
- A domain name and HTTPS (most hosts terminate TLS for you; otherwise put Caddy or nginx in
  front). HTTPS is mandatory: users' keys and code travel in requests.
- About 256 MB of memory per instance; CPU use is low (AI work happens at the provider).

## Configuration

| Variable                              | Production value                         | Notes                                                                                                                                             |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_KEY_SOURCE`                       | `user` (image default)                   | Bring Your Own Key. `server` is for local use only.                                                                                               |
| `ALLOWED_HOSTS`                       | `reviewer.example.com`                   | **Required.** Comma-separated public host names; anything else gets `403` (ADR-056).                                                              |
| `TRUST_PROXY`                         | `true` behind a proxy or platform router | Client IPs and `https` from `X-Forwarded-*`. Leave `false` if clients connect directly.                                                           |
| `HOST` / `PORT`                       | `0.0.0.0` / `8080` (image defaults)      |                                                                                                                                                   |
| `WEB_DIST_DIR`                        | `/app/apps/web/dist` (image default)     | Serves the web app and enables the CSP.                                                                                                           |
| `AI_PROVIDER`                         | `gemini` or `anthropic`                  | Only the provider suggested first in the key dialog.                                                                                              |
| `AI_REVIEW_MODEL`                     | e.g. `gemini-3.5-flash-lite`             | Suggested model, preselected when the user's key can use it.                                                                                      |
| `RATE_LIMIT_PER_MINUTE`               | `300` (default)                          | All requests per client IP per minute.                                                                                                            |
| `RATE_LIMIT_AI_PER_MINUTE`            | `20` (default)                           | AI requests (review, investigate, key check) per client IP per minute.                                                                            |
| `MAX_CONCURRENT_AI`                   | `8` (default)                            | AI calls in flight across all users; more get `503 SERVER_BUSY`.                                                                                  |
| `AI_REVIEW_TIMEOUT_MS`                | `180000` (default)                       | Per review; requests are cut off at this plus 60 s.                                                                                               |
| `LOG_LEVEL`                           | `info` (default), or `warn`              | `info` logs one line per request (method, path, host, client IP, status, time); `warn` logs no per-request lines. Code and keys are never logged. |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` | **unset**                                | The server refuses to start if either is set with `AI_KEY_SOURCE=user`.                                                                           |

`GEMINI_BASE_URL` and `ANTHROPIC_BASE_URL` exist for tests and corporate proxies; leave them
unset in production.

## Deploy

1. **Build the image** (from the repository root):

   ```sh
   docker build -t ai-code-reviewer:$(git rev-parse --short HEAD) .
   ```

2. **Run it** with your domain:

   ```sh
   docker run -d --name reviewer -p 8080:8080 \
     -e ALLOWED_HOSTS=reviewer.example.com -e TRUST_PROXY=true \
     -e AI_PROVIDER=gemini -e AI_REVIEW_MODEL=gemini-3.5-flash-lite \
     ai-code-reviewer:<tag>
   ```

   On a platform, set the same variables in its dashboard and point it at port `8080`. The
   image has a health check (`GET /api/health`, answered for any host so platform probes work).

3. **TLS and domain:** point the domain at the host and enable HTTPS (platform certificate or a
   proxy such as Caddy: `reviewer.example.com { reverse_proxy 127.0.0.1:8080 }`). Redirect HTTP
   to HTTPS at the proxy.

4. **Smoke test** the public URL (no AI call, no key):

   ```sh
   node scripts/smoke-test.mjs https://reviewer.example.com
   ```

   All checks must pass, including HSTS (it appears only with HTTPS and `TRUST_PROXY=true`).

5. **One real-key check (manual, owner):** open the site, add your own key in AI provider
   settings, check it, and review a small change. This is the only step that uses a real key.

### Without Docker

```sh
pnpm install --frozen-lockfile
pnpm --filter @ai-code-reviewer/shared --filter @ai-code-reviewer/review-engine \
  --filter @ai-code-reviewer/repo-scan --filter @ai-code-reviewer/api build
pnpm --filter @ai-code-reviewer/web build
AI_KEY_SOURCE=user WEB_DIST_DIR=apps/web/dist ALLOWED_HOSTS=reviewer.example.com \
  TRUST_PROXY=true HOST=0.0.0.0 PORT=8080 node apps/api/dist/server.js
```

Run it under a process manager (systemd, pm2) behind a TLS proxy.

## Operate

- **Health:** `GET /api/health` (`status: ok`, `keySource: user`, `configured: false`).
- **Logs:** JSON lines on stdout. They never contain code, findings, model output, or keys
  (tested). At `info` they contain each request's method, path, host, client IP, status, and
  duration, plus counts and durations for reviews. Keep retention short (for example 14 days)
  and state it in your privacy notice.
- **Monitoring:** alert on the health check, on `5xx` rates, and on `429 TOO_MANY_REQUESTS` or
  `503 SERVER_BUSY` spikes (abuse or under-provisioning). `PROVIDER_UNAVAILABLE` errors are the
  users' providers, not your server.
- **Scaling:** rate limits and the concurrency cap are per instance and in memory. For more than
  one instance, enforce limits at the proxy (or add a shared store) and divide
  `MAX_CONCURRENT_AI` accordingly.
- **Updates:** rebuild, run `pnpm check` and `pnpm e2e` before tagging, `pnpm audit` before
  each release.

## Roll back

The service is stateless, so a rollback is redeploying the previous image tag:

```sh
docker stop reviewer && docker rm reviewer
docker run -d --name reviewer -p 8080:8080 <same -e flags> ai-code-reviewer:<previous tag>
node scripts/smoke-test.mjs https://reviewer.example.com
```

Keep at least the last two image tags. There is no data to migrate or restore.

## Security checklist before going live

- [ ] HTTPS only, HTTP redirected; HSTS present (smoke test).
- [ ] `ALLOWED_HOSTS` set to the exact public host names; `TRUST_PROXY=true` only behind a proxy.
- [ ] No `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` in the environment.
- [ ] Log retention set and stated in the privacy notice (`docs/PRIVACY.md`).
- [ ] `node scripts/smoke-test.mjs <url>`: all checks pass.
- [ ] One manual review with your own key.
