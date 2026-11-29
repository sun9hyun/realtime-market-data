# collector / aggregator / api 가 같은 이미지를 쓰고 실행 명령만 다르게 한다 (docker-compose.yml 참고)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache tini
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY public ./public
USER node
# tini: PID 1에서 SIGTERM을 Node 프로세스에 제대로 전달 → graceful shutdown 동작
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/api/index.js"]
