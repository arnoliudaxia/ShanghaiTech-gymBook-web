# 前端设计与验证

## 个人账号与登录隔离

- `src/auth.js`：启动、窗口 focus 和 BroadcastChannel 非秘密通知均刷新 `/api/auth/session`；CSRF 仅保存在模块内存。账号/会话版本变化递增 generation，并重挂载个人 UI。相同账号重新登录也隔离；登录、退出与 bootstrap 的过时返回不会覆盖当前身份。
- `src/api.js`：个人请求发出前校验 cookie 对应身份，预检后捕获 `sessionVersion`；所有个人 GET/POST 都发送 `X-Session-Version`，并校验响应同名头严格匹配。缺头、版本不符或 `IDENTITY_CHANGED` 均 fail closed：同步清空旧身份、废弃并发旧 status、仅刷新认证状态并抛出 `StaleIdentityError`，绝不重试业务。后端必须在调用个人 provider 前拒绝版本不符请求（409），以阻断预检后其他标签页切换 cookie 的竞态；API mock 也须提供响应版本头（本站 `401 AUTH_REQUIRED` 仍可按原协议清理）。认证 session/login/logout 不要求版本头。所有 fetch 使用 `credentials: same-origin`，变更请求带 JSON 与 `X-CSRF-Token`。仅本站 `401 + AUTH_REQUIRED` 清理登录，上游 OA 401 不自动退出。业务请求及认证 POST 均不自动重试，旧身份的成功与异常均被丢弃。前端忽略旧结果不代表上游操作已取消，请到 OA 核实。
- `AccountPanel.vue` 使用原生 modal dialog（焦点约束、Escape、关闭后焦点返回）、正确的登录 autocomplete 和 loading/error 提示。密码在提交/关闭时清空，绝不写入任何浏览器存储或广播。HTTPS 才能登录，**HTTP 仅精确回环 localhost、127.0.0.1、[::1] 允许本地开发**，非回环 HTTP 禁止发送密码。
- 游客可以查看空闲详情，不能选择预约场地；不会读取 meta/quota/申请列表。`ApplicationsPanel` 仅登录后 mount。申请、配额、选择、反馈、联系人都随身份组件卸载清空；联系人默认空，旧 `gymbook.booking.form` key 在启动时仅删除、不读取。
- 后端必须实现预会话 CSRF、个人内存会话与 HttpOnly 浏览器 session cookie，并在退出/过期/重启时失效；生产需 HTTPS、正确的同源代理与 Cookie 配置。前端不自行保存或模拟认证会话。

### 开发代理与离线验证

`vite.config.js` 保留浏览器 Origin / Host，移除了无条件改写 Origin；`/api` 仍代理到 `http://localhost:8787`，`changeOrigin: false`，不改写 Cookie。后端需允许实际开发页面源（默认 `http://localhost:5173`，其他测试端口须对应配置），不能用前端伪造 Origin 绕过 CSRF。

不读取 `.env` 的构建（在仓库根运行）：

```sh
npm --prefix web test
node --input-type=module -e "import { build } from './web/node_modules/vite/dist/node/index.js'; await build({root:'web',envFile:false})"
```

本次离线 Node 测试含认证/bootstrap/CSRF/退出/错误/回环 HTTPS 规则、跨标签通知、同账号 sessionVersion 切换、慢成功/异常隔离、guest gate，以及原有全部 10 条预约上下文回归；不访问真实认证或预约。`booking-context.test.js` 另验证 A 提交后切到 B，旧成功不发送 `booking-confirmed`，B 联系人与选择为空。浏览器尺寸/键盘/屏幕阅读器验证留给主 agent 使用完全拦截 API 的离线浏览器完成；未启用用户现有浏览器。

## 运动导航映射

沿用 `style-preview` 当前杂志风及 SVG：羽毛球、乒乓球、篮球、网球、游泳；SVG 是编译期本地资源，不使用 API HTML。

按 API 场馆名称分组，不写死场馆 ID：

- 羽毛球 → 室内羽毛球场
- 乒乓球 → 室内乒乓球场
- 篮球 → 室外篮球场、室内篮球场
- 网球与匹克球 → 网球场、匹克球场
- 综合运动 → 拳击房、舞蹈房、跆拳道房、健美操房、排球场、整体田径场场地、室外足球场；其他新增类型也自动归入此组
- 游泳 → 仅 API 实际出现游泳场馆时显示，当前无此场馆，不制造数据

综合运动补充本地 SVG，使用相同的配色、4:3 比例及选中状态。运动卡片不显示文字，按钮有可访问名称；下方显示完整场馆名称。

当前 API 的 `venues` 有 9 个场馆，`skipped` 有 4 个整体场馆。后者仍可选择，但明确提示未采集，不能把未获取当约满或空闲。后端将来提供这些场馆的实际数据时自动使用真实记录。

## 数据语义

公共空闲只读 `/api/availability`，30 秒轮询，不触发采集或预约（个人预约入口需单独登录并明确确认）。使用服务端 `dates`、`slots` 和实际场地数组；过去、约满、请求未获取有不同状态。数量为数组长度，选择仅存日期和时段，详情实时派生自最新快照，避免刷新后仍显示旧场地。网络错误保留上次快照并提示。

## 验证

```sh
npm --prefix web test
npm run build
```

原项目无测试脚本；新增 Node 内置测试覆盖 13 类无遗漏、未知类别兜底、未采集类别不伪造数据、准确数量、约满/缺失/失败/已过及更新后的场地。

已在本机现有开发服务 `http://localhost:5173` 使用 Edge/Playwright 检查 1440、390 宽度：无页面横向溢出、等尺寸 4:3 无字卡片、13 场馆切换、每馆 33 时段、方向键选择、reduced-motion、HTTP 503 提示及无浏览器运行时异常。浏览器截图在系统临时目录 `gymbook-1440.png`、`gymbook-390.png`，未放入仓库。

API 采集范围及快照新鲜度仍由后端控制；此改动不修改后端或采集配置。
