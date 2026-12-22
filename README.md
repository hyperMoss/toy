# toy

面向非技术用户的对话式网页与应用工作台：支持访客免注册隔离体验或邀请码进入，在 **交互式应用工作台** 中通过文字或语音边试边确认、生成可交互与持久化的记录管理应用，同时保留原有的 **展示型网页** 独立 HTML 生成与严格沙箱预览。

[Cloudflare Workers 部署与验证](docs/cloudflare.md) · 静态资源、SQLite Durable Object、Workers AI 中文转写和 TypeSafe Jev。

## 当前项目流程

### 1. 交互式应用工作台（默认入口）

1. 用户可点击“免注册立即体验”（`POST /api/guest`）自动创建独立访客项目与受限额度，或输入邀请码进入已有项目。
2. 工作台内置“求职进度管理”示例记录（明确标明 `示例`），**看板**与**列表**双视图共享同一份 SQLite 业务数据。
3. 用户输入文字或使用“按住说话”语音输入。语音先进入可编辑转写暂存卡，需用户点击“确认执行”才提交（带唯一 `utteranceId` 去重，取消零写入）；始终保留文字输入与手动选择兜底。
4. Jev 有限选项决策层（未配置远端时使用本地快速决策 `local_bounded`）负责视图推荐、口语指代消歧、意图判断、布局切换与否定/自我纠正处理，无匹配或歧义时提供明确手选/追问，不把否定指令误执行为撤销。
5. 业务动作（如将“星野工作室”从“已投递”移到“面试”）支持高亮提示与“撤销”。确认“以后这样做就加任务”类规则时，先展示可编辑条件、**会触发 / 不会触发示例**与“仅对确认后的变动生效”说明；规则执行引擎会真实回放校验目标状态新增 1 条、非目标状态 0 条、已有未完成任务 0 条及跨视图一致。
6. 应用代码生成（`POST /api/app/branches/:id/generate`）沿用现有模型适配器与额度台账，支持最多一次澄清与一次自动修复，输出经过 `prepareHtml` 严格沙箱校验的可查看离线 HTML/JS 应用包。
7. 预览未采用的候选应用时使用独立数据副本试玩，不污染真实业务记录；点击“采用为当前作品”仅更新应用定义与基线修订号（`baseline_revision`）。后续通过语音或按钮调整手机/桌面布局时仅切换视图并锁定既有规则，手机窄屏（`<= 680px`）自动呈现移动端视图。

### 2. 展示型网页与分支步骤（保留完整能力）

1. 运营者配置模型接口、密钥与用量预算，创建邀请码。每个邀请码对应一个私密项目。
2. 步骤树已收进抽屉面板（“步骤历史” / “分支步骤”），仍支持方案切换、新建分支、节点“仅记录”讨论、“询问 AI”、生成候选与带 `baseline_revision` 冲突检查的显式采用。
3. 澄清状态现按线性项目 / 分支独立记录并在交付后重置，分支互不继承澄清状态；已采用版本记录 `adopted_at`，避免后续恢复时误显示为候选。
4. 恢复历史版本（`POST /api/versions/:id/restore`）会保留原分支历史、递增 `baseline_revision`（防止旧修订号覆盖恢复结果），并自动从恢复版本新建独立分支且切换过去，恢复不会删除业务记录或任务。
5. 下载文件名为 `toy-v版本号.html`，应用离线包与展示型网页均继续执行原有 `server/html.ts` CSP / 沙箱限制，未放宽。

后台运行顺序为接收任务、调用模型、检查结果、必要时修复、保存结果。状态通过 SSE 推送到前端。用户可停止任务，浏览器关闭不会自动取消后台运行。

步骤树目前记录项目起点、分支起点、节点讨论、网页生成、应用生成、布局调整与恢复节点。需求简报、设计、代码、检查、评审和交付六阶段尚未拆成独立可执行任务；双版本并排对比与公开发布也尚未实现。

项目已更名为 `toy`。为继续读取已有数据，数据库文件名 `atoms.sqlite` 和 Compose 持久卷标识 `atoms-data` 保留。服务名改为 `toy`，下载文件使用 `toy-v版本号.html`。更名后已有浏览器会话需重新输入邀请码。

## 当前状态

- 已实现交互式应用工作台、共享规则解释与真实回放验证引擎、Jev 有限选项决策层（本地兜底 + 可选远端 HTTP 适配器）、语音转写暂存（浏览器 SpeechRecognition + 可选远端 ASR 接口）、访客隔离体验与额度保护。
- 已修复交接指出的核心问题：线性及分支重复澄清隔离、恢复版本递增 `baseline_revision` 并开新分支、已采用版本不再误标为候选，以及独立审查发现的否定误撤销、非法状态、跨分支布局覆盖等全部问题。
- 已实现真实模型调用适配器，默认接入 DeepSeek `deepseek-flash`，可配置为 `deepseek-v4-pro`。未提供 API Key 时明确显示待连接，不会自动回退为模板或模拟生成。
- 密钥、模型预算、可选远端 Jev/ASR 和部署环境需要运营者配置。测试接口只存在于 `tests/fixture-server.ts`，不会被生产入口加载。
- 自动化与浏览器测试使用独立本机测试模型服务、本地回环桩和模拟语音识别，不代表已完成真实 DeepSeek、远端 Jev、远端 ASR 或公网部署验收。

## 本机启动

需要 Node.js 24 或更新版本。

```sh
npm ci
cp .env.example .env
npm run build
npm run invite
npm start
```

如果 `.env` 已存在，请编辑现有文件，不覆盖它。浏览器访问 `http://localhost:3000`；不能直接以 `file://` 打开源代码目录的 `index.html`。

`npm run invite` 会创建一个独立项目，将随机邀请码写入 `.local/invite-时间戳.txt`。此文件不纳入版本控制。每个受邀用户分别执行一次，不共用邀请码。

开发模式：`npm run dev`，打开 `http://localhost:5173`。后端监听 3000，前端会代理 API 请求。

## 连接 DeepSeek

在 `.env` 中配置：

```dotenv
MODEL_BASE_URL=https://api.deepseek.com
MODEL_NAME=deepseek-flash
MODEL_API_KEY=在此填写你自己的密钥
MONTHLY_TOKEN_BUDGET=由你设置的正整数
```

`MONTHLY_TOKEN_BUDGET` 必须填写数字，单位为月度输入与输出 token 总量，并非人民币金额。默认 0 表示禁止生成。不要把说明文字原样作为值；也不要把密钥发到聊天、提交到 Git 或写入网页。

修改配置后重启服务。也可以将模型名改为 `deepseek-v4-pro`。接口按照 [DeepSeek 官方快速开始](https://api-docs.deepseek.com/)实现，使用 `/chat/completions`；默认关闭 thinking，启用 JSON 输出。`MODEL_BASE_URL` 不应包含 `/chat/completions` 后缀。其他兼容服务也可配置，但兼容性需实际验证。

首次真实验收建议输入：“做一个咖啡店展示页，店名山间咖啡，风格温暖，地址和营业时间待补充。”再修改一次主题，检查页面和下载结果。

| 配置                 | 默认值              | 作用                                     |
| -------------------- | ------------------- | ---------------------------------------- |
| GENERATION_ENABLED    | true                | false 时停止接收新生成任务                          |
| MONTHLY_TOKEN_BUDGET  | 0                   | 全平台月度 token 额度，未配置时关闭生成             |
| DAILY_RUN_LIMIT       | 10                  | 每个邀请码项目每日运行上限，包含澄清和失败任务      |
| GUEST_DAILY_RUN_LIMIT | 5                   | 每个免注册访客项目每日运行上限                      |
| GLOBAL_CONCURRENCY    | 2                   | 全平台活动运行数量上限                              |
| MAX_OUTPUT_TOKENS     | 12000               | 单次模型输出上限                                    |
| MAX_CONTEXT_BYTES     | 96000               | 单次上下文 UTF-8 字节上限                           |
| MODEL_TIMEOUT_MS      | 120000              | 单次运行总时限，包括修复                            |
| DATABASE_PATH         | ./data/atoms.sqlite | SQLite 持久数据位置                                 |
| JEV_BASE_URL          | 空                  | 可选远端 Jev 服务地址（不含 `/chat/completions`）   |
| JEV_API_KEY           | 空                  | 可选远端 Jev 服务密钥；未配置时使用本地有限决策     |
| JEV_MODEL             | 空                  | 可选远端 Jev 模型名                                 |
| JEV_TIMEOUT_MS        | 6000                | 远端 Jev 单次超时（毫秒）                           |
| ASR_BASE_URL          | 空                  | 可选远端 ASR 服务地址（转发 `/audio/transcriptions`） |
| ASR_API_KEY           | 空                  | 可选远端 ASR 服务密钥；未配置时接口返回 503         |
| ASR_MODEL             | whisper-1           | 远端 ASR 模型名                                     |
| AUX_DAILY_LIMIT       | 60                  | 每个邀请码项目每日远端 Jev + ASR 调用上限           |
| GUEST_AUX_DAILY_LIMIT | 20                  | 每个访客项目每日远端 Jev + ASR 调用上限             |
| AUX_CONCURRENCY       | 2                   | 全平台远端 Jev + ASR 并发上限                       |

日期额度按 UTC 日历日与月份计算。调用前预留输入 token 保守上界和最大输出 token；收到供应商真实用量后结算。未知用量保持预留，不自动清零。预留策略偏保守，额度不足以覆盖一次最大调用时会拒绝请求，即使实际生成可能消耗更少。

浏览器断开不会取消后台任务；用户点击停止会取消运行、尝试中断模型请求，且晚到结果不会覆盖版本。供应商已产生的费用不会因取消自动消失。

## 使用 Groq 免费档转写中文语音

在 [Groq 控制台](https://console.groq.com/keys) 创建免费账户的密钥。新配置可直接使用 `.env.example` 的预设，已有配置请在本地 `.env` 中单独设置以下三项，然后重启后端。使用其他兼容服务时要同时替换地址、密钥和模型。

```env
ASR_BASE_URL=https://api.groq.com/openai/v1
ASR_API_KEY=
ASR_MODEL=whisper-large-v3-turbo
```

将密钥填入 ASR_API_KEY。留空时关闭远端转写。启用后按住说话，松开时录音经后端发往 Groq，取消文本不会撤回已上传的音频。所有项目共用供应商账户的[免费额度](https://console.groq.com/docs/rate-limits)，达到限制后可以继续输入文字。付费账户按供应商资费计费。

## 数据和恢复

SQLite 保存邀请码摘要、会话摘要、项目、消息、运行事件、网页版本和用量。版本内容不可变；恢复操作创建新版本，保留历史。项目名称与需求快照一起恢复。

生产部署必须挂载持久磁盘。服务重启后未完成运行会标记为中断，已有版本保留；首版不支持从半段模型输出继续执行。

运行 `npm run backup`，使用 SQLite 在线备份机制将一致性快照保存到 `.local/backups/`。请把备份移到受保护的独立存储。不要只复制运行中的数据库主文件而忽略 WAL。

恢复备份前先停止服务，保留现有数据库和 WAL 文件副本，再将备份配置为新的 `DATABASE_PATH` 并启动验证；不要直接删除现有数据。

## 容器部署

仓库提供 Dockerfile 和 Compose 配置，未在本次本机验收中构建容器。

1. 在 `.env` 设置 `APP_ORIGIN=https://你的域名`，配置密钥、模型及预算。
2. 执行 `docker compose up -d --build`。
3. 在服务器上配置 HTTPS 反向代理，转发至 `127.0.0.1:3000`。SSE 路径关闭代理缓冲，读超时大于模型运行时限。
4. 执行 `docker compose exec toy npm run invite`。使用 `docker compose exec toy cat /app/.local/输出的文件名` 获取邀请码，安全交给对应用户。
5. 为 `atoms-data` 持久卷安排备份，保持单实例运行。不要使用删除持久卷的命令清理服务。

只有配置来源的写请求会被接受。HTTPS 部署使用 Secure、HttpOnly、SameSite Cookie；服务不信任任意转发 IP 头。当前登录限流以直连 IP 为单位，反向代理后可能把多名用户合并到一个限流桶，适用于少量试用者；扩容时需明确代理信任边界后改造。

## 检查与测试

```sh
npm run build
npm test
npm run test:e2e
```

浏览器测试优先使用 macOS 已安装的 Chrome；没有 Chrome 时需先执行 `npx playwright install chromium`。测试使用 3101（应用）和 3102（测试模型）端口，不连接真实供应商，不消耗模型额度；截图输出到 `test-results/`。

覆盖：邀请码与免注册访客隔离、来源校验、跨项目访问、真实 HTTP 适配链路、线性及分支澄清隔离、恢复开新分支与 `baseline_revision` 冲突保护、已采用版本 `adopted_at` 身份标记、Jev 有限决策与否定/自我纠正/去重、声明式规则执行/撤销/跨视图一致性/真实回放验证、跨分支布局保护、远端 Jev/ASR 限流与 413 校验、候选副本试用隔离、语音暂存编辑/取消/去重、下载、手机布局（390×844）、预览访问父页面和网络被限制。

## 首版限制

- 交互式应用工作台首版聚焦单实体带状态字段的记录管理应用（如求职进度管理），支持预定义数据操作与声明式规则；开放式展示需求可切换到展示型网页模式。
- 展示型网页生成独立 HTML，所有资源内置；只允许页内锚点，不提供外部链接、登录、支付、数据库或表单收集。下载的应用离线包为“离线本地演示版”，无后端写入能力。
- 已配置远端 ASR 且浏览器支持录音时优先使用远端转写，否则尝试浏览器 `SpeechRecognition` / `webkitSpeechRecognition`，录音端限制 30 秒且不超过 2MB；服务不可用或无麦克风权限时保留文字输入。
- 未配置远端 Jev 时使用本地有限选项规则匹配，适合常见中文表达与演示流程，不等于真实远端 Jev 模型评估结果。
- 自动检查响应结构、规则回放与内容限制，不能替代真实业务观感和人工验收。
- iframe sandbox 与 CSP 限制预览能力，但不是虚拟机或资源配额隔离，不能保证恶意脚本不会使浏览器卡顿。
- 下载保留 CSP，但离开平台后不再具备父页面 iframe 的全部限制。
- 目前没有运营后台、多项目管理、公开发布、文件上传或多智能体协作。

产品设计基线见 [docs/mvp-design.md](docs/mvp-design.md)，Jev 与语音交互设计见 [docs/toy-jev-design.md](docs/toy-jev-design.md)。

完整设计见 [页面生成步骤树与节点聊天分叉](docs/generation-tree/README.md)，包含生成阶段、节点交互、执行控制、数据迁移及验收方案。其中分支、节点讨论、候选生成和采用已有实现，完整六阶段设计仍未交付。具体范围见 [首版实现状态](docs/generation-tree/06-implementation-status.md)。
