# Prisma 固定 Argo 隧道：持续运行版

基于你上传的 `prisma-argo-test` 已部署版本修改。保留 `appRoot('dunkirk')`、服务 `probe`、公开地址资源 `probePage`、新加坡区域、现有 GitHub 工作流和 Prisma / Effect 的固定依赖版本。

本版运行固定隧道 **VLESS + WebSocket + TLS**，已取消应用层运行时长限制。手动启动后持续运行；关闭管理页面不会停止隧道。手动停止、故障保护或实例终止时关闭子进程、清理临时凭据并释放后台保活。平台重启、重新部署和额度限制仍可能中断服务。

## 1. 更新现有 GitHub 仓库

收到的 `prisma-argo-fixed-update.zip` 是**更新包，不是独立新仓库**。

1. 解压，进入 `prisma-argo-fixed-update` 文件夹。
2. 打开你原来的 `henryxqy/prisma-argo-test` 仓库。
3. 点击 **Add file → Upload files**，把解压文件夹**里面的所有文件和子文件夹**拖入上传区。
4. 确认根目录是 `package.json`、`package-lock.json`、`module.ts`、`index.js`、`src`、`test` 等，不要额外套一层目录。
5. 提交到 `main`。新增内容会与原仓库合并；保留原有的 `scripts` 和其他文件。本次不修改 `.github`，因此无需再次上传隐藏文件夹。

`arktype 2.2.10` 原本已在上传版本的锁文件中，本次将它声明为直接依赖，用于 Composer 输入 schema。SDK 没有升级。请同时上传 `package.json` 和 `package-lock.json`。

## 2. 在 Prisma 设置四个生产环境变量

这些是**服务运行配置**，不是 GitHub Actions Secrets，也不是 Prisma 管理 API 的 `PRISMA_SERVICE_TOKEN`。

| 变量名 | 填写内容 |
| --- | --- |
| `ARGO_AUTH` | Cloudflare 固定隧道对应的完整 Tunnel Token；只填写 Token，不填整条安装命令 |
| `ARGO_DOMAIN` | 该隧道发布的域名，例如 `argo.example.com`，不带 `https://`、端口和路径 |
| `UUID` | 标准 UUID，用于节点认证；可以继续用你自己的 UUID |
| `ADMIN_KEY` | 自己设置的随机管理密钥，至少 24 位且不含空格；与 Tunnel Token 分开设置 |

进入 **Prisma Console → 当前项目 → Compute → Environment variables**，选择 **Production** 范围添加或更新上述值。Console 页面名称可能略有变化；确认是在当前 `dunkirk` 项目，而不是其他工作区或预览分支。

页面中“首次配置说明 → 生成 UUID 和管理密钥”可在你的浏览器本地生成后两项。生成值只显示在页面上，不会自动上传或保存；复制到平台并自行保存。

如果网页没有环境变量编辑入口，可以使用 Prisma CLI，在项目根目录登录、连接已有项目后，通过 CLI 设置。这里没有要求你使用 VPS，也不要求把 Token 发到聊天或放进 GitHub 源码。

修改平台变量**不会自动触发重新部署**。填好后，去 GitHub **Actions → Prisma Probe Deploy → Run workflow**，选择 `main`，重新运行一次。若该工作流的名称被平台改过，运行当前实际负责部署 Prisma 的那个工作流。

四项都可暂时不填：HTTP 页面仍然可以部署，页面会列出缺少项；变量未填齐或格式无效时不会启动隧道。Composer 通过 `variable()` / `variable.secret()` 将它们绑定到服务输入，服务通过 `service.input()` 读取。

### CLI 设置的可选方式

安装好项目依赖并登录 Prisma 后，下面的 Bash 命令逐项让你输入值，避免把值直接写在命令参数或命令历史中。`dunkirk` 必须是你现在已部署项目的名字。

```bash
npx prisma auth login
for name in ARGO_AUTH ARGO_DOMAIN UUID ADMIN_KEY; do
  read -r -s -p "$name: " value
  echo
  export "$name=$value"
  npx prisma project env add "$name" --project dunkirk --role production || break
  unset "$name" value
done
```

变量已存在时，使用 `project env update` 替代 `add`，不要重复创建。设置后仍需重新部署。CLI 命令用于有终端的电脑或服务器；没有终端时先使用 Console 的变量编辑页面。

## 3. 检查 Cloudflare 固定隧道

在 Cloudflare 对应隧道的 Published application / Public hostname 中，设置：

- Hostname：与 `ARGO_DOMAIN` 完全一致。
- Service 类型：**HTTP**。
- Service 地址：**`http://127.0.0.1:8001`**。

该 Token 必须属于绑定这个域名的隧道。`locahost` 是拼写错误；这里使用 IP 地址以避免本机名称解析问题。本包使用 Token 管理的固定隧道，公网路由规则由 Cloudflare 管理，不会用本地 URL 参数覆盖远程规则。

用于本轮测试的域名应路由到本次 Prisma 实例。同一隧道如果还有其他在线 connector，Cloudflare 可能把请求发到另一个源站：此时本包的“域名到本实例”检查会失败，而不会误报成功。可为本次测试创建独立隧道和域名，避免影响已有服务。

如果域名配置了 Cloudflare Access 等额外认证，节点客户端及自检请求也必须满足对应访问要求；本包没有实现 Access 登录流程。

## 4. 启动和查看结果

1. 重新部署完成后，打开你已有的 Prisma 服务网址。
2. 页面应变成“固定 Argo 隧道 · 持续运行”。如仍显示旧的兼容性预检页，检查部署是否用了最新 `main` 提交。
3. 在管理密钥框中填写你设置的 `ADMIN_KEY`，点击“验证管理密钥”。
4. 点击“启动隧道”。页面立即返回，后台下载固定版本的官方二进制文件、验证 Xray 配置并启动进程。
5. 等待四项状态：Xray 本机监听、Cloudflare 连接、域名到本实例、VLESS 实际转发。
6. 点击“显示节点和订阅”，复制 `vless://` 到客户端，或导入页面给出的订阅网址。也可以下载订阅文件。
7. 需要结束时点击“停止本实例隧道”。没有自动到期时间；重新部署或实例重建后，打开管理页面重新启动。
8. 如有失败，点击“下载运行报告”，提供报告或页面失败项。不要提供 Tunnel Token、管理密钥或节点订阅。

订阅在配置完整后即可生成，**生成订阅不代表节点已连通**。端到端检查通过后，仍建议在你的实际客户端验证。会话结束后，节点停止服务，订阅文件本身不会自动消失。

订阅网址的秘密路径由管理密钥和 UUID 确定；修改其中任何一个并重新部署后，需要更新客户端订阅网址。页面中的节点 URL 本身包含 UUID，请自行保管。

## 连接检查与恢复

- 只监听回环地址：本机 HTTP 转发 `8001`、Xray WS `3001`、cloudflared metrics `20241`；Prisma 公网 HTTP 端口继续由 `service.port()` 提供。
- cloudflared 固定使用 HTTP/2，Token 写入本轮私有目录中的 `0600` 文件，命令行只携带文件路径。
- Xray 启动前执行 `run -test -config`。节点采用 VLESS WS，TLS 在 Cloudflare 公网入口终止。
- 定期检查 Xray 实际监听和 cloudflared 的 `/ready`。不根据一条历史“Registered”日志永久判定在线。
- 子进程退出后指数退避重启。进程仍存在，但监听或连接连续 60 秒不健康，也会终止并重启；每种进程每轮最多重启 3 次，超限停止该轮。
- 域名验证使用每轮随机证明，确认真实公网请求回到这个实例及 `8001`，而不是其他网页。
- VLESS 转发检查通过公网 `wss://` 连接隧道，认证 UUID，再经 Xray 请求 `example.com:80`，验证返回的 HTTP 响应。每次检测有限时和大小限制。
- 本次 HTTP 测试目标失败、端口 80 被限制或 Cloudflare 额外拦截，可能造成最后一项失败；应结合其他三项和实际客户端结果排查。
- 连接恢复后重新验证域名与实际转发，不沿用退出前的成功状态。
- 手动停止或收到正常终止信号时终止子进程、关闭升级连接、清理临时文件。异常强制销毁整个实例时，平台负责回收进程；不能保证退出回调一定执行。

默认固定版本沿用你已经实际执行成功的版本：cloudflared `2026.11.2`、Xray `26.11.9`。仅从各自官方 GitHub Release 下载；下载有大小和超时限制，Xray ZIP 检查条目和 CRC，执行文件检查 ELF 格式。未实现发布者签名验证。WebSocket 在你此前的 Xray 日志中已有弃用提醒，本版使用它来验证现有客户端链路，不声称其为长期协议选择。

## Prisma 上线时的边界

Prisma Compute 的空闲实例会休眠。普通出站 Tunnel 流量是否能满足平台活跃条件、休眠后连接是否恢复，不能仅靠“二进制能执行”判断。

本版在启动请求内调用官方 `waitUntil(work)`，保活生命周期跟随实际运行会话，已取消额外的计时 AbortSignal。手动停止或会话故障退出后，运行 Promise 结束，保活随之释放；没有另外启动定时访问脚本。官方保活属于 best-effort，不能保证跨实例重建、跨部署持久化或永不掉线。持续保活会占用平台的运行资源与额度。会话结束后页面停止轮询。

Prisma 公网入口不接收本版的 WS 代理连接；外部客户端连接 Cloudflare，cloudflared 通过出站隧道接收流量，再连接容器内的 WS 服务。Prisma 公网入口仍仅提供 HTTP 管理页面。

如果页面里的实例 ID 变化，可能是平台更换/切换实例。管理密钥和订阅配置保持平台注入值，但会话和日志保存在各实例内存中；停止按钮只停止收到该请求的实例。每个实例独立运行，当前版本没有截止时间；如果平台出现多个实例，应从平台管理界面确认其他实例或服务是否仍在运行。

`/healthz` 只表示 HTTP 管理服务存活；`/readyz` 只有当前实例的本机监听、Cloudflare、域名和实际转发全部通过才返回 200。不要用 `/readyz` 取代部署的进程存活检查，否则未配置或未启动会话时会被当成容器故障。

## 本地验证与尚未完成的验证

`npm test` 可用 Node.js 24 运行，不依赖 Prisma 云账号；真实 native 测试需要 Linux x64 / arm64、出站网络、Cloudflare 配置及私有变量。

交付前完成的检查和限制记录在 `VALIDATION.md`。本包没有包含你的实际域名、Tunnel Token、UUID 或管理密钥；未替你部署、设置平台变量或启动真实固定隧道。此前版本已由你确认真实隧道可通；取消限时后的长期稳定性仍需实际观察。

## 官方资料

- [Composer 服务输入和平台变量](https://www.prisma.io/docs/composer/service-input)
- [Prisma 环境变量与重新部署](https://www.prisma.io/docs/compute/environment-variables)
- [有限后台任务保活](https://www.prisma.io/docs/compute/keeping-instances-awake)
- [Cloudflare Tunnel 运行参数](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/)
- [Cloudflare connector readiness](https://developers.cloudflare.com/tunnel/guides/kubernetes/)
- [Xray VLESS](https://xtls.github.io/en/config/inbounds/vless.html)
