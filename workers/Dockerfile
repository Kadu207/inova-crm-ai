# Build context: raiz do repo (spec 052 — npm ci com package-lock.json commitado)
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY workers/package.json ./workers/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN npm ci --workspace=@inova-crm/workers --include-workspace-root=false --no-audit --no-fund

COPY workers/tsconfig.json ./workers/tsconfig.json
COPY workers/src ./workers/src
WORKDIR /app/workers
RUN npm run build

FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 worker

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY workers/package.json ./workers/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN npm ci --workspace=@inova-crm/workers --include-workspace-root=false \
      --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY --from=builder /app/workers/dist ./workers/dist

USER worker
WORKDIR /app/workers

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "process.exit(0)"

CMD ["node", "dist/main.js"]
