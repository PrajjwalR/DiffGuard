# @ai-code-reviewer/review-engine

Framework-agnostic TypeScript library for diff (and, from Phase 2, review) logic.

- **No dependency on Fastify, React, or HTTP concerns.** Plain data in, schema-described data
  out (types come from `@ai-code-reviewer/shared`).
- Called by `apps/api`. **Never imported by `apps/web`** (enforced by ESLint).

## Current API

- `computeDiff({ original, modified, fileName?, language?, contextLines? }, { maxEditLength? })`
  returns a `DiffResult`: a line-based structured diff with per-line old/new line numbers.
  Assumes validated input (`compareRequestSchema`).
- `detectLanguage(fileName)` returns a language id or `null`.

See `docs/ARCHITECTURE.md` for normalization rules, hunk conventions, and the large-change fallback.
