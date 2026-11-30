# Trixie: its curl (8.14) with OpenSSL 3.5 passes Cloudflare where Node's TLS client and
# bookworm's curl 7.88 / OpenSSL 3.0 are refused. Rebuild when Debian updates curl or OpenSSL.
ARG NODE_IMAGE=node:24-trixie-slim
FROM ${NODE_IMAGE}

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY *.ts ./
RUN printf '%s\n' '{"type":"module"}' > package.json

ENV NODE_ENV=production
USER node
EXPOSE 8787
CMD ["node", "main.ts"]
