FROM oven/bun:1-alpine AS builder

WORKDIR /build

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY . .
RUN bun build ./src/server.ts --outdir ./dist --target bun --minify

######################################################################

FROM oven/bun:1-distroless

WORKDIR /app

LABEL org.opencontainers.image.authors="Nico W. <info@ni-wa.de>, Alessio Caputo <contact@alessioc42.dev>"

EXPOSE 3000

ENV NODE_ENV=production
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/usr/local/bin/bun", "-e", "fetch('http://localhost:3000/api/ping').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

COPY --from=builder --chown=nonroot:nonroot /build/dist/ dist/

USER nonroot

ENTRYPOINT ["/usr/local/bin/bun", "./dist/server.js"]
