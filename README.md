# dsh-auth-key

**给 DeepSeek Harness（dsh）Web 的访问令牌鉴权插件。** 安装后取代 dsh 自带的启动 token / 远程连接鉴权：刚安装时不设置令牌，任何设备都能直接打开页面并弹出一次提示；在 dsh 设置里设置固定令牌后，无论本机还是其他设备，打开 dsh 都需要先输入正确的令牌。

> **状态：0.2.0 已实现。** 在 `@deepseek-ai/dsh@0.3.0-rc.2` 上通过 24 个单元测试，并在真实 `dsh web` 进程、Chromium 页面和 Node 24 Docker 容器中完成验证。尚未发布到 npm，请从本地目录安装。

## 行为

### 未设置令牌（刚安装的初始状态）

- 所有请求直接放行，打开 `http://<host>:3080/` 不需要登录。
- 每个浏览器第一次打开页面时会显示“尚未设置访问令牌”的弹窗，提示可以到 **设置 → 访问令牌** 设置一个固定令牌。弹窗只有一个“知道了”按钮，不强制设置；用户不设置也能继续使用。
- 关闭弹窗后，该浏览器不再显示此提示（记录在 `localStorage`）。换一个浏览器/设备首次打开时，如果仍处于未设置状态，会再提示一次。
- 如果此时已经有令牌（例如另一台设备刚设置过），则不会显示该提示。

### 设置令牌之后

- 本机和其他设备打开 `/` 或 `/index.html` 时，未登录会先进入“输入访问令牌”页面；输入正确令牌后进入 dsh，错误令牌返回 `401` 并停留在登录页。
- 登录成功后写入会话 Cookie `dsh-key`（`HttpOnly; SameSite=Strict; Path=/`，HTTPS 监听下带 `Secure`）。Cookie 不设置 `Max-Age` / `Expires`，因此**关闭浏览器会话后需要重新输入令牌**；同一浏览器会话内刷新、开新标签不需要重复输入。
- Cookie 的 HMAC 密钥由令牌派生：服务重启后同一浏览器会话内的 Cookie 仍有效；**修改或清除令牌会使所有旧 Cookie 立即失效**。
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

### dsh 自带鉴权已移除

插件的 bundle patch 会禁用 web profile 中原有的两行鉴权插件：

- `authentication-token`：启动时随机 token、`?token=` 登录链接、`dsh-auth-*` Cookie 和 `/connect`；
- `remote-connection`：二维码登录、私有登录链接、设备配对和「远程连接」设置。

因此安装后：

- `dsh web` 启动时只打印普通地址（不含 `?token=`），并照常尝试打开浏览器；
- 访问 `/?token=...` 不再能换到官方 Cookie；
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

- 单元测试：`node --test`（24 个用例），覆盖令牌记录、会话 Cookie、设置接口、登录页、令牌轮换、清除令牌、重启存活、外部凭据更新、客户端插件注册等。
- 真实 `dsh web`（Node 26，独立 `DSH_HOME`）验证：未设置令牌时直接 `200`；设置令牌后未登录请求进入登录页；正确/错误令牌登录；旧 Cookie 失效；清除令牌后重新开放；WebSocket 升级带 Cookie 为 `101`、不带为 `401`；官方 `?token=` 无效、`/connect` 返回 `404`。
- Chromium 页面验证：首次未设置令牌时的警告弹窗、关闭后不再出现；设置页保存/清除令牌；新浏览器无 Cookie 时进入登录页并可用正确令牌进入。
- Docker（Node 24，`dsh plugin --profile web add` 安装）验证：从宿主机经端口映射访问容器内 dsh；未设置令牌可直接打开，设置令牌后需要登录，登录 Cookie 在重启后仍有效，清除后恢复开放。

## 兼容性与限制

- 目标：`@deepseek-ai/dsh` `^0.3.0-rc.2`（验证版本 `0.3.0-rc.2`）；Node 需满足 dsh 自身引擎要求。
- 插件运行时无第三方依赖，只使用 Node 内置模块和浏览器模块表中的 React；`webServer` 是可选注入。客户端部分通过 `settings.section` 和 `shell.overlay` 插槽提供设置页和提示弹窗。
- 登录状态是浏览器会话 Cookie，不是长期登陆；同一浏览器会话内所有标签页共享。没有单独的“退出此浏览器”按钮；清除令牌会结束所有浏览器会话。
- 首次提示按浏览器记录（`localStorage`），不是服务器全局只提示一次；不同浏览器会各自提示一次，直到各自关闭。
- 没有内置登录限流。请使用足够长的随机令牌，不要在公网暴露 dsh 端口；在不可信网络请使用 `--tls-cert` / `--tls-key` 或前置 TLS 反向代理。
- 令牌即 owner 权限（可执行命令、读写文件）。提示弹窗只是提醒，不是安全边界。

## 文档

- [docs/design.md](docs/design.md) —— 架构、接口、认证流程与验证细节
- [CHANGELOG.md](CHANGELOG.md) —— 变更记录

## License

[MIT](LICENSE)
