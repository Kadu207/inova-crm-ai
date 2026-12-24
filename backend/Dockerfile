# Build context: backend/
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json prisma.config.ts ./
COPY prisma ./prisma
COPY scripts ./scripts
# Dummy URL only for prisma generate during image build
ENV DATABASE_URL="postgresql://inova:inova@localhost:5432/crm?schema=public"
# postinstall runs prisma generate — schema must exist first
RUN npm install

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

RUN node scripts/prisma-generate.mjs
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nestjs

COPY --from=builder /app/package.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/scripts ./scripts

USER nestjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
