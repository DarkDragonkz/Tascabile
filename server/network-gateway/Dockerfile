ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}

WORKDIR /app
COPY *.ts ./
RUN printf '%s\n' '{"type":"module"}' > package.json

ENV NODE_ENV=production
USER node
EXPOSE 8787
CMD ["node", "main.ts"]
