FROM node:24-alpine

WORKDIR /app

# 仅安装生产依赖
COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/data/demo.db

# 数据库目录（建议挂载卷持久化）
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3000

CMD ["node", "src/server.js"]
