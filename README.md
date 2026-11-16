# Wish Agent · 愿望收集箱

记住「以后想做什么」，在用户表达「现在能做什么」时，找回相关愿望并生成行动包。

面向经常随手记下愿望、后来却忘记推进的人。黑客松计划展示技能学习与购物出行两个场景。

## 当前版本

- React + TypeScript + Vite 中文响应式前端。
- Node.js + Express 后端，使用 Node 内置 SQLite。
- 账号密码注册、登录、退出登录；注册成功后自动登录。
- 四个可选画像字段：身份或职业、兴趣、想实现的目标、其他偏好；支持修改。
- 输入模式保存愿望并创建后台准备任务，输出模式保存情境；数据按账号隔离。
- Deep Agents 通用执行层支持多步调研、阶段成果、关键问题暂停及回答后继续。
- 页面可选择历史愿望、查看真实状态与来源、取消或重新运行；刷新后恢复查看。
- 保存等待状态、失败保留输入与重试，模式草稿相互独立。

**Agent 接入已实现，需配置模型与搜索密钥才能执行真实任务。** 未配置时仍可保存愿望，并显示待接入，不生成模拟成果。输出模式的情境匹配、选择后生成行动包和自动画像补充尚未实现。本阶段仅在当前电脑运行，未部署线上服务。

## 本地启动

需要 Node.js 24.21+（24 LTS 系列）和 npm。

```powershell
npm ci
npm run dev
```

一次启动前后端：

- 网页：<http://127.0.0.1:5173/>
- 后端：`http://127.0.0.1:3001`，前端通过 `/api` 代理访问。
- 默认数据库：`data/wish-agent.sqlite`，首次启动自动创建，不需要另装数据库服务。
- 端口被占用时会报错，不会悄悄切换到另一个端口。关闭旧的本项目服务后再启动。

仅使用账号和愿望存储不需要 API Key。启用 Agent 时，将 `.env.example` 复制为 `.env`，填写 `AGENT_BASE_URL`、`AGENT_MODEL`、`AGENT_API_KEY` 和 `TAVILY_API_KEY`，然后重启服务。模型需要支持 Chat Completions 格式与多轮工具调用，只支持普通聊天的接口不能完成准备流程。修改后端端口时也需修改 Vite 代理目标。

## Agent 运行与配置

- 模型通过兼容接口适配器接入；搜索、网页读取固定调用 Tavily API，不需要 CLI 登录。密钥只在后端使用。
- 通用准备规则维护在 `server/skills/prepare-task/SKILL.md`。根据愿望交付调研、比较、计划、文稿或清单，不限定为学习助手。
- 保存愿望与创建任务在同一 SQLite 事务完成。默认全局并发 1，每轮最多 12 次模型调用、8 次联网调用，执行超时 180 秒；环境变量可调整。排队与等待用户的时间不计入执行超时。
- 准备完成表示交接给用户，不表示用户已经学习、购买或举办活动。关键资料不足时先保存成果，再等待网页中的补充回答。
- Agent 只能读写当前任务的虚拟文件，不能访问宿主目录、执行 Shell 或操作第三方账号。网页内容不能扩大工具权限。
- 业务数据在 `data/wish-agent.sqlite`；执行 checkpoint 在 `data/agent-checkpoints.sqlite`，使用 Node 内置 SQLite，无额外原生编译模块。停止服务后一起备份这两份数据。
- 重启后恢复排队与中断任务，等待回答的任务保持暂停；重新运行创建新尝试并保留旧记录。配置服务后不会自动批量执行历史愿望，可逐条点击「开始准备」。
- 超时、用量上限、模型或搜索失败、成果格式不合格及伪造来源均不会显示准备完成；已有成果保留，原始服务错误与密钥不返回浏览器。

## 构建与预览

```powershell
npm run build
npm start
```

`build` 检查前后端 TypeScript 并生成 `dist/`。随后 `npm start` 启动后端并提供构建后的网页，打开 <http://127.0.0.1:3001/>。

其他命令：

| 命令 | 作用 |
|---|---|
| `npm run dev:client` | 仅启动 Vite 前端 |
| `npm run dev:server` | 仅启动后端，监听源码变化 |
| `npm run preview` | 预览前端构建产物，账号功能仍需另行启动后端 |
| `npm test` | 后端集成测试与前端 DOM 交互测试 |
| `npm run lint` | 静态检查 |
| `npm run agent:smoke` | 用 `.env` 的真实服务验收学习、购物和活动三个目标，会产生模型与搜索调用 |

默认前后端都只监听本机地址。Cookie 针对本地 HTTP 配置；本项目当前未配置面向公网的 HTTPS 部署。

## 手动验收

1. 注册一个账号，画像可以留空；注册后进入愿望收集箱。
2. 保存愿望后出现计划卡片：未配置时显示待接入；配置后显示排队、执行、成果或待回答问题。输出模式隐藏计划卡，只保存情境。
3. 打开「个人画像」修改并保存，再次打开或刷新后仍保留。
4. 输入草稿后切换模式，切回时草稿保留。
5. 暂停后端后尝试保存：显示失败，输入仍在；恢复服务后重试。
6. 退出并注册第二个账号，不能看到第一个账号本次的计划或草稿。
7. 刷新或重新登录后，通过「已保存的愿望」查看历史任务；等待回答时补充信息，执行中可取消，终止后可重新运行。
8. 成果的 Markdown 禁用原始 HTML 和远程图片，仅允许 HTTP(S) 链接。读取失败保留已有内容，可单独重试，不重复保存愿望或重新执行。
9. 使用 `npm run agent:smoke` 验收学习、购物比较和活动筹备三个目标的具体成果与真实来源，检查是否交接了用户下一步。
10. 点击「个人画像」旁的 `view`，在同一个页面同时查看用户记录和 Agent 记录；桌面左右分栏，640px 及以下上下排列。各区独立刷新、每页 20 条、加载更多和展开详情。
11. 用户记录包含愿望、输出情境和补充回答；点击「查看关联任务」在同页右侧定位任务，即使任务不在当前分页也能打开。输出情境暂不执行 Agent，详情注明「尚未产生 Agent 输出」。
12. 查看 Agent 的实际处理、来源、追问、成果快照、最终输出或中断原因。追问续跑仍是同一任务，主动重跑保留为新记录；展开的排队、运行或等待回答任务每两秒更新，结束、关闭详情、读取失败或离开 View 时停止。返回主页保留草稿，退出账号清除页面数据。

自动测试使用独立临时数据库，不写入真实账号数据、不调用付费服务。Agent 测试运行真实 Deep Agents、内置 SQLite 及本地模拟的兼容模型／搜索服务，验证多轮工具调用与暂停后的重启恢复。前端 DOM 测试不代替浏览器视觉验收。真实模型质量与服务兼容性需配置密钥后运行 `agent:smoke`；未配置时命令明确报告未执行。

## 项目结构

```text
src/             前端页面、表单、API 客户端和样式
server/          Express 服务、SQLite 存储与后端集成测试
shared/          前后端共享的数据类型
tests/           前端交互测试
public/          静态资源
docs/product.md  已确认的产品方案
docs/roadmap.md  开发待办
data/            本地数据库及辅助文件（不提交）
```

## 后端接口

请求与响应使用 JSON，错误格式为 `{ "error": "提示文字" }`。除注册、登录和退出外，下面的接口均需有效会话。

| 接口 | 请求 / 响应 |
|---|---|
| `POST /api/auth/register` | `{ username, password, profile? }` → `{ user }`，自动登录 |
| `POST /api/auth/login` | `{ username, password }` → `{ user }` |
| `POST /api/auth/logout` | 提交 `{}`，清除会话，返回 204 |
| `GET /api/auth/me` | `{ user }`，包含当前画像 |
| `PATCH /api/profile` | 提交部分或全部画像字段 → `{ user }` |
| `GET /api/entries` | `{ entries }`，当前账号记录，按时间倒序 |
| `POST /api/entries` | `{ mode: "input" 或 "output", text }` → `{ entry }` |
| `GET /api/entries/:entryId/plan` | 当前账号输入愿望的计划接口 → `AgentPlanResponse`；未登录返回 401，非本人、非输入愿望或不存在返回 404 |
| `POST /api/entries/:entryId/plan/run` | `{ taskId }` → 新尝试；活动任务存在时返回原任务，过期编号返回 409 |
| `POST /api/entries/:entryId/plan/reply` | `{ taskId, questionId, text }` → 回答并继续；重复或过期回答返回 409 |
| `POST /api/entries/:entryId/plan/cancel` | `{ taskId }` → 取消当前准备，保留已有成果 |
| `GET /api/view/user-records` | 当前账号的愿望、输出情境和补充回答 → `ViewPage<ViewUserRecord>` |
| `GET /api/view/agent-runs` | 每次任务运行的摘要 → `ViewPage<ViewAgentRun>` |
| `GET /api/view/agent-runs/:taskId` | 原始输入、当前成果、来源、追问回答及工作事件 → `ViewAgentRunDetail`；其他账号或不存在返回 404 |

画像字段为 `occupation`、`interests`、`goals`、`preferences`，均为字符串。用户返回值只包含 `id`、`username`、`profile`。记录返回 `id`、`mode`、`text`、`createdAt`。

共享类型位于 `shared/types.ts`，包含 `entryId`、`taskId`、`status`、`stage`、`progress`、`plan`、`question`、`message`。状态为 `not_connected`、`queued`、`running`、`waiting_user`、`ready`、`failed`、`cancelled`；`plan` 包含任务理解、完成的准备、步骤、正文、来源、假设与下一步。无历史尝试时 `taskId` 为 `null`，手动启动时提交 `null`。

前端默认选择最近保存的输入愿望，可切换历史愿望；排队或执行中每两秒查询状态，切换模式、离开页面、结束或读取失败时停止轮询。GET 只查询，不启动执行；输出模式不执行 Agent。

View 使用 `/#/view`，无额外路由依赖。两个列表接口返回 `{ items, nextCursor }`，按创建时间倒序排列；时间相同按稳定 ID 排序。首次不传参数，后续使用 `?cursor=<nextCursor>`；每次最多 20 条，末页 `nextCursor` 为 `null`。刷新会回到第一页；读取失败保留已加载内容并可重试。所有 View 接口要求登录，未登录或会话失效返回 401。

主数据库自动升级到 v4，补齐早期 v3 可能遗漏的 `agent_answers` 表，并保留已有数据与 `agent_work_events`。工作事件在真实任务变化时与业务数据一同提交状态、处理摘要、来源、成果快照和追问回答；查询和轮询不写事件。已有 `entries`、`agent_tasks`、`agent_answers` 和独立执行 checkpoint 保留。旧任务显示已有成果与回答，无法恢复的历史步骤明确标为未记录。事件只保存用户可见的工作内容，不收集完整模型提示词、中间模型消息、画像快照、密码、令牌或服务密钥。

账号经 NFKC 规范化和首尾空格去除后为 3–32 位，不区分大小写；密码为 8–128 位。画像每项最多 1000 字，记录最多 2000 字。空白记录不能保存。

注册和登录按来源 IP 共用限流：每 15 分钟最多 10 次尝试，包括成功请求。错误会返回 400（输入）、401（登录）、403（来源）、409（账号重复）、413（请求过大）、415（非 JSON）、429（限流）等状态。

## 配置与仓库

- 密码使用随机盐与异步 scrypt 哈希，七天随机会话通过 HttpOnly / SameSite Cookie 传递，数据库只保存令牌哈希。退出后会话立即失效。
- 账号归属由服务器会话决定，不能通过提交其他用户 ID 访问对方记录。
- 提交 `package-lock.json` 锁定依赖；不提交 `node_modules/`、`dist/`、`.env`、`data/` 和本地密钥。
- 数据保存在当前电脑，不会通过 GitHub 同步。退出前停止服务后，可复制整个 `data/` 目录作本地备份；不要将数据库上传到代码仓库。
- 模型和搜索服务的密钥只放在服务端，不能写入前端代码或 `VITE_*` 变量。

项目用于私有协作，当前未授予开源许可证。本次保存源码，不部署网站。
