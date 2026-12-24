# 远程访问部署约定

Maxma 后端默认只监听 `127.0.0.1` 且只接受本机回环来源。远程访问（手机、另一台电脑、平板调用统一运行时入口）默认关闭。

## 安全边界（当前真实规则）

- `MAXMA_BUN_HOST`：后端监听地址，默认 `127.0.0.1`。要让局域网直连，需要显式设为 `0.0.0.0`（或在特定内网网卡 IP 上绑定）。
- `MAXMA_REMOTE_ACCESS`：`off`（默认）或 `on`。`off` 时来自非 loopback IP 的请求一律返回 `403 LOOPBACK_ONLY`（包括携带有效令牌的请求）。
- `MAXMA_ALLOWED_PUBLIC_HOSTS`：允许的主机名白名单（逗号分隔，支持 `maxma.example` 或 `maxma.example:8443`）。非 loopback 来源请求的 `Host` 头必须命中白名单，伪造 `localhost` 或未知域名返回 `403 HOST_NOT_ALLOWED`。
- `MAXMA_REMOTE_TOKEN_TTL_MS`：远程设备令牌有效期，默认 30 天。
- 设备令牌格式为 `maxma_rt_<64 hex>`，数据库只存 SHA-256 哈希，明文仅在配对兑换响应中返回一次。
- 一次性配对码为 128 bit 随机串，5 分钟有效且只能兑换一次；同一来源 IP 每分钟最多 5 次失败兑换，超限返回 `429`。
- 远程设备令牌权限：
  - 只能访问 `/api/runtime/` 下的运行时接口（其余 `/api/` 路径如删除会话、文件读取、Shell、配置读取、插件安装一律 `403`）。
  - `session_state` 与 `GET /state`、`GET /events` 需要 `runtime:read`。
  - `prompt` / `steer` / `cancel` / `deck_command` / `canvas_command` 及 presence 写入需要 `runtime:write`。
  - WebSocket `/ws/chat/:sessionId` 支持子协议 token 或 `Authorization: Bearer`，远程连接只能发送 `ping` 与（持 `runtime:write` 时）交互消息，会话事件流按 URL `sessionId` 隔离。
  - 设备令牌**不能**调用 `/api/auth/token` 换取本机全权 token，也不能管理配对码或设备吊销列表（这些管理接口仅本机回环可用）。
- 吊销设备立即生效：正在使用中的令牌在下一请求即返回 `401 REMOTE_TOKEN_REVOKED`。
- 审计：配对成功/失败/限流、令牌校验失败、吊销、Host 准入拒绝与 scope 越权均写入 `<dataDir>/api/data/audit_log.jsonl`（不记录明文令牌或配对码）。
- 远程鉴权不提供操作系统级网络沙箱；桌面面板内由模型发起的工具执行权限仍由既有权限/审批体系约束。

## 推荐接入方式

1. **私有网 / 组网工具（首选）**：使用 Tailscale、WireGuard 或 ZeroTier 把受信任设备接入同一私有网；或者在本机与远端之间建立 SSH 隧道：
   `ssh -L 8443:127.0.0.1:8000 user@maxma-host`。
2. **公网暴露（由部署者自行承担防火墙与访问控制责任）**：必须经反代终止 HTTPS，HTTP 明文跳只允许出现在私有网段或隧道内。公网防火墙只放行反代 443，不要直接暴露后端原始端口给公网。

## 反向代理示例（终止 TLS）

Caddy：

```caddyfile
maxma.example {
    reverse_proxy 127.0.0.1:8000 {
        header_up Host {host}
    }
}
```

Nginx：

```nginx
server {
    listen 443 ssl http2;
    server_name maxma.example;

    ssl_certificate     /etc/letsencrypt/live/maxma.example/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/maxma.example/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_buffering off;
    }
}
```

注意事项：

- `Host` 头必须透传为客户端访问的公网域名（上面配置已透传 `$host`），否则非 loopback 来源会因 `Host` 白名单不匹配而收到 403。
- `Upgrade` 与 `Connection` 头必须透传，否则 `/ws/chat/:sessionId` 握手失败；`RemoteRuntimeTransport` 断线后会自动重连并用 `/api/runtime/:id/events?after=&epoch=` 回放补齐缺口。
- 同机反代使后端看到的 `requestIP` 变成 `127.0.0.1`，此时 `Host` 白名单不触发（按 loopback 来源处理），但客户端只要携带的是 `maxma_rt_` 设备令牌，仍然按远程 Principal 与 scope 限制放行——本机主 token 同样只在持有它时有效，反代本身不会自动赋予调用方本机身份。
- 后端不信任客户端伪造的 `X-Forwarded-For` 头；若需按真实客户端 IP 限流与审计，请配合私有组网或网络层 ACL 部署。
