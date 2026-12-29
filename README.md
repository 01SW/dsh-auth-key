# dsh-auth-key

**给 DeepSeek Harness（dsh）Web 的访问令牌鉴权插件。** 安装后取代 dsh 自带的启动 token / 远程连接鉴权：刚安装时不设置令牌，任何设备都能直接打开页面并弹出一次提示；在 dsh 设置里设置固定令牌后，无论本机还是其他设备，打开 dsh 都需要先输入正确的令牌。

> **0.3.0** 新增 DSH Go 的 SSH「已有 DSH」登录兼容。请从本地目录安装。未设置令牌时，能访问服务的人拥有 owner 权限，建议先在可信环境设置令牌。

## 行为

### 未设置令牌（刚安装的初始状态）

- 打开 `http://<host>:3080/` 和访问受保护 API 不需要登录。DSH Go 的令牌交换是例外：没有设置令牌就不会签发手机 Cookie。
- 每个浏览器第一次打开页面时会显示“尚未设置访问令牌”的弹窗，提示可以到 **设置 → 访问令牌** 设置一个固定令牌。弹窗只有一个“知道了”按钮，不强制设置；用户不设置也能继续使用。
- 关闭弹窗后，该浏览器不再显示此提示（记录在 `localStorage`）。换一个浏览器/设备首次打开时，如果仍处于未设置状态，会再提示一次。
- 如果此时已经有令牌（例如另一台设备刚设置过），则不会显示该提示。

### 设置令牌之后

- 本机和其他设备打开 `/` 或 `/index.html` 时，未登录会先进入“输入访问令牌”页面；输入正确令牌后进入 dsh，错误令牌返回 `401` 并停留在登录页。
- 登录成功后写入会话 Cookie `dsh-key`（`HttpOnly; SameSite=Strict; Path=/`，HTTPS 监听下带 `Secure`）。Cookie 不设置 `Max-Age` / `Expires`，因此**关闭浏览器会话后需要重新输入令牌**；同一浏览器会话内刷新、开新标签不需要重复输入。
- Cookie 的签名密钥由令牌派生，服务重启后同一浏览器会话内的 Cookie 仍有效。要撤销旧 Cookie，请改用**不同的新令牌**并且不要复用旧值；清除令牌会恢复免登录访问。
- API / CLI 客户端可以携带 `Authorization: Bearer <令牌>`。
- 令牌设置/更换/清除立即生效，不需要重启 dsh。设置或更换令牌时，当前浏览器会同时获得新令牌对应的 Cookie，不会被立即锁在外面。

### 在设置界面管理令牌

打开 dsh 左侧底部的账户菜单（`More` / “更多”）→ `Settings` / “设置” → **访问令牌 / Access token**。

- 页面显示当前状态：“已设置 / 未设置”，以及令牌输入框、`保存令牌`、`清除令牌`。
- `保存令牌`：保存新令牌（或替换旧令牌）。输入的令牌不会在页面、URL 或日志中回显；保存后当前浏览器自动保持登录。
- `清除令牌`：确认后删除令牌，所有浏览器恢复“未设置”状态，无需令牌即可访问。
- 令牌保存在 dsh 凭据存储的 `auth-key/token` 记录里（通常是 `$DSH_HOME/.credentials.yaml`），不写入配置文件，也不会由任何接口返回明文。
- 令牌会去掉首尾空白；不允许包含空白或控制字符；长度 1–1024 个字符。建议使用至少 16 个字符的随机字符串：

  ```bash
  openssl rand -hex 16   # 32 个十六进制字符
  # 或
  openssl rand -hex 32
  ```

### 通过 DSH Go 连接已有 DSH

1. 在电脑上的 **设置 → 访问令牌** 保存强随机令牌。不要把它粘贴到浏览器地址栏、终端命令或日志里。
2. 确保电脑的 SSH 服务可用，且 `127.0.0.1:<DSH 端口>` 能到达当前实例。若 DSH 仅绑定本机局域网 IP，可使用只监听回环地址、同端口转发至该 IP 的本机 TCP 代理。
3. 在手机 **设置 → 远程主机 → 添加 SSH 主机** 中填写电脑的地址、SSH 用户名、端口以及密码或私钥。选择 **已有 DSH**，填写远端 DSH 端口（例如 `3080`），**DSH 登录令牌** 填第 1 步的固定令牌本身，不加 `Bearer` 或 `token=`。核对 SSH 指纹后测试连接并保存。
4. 更换令牌后同步更新手机中保存的值。手机 Cookie 有效期为 30 天；已建立的连接不会由本插件主动断开。

[DSH Go 客户端](https://github.com/ccch1mneyyy/dsh-Go/blob/8d197d8a9f0f77bdcaf953cc5c05e514425a1032/packages/dsh_client/lib/src/connection.dart#L329-L350) 会在 SSH 隧道内通过 `GET /?token=…` 换取 `dsh-auth-key-go` Cookie。登录和 Cookie 使用都要求本机 TCP 来源、`Host: 127.0.0.1:<监听端口>`，不支持普通局域网直连或携带转发头的 HTTP 代理。该机制不能鉴别 SSH 本身，不要把本机代理对外开放，或记录带查询参数的请求。普通网页登录仍使用 POST 表单。

### dsh 自带鉴权已移除

插件的 bundle patch 会禁用 web profile 中原有的两行鉴权插件：

- `authentication-token`：启动时随机 token、`?token=` 登录链接、`dsh-auth-*` Cookie 和 `/connect`；
- `remote-connection`：二维码登录、私有登录链接、设备配对和「远程连接」设置。

因此安装后：

- `dsh web` 启动时只打印普通地址（不含 `?token=`），并照常尝试打开浏览器；
- 官方随机令牌不再有效；DSH Go 兼容入口只使用已设置的固定令牌，签发插件自己的 Cookie；
- `/connect` 不再提供；
- 本插件成为唯一的认证 Provider。插件激活失败时（例如凭据存储不可用）受保护路由会保持 `401`，不会退回匿名放行。

**不要在 profile patch 中重新启用这两行**，否则官方随机 token 会再次成为绕过固定令牌的入口。

## 安装

```bash
# 安装到 web profile（本地目录）
# dsh plugin 内部调用 pnpm，需确保 pnpm 在 PATH 中
dsh plugin --profile web add /path/to/dsh-auth-key

# 也可以在 Web 的 Plugins > Add plugin 中选择本目录
```

安装后不需要额外配置或环境变量，直接重启 dsh web 服务：

```bash
systemctl --user restart dsh-web.service
```

首次打开时令牌为空。如果要在另一台设备访问，按 dsh 原有方式以 `--host <本机局域网 IP>` 启动；`--host` 不接受 `0.0.0.0` 等通配地址。使用自定义域名或反向代理时，按 dsh 的 Host 信任围栏提供 `--trusted-host` / `trustedHosts`。

### 忘记令牌时恢复访问

停止 dsh，从 `$DSH_HOME/.credentials.yaml` 的 `records` 中删除 `auth-key/token` 这一条记录（保留其他记录，文件权限保持 `0600`），再重新启动 dsh。令牌恢复为未设置状态，之后可以从设置页重新设置。

## 测试与验证

- `node --test` 覆盖令牌记录、会话 Cookie、设置接口、登录页、令牌轮换、DSH Go 登录和来源限制。
- `DSH_INSTALL_DIR` 指向已安装的 `@deepseek-ai/dsh` 包目录时，还会加载该版本的 WebServer、Connection 和 Gateway，使用内存凭据与本机 TCP 转发验证登录、受保护 HTTP 请求、WebSocket 的 `$events` 就绪消息与令牌轮换。不设置此变量时跳过这项集成测试。
- Chromium 页面验证：首次未设置令牌时的警告弹窗、关闭后不再出现；设置页保存/清除令牌；新浏览器无 Cookie 时进入登录页并可用正确令牌进入。
- Docker（Node 24，`dsh plugin --profile web add` 安装）验证：从宿主机经端口映射访问容器内 dsh；未设置令牌可直接打开，设置令牌后需要登录，登录 Cookie 在重启后仍有效，清除后恢复开放。

## 兼容性与限制

- 目标：`@deepseek-ai/dsh` `>=0.3.0-rc.2 <0.5.0-0`（已在 `0.4.0-rc.1` 上通过全部 30 项测试，集成测试版本 `0.4.0-rc.1`）；Node 需满足 dsh 自身引擎要求。
- 插件运行时无第三方依赖，只使用 Node 内置模块和浏览器模块表中的 React；`webServer` 是可选注入。客户端部分通过 `settings.section` 和 `shell.overlay` 插槽提供设置页和提示弹窗。
- 网页登录使用浏览器会话 Cookie，同一浏览器会话内所有标签页共享。没有单独的“退出此浏览器”按钮；要退出当前浏览器，可删除该站点的 Cookie 并关闭相关页面。
- 首次提示按浏览器记录（`localStorage`），不是服务器全局只提示一次；不同浏览器会各自提示一次，直到各自关闭。
- 没有内置登录限流。请使用足够长的随机令牌，不要在公网暴露 dsh 端口；在不可信网络请使用 `--tls-cert` / `--tls-key` 或前置 TLS 反向代理。
- 令牌即 owner 权限（可执行命令、读写文件）。提示弹窗只是提醒，不是安全边界。

## 文档

- [docs/design.md](docs/design.md) —— 架构、接口、认证流程与验证细节
- [CHANGELOG.md](CHANGELOG.md) —— 变更记录

## License

[MIT](LICENSE)
