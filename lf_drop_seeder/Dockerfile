FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json tsconfig.json ./
RUN npm install

COPY src ./src
RUN npm run build && npm prune --omit=dev

COPY run.sh /run.sh
RUN chmod +x /run.sh

ENV NODE_ENV=production

CMD ["/run.sh"]
