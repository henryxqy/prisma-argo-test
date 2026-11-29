# 交付验证记录

日期：2026-11-29。此记录描述交付前的本地验证，不代表已在 Prisma 云端部署成功。

## 已通过

- Node.js v24.22.3、npm 11.19.1。
- `npm ci --offline --ignore-scripts --no-audit --no-fund` 成功：ZIP 内无第三方依赖的应用入口与根锁文件一致。
- 对 `index.js`、`src/checks.mjs`、`src/web.mjs` 和三个 `scripts/*.mjs` 执行 Node 语法检查成功。
- `npm test`：8 项通过、0 项失败。覆盖 HTTP 状态、单次任务、任务失败、跨站表单请求限制、真实子进程与超时终止、真实回环 HTTP、下载错误与大小限制、Xray ZIP 条目与 CRC 校验。
- 启动真实 `node index.js` 后，访问首页、`/healthz` 和 `/api/status` 成功，初始状态为 `idle`，未启动检测或隧道；验证后进程正常终止。
- 压缩包内容完整性检查成功，包含 `.github/workflows/prisma-deploy.yml`，不包含 `node_modules`、下载的二进制文件或个人密钥。

## 尚未验证

- 交付环境访问 npm registry 返回 HTTP 403，因此未安装 Prisma SDK，也未执行 Bun 完整打包或 Composer 云端部署。
- 尚未登录你的 Prisma 账号、创建项目或绑定 GitHub 仓库。
- 未在 Prisma 实例中执行 DNS、TCP 7844、cloudflared / Xray 版本检测。这些检测需要部署后手动点击网页的“开始检测”。
- 即使上述预检通过，也没有验证真实隧道认证、代理转发、WebSocket 源站、长期在线或休眠后恢复。

Prisma SDK 将由自带工作流在构建机器中安装并生成完整锁文件。首次实际构建可能仍需根据 SDK 或 Console 的当前接口调整，不能将此包视为已验证的生产部署包。
