FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY suppliers ./suppliers
COPY docker-entrypoint.sh ./
# Everything you edit in the console (vendors, secrets, cache, API keys) lives in /data - mount a persistent volume there.
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data SUPPLIERS_DIR=/data/suppliers ENV_FILE=/data/.env
# The app runs as the unprivileged "node" user, so /data must be writable by it (named volumes inherit this; for a bind mount run: chown 1000:1000 <folder>).
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
USER node
ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
