# qoder2api

<p>
  <img src="docs/img/dashboard-v2.png" alt="管理后台概览" width="820" />
</p>

把个人的 Qoder 国内版（qoder.com.cn）与国际版（qoder.com）账号封装为 OpenAI 兼容接口的自托管网关。项目参考 [qoder2api-hub](https://github.com/shuishuipingan/qoder2api-hub) 的协议实现，采用 TypeScript 全栈与 pnpm 单仓结构重建，提供容器化部署与管理后台。

> 本项目是非官方网关，仅供技术研究与个人在私有环境中使用自己合法授权的账号。请遵守 Qoder 官方服务条款，不得用于商业转售、恶意并发等滥用行为。本项目不提供任何账号或额度。

## 功能

- **多协议接口**：OpenAI Chat Completions、OpenAI Responses API、Anthropic Messages，支持流式（SSE）与非流式、工具调用、图片消息、reasoning effort
- **双区多账号**：国内版与国际版独立账号池，按模型自动选择区域，账号轮换与失败冷却
- **免客户端登录**：OAuth 设备授权（PKCE）与 PAT 导入，Access Token 自动刷新
- **上游协议适配**：COSY 签名、设备身份派生、Qoder 请求体编码与上游 SSE 信封解包
- **管理后台**：概览统计、账号管理（含 API Key 管理）、请求记录（协议与 Token/s）、默认区域与密码设置，支持日间/夜间主题并默认跟随系统
- **隐私与安全**：管理密码使用 scrypt 哈希，API Key 同时保存哈希用于鉴权，对话正文不落盘；默认仅本机回环监听
- **版本自动刷新**：CI 构建注入提交 SHA，前端检测到新版本后自动刷新

## 目录结构

```
apps/server            Fastify 后端：网关、账号池、上游协议、管理接口
apps/web               Vue 3 管理后台（原生 CSS，无 UI 框架）
packages/shared        前后端共享类型
Dockerfile             多阶段构建，运行用户为 node
docker-compose.yml     默认部署模板
```

## 快速开始

### Docker Compose（推荐）

```bash
git clone https://github.com/yuanwangshijie/qoder2api.git
cd qoder2api
cp .env.example .env
# 编辑 .env，设置 ADMIN_PASSWORD（至少 10 位）
docker compose up -d
```

默认只向宿主机回环地址发布端口，访问 `http://127.0.0.1:8790`。局域网共享需将 `docker-compose.yml` 中的端口改为 `8790:8790` 并自行配置防火墙；需要从其他设备访问时建议配合 HTTPS 反向代理。

也可以直接使用 CI 推送到 GHCR 的镜像：

使用 Docker：

```bash
docker run -d --name qoder2api --restart unless-stopped \
  -p 127.0.0.1:8790:8790 \
  -e ADMIN_PASSWORD='请替换为你的强密码' \
  -e TZ=Asia/Shanghai \
  -v qoder2api-data:/app/data \
  ghcr.io/yuanwangshijie/qoder2api:latest
```

或使用 `docker-compose.yml`：

```yaml
services:
  qoder2api:
    image: ghcr.io/yuanwangshijie/qoder2api:latest
    container_name: qoder2api
    restart: unless-stopped
    ports:
      - "127.0.0.1:8790:8790"
    environment:
      - TZ=Asia/Shanghai
      - "ADMIN_PASSWORD=请替换为你的强密码"
    volumes:
      - qoder2api-data:/app/data

volumes:
  qoder2api-data:
```

保存后执行 `docker compose up -d` 即可。

数据（账号凭证、API Key、用量记录）保存在 `/app/data`，升级镜像时请保留该卷。

### 本地开发

需要 Node.js 22 与 pnpm 12。

```bash
pnpm install

# 后端（另一个终端；默认端口 8790）
ADMIN_PASSWORD='ChangeMe-12345' pnpm --filter @qoder2api/server dev

# 前端（访问 http://localhost:5173）
pnpm --filter @qoder2api/web dev
```

运行检查：

```bash
pnpm typecheck
pnpm test
pnpm build
```

## 使用

1. 登录管理后台，在「账号」页选择国内版或国际版，通过 OAuth 设备授权或 PAT 添加账号。
2. 在账号列表的操作列点击「管理 Key」，创建、查看或删除 API Key；列表直接展示完整 Key。
3. 客户端 Base URL 填 `http://<主机>:8790/v1`，API Key 填刚创建的密钥；模型名填 `/v1/models` 返回的 id（例如 `Auto`、`Qwen3.8-Max`）。

支持的协议入口：

| 协议 | 入口 | 鉴权 |
| --- | --- | --- |
| OpenAI Chat Completions | `POST /v1/chat/completions` | `Authorization: Bearer <API Key>` |
| OpenAI Responses | `POST /v1/responses` | `Authorization: Bearer <API Key>` |
| Anthropic Messages | `POST /v1/messages` | `x-api-key: <API Key>` |

```bash
curl http://127.0.0.1:8790/v1/chat/completions \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"Auto","messages":[{"role":"user","content":"你好"}]}'
```

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 管理后台密码；未设置时首次启动生成随机密码并打印到日志 | 无 |
| `ADMIN_USER` | 管理后台账号 | `admin` |
| `PORT` | 监听端口 | `8790` |
| `HOST` | 监听地址 | 本机 `127.0.0.1`；容器内 `0.0.0.0` |
| `DATA_DIR` | 数据目录（凭证、用量、设置） | 仓库或容器内 `data` 目录 |
| `TRUST_PROXY` | 是否信任反向代理头；可填 `true`、代理 IP 或 CIDR | `false` |
| `PUBLIC_URL` | 对外访问地址；HTTPS 部署时用于为管理 Cookie 启用 Secure | 无 |
| `BUILD_ID` | 构建标识，前端据此检测新版本 | `dev` |
| `QD_UNKNOWN_MODEL` | 未知模型策略：`pass` 原样发送 / `auto` 替换为 auto / `error` 返回 400 | `pass` |
| `QD_STRUCTURED_TOOL_HISTORY` | 工具调用历史形态：`auto` / `on` / `off` | `auto` |
| `QD_COSY_VERSION` | 上游 COSY 协议版本覆盖 | `1.2.2-hotfix.2` |
| `QD_MAX_BODY_MB` | 上游请求体上限（MB） | `29` |
| `ALLOW_ANONYMOUS` | 允许本机回环地址在未创建 API Key 时匿名调用 | `0` |

## 隐私与数据安全

- 账号令牌与 PAT 只保存在服务端 `DATA_DIR/accounts.json`（文件权限 600），管理接口只返回脱敏后的账号信息，不会回传令牌。
- API Key 明文保存在服务端 `DATA_DIR/keys.json`（文件权限 600），仅登录管理后台后可查看；同时保存 SHA-256 哈希用于接口鉴权，删除后立即失效。
- 请求记录只保存模型、区域、协议、Token 用量、Token/s 速度、耗时、成功/失败与错误摘要，不记录对话正文、图片或请求头。
- 管理会话使用 HttpOnly、SameSite=Lax 的签名 Cookie；登录失败按 IP 限流（10 次 / 10 分钟后锁定 15 分钟）。
- 出站请求只允许公开 http/https 地址并禁止重定向，防止 SSRF 与凭据泄漏到非预期主机；仅当显式设置 `ALLOW_LOCAL_UPSTREAM=1` 时才允许本地代理地址（例如自建 Clash 出口）。
- 日志不打印令牌、API Key、密码或请求内容。
- 请不要把 `.env`、`data/`、账号导出文件或真实凭据提交到 Git；仓库 `.gitignore` 已排除这些路径。

## 与参考项目的范围差异

当前版本聚焦最核心的多账号网关与三类对话协议，以下参考项目能力尚未实现：

- 签到、活动领取、Pro 福利与定时任务
- 智能体一键配置、在线模型列表实时刷新与价格/峰谷统计
- 上游工具调用泄漏回读等复杂容错策略

上游协议常量与模型目录快照参考并致谢 [shuishuipingan/qoder2api-hub](https://github.com/shuishuipingan/qoder2api-hub)（MIT）。

## 部署安全

- 管理后台不应直接暴露在公网；公网访问必须经过 HTTPS 反向代理，并阻止绕过代理直接访问 8790 端口。
- 在反向代理后部署时设置 `TRUST_PROXY` 为可信代理 IP/CIDR，避免登录限流共享代理 IP 或失效。
- 管理密码建议至少 16 位并定期轮换；修改密码后当前会话会被注销。

## License

[MIT](LICENSE)
