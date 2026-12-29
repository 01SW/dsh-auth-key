# Changelog

本项目的重要变更记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.3.1] - 2026-12-29

### Changed

- 兼容 `@deepseek-ai/dsh` `0.4.0-rc.1`：`engines.dsh` 放宽为 `>=0.3.0-rc.2 <0.5.0-0`。
- 在 `0.4.0-rc.1` 临时安装上重跑全部 30 项测试通过（含 DSH Go 集成测试）；客户端 `settings.section` / `shell.overlay` slot 在 0.4.0-rc.1 仍存在。

## [0.3.0] - 2026-12-28

### Added

- 支持 DSH Go 通过 SSH「已有 DSH」模式使用设置页的固定令牌登录。仅接受本机来源、回环 Host 的根路径请求，不启用官方随机令牌或 `/connect`。
- 新增独立的 `dsh-auth-key-go` Cookie，绑定访问地址及协议，30 天过期。更换令牌后，旧 Cookie 无法再发起受保护请求或建立 WebSocket。
- 新增登录边界测试和使用隔离 DSH WebServer、Connection、Gateway 的 HTTP / WebSocket 集成测试。

## [0.2.0] - 2026-12-17

### Added

- 完整的 Host 端访问令牌鉴权：令牌未设置时放行所有请求；设置后要求有效会话 Cookie 或 `Authorization: Bearer <令牌>`。
- 在 dsh 设置界面新增“访问令牌 / Access token”页（`settings.section`）：保存、更换、清除令牌。
- 客户端首次打开提示弹窗（`shell.overlay`）：令牌未设置时提示可前往设置页设置，不强制；每个浏览器记录一次关闭状态。
- 服务端登录页：令牌设置后未登录访问 `/` / `/index.html` 显示中英文登录表单，正确令牌写入会话 Cookie，错误令牌返回 `401`。
- 插件路由 `/__auth-key/state`（状态）与 `/__auth-key/token`（设置/更换/清除，认证后访问）。
- 令牌持久化到 dsh 凭据存储的记录 `auth-key/token`（`kind: grant`），不写入配置、不从接口返回明文。
- 会话 Cookie `dsh-key`（`v2`，HMAC 由令牌派生，`HttpOnly; SameSite=Strict; Path=/`，HTTPS 下加 `Secure`，不设置持久化过期）。
- bundle patch 禁用官方 `authentication-token` 与 `remote-connection` 行，移除启动随机 token、`?token=`、`/connect`、二维码/配对登录。
- 插件贡献普通启动 URL，`dsh web` 启动日志不再包含 `?token=`。
- 24 个 `node:test` 单元测试，覆盖 Host 认证、设置/登录接口、客户端注册等。
- 在真实 `dsh web`、Chromium 页面和 Node 24 Docker 容器中验证：首次警告弹窗、设置页保存/清除、登录页错误/正确令牌、会话 Cookie 重启存活、令牌轮换、WebSocket、清除后恢复开放及官方 `?token=` 入口失效。

### Changed

- 从 0.1.0 的“配置固定 key + 回环直通 + allowCidrs + 长期 Cookie”重设计为“设置页固定令牌 + 未设置即开放 + 会话 Cookie”。
- 登录方式从 `GET /?key=...` 改为 `POST /__auth-key/login` 表单登录，避免令牌出现在 URL 中。
- 修复/规避实现中发现的 dsh 行为：登录页不再发送 `Referrer-Policy: no-referrer`（否则 Chromium 表单 `Origin` 为 `null` 被 Host/Origin 围栏拒绝）；登录失败页使用相对的 `action="login"` 避免路径叠加。
- 凭据记录损坏时插件激活失败并给出错误；设置/清除失败返回 `500` 且不改变内存状态。

### Removed

- 配置项 `key`、`cookieMaxAgeDays`、`trustLoopback`、`allowCidrs` 及其环境变量 `DSH_AUTH_KEY` 读取逻辑。
- 本机回环直通和按来源 CIDR 的例外；设置令牌后本机同样需要登录。
- 长期会话 Cookie（`Max-Age` / `Expires`）与旧的 `v1` Cookie 格式。
- 兼容 0.1.0 的 `GET /?key=<KEY>` 登录入口。

## [0.1.0] - 2026-12-17

### Added

- 初始仓库与文档：README、设计说明、变更记录。
- 第一版固定密钥鉴权插件（Cordis id `auth-key`）：配置 `key`，支持回环直通、`?key=` 登录、长期 Cookie、`allowCidrs` 和 Bearer。
- 28 个单元测试；真实 `dsh web` 及 Docker 容器验证。
