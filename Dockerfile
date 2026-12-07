# Copyright (c) 2026 ThinkNet. All rights reserved. Proprietary and confidential; see LICENSE.
#
# Two stages (2026-12-01): the source code is compiled in "build" and only the result is kept in
# the final image, so a server running FiberOps does not hold its TypeScript source:
#   - the web app as Next.js standalone output (server.js, minified, no source maps);
#   - the workers and admin commands compiled to minified JavaScript (scripts/build-workers.mjs),
#     with package.json scripts pointing at them, so `npm run nms-poller` etc. work as before;
#   - production packages only, the Prisma client, and prisma/ (schema and migrations for the
#     "migrate" service).
# Runs as the unprivileged "node" user. Configuration and secrets come from the environment at run
# time; none are baked into the image.

FROM node:25-alpine AS build
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
# The cache mount keeps downloaded packages between builds, so a network
# failure part-way through does not mean downloading everything again.
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
COPY --chown=node:node . .
RUN npm run build \
 && node scripts/build-workers.mjs --rewrite-package-json \
 && npm prune --omit=dev  && sh scripts/make-bundle.sh /app/bundle

FROM node:25-alpine
WORKDIR /app
RUN chown node:node /app
USER node
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
# Release images carry their version (docs/p14-updates.md); the release workflow passes it with
# --build-arg. Empty for builds from a checkout: the app then reports package.json's version.
ARG FIBEROPS_VERSION=""
ENV FIBEROPS_VERSION=${FIBEROPS_VERSION}
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Schema and migrations only (prisma/ also holds TypeScript tools that are compiled into dist/).
COPY --from=build --chown=node:node /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=build --chown=node:node /app/prisma/migrations ./prisma/migrations
# Last: the standalone output carries its own copy of package.json; ours points the scripts at dist/.
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/LICENSE ./LICENSE
# The files a customer's server runs with (compose file, scripts, settings template): taken out by
# scripts/install.sh and scripts/updater.sh (docs/p14-updates.md). Not used inside the container.
COPY --from=build --chown=node:node /app/bundle /opt/fiberops-bundle
EXPOSE 3000
# Migrations, first-run bootstrap and optional demo data run in the separate
# "migrate" service (docker-compose.yml), once per deployment, not here.
CMD ["node", "server.js"]
