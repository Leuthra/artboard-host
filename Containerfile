# Node.js build of Artboard Host for Docker / Podman (see deploy/podman.sh).
FROM docker.io/library/node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Skip install scripts: the Cloudflare runtime (workerd) is not needed here.
RUN npm ci --ignore-scripts
COPY . .
RUN npm run vendor \
 && npx esbuild server/node.ts --bundle --platform=node --target=node24 --format=esm --outfile=dist/server.mjs

FROM docker.io/library/node:24-alpine
WORKDIR /app
ENV NODE_ENV=production APP_DIR=/app DATA_DIR=/data PORT=8080 HOST=0.0.0.0
COPY --from=build /app/dist/server.mjs ./server.mjs
COPY --from=build /app/public ./public
COPY --from=build /app/migrations ./migrations
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
VOLUME /data
CMD ["node", "--disable-warning=ExperimentalWarning", "server.mjs"]
