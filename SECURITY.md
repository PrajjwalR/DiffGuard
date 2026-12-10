# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
**[Report a vulnerability](https://github.com/PrajjwalR/DiffGuard/security/advisories/new)**
(the repository's **Security** tab). Do not open a public issue.

Include what you found, how to reproduce it, and the impact you expect. You will get an
acknowledgement when the report is read; fixes are released as soon as practical, and reporters
are credited unless they prefer not to be.

## Supported versions

DiffGuard has no versioned releases yet. Security fixes go to the `main` branch.

## Scope

Especially relevant reports include:

- a user's API key or code being stored, logged, cached, or sent anywhere other than the
  provider the user chose (see [docs/PRIVACY.md](docs/PRIVACY.md));
- reaching a protected API route without a valid Firebase ID token, acting as another user, or
  getting around email verification;
- bypasses of the Content Security Policy, the host allowlist (DNS-rebinding protection), or the
  rate limits;
- the server reading files or making requests it should not;
- secrets in related files or project folders not being blocked as documented.

Out of scope: the quality of AI findings (false positives or missed bugs), denial of service by
volume against a self-hosted instance with limits turned up, and vulnerabilities in the AI
providers themselves.

## For operators

If you host DiffGuard, follow the security checklist in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md):
accounts on (Firebase project ID set), HTTPS only, no server AI keys in Bring Your Own Key mode,
no Auth Emulator settings in production, and, when self-hosting, `ALLOWED_HOSTS` set and
`TRUST_PROXY` only behind a proxy.
