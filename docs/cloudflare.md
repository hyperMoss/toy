# 在 Cloudflare Workers 上部署 toy

保留 Node 24+ 的本机启动、备份和邀请码命令。Workers 使用独立的空数据库，不读取本机数据库、备份、邀请码或会话。部署前确认目标账户和 Worker 名称 `atoms`，不要覆盖同名的其他服务。无需创建 D1、KV 或开启付费计划。若账户没有可用的免费额度，请停止部署或调用。

## 构建与检查

在仓库根目录执行，以下命令使用 Wrangler 4.168.0。

```sh
npm ci
npm run build
npm test
npm run test:e2e
npx wrangler@4.168.0 deploy --dry-run
```

`wrangler.jsonc` 只从 `dist/` 发布静态资源。`/api` 与 `/api/*` 优先进入 Worker，共用一个 SQLite Durable Object（绑定 ATOMS、类 Atoms、实例 atoms-v1）。不要随意改名或删除首次迁移。各项目通过会话和项目 ID 隔离，共享全局并发和模型月预算。每日额度按 UTC 计算，访客每日额度按项目计算，重新申请访客会创建新项目。登录和访客创建另有按 IP 摘要持久化的 15 分钟限制。辅助接口的一分钟防抖和并发控制保存在实例内存中。生成在 Durable Object 中执行，支持 SSE 和 Last-Event-ID。实例重启会将未完成任务标为中断，用户可重新提交。

## 配置与发布

先运行 `npx wrangler@4.168.0 whoami` 核对账户。仅将下列需要的值作为 Wrangler secrets 上传，不要直接传整个 .env。可在首次发布时用 `--secrets-file` 传入仅包含这些字段的私有 JSON 文件。后续发布会保留未列出的旧 secrets，明确停用时用 `wrangler secret delete`。不可把密钥放入 VITE_* 或静态目录。

- 生成使用 `MODEL_BASE_URL`、`MODEL_API_KEY`、`MODEL_NAME` 和正整数 `MONTHLY_TOKEN_BUDGET`。缺少密钥或预算时生成关闭。地址须为 Workers 可访问的 HTTPS 模型网关。
- [TypeSafe Jev](https://api.typesafe.ai/docs) 使用 `JEV_BASE_URL=https://api.typesafe.ai/v1`、`JEV_API_KEY`、`JEV_MODEL` 和可选的 `JEV_TIMEOUT_MS`。模型名称须在账户可用列表中。官方域名走 POST /v1/systemone 的 choice，其他兼容网关仍走 /chat/completions。无配置、超时或返回越界时使用本地判断。只有返回 source=remote 才说明远端命中。
- [Whisper Large V3 Turbo](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/) 使用 AI 绑定，中文转写只接收不超过 2 MiB 的 audio/*。不上传 ASR_*。Workers AI 有独立用量限制，真实推理会消耗额度。Node 仍使用原 ASR_*。
- 可选 `INVITE_CODE` 为 24–200 字符随机邀请码。未配置时只开放访客。更换会创建独立项目并禁用旧码，恢复原码可访问原项目。不要将此值写入文档或日志。
- 可选限制包括 GENERATION_ENABLED、MAX_OUTPUT_TOKENS、MAX_CONTEXT_BYTES、MODEL_TIMEOUT_MS、DAILY_RUN_LIMIT、GUEST_DAILY_RUN_LIMIT、GLOBAL_CONCURRENCY、AUX_DAILY_LIMIT、GUEST_AUX_DAILY_LIMIT 和 AUX_CONCURRENCY。Worker 以请求 URL 校验写请求 Origin，不需要 APP_ORIGIN、HOST、PORT、DATABASE_PATH。

以下示例仅在确认发布后执行，临时文件自动清理。使用 dotenv.parse 读取本地白名单字段，不打印内容。

```sh
(
  set -eu
  umask 077
  secret_dir=$(mktemp -d)
  trap 'rm -f "$secret_dir/worker.json"; rmdir "$secret_dir"' EXIT
  node --input-type=module > "$secret_dir/worker.json" <<'NODE'
import { parse } from "dotenv";
import { readFileSync } from "node:fs";
const env = parse(readFileSync(".env"));
const allowed = "MODEL_BASE_URL MODEL_API_KEY MODEL_NAME MONTHLY_TOKEN_BUDGET JEV_BASE_URL JEV_API_KEY JEV_MODEL JEV_TIMEOUT_MS GENERATION_ENABLED MAX_OUTPUT_TOKENS MAX_CONTEXT_BYTES MODEL_TIMEOUT_MS DAILY_RUN_LIMIT GUEST_DAILY_RUN_LIMIT GLOBAL_CONCURRENCY AUX_DAILY_LIMIT GUEST_AUX_DAILY_LIMIT AUX_CONCURRENCY INVITE_CODE".split(" ");
process.stdout.write(JSON.stringify(Object.fromEntries(allowed.filter(k=>env[k]).map(k=>[k,env[k]]))));
NODE
  npx wrangler@4.168.0 deploy --secrets-file "$secret_dir/worker.json"
)
```

发布后检查首页、/api/health、访客登录、/api/project 和两个不同访客之间的方案隔离。经授权使用合成短音频和测试文本验证 Whisper 和 Jev，避免发送私人内容。服务配置标记只代表绑定存在。浏览器语音识别可能绕过服务端，须检查 /api/asr/transcribe 的实际响应。若只做离线调试，使用去掉 ai 绑定的临时配置和假模型地址，并设置 CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false，避免 Wrangler dev 使用真实服务。
