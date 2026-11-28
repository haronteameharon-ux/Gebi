FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY --chown=node:node server/ ./server/
COPY --chown=node:node src/domain.cjs ./src/domain.cjs
USER node
EXPOSE 8787
CMD ["node", "server/index.cjs"]
