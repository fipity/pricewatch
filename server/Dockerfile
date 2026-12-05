# Build context is the repo root (see docker-compose.yml).
# The Playwright image ships Node 24 and Chromium; the npm `playwright` version
# in server/package.json must match this tag.
FROM mcr.microsoft.com/playwright:v1.64.0-noble AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY extension/package.json extension/
COPY web/package.json web/
RUN npm ci --workspace shared --workspace server --workspace web --include-workspace-root
COPY tsconfig.base.json ./
COPY shared/ shared/
RUN npm run build -w shared
# The web dashboard reuses the extension's UI library and history page.
COPY extension/src extension/src
COPY extension/icon.svg extension/
COPY web/ web/
RUN npm run build -w web
# The extension too, packed for the laptop updater (served at /extension/).
COPY extension/public extension/public
COPY extension/*.html extension/vite.config.ts extension/tsconfig.json extension/
COPY extension/updater extension/updater
COPY tools/pack-extension.mjs tools/
RUN npm run build -w extension && node tools/pack-extension.mjs extension/dist extension/pack

FROM mcr.microsoft.com/playwright:v1.64.0-noble
ENV NODE_ENV=production DB_PATH=/data/pricewatch.db
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY extension/package.json extension/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace server --include-workspace-root && npm cache clean --force
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/web/dist web/dist
COPY --from=build /app/extension/pack extension/pack
COPY shared/src shared/src
COPY server/src server/src
RUN mkdir -p /data /backups && chown pwuser:pwuser /data /backups
USER pwuser
EXPOSE 8096
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8096)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/src/index.ts"]
