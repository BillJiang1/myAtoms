# AI Site Builder · 对话建站 Demo

通过与 AI 对话，直接生成**可交互、可持久化**的网页应用。无需注册、无需编码，生成的应用以沙箱 iframe 形式即时运行。

## 核心特性

- **真实交互**：AI 产出单文件 HTML 应用，运行在 `sandbox="allow-scripts"` 的 iframe 中，表单、筛选、删除等操作真的会改数据
- **数据持久化**：所有业务数据落库到 SQLite；刷新、重启服务、重开浏览器后数据仍在
- **无需注册**：浏览器生成匿名 `ownerToken`，自动识别"你的应用"；可复制"找回链接"跨设备访问
- **对话迭代**：在左侧继续描述修改，AI 基于当前应用重生成并保留已有数据
- **数据面板**：右侧「数据」Tab 可查看 AI 声明的集合（collection）、文档行与清空操作，直观验证持久化
- **开箱即用**：未配置大模型 Key 时自动使用**内置 Mock 生成器**（记账本 / 待办清单 / 番茄钟），完整跑通全部链路
- **一键切换真实 LLM**：任何 OpenAI 兼容的 Chat Completions 服务

## 界面流程

1. 初始状态：对话输入框居中
2. 提交需求后切换为「左：对话 / 右：预览」两栏
3. 右侧三个 Tab：**运行**（iframe 应用）、**数据**（集合与文档）、**代码**（生成的源码）

## 快速开始

环境要求：Node.js ≥ 22.5（使用内置 `node:sqlite`，无原生编译依赖）

```bash
npm install
npm start
# 打开 http://localhost:3000
```

运行测试：

```bash
npm test
```

### 配置真实大模型（可选）

复制 `.env.example` 为 `.env`，填写：

```ini
LLM_API_KEY=你的key
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-4o-mini
```

说明：`LLM_BASE_URL` 指向任何 OpenAI 兼容服务均可（例如自建网关或代理），后端持有 Key，前端不接触任何密钥。

## 部署方式

### 方式一：单机部署（推荐用于演示）

```bash
# 打包上传（不要包含 node_modules、.env、data）
tar --exclude=node_modules --exclude=data --exclude=.env -czf ai-site-builder.tar.gz .

# 服务器上解压后
npm ci --omit=dev
PORT=3000 DB_FILE=./data/demo.db node src/server.js
```

建议用 systemd / pm2 / screen 常驻进程；用 Nginx 反代到 `127.0.0.1:3000`。
注意 SSE 流式接口，Nginx 需关闭代理缓冲：

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 300s;
}
```

### 方式二：Docker / Docker Compose

```bash
# 直接构建运行
docker build -t ai-site-builder .
docker run -d -p 3000:3000 -v demo-data:/data --name ai-site-builder ai-site-builder

# 或 Compose
docker compose up -d --build
```

数据库位于容器 `/data/demo.db`，已通过卷持久化。

### 方式三：无服务器平台

本服务为单个 Node 常驻进程 + SQLite 文件，可部署到 Render / Railway / Fly.io / 云托管等支持 Node 的平台：
- 启动命令：`node src/server.js`
- 环境变量：`PORT`、`DB_FILE`、`LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`
- 平台需要持久磁盘时，把 `DB_FILE` 指到挂载卷内（如 `/data/demo.db`）

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | 服务端口 |
| `DB_FILE` | `./data/demo.db` | SQLite 文件路径，自动创建目录 |
| `LLM_API_KEY` | 空 | 为空时使用内置 Mock 生成器 |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容接口地址 |
| `LLM_MODEL` | `gpt-4o-mini` | 模型名 |
| `LLM_TIMEOUT_MS` | `120000` | 单次生成超时（毫秒） |

> 仓库内**不包含任何真实密钥**；`.env` 已被 `.gitignore` 忽略。

## 项目结构

```
├── src/
│   ├── server.js      # 入口：加载 .env、启动 HTTP 服务
│   ├── app.js         # Express 路由：应用管理、SSE 生成、数据 CRUD、SDK 注入
│   ├── db.js          # SQLite 数据访问层（apps / documents / messages）
│   ├── llm.js         # 输出契约 prompt、JSON 解析校验、流式 Provider（OpenAI 兼容 + Mock）
│   ├── sdk.js         # 注入到生成应用中的 window.appdb 桥接 SDK
│   └── mock-apps.js   # 内置 Mock 应用模板（记账本 / 待办 / 番茄钟）
├── public/
│   ├── index.html     # 页面结构（居中态 + 两栏工作态）
│   ├── styles.css
│   └── main.js        # 前端交互：SSE 消费、iframe 桥接、数据面板、匿名身份
├── test/              # node:test 测试（数据层 / LLM 契约 / HTTP 接口 / 应用行为）
├── .env.example
├── Dockerfile
└── docker-compose.yml
```

## 架构与实现要点

### 1. AI 产物 = 单文件 HTML + 显式集合声明

- 模型只输出一个 JSON：`{title, summary, collections:[{name, fields}], html}`
- **collection 由 AI 显式声明**，与代码中 `window.appdb.*` 调用一致
- 输出契约硬约束：单文件、无外链资源、禁止 `localStorage`/cookie、禁止直接联网，数据只能走 `window.appdb`
- 生成后做静态校验（是否完整文档 / 是否使用 appdb / 是否引外链），不通过自动带错误提示重试一次

### 2. 安全边界

- 预览 iframe 使用 `sandbox="allow-scripts"`（**不加** `allow-same-origin`）→ 应用无法访问宿主页面、cookie、localStorage
- 应用只能通过 `postMessage` 桥接与宿主通信，宿主只处理白名单方法
- 宿主校验消息来源必须是该 iframe，`collection` 名做正则白名单（禁止 `__proto__` 等保留名）
- 所有写操作绑定 `appId + ownerToken`，不同游客、不同应用之间数据天然隔离
- API Key 仅存在后端

### 3. 数据模型

```sql
apps(id, owner_token, title, summary, html, meta, created_at, updated_at)
documents(app_id, collection, doc_id, data, created_at, updated_at)
messages(id, app_id, role, content, created_at)
```

- `documents` 为无 schema 的 JSON 文档存储，按 `(app_id, collection)` 隔离
- 查询支持 `where` / `orderBy` / `order` / `limit`

### 4. `window.appdb` 接口

生成的应用只能使用以下异步方法（Promise）：

```js
await window.appdb.list(collection, { where: { done: false }, orderBy: 'createdAt', order: 'desc', limit: 50 })
await window.appdb.get(collection, id)
await window.appdb.create(collection, { text: '写周报', done: false })
await window.appdb.update(collection, id, { done: true })
await window.appdb.remove(collection, id)
```

`list` / `get` / `create` / `update` 返回扁平文档：`{ id, ...业务字段, createdAt, updatedAt }`。

### 5. 匿名身份（无需注册）

- 首次打开生成随机 `ownerToken`，存 `localStorage` 并自动写入 URL `?t=`
- 顶栏「复制找回链接」得到含 `?t=token&app=appId` 的链接，换设备打开即可恢复
- 所有 API 通过 `x-owner-token` 请求头鉴权，按 owner 过滤应用与数据

### 6. 生成链路

1. `POST /api/generate`（SSE）
2. 服务端组 prompt（含输出契约；迭代时附带当前 HTML 与集合）
3. 流式返回：`status` → `delta`（前端实时展示进度）→ `done`（返回应用元信息）或 `error`
4. 服务端落库并记录对话消息；前端刷新预览 / 代码 / 数据面板
5. 迭代修改：带 `appId` 重新生成，更新同一应用并保留 `documents` 数据

## 主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查，返回当前生成器 |
| GET | `/api/apps` | 我的应用列表 |
| GET | `/api/apps/:id` | 应用详情（html + meta + 对话消息） |
| GET | `/api/apps/:id/preview` | 注入 SDK 后的可运行 HTML |
| DELETE | `/api/apps/:id` | 删除应用及其数据 |
| POST | `/api/generate` | SSE 生成 / 迭代（`{message, appId?}`） |
| GET | `/api/apps/:id/collections` | 集合列表与文档数 |
| GET/POST | `/api/apps/:id/data/:collection` | 文档列表（`?q={...}`）/ 新建 |
| PATCH/DELETE | `/api/apps/:id/data/:collection/:docId` | 更新 / 删除单条 |
| DELETE | `/api/apps/:id/data/:collection` | 清空集合 |

除 `/api/health` 外均需 `x-owner-token` 请求头。

## 演示动线（建议）

1. 首页点击「记账本」示例 → 生成 → 右侧自动运行
2. 在应用里添加几笔收支 → 刷新页面 / 重启服务 → 数据仍在
3. 切到「数据」Tab → 看到 `transactions` 集合与文档 → 可清空
4. 左侧继续输入「加一个搜索框」→ 迭代更新，数据不丢
5. 点「复制找回链接」→ 新开无痕窗口打开 → 应用还在
6. 点「新建应用」→ 生成待办清单 → 左上角下拉切换应用

## 测试

```bash
npm test
```

覆盖：
- `test/db.test.js`：集合名校验、应用/文档隔离、CRUD、清空
- `test/llm.test.js`：JSON 容错解析、输出契约校验、prompt 结构、Mock 生成
- `test/api.test.js`：SSE 全流程、权限隔离、数据接口、迭代更新、非法输入
- `test/frontend.test.js`：生成应用在模拟 DOM 中的加载/提交/转义/统计行为

## 已知边界（Demo 取舍）

- 匿名 token 即凭证，泄露即视为拥有该应用；无登录/找回机制
- 每次迭代全量重生成 HTML，不做 diff patch
- 单文件 HTML 大小未做硬上限，生产环境建议加限制
- 不做多人协作、版本历史、自定义域名、导出独立部署包
- 内置 Mock 生成器仅覆盖 3 类示例应用；真实效果需配置 LLM
