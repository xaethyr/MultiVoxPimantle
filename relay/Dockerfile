FROM node:22-alpine
WORKDIR /app
COPY relay ./relay
ENV PORT=8765
EXPOSE 8765
CMD ["node", "relay/server.mjs"]
