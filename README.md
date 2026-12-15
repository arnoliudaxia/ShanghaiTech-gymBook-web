# 上科大体育场馆预约

展示上海科技大学体育场馆未来 3 天可约时段的看板。公共空闲快照不登录也能看；登录自己的校园账号后，可以半自动预约、查看并撤销自己的待审核场馆申请。

- 前端：**Vue 3 + Vite**，手写 CSS，无 UI 框架
- 后端：**Node.js (Express)**，无数据库，快照与操作记录落在 `server/data/`
- 认证方式参考了 egate 的实现

![预览](docs/preview.png)

## 公共查询与个人账号

- `.env` 的账号**只负责后台采集场馆空闲**。不登录也能浏览公共空闲快照。
- 预约、个人限额、申请列表和撤销必须先在页面右上角登录自己的校园账号；后端强制鉴权，不会回退使用后台账号。
- 浏览器只保存 HttpOnly 会话 Cookie；密码与个人 OA/门户 Cookie 只存在于后端进程内存。落盘的只有采集器自己的 CAS 会话 `server/data/session.json` 和个人操作记录 `server/data/accounts/<账号派生哈希>/records.json`，均不包含个人密码。
- 个人会话默认**空闲 8 小时 / 最长 30 天**，关闭浏览器后仍可继续使用；可用 `GYMBOOK_SESSION_IDLE_MINUTES`、`GYMBOOK_SESSION_MAX_HOURS` 调整。会话只存在内存里，**服务重启会让所有人重新登录**（有意为之的安全行为）。
- 每次登录尝试都会输出一条 `[auth] {...}` 审计日志：只含结果、账号 SHA-256 前 10 位指纹、客户端 IP 与耗时；不记录密码、Cookie、CSRF token、请求体或上游错误原文。
- 对外部署必须使用 **HTTPS** 并配置可信 Origin；HTTP 仅用于回环地址本地开发。

详见 [个人会话与部署说明](docs/personal-sessions.md)。

## 功能

- 按运动项目分组导航：羽毛球 / 乒乓球 / 网球 / 排球 / 游泳 / 匹克球（只显示快照里存在对应场馆的项目），每项配有 3D 主视觉图
- 采集只保留 OA 场馆类型里的 **5 类场馆**：羽毛球场 / 乒乓球场 / 网球场 / 匹克球场 / 排球场；田径场、足球场、篮球场及拳击房、舞蹈房等不支持的房间既不采集也不展示
- 未来 3 天 × 11 个时段（11:00–22:00）的逐场馆时刻表；点击可约时段，在右侧「预约详情」查看该时段空闲的具体场地
- 未到开放时间的日期标注「尚未开放」并禁用预约；时段状态随当前时间自动更新
- 数据刷新由 `cron.txt` 驱动（默认 10 分钟）；页面只读快照、每 30 秒轮询，不提供手动刷新，避免重复打 OA
- 采集器 CAS 会话持久化复用，登录一次长期有效，仅在失效时重新认证（降低触发风控的概率）
- 四种配色主题：鼠尾草 / 雾蓝 / 暖沙 / 灰紫

## 快速开始

```bash
cp .env.example .env      # 填后台空闲采集专用的 MYUSERNAME / PASSWORD
npm run setup             # 安装根、server 与 web 依赖

npm run dev               # 开发：API(8787) + Vite(5173)，浏览器打开 5173
```

开发期说明：

- 后端以 `node --watch-path=src --watch-path=../shared` 运行：改 `server/src/` 或 `shared/` 会重启，改 `node_modules/` 不会误重启。
- 在 `.env` 中设置 `GYMBOOK_DEV_AUTO_LOGIN=1` 后，页面加载会自动使用 `MYUSERNAME` / `PASSWORD` 建立个人会话，省去改代码后手动登录。该端点只在非生产环境存在，生产下一律返回 404，也不会读取凭据。

生产模式（单端口托管前端 + API）：

```bash
npm run build             # 产出 web/dist
npm start                 # http://localhost:8787
```

一次性采集（给系统 cron / 任务计划用）：

```bash
npm run refresh           # 采集一次后退出
```

只采集 5 类可在线预约的场馆（羽毛球 / 乒乓球 / 网球 / 匹克球 / 排球），
与 `server/src/service.js` 的 `ALLOWED_VENUES` 一致；整体预约型场馆（`children=0`）
无法逐片查询空闲，因此从不采集。

测试：

```bash
npm test                  # 服务端离线测试（node --test server/test/*.test.js）
npm --prefix web test     # 前端离线测试（node --test web/src/*.test.js）
```

## 刷新机制

只有一个文本文件：**`cron.txt`**，标准 crontab 格式 —— `分 时 日 月 周   命令`。

```
*/10 * * * *   node server/src/refresh.js     ← 默认：每 10 分钟
```

- 改完保存即生效（`fs.watchFile` 监听，日志会打印新的下次触发时间）
- 支持 `*` / `*/n` / `a-b` / `a-b/n` / `a,b,c`；周字段 0 与 7 都是周日

### 也可以用环境变量覆盖（优先级从高到低）

| 环境变量 | 示例 | 说明 |
|---|---|---|
| `CRON_DISABLED=1` | `1` | 停用进程内调度（用于交给系统 cron 接管） |
| `CRON_EXPR` | `*/5 * * * *` | 直接给 cron 表达式，**忽略 `cron.txt`** |
| `REFRESH_INTERVAL` | `10m` / `600s` / `1h` / `600` | 按间隔刷新，纯数字按秒；自动换算成 cron 表达式（最小粒度 1 分钟，不足则向上取整并告警） |

换算关系：`600s`/`10m` → `*/10 * * * *`，`1h` → `0 * * * *`，`2h` → `0 */2 * * *`，
`90s` → 按 2 分钟 `*/2 * * * *`（会告警）。

## 目录结构

```
gymbook-web/
├─ cron.txt                  # ★ 刷新规则（crontab 格式，默认 */10）
├─ shared/                   # 前后端共用纯模块（日期开放规则、表单字段）
├─ docs/                     # 会话、预约接口、撤销后端说明与界面截图
├─ server/
│  ├─ data/                  # 采集快照、采集器会话、个人操作记录（gitignore）
│  ├─ test/                  # 离线回归测试
│  └─ src/
│     ├─ env.js              # .env 加载（必须最先执行）
│     ├─ oa.js / oa-request.js / oa-readonly.js   # CAS 登录、场地树、OA 只读与结果解析
│     ├─ service.js          # 发现分类 → 并发采集 → 快照缓存/落盘
│     ├─ booking.js / booking-response.js         # 预约表单、单次提交与结果核验
│     ├─ portal.js / applications-api.js / cancellation.js  # 门户任务、待审核申请与撤销
│     ├─ app.js / index.js   # Express 应用装配与启动
│     ├─ auth-routes.js / browser-sessions.js / personal-context.js / session-config.js
│     │                      # 浏览器会话、个人上游上下文、CSRF 与会话寿命
│     ├─ login-audit.js      # 登录审计（不记任何凭据）
│     ├─ dev-auto-login.js   # 仅开发期使用的自动登录
│     ├─ refresh-error.js    # 采集失败归类与脱敏（只外露固定文案 + 分类码）
│     ├─ cron.js / scheduler.js / refresh.js      # cron 解析、调度与 CLI 一次性采集
└─ web/
   └─ src/
      ├─ App.vue
      ├─ components/SportExplorer.vue   # 运动项目导航
      ├─ components/SportHero.vue       # 3D 主视觉图横幅
      ├─ components/VenueGrid.vue       # 时刻表 + 预约详情 + 提交表单
      ├─ components/AccountPanel.vue    # 个人账号登录 / 退出
      ├─ components/ApplicationsPanel.vue  # 待审核申请列表与撤销
      ├─ components/ThemePicker.vue / VenueSelector.vue
      ├─ auth.js / api.js / sports.js / time.js / styles.css
      └─ assets/                        # hero-*.webp 与 sports/*.svg 图标
```

## 预约（半自动）

### 用起来是什么样

1. 在页首「选择运动项目」点一个项目（如「匹克球」）→ 下方时刻表显示该场馆未来 3 天的时段
2. 点任意可约时段（黑色格子）→ 右侧「预约详情」列出该时段**具体可约的场地**
3. 先在页首登录个人账号；点选场地后展开一行小表单：参加人数 / 人员类别 / 第三方服务 / 现场责任人 / 联系电话
4. 点「**确认预约 …**」→ 后端提交一次，在本页显示明确结果或「无法确认」

责任人和电话仅供当前个人界面会话使用，不跨账号读取全局联系人，也不使用 `.env` 的默认联系人；账号密码不会写入浏览器存储。

### 背后做了什么

1. 前端 `POST /api/booking/submit`，后端取一份空白 OA 表单（拿到当次的防重 token）并覆盖业务字段
2. 服务端 POST 到 `RequestOperation.jsp`
3. 强制 `src=submit`；解析初次响应，并最多 GET 跟随 3 次同源白名单结果页，不重发 POST、不访问操作端点
4. 从响应取得单号，再读取 `ViewRequest.jsp?requestid=...` 及其只读详情页，核对本人、工作流和预约字段，以申请单确实存在作为提交成功标志；明确失败响应即使留下草稿也不判成功。场地树不用于决定成败，审批是否通过仍以 OA 为准。

已确认 `src=submit` 是必要的操作字段，成功和失败均可能通过 HTML 内的 JS 导向不同结果页，不能只看首个 HTTP 状态码。
个人模式不保存原始 OA 响应、表单或凭据诊断：诊断写入器已删除，仓库里不再有任何落盘 OA 响应正文的代码。历史上可能残留的 `server/data/booking-diagnostics/` 目录含个人信息和隐藏 token，不可上传，应由管理员按需安全清理。个人操作安全记录与认证凭据分开保存。
详见 [接口与审计记录](docs/booking-api.md)。

不做自动重试（提交无幂等性，重复 POST 会生成多张申请单）；每次都必须人点一次。

### 日期开放规则（前后端共同强制）

以 **Asia/Shanghai** 当前时间计算使用日期与今天的**日历日差**，不按 24 小时长度或机器本地时区计算。日期必须是有效 `YYYY-MM-DD`，过去日期禁止预约。

- **中午 12:00:00.000 及之前**：只开放今天、明天（`0 <= 日期差 < 2`）。
- **严格晚于中午 12:00:00.000**：开放今天、明天、后天（`0 <= 日期差 < 3`）；OA 使用的是 `noon < now`。
- 例：周六 11:59:59、12:00:00 都不能约周一，12:00:01 才能。

未来日期仍可显示树接口空闲数据，但会标注「尚未开放」，禁用预约并解释具体开放日期的上海时间中午 12:00 **之后**（不含整点）。快照里的空闲时段不等于当前可预约；每秒时钟会自动更新开放状态，前端仍排除已开始时段。

共享纯模块 `shared/booking-date.mjs` 同时用于前端、后端。prepare（包括 CLI）在取 OA 表单/认证之前拒绝无效或未开放日期；submit API 同样校验，直接 `submitBooking` 也检查实际 payload 的日期并在认证后、POST 前复检，`force` 不绕过日期限制。submit 本地拒绝为 HTTP 400 / `state: rejected`，不会误报为 OA 提交结果未知。规则源自 OA 客户端，不代表 OA 后台验证已经独立确认，开放也不保证提交成功。

### 查看与撤销待审核申请

页面的「我的待审核场馆申请」从 [门户流程跟踪](https://egate-new.shanghaitech.edu.cn/blue/index.html#/taskList?cardName=mytask) 读取本人任务，精确筛选标题前缀 `学生和教工场馆借用申请-` 和 `RUNNING`（待审核），自动遍历分页并映射真实 OA 单号。门户状态可能滞后：列表会再核对 OA；已明确删除的记录排除，状态不明的记录保留提示但不开放撤销。

选择「撤销申请」并二次确认后，后端重新核对门户任务、本人身份、OA 工作流和可用操作，再单次执行 **强制收回 → 读取新表单 → 删除**。只有再次打开该单并确认「对不起，该流程已经被删除！请返回或者进入不同的页面」才显示撤销成功。不确定结果持久化锁定，禁止自动重放；可通过只读查询核实删除状态。撤销成功只证明流程单已删除，不保证场地或 OA 当日限额立即释放。

个人门户与 OA 使用独立、隔离的内存会话，不再借用后台账号或全局 `portal-session.json`。正常复用成功会话；缺失、过期或明确被拒绝时，在个人会话仍有效的前提下有界恢复认证。并发请求共享认证结果，旧请求延迟返回不会重复触发登录。只有 `getLoginUser`、任务页 `getPageView` 和本人待审核列表的 `renderData` POST 可在刷新后重试一次；预约、收回、删除绝不自动重放。网络/普通业务错误、空页面配置不会触发登录。

认证失败或刷新后仍未登录会受到冷却保护（避免重复打上游触发风控）。本站不对登录做频率限制，由学校统一认证自身的验证码/锁定策略兜底；同一浏览器会话同时只允许一个登录请求在途。个人认证状态仅保存在内存（默认空闲 8 小时 / 最长 30 天），服务重启需要重新登录。当前按单服务进程设计，不支持多实例同时写同一操作目录。遇到验证码或账号锁定时，应到学校统一认证页面处理，不要反复刷新或重启以尝试密码。

旧的后台门户排障命令不再使用 `.env` 账号登录门户，请通过页面的个人账号入口操作。

接口细节见 [撤销服务说明](docs/cancellation-backend.md)。不要上传 `server/data/` 内的会话、表单或诊断文件。

### 限制

- 只对 5 类场馆开放：羽毛球场 / 乒乓球场 / 网球场 / 匹克球场 / 排球场（即 OA 表单的场馆类型枚举）
- 限额由 OA 服务端控制：**每个场馆类型每人每天 1 次**，脚本拦不住也绕不过
- 本地快照和既有本地限额记录不是 OA 实时校验，不能用来推断 OA 的具体错误
- 「工作流初始错误」需结合实际响应调查，不能一概归因于草稿；unknown 时先到 OA「我的请求」核实，勿直接重试

### 命令行边界

`npm run refresh` 仍可使用后台账号采集空闲，这是唯一的命令行入口：旧的 `book.js`、`portal-login.js` 已删除，任何入口都无法借用 `.env` 身份预约或访问个人门户；预约与撤销只能走网页的个人登录会话。

预约参数中的 `siteId` 是场地树节点 id，可从 `/api/availability` 返回的 `venue.courtIds` 中查到。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 存活 + 采集状态 |
| GET | `/api/availability` | 只读快照（含 `schedule` 下次触发时间）。无数据时返回 202。**不触发采集** |
| GET | `/api/schedule` | 当前 cron 规则与下次触发时间 |
| GET | `/api/booking/meta` | **需个人登录**；预约可选项，联系人默认留空 |
| GET | `/api/booking/quota` | **需个人登录**；当前个人账号的本地额度提示及记录 |
| GET | `/api/auth/session` | 浏览器登录状态和 CSRF token；不返回上游凭据 |
| POST | `/api/auth/login` | `{ username, password }`，建立隔离的个人会话 |
| POST | `/api/auth/logout` | 撤销当前浏览器个人会话 |
| POST | `/api/auth/dev-login` | **仅开发**：`GYMBOOK_DEV_AUTO_LOGIN=1` 且非生产时用环境变量账号自动登录；否则 404 |
| POST | `/api/booking/prepare` | **需个人登录**；准备并返回脱敏业务预览，不提交、不返回 OA token |
| POST | `/api/booking/submit` | 单次提交并读取本人 OA 申请详情验证 |
| GET | `/api/applications` | 本人待审核场馆申请，附带 OA 实时核对；不刷新场地快照 |
| POST | `/api/applications/:id/cancel` | `{ "confirm": true }`，经服务器重新授权后强制收回、删除并验证；无自动重试 |

`/api/booking/*` 与 `/api/applications*` 均需有效个人会话和 `X-Session-Version`；所有 POST 还要求可信 Origin、JSON 和当前 `X-CSRF-Token`。版本不匹配返回 `409 IDENTITY_CHANGED`，不会执行上游操作。前端已自动处理这些请求头，但不会自动重试业务操作。

空闲快照返回结构（节选）：

```json
{
  "status": "ready",
  "progress": { "done": 165, "total": 165 },
  "data": {
    "generatedAt": "2026-12-14T16:00:03.890Z",
    "dates": ["2026-12-15", "2026-12-16", "2026-12-17"],
    "slots": ["11:00-12:00", "...", "21:00-22:00"],
    "skipped": ["整体田径场场地", "室外足球场", "室外篮球场", "室内篮球场", "拳击房", "舞蹈房", "跆拳道房", "健美操房"],
    "venues": [
      {
        "id": "63_6", "name": "室内羽毛球场", "cat": 4,
        "isParent": true, "children": 6,
        "courtIds": { "羽毛球场地6号": "63_25" },
        "availability": {
          "2026-12-16": { "11:00-12:00": ["羽毛球场地6号"], "12:00-13:00": [] }
        }
      }
    ]
  }
}
```

- `availability[date][slot]`：`["场地名"...]` = 树接口空闲场地（不代表日期已开放预约）；`[]` = 该时段约满；`null` = 请求失败
- 前端只展示与支持的运动项目相关的未采集提示；拳击房等不支持的房间不会出现在页面说明里

## 登录审计日志

服务端每次处理登录都会输出一行 JSON（前缀 `[auth] `），例如：

```
[auth] {"event":"auth.login","at":"2026-12-14T15:20:25.401Z","result":"dev_auto","account":"46c26d4c04","ip":"::1","ms":1912}
```

- `result`：`success` / `dev_auto`（开发期自动登录）/ `failed`（附 `reason` 分类码）/ `login_pending`（同一会话已有登录在途）/ `captcha_required` / `invalid_request` / `session_revoked`
- `account`：账号规范化后的 SHA-256 前 10 位，仅用于区分同一账号的多次尝试
- 不记录密码、Cookie、CSRF token、请求体或上游错误文本

## 后台空闲采集的认证与失效处理

本节的磁盘会话复用仅适用于后台采集账号；个人登录会话不落盘，详见上方「公共查询与个人账号」。

- **登录一次，长期复用**：CAS 会话落在 `server/data/session.json`，后续每轮刷新直接拿它查数据，
  **不会每 10 分钟重新登录一次**（避免 CAS 风控 / 失败次数累积触发验证码）。
- 服务重启后会话仍然有效：启动时 `[auth] 已载入上次会话（已复用 N 轮）`。
- 后台认证统计不再通过公共 `/api/health` 暴露；公共健康接口仅返回最小状态。
- 多进程共享同一会话文件（常驻服务 + `npm run refresh`）时，重新认证前会**先试磁盘上别的进程换过的新会话**，
  避免互相踢下线、反复登录。
- **采集中途掉线**（被踢下线 / 会话作废 / OA 侧要求重新认证）会被显式识别：
  响应不是以 `[` 开头的 JSON 时抛 `AuthLostError`，而不是当成空数组
  ——否则“掉线”会伪装成“全约满”，写出脏数据。
  识别后**自动重新登录一次，只重试受影响的格子**（不重跑整轮）。
- **失败兜底**：整轮里失败格子超过 20% 时**放弃本次更新、保留上次快照**，
  避免半残缺数据覆盖正确数据；少量失败（≤20%）标记为 `null`，前端显示「未获取」。
- 登录页要求验证码（失败次数过多触发）时会抛出明确提示，
  需要在浏览器手动登录一次解除；正常情况下登录频率极低（只在会话失效时），不会触发。
- **失败文案脱敏**：采集失败对外只给固定中文（`refresh-error.js`），上游原始错误信息
  只以稳定分类码出现在服务端日志里（`[refresh] 采集失败（captcha_required）`），
  与登录审计「只记分类码、不记凭据」同一原则。调度日志按 `refresh()` 返回的 `status`
  判定成败，失败会明确记「刷新失败（分类码）」，不会记成「刷新完成」。
- ⚠️ 该接口正常响应的 `content-type` 也是 `text/html`（返回体是 JSON 字符串），
  所以**不能**按 content-type 判断失效，只能看响应体 —— 这个坑已经踩过并修正。

## 接口要点（逆向所得）

```
① GET  /workflow/request/AddRequest.jsp?workflowid=14862      → 302 到 CAS
② GET  ids.shanghaitech.edu.cn/authserver/login?service=...   → 取 pwdEncryptSalt / execution / lt
③ POST 同地址（form 表单）                                     → 得到 cookie shkjdx_session
       password = base64( AES-128-CBC( key=salt, iv="Nu1L"*4, "Nu1L"*16 + 明文 ) )
④ POST /formmode/tree/treebrowser/CustomTreeBrowserAjax.jsp?id=63
        dataconditionParam=_sfn_31901_sfv_<日期>_sfn_31902_sfv_<时段1..11>_sfn_32340_sfv_<分类号>
        body: pid=<节点id>&name=
```

- `id=63` 是**树组件 ID**，不是节点；真正的根是 `63_1`
- `31901` 使用日期，`31902` 使用时间段（**恰好 11 个取值**），`32340` 场地类型
- `isParent=true` 的分类：展开分类节点 → 返回该时段仍可约的场地，空数组 = 满场
- `isParent=false` 的分类（田径场/足球场/篮球场/室内篮球）：无子场地，看它在**根层结果里是否出现**
- **条件值非法会被服务端静默忽略**（如时段传 99 就退化成「不带时段条件」）。踩坑时表现为「全空」而不是报错，
  本项目用它一次性列出全部分类

## 设计取舍

| 项 | 选择 | 理由 |
|---|---|---|
| 场馆范围 | 分类自动发现，但只保留 OA 可预约的 5 类场馆 | 分类 id 不写死；拳击房等不支持的房间直接过滤 |
| 采集方式 | 全量刷新（约 165 个格子请求 / 并发 6，数秒完成） | 数据量小，全量比增量简单可靠；靠 cron 控频 |
| 刷新触发 | `cron.txt` / 环境变量 / CLI | 页面只读，避免多人同时打开时重复打 OA |
| 前台轮询 | 每 30 秒读快照 | 兼顾及时性与服务端压力 |
| 会话 | 采集器会话落盘复用；个人会话仅内存（空闲 8h / 最长 30d） | 降低 CAS 登录频率，同时个人凭据不落盘 |
| 失败处理 | 失败率 > 20% 放弃本次更新 | 宁可保留旧数据，也不写入半残缺的「约满」 |
| 视图 | Vue 3 + Vite，无 UI 框架，手写 CSS | 包体积小（JS gzip 后约 49KB），部署零配置 |
| 路由 | 单服务进程，本地目录持久化 | 部署简单；多实例会破坏会话/操作记录一致性 |

## 注意事项

- 数据依赖校园网/学校 OA 可达；校外需 WebVPN。
- 采集是全量刷新（约 165 个格子），尽量频率不要太高避免风控，前端不开放刷新接口。
- `.env` 含明文密码，已在 `.gitignore` 中排除；`server/data/` 内的会话与操作记录同样不要上传。
- 开发期 `GYMBOOK_DEV_AUTO_LOGIN=1` 仅用于本地调试，生产环境会自动禁用；不要把带开关的 `.env` 用于线上。
