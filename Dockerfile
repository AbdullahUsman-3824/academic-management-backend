# syntax=docker/dockerfile:1

# Also used on its own to run migrations and seeds, which need the Prisma CLI.
FROM node:24-slim AS build
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

FROM build AS production-modules
RUN CI=true pnpm prune --prod

FROM node:24-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-modules /app/package.json ./
COPY --from=production-modules /app/node_modules ./node_modules
COPY --from=production-modules /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/src/main.js"]
