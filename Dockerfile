FROM node:24-alpine AS builder

WORKDIR /build

# install dependencies
# copy only package.json files for better caching
# (if no dependencies are changed, there is no need to reinstall them, so it is faster to use the cache)
COPY package*.json ./
RUN npm ci --fund=false
# copy rest of src files etc.
COPY . .

# build and install only production dependencies
RUN npm run build
# install only production dependencies for reducing image size and security (no need for dev dependencies in prod env)
RUN npm ci --omit=dev --audit=false --fund=false


######################################################################

FROM node:24-alpine

WORKDIR /app

LABEL org.opencontainers.image.authors="Nico W. <info@ni-wa.de>"

EXPOSE 3000

# set node env to production because it will not be set as default anywhere
ENV NODE_ENV=production
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://localhost:3000/api/ping').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# copy files from build stage
COPY --from=builder --chown=node:node /build/dist/ dist/
COPY --from=builder --chown=node:node /build/package*.json ./
COPY --from=builder --chown=node:node /build/node_modules/ node_modules/

USER node


ENTRYPOINT ["node", "."]
