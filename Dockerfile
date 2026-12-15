FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci --include=dev
COPY web/ ./web/
COPY shared/ ./shared/
RUN npm --prefix web run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Shanghai
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci --omit=dev
COPY server/src/ ./server/src/
COPY shared/ ./shared/
COPY cron.txt ./
COPY --from=build /app/web/dist ./web/dist
CMD ["node", "server/src/index.js"]
