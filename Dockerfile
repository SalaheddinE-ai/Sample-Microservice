# Stage 1: Dependencies
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev

# Stage 2: Production
FROM node:24-alpine AS production

# Patch OS packages and strip the package managers that are not needed at
# runtime (npm, npx, corepack, yarn): smaller attack surface and no
# vulnerabilities reported for their bundled dependencies.
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
              /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

# Commit shown on /dashboard (passed by the CI)
ARG GIT_SHA=local

ENV NODE_ENV=production
ENV PORT=3000
ENV GIT_SHA=${GIT_SHA}

WORKDIR /app

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src

USER node

EXPOSE 3000

CMD ["node", "src/index.js"]