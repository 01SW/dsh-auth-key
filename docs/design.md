# dsh-auth-key 设计说明

> 状态：0.3.0（2026-12-28）。原网页登录基于 `@deepseek-ai/dsh@0.3.0-rc.2`，DSH Go 兼容登录在 `0.3.0-rc.4` 的隔离 WebServer 与 Gateway 上验证。

## 1. 目标

1. 完全取代 dsh 自带的 Web 鉴权：禁用官方启动 token 和远程连接登录，本插件成为唯一的认证 Provider。
2. 刚安装时不设置访问令牌：所有设备都可以直接打开 dsh；每个浏览器第一次打开时弹出一次可选提示，引导用户去设置页设置令牌。
3. 用户可以在 **设置 → 访问令牌** 中设置、更换和清除一个固定令牌；令牌持久化，重启 dsh 后仍生效。
4. 设置令牌后，无论本机还是其他设备，访问 dsh 页面都必须先输入正确令牌；未设置令牌时直接放行。
5. 不修改 dsh 上游源码，纯插件接入。

### 非目标

- 不提供多用户 / 权限分级——放行的身份就是 `owner`。
- 不提供 API `/connect`、多把令牌、设备管理或“记住我”长期登录。
- 不试图加密 HTTP 流量（需要 TLS 时使用 dsh 的 `--tls-cert` / `--tls-key` 或前置 TLS 反代）。
- 不实现登录限流。

## 2. 插件身份

| 项 | 值 |
|---|---|
| npm 包名 | `dsh-auth-key` |
| Cordis 插件 id | `auth-key` |
| Host 入口 | `lib/index.js`（ESM） |
| Client 入口 | `lib/client.js`（`window.__ModuleLoader__.load` 工厂，`./client` 导出） |
| Host `inject` | `connection`、`connection.authentication`、`credentials`；`webServer` 可选（`ctx.inject`） |
| Host export | `name`、`inject`、`apply`（不导出 `Config`，令牌通过设置页保存） |
| Client export | 工厂返回 `inject: ['slots', 'locale']` 与 `apply` |
| Client manifest | `dsh.client.platform: web`，依赖 `dsh-client-ui-settings`、`dsh-client-locale`、`dsh-client-ui-layout` |
| 凭据记录 | `<scope>/<id>` = `auth-key/token`，`kind: grant`，payload `{ version: 1, token }` |

`cordis.patch.yml` 做三件事：

```yaml
- id: authentication-token
  disabled: true
- id: remote-connection
  disabled: true
- insert:
    - id: auth-key
      name: dsh-auth-key
```

插件没有配置项；用户不需要编辑 profile patch。

## 3. 认证架构

### 3.1 认证 Provider

Host 启动时从 `ctx.credentials.readRecord('auth-key/token')` 读取令牌记录：

- 记录不存在 → 令牌未设置，Provider 对所有受保护请求返回常驻 owner Peer；
- 记录存在 → 校验格式并得到 `{ token, secret }`，Provider 只接受有效会话 Cookie 或 Bearer 令牌；
- 记录存在但格式无效 → 插件激活失败（抛错），保护路由按失败关闭处理。

Provider 的判定：

1. 令牌未设置 → 返回 owner Peer（包括本机和任何远程来源）。
2. 请求的 authority（HTTP 为 `Host`，HTTPS 为完整 origin）上有有效的 `dsh-key` 会话 Cookie → 返回 owner Peer。
3. 本机通道上的 `dsh-auth-key-go` Cookie 通过独立的受众与有效期检查 → 返回 owner Peer。
4. `Authorization: Bearer <token>` 与当前令牌常数时间相等 → 返回 owner Peer。
5. 否则返回 `undefined`；由于官方 Provider 已被禁用，最终由框架返回 `401`。

没有回环直通、没有 `allowCidrs`，也没有按来源 IP 的例外；令牌设置后本机同样需要登录。

插件监听 `credentials/record-updated`，当本插件记录被其他进程/外部编辑修改时重新加载状态；设置/清除接口自身写入后也会立即同步内存状态。

### 3.2 令牌存储

令牌不是配置项，也不通过环境变量读取。它保存在 dsh 的凭据存储中：

- 记录键：`auth-key/token`
- 记录内容（`grant`）：`{ version: 1, token }`
- 默认实现下落在 `$DSH_HOME/.credentials.yaml` 的 `records` 中，权限由凭据提供方维护（`0600`）。

选择凭据记录而不是配置的原因：

- 令牌是秘密，不应进入可同步、可展示的 profile 配置；
- dsh 的凭据服务提供写入互斥、外部更新通知与持久化；
- 插件不需要依赖 `@deepseek-ai/dsh-credentials` 的运行时模块——直接调用服务方法并使用约定键字符串。

凭据记录存在但无效时会报出可操作的错误，不会把损坏的记录静默当作“未设置”。

### 3.3 会话 Cookie

- 名称：`dsh-key`（不使用官方清理的 `dsh-auth-*` 前缀）
- 值：`v2.<base64url(payload)>.<base64url(hmac)>`
- payload：`{ version: 2, authority, issuedAt }`
- 签名密钥：`SHA-256("dsh-auth-key/session-cookie-signing/v2\0" || token)` 作为 HMAC-SHA256 密钥
- 属性：`Path=/; HttpOnly; SameSite=Strict`，HTTPS 监听时追加 `Secure`；**不写 `Max-Age` / `Expires`**，因此是浏览器会话 Cookie
- 校验：版本、HMAC、authority 匹配、`issuedAt <= now`

设计取舍：

- 不含服务端过期时间，浏览器关闭即丢弃；同一浏览器会话内可重复访问。
- 签名密钥由令牌派生，换成不同令牌后旧 Cookie 不再通过校验；复用旧令牌可能重新接受其签发的 Cookie。清除令牌会恢复免登录访问。
- 服务重启不改变签名密钥，所以同一浏览器会话内重启 dsh 不会掉登录；如果希望每次打开都重新输入，用户关闭浏览器会话即可。
- Cookie 版本从旧设计的 `v1` 升到 `v2`，且签名域分离字符串不同，因此 0.1.0 的长期 Cookie 不会被 0.2.0 接受。

#### DSH Go 的 SSH 兼容登录

`webserver/request` 在路由鉴权之前处理 `/` 和 `/index.html` 带 `token` 的请求，避免将含令牌的地址作为登录页来源。仅允许无 `Origin` 和 `Sec-Fetch-Site` 的 `GET /?token=…`，要求仅一个查询参数，令牌必须与当前固定令牌完全一致。未设置、错误、重复参数或尝试通过 `/index.html` 交换返回 `401`，不符合通道要求返回 `403`。成功返回 `303 Location: ./`；响应均不带请求内容并设置 `no-store` 和 `no-referrer`。

签发和使用均要求实际连接来自回环地址或同一 TCP 本地地址，并且 Host 为 `127.0.0.1:<实际监听端口>`，拒绝常见转发头。允许同地址是为兼容本机 systemd 回环 TCP 代理；不会因本机来源免除令牌验证。代理必须仅对本机开放，不能由此证明客户端已通过 SSH 认证。此机制依赖 DSH 传递实际 socket，缺少地址或端口时拒绝。

仅接受完整名称 `dsh-auth-key-go`，复用 v2 签名但将受众改为 `go:<authority>`，避免改名后与网页 Cookie 混用。客户端 `Max-Age` 和服务端有效期均为 30 天。令牌轮换影响后续请求和升级，不主动断开现有 WebSocket。

### 3.4 登录页

设置令牌后，未登录访问 `GET /` 或 `GET /index.html`（包括 `HEAD`）时，插件的 `webserver/request` 监听器在路由分发和认证之前返回登录页：

- 页面直接由 Host 生成，不依赖官方 `remote-connection` 的认证页面；
- 文案根据 `Accept-Language` 选择中文或英文；
- 表单 `POST` 到 `__auth-key/login`（相对地址，兼容反代路径前缀），字段名 `token`，`input type=password`；
- 页面不含脚本，内联样式，`Content-Security-Policy` 限制 `default-src 'none'`，允许内联样式和 `form-action 'self'`；
- 登录失败返回 `401` 并重新渲染登录页和错误提示，不设置 Cookie，不把输入写回页面；
- 登录成功返回 `303` 到 `../`，写入当前浏览器会话 Cookie。

**关键实现细节（实测发现）**：

1. 登录页响应不能发送 `Referrer-Policy: no-referrer`。Chromium 在这种页面上提交表单时会把 `Origin` 序列化为 `null`，而 dsh 的 Host/Origin 围栏会拒绝 `Origin: null`（返回 `403`）。因此登录页使用 `referrer-policy: same-origin`。页面 URL 本身不含令牌，POST body 也不在 URL 中。
2. 登录失败后页面位于 `/__auth-key/login`。如果表单仍用相对地址 `__auth-key/login`，会解析成 `/__auth-key/__auth-key/login`。失败页使用 `action="login"`，成功页从根路径使用 `action="__auth-key/login"`；反代前缀下两者都能解析到正确路径。

### 3.5 设置接口

以下路径为插件注册的精确路由（`webServer.register`），都位于 dsh 根路径下：

| 路径 | 方法 | auth 策略 | 行为 |
|---|---|---|---|
| `/__auth-key/state` | `GET` / `HEAD` | `required` | 返回 `{ configured: boolean }`；不返回令牌 |
| `/__auth-key/token` | `POST` | `required` | JSON `{ token }`；校验后写入凭据记录、更新内存状态，并为当前请求 authority 写入新会话 Cookie；返回 `{ configured: true }` |
| `/__auth-key/token` | `DELETE` | `required` | 删除凭据记录、清除内存状态并删除 Cookie；返回 `{ configured: false }` |
| `/__auth-key/login` | `POST` | `anonymous` | 表单登录；成功 `303` + 会话 Cookie，失败 `401` 登录页 |
| `/__auth-key/login` | `GET` / `HEAD` | `anonymous` | `303` 返回 `../`（避免把登录接口当页面打开） |

`required` 路由依赖 Provider 认证：令牌未设置时任何人都能访问（与“未设置即开放”一致）；设置令牌后需要当前会话 Cookie 或 Bearer。

写接口在获取请求 authority 失败、JSON 无效、令牌非法或凭据存储拒绝写入时返回对应的 JSON 错误（`400` / `413` / `500`）；错误信息不包含令牌。

`POST /__auth-key/token` 在保存新令牌后立即设置新 Cookie，因此设置页保存令牌后当前浏览器不会掉登录。

### 3.6 Client 插件

`lib/client.js` 不依赖 dsh Client 包，只通过模块表 `require('react')`。注册：

- `settings.section`（id `auth-key`，`locale: authKey`）：**访问令牌**设置页；
- `shell.overlay`（id `auth-key-warning`）：未设置令牌时的首次提示弹窗；
- 通过 `ctx.locale.register('authKey', { zh, en })` 注册中英文文案。

状态来源：组件挂载时 `GET __auth-key/state`，请求使用 `document.baseURI` 解析相对路径（兼容路径前缀 / 反代）。模块内有一个共享的 `statusStore`，设置页保存/清除后同步更新，警告弹窗也会随之关闭或隐藏。

设置页：

- 显示当前状态（已设置 / 未设置）；
- 密码输入框 + 保存按钮 → `POST __auth-key/token`；
- 已设置时显示清除按钮（`DELETE __auth-key/token`，先 `window.confirm` 确认）；
- 成功/失败反馈均为局部提示，不弹浏览器 alert。

警告弹窗：

- 仅在 `configured === false` 且当前浏览器 `localStorage` 没有 `dsh-auth-key.warning-dismissed.v1` 标记时显示；
- 使用原生 `<dialog>` + `showModal()`，带 `aria-modal`、标题关联、Esc 取消支持；
- “知道了”按钮写入 localStorage 并关闭；不强制用户设置令牌；
- 如果令牌通过其他标签页/设备设置为已配置，当前弹窗收到状态后隐藏（不写 dismissed 标记）。

### 3.7 启动入口

官方 token 插件被禁用后不再贡献登录 URL。本插件监听 `webserver/entry-url`，在没有同 origin/path 入口时追加 `{ label: 'dsh web', url: baseUrl, open: true }`。因此：

- 启动日志打印普通 URL，不含令牌；
- 自动打开浏览器时进入登录页（设置令牌时）或直接进入应用（未设置时）。

## 4. 官方鉴权为何要禁用

`ConnectionAuthentication.authenticate` 按注册顺序取第一个成功返回 Peer 的 Provider。仅设置本插件而不禁用官方插件时：

- 官方 `authentication-token` 仍会接受带随机启动 token 的 URL 和 `/connect`，任何人只要能读启动日志就能绕过固定令牌；
- 官方 `remote-connection` 仍提供二维码/配对登录。

因此本插件的 bundle patch 显式禁用这两行。它们都是 web-app bundle 中的行 id；如果在用户 patch 层重新启用，官方入口会回来并可能绕过固定令牌。

## 5. 安全分析

| 风险 | 说明 | 缓解 |
|---|---|---|
| 未设置令牌 | 任何能连到端口的人都拥有 owner 权限 | 首次打开弹窗提示；支持设置强随机令牌；端口不要暴露公网 |
| 令牌泄露 | 拿到令牌即 owner 权限 | 使用足够长的随机令牌；改用新的随机值，不要清除或复用泄露的令牌 |
| 明文传输 | HTTP 下登录表单、Cookie、Bearer 都可能被嗅探 | 仅可信网络使用；用 `--tls-cert` / `--tls-key` 或 TLS 反代；HTTPS 下 Cookie 带 `Secure` |
| 暴力尝试 | 登录接口没有速率限制 | 使用高熵令牌；目前不在本插件中实现限流（已知限制） |
| 会话 Cookie 持续 | 浏览器关闭前 Cookie 有效；被盗后可用到会话结束或令牌轮换 | `HttpOnly; SameSite=Strict`，不写持久化过期；清除/轮换令牌作废 |
| CSRF | 设置/清除令牌和登录都是同源写请求 | dsh 的 Host/Origin 围栏在路由前生效；登录页使用 `referrer-policy: same-origin` 保证 `Origin` 非 null；路由 `auth: required` |
| 登录页注入 | 页面由插件生成 | 静态文案与固定模板，不插入用户输入；CSP 限制 `default-src 'none'` |
| 凭据损坏 | 记录格式错误 | 激活失败并报明确错误（失败关闭），不会静默放开 |
| 用户误删记录 | 手动编辑凭据文件 | 记录缺失按未设置处理，可从设置页重新设置；README 给出恢复步骤 |
| 代理部署 | Host/Origin 围栏需要真实对外 authority | 按 dsh 方式配置 `--trusted-host` / `trustedHosts`；登录页表单使用相对路径支持前缀 |

## 6. 与官方鉴权的关系

- 官方 `authentication-token` 与 `remote-connection` 默认被禁用，本插件是唯一 Provider。
- 禁用后不再有：官方随机 token URL、`/connect`、二维码/私有登录链接、设备配对、远程连接设置页。固定令牌的 DSH Go 兼容登录由本插件单独处理。
- `deviceHub` 等基础设施仍在，但不再有远程登录入口。
- 本插件的登录 Cookie 不出现在远程连接设备列表里；可清除浏览器数据退出当前浏览器，或更换令牌阻止旧凭据建立新连接。

## 7. 兼容性

- 目标：`@deepseek-ai/dsh` `^0.3.0-rc.2`（验证版本 `0.3.0-rc.2`）。
- Node：满足 dsh 引擎要求（`^24.22.3 || >=26.13.1`）；实际验证 Node 26.15.0 和容器内 Node 24.23.0。
- 运行时无第三方依赖；使用 `credentials` 服务、`webServer` 路由/事件、`connection.authentication` Provider，以及 Client 的 slots/locale 服务。
- 升级 dsh 后应重新验证：官方行 id 是否仍为 `authentication-token` / `remote-connection`、`webserver/request` 与 `webserver/entry-url` 事件、`settings.section` / `shell.overlay` 插槽、`credentials` 记录 API。

## 8. 源码结构

```
dsh-auth-key/
├─ package.json          # name/version/exports/client manifest/engines.dsh
├─ cordis.patch.yml      # 禁用官方鉴权行并插入 auth-key
├─ lib/index.js          # Host：Provider、登录页、设置接口、入口 URL
├─ lib/core.js           # 令牌/Cookie/凭据记录纯函数
├─ lib/client.js         # Client：设置页、首次提示弹窗、中英文文案
├─ locale/en.json        # 插件管理页元数据
├─ locale/zh.json
├─ icon.svg
├─ test/                 # core / plugin / client 注册单元测试
├─ README.md
├─ CHANGELOG.md
└─ docs/design.md
```

## 9. 验证清单

- [x] 未设置令牌：`GET /` 直接 `200`（Host 进程、Docker 宿主机访问）
- [x] 未设置令牌：首次打开显示警告弹窗；关闭后刷新不再出现（Chromium）
- [x] 设置页保存令牌：返回 `200` + `Set-Cookie`，状态变为已设置，当前浏览器保持登录
- [x] 设置页清除令牌：确认后返回 `200`，删除凭据记录，恢复未设置状态
- [x] 设置令牌后访问 `/`：无 Cookie 进入登录页（`200`），错误令牌 `401`，正确令牌 `303` + 会话 Cookie
- [x] 登录页无 `Referrer-Policy: no-referrer`（`Origin` 非 null）；失败页表单 action 不重复路径
- [x] 设置令牌后无 Cookie 的受保护 API `/__auth-key/state` 返回 `401`
- [x] 旧 Cookie 在更换令牌后失效；旧 Bearer 失效；新会话 Cookie 可用
- [x] dsh 进程重启后凭据记录仍在、旧 Cookie 仍可用；无 Cookie 仍进入登录页
- [x] 令牌未设置时清除/不设置状态：`GET /` 直接 `200`；`/connect` 为 `404`
- [x] DSH Go 本机通道可用固定令牌换取专用 Cookie；拒绝错误令牌、跨主机请求、过期 Cookie 和错误受众
- [x] WebSocket `/api/remote.mux`：带 Cookie `101`，无 Cookie `401`（Host 与 Docker 端口映射）
- [x] 初始包 patch 中 `authentication-token`、`remote-connection` 行 `disabled: true`
- [x] 客户端 bundle 进入 web boot graph；Chromium 中设置页与警告弹窗实际渲染
- [x] 通过 `dsh plugin --profile web add` 在容器中安装并从宿主机访问成功

## 10. 已知限制与后续

1. 登录状态是浏览器会话 Cookie，不是每次页面加载都要求输入令牌；如需更强隔离，可后续增加会话过期时间配置。
2. 首次警告按浏览器 `localStorage` 记录，不同浏览器各提示一次；不是安装级别的一次性提示。
3. 没有单独的“退出当前浏览器”按钮；清除令牌不是退出操作，会恢复免登录访问。
4. 没有登录限流、没有多令牌/设备管理、不接入 `deviceHub`。
5. 官方 `remote-connection` 被禁用后，远程连接设置和设备配对不可用，这是“完全移除自带鉴权”的直接结果。
