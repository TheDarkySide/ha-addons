FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json tsconfig.json ./
RUN npm install

COPY src ./src
RUN npm run build

COPY run.sh /run.sh
RUN chmod +x /run.sh

CMD ["/run.sh"]
