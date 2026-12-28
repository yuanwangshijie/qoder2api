FROM node:22-alpine AS builder
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine
WORKDIR /app
ARG BUILD_ID=dev
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8790 \
    DATA_DIR=/app/data \
    WEB_DIST=/app/apps/web/dist \
    BUILD_ID=${BUILD_ID}
COPY --from=builder /app /app
RUN mkdir -p /app/data && chown -R node:node /app/apps /app/data
USER node
WORKDIR /app/apps/server
VOLUME ["/app/data"]
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=3s --start-period=8s --retries=3 \
  CMD wget -q -O - http://127.0.0.1:8790/ping >/dev/null || exit 1
CMD ["node", "dist/index.js"]
