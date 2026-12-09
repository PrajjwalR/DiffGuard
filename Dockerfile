# syntax=docker/dockerfile:1
# AI Code Change Reviewer: one container serves the web app and the API (ADR-058).
# Users bring their own AI keys (AI_KEY_SOURCE=user, ADR-057); the image holds no key.

ARG NODE_VERSION=26
ARG PNPM_VERSION=10.34.9

# ---- Build: install everything, type-check-free production build of every package ----
FROM node:${NODE_VERSION}-alpine AS build
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/review-engine/package.json packages/review-engine/
COPY packages/repo-scan/package.json packages/repo-scan/
COPY packages/review-eval/package.json packages/review-eval/
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
RUN pnpm --filter @ai-code-reviewer/shared --filter @ai-code-reviewer/review-engine \
      --filter @ai-code-reviewer/repo-scan --filter @ai-code-reviewer/api build \
 && pnpm --filter @ai-code-reviewer/web build

# ---- Runtime: production dependencies and compiled output only, non-root ----
FROM node:${NODE_VERSION}-alpine AS runtime
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/package.json ./
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/web/package.json apps/web/
COPY --from=build /app/packages/shared/package.json packages/shared/
COPY --from=build /app/packages/review-engine/package.json packages/review-engine/
COPY --from=build /app/packages/repo-scan/package.json packages/repo-scan/
COPY --from=build /app/packages/review-eval/package.json packages/review-eval/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @ai-code-reviewer/api... \
 && npm uninstall -g pnpm
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/review-engine/dist packages/review-engine/dist
COPY --from=build /app/packages/repo-scan/dist packages/repo-scan/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist

# Public defaults. ALLOWED_HOSTS (your domain) must be set; TRUST_PROXY=true behind a proxy.
ENV HOST=0.0.0.0 \
    PORT=8080 \
    LOG_LEVEL=info \
    AI_KEY_SOURCE=user \
    WEB_DIST_DIR=/app/apps/web/dist

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "apps/api/dist/server.js"]
