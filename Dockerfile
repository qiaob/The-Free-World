# AI 杂货铺：单进程 Node 服务，无构建步骤。
#   docker build -t the-free-world .
#   docker run -d -p 127.0.0.1:3000:3000 -v shop-saves:/data --env-file .env the-free-world
# 浏览器只在 https 或 localhost 下开放麦克风：对外提供服务时请在前面加 HTTPS 反向代理（见 README「部署」）。
#
# Docker Hub 或 npm 拉不下来时可以换镜像源，例如：
#   docker build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-alpine \
#                --build-arg NPM_REGISTRY=https://registry.npmmirror.com -t the-free-world .

ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}
ARG NPM_REGISTRY=https://registry.npmjs.org/

ENV NODE_ENV=production \
    PORT=3000 \
    SAVE_PATH=/data/save.json

WORKDIR /app

# 先装依赖，代码改动时可以复用这一层缓存
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --registry="$NPM_REGISTRY" && npm cache clean --force

COPY server.js ./
COPY src ./src
COPY public ./public

# 存档目录：挂载卷后存档在容器重建后仍然保留
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/state').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "server.js"]
