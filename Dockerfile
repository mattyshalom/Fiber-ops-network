FROM node:22-alpine

# One image for the app and its workers (they need tsx, a dev dependency).
# Runs as the unprivileged "node" user. Configuration and secrets come from
# the environment at run time; none are baked into the image.
WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
# The cache mount keeps downloaded packages between builds, so a network
# failure part-way through does not mean downloading everything again.
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
COPY --chown=node:node . .
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000
# Migrations, first-run bootstrap and optional demo data run in the separate
# "migrate" service (docker-compose.yml), once per deployment, not here.
CMD ["npm", "start"]
