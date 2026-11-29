# 交付验证记录

日期：2026-11-29。输入为用户上传的 `prisma-argo-test-main.zip`，输出为原仓库的增量更新包。

## 保留的已部署配置

- 保留 `dunkirk` 根模块、`probe` 服务、`probePage` 公开地址资源及新加坡区域。
- `.github/workflows/prisma-deploy.yml`、`prisma.config.ts` 和三个原有构建脚本与上传原件逐字节一致。
- 保留 Prisma Composer 0.40.0、Prisma CLI 8.0.0-rc.35、Compute 0.1.0-beta.0、Effect 4.1.4 及原有 overrides。
- 将原锁文件中已存在的 ArkType 2.2.10 声明为直接依赖，供官方输入 schema helper 使用；同时更新根 manifest 和锁文件。

## 本地已通过

- Node.js v24.22.3、npm 11.19.1。
- `npm install --package-lock-only --offline --ignore-scripts --no-audit --no-fund` 成功；manifest 与 lockfile 的根依赖、开发依赖和 engines 一致，固定直接依赖与对应包记录的版本一致。
- 对 14 个应用/脚本 JS、MJS、TS 文件执行 Node 语法检查成功；页面内的 JavaScript 也通过独立解析检查。语法检查不等于 TypeScript 类型检查。
- `npm test`：**20 项通过，0 项失败**。
- 真实本地 HTTP 管理页面、`/healthz`、`/api/status` 启动成功。未填私有变量时列出四个缺少项，管理页面正常，未启动隧道，匿名启动请求返回 401。
- 更新 ZIP 的内容与 CRC 检查通过；只包含新增或变化的文件，保留原上传包，不包含 node_modules、下载的二进制或真实个人密钥。

新增测试覆盖配置校验、恒定时间密钥比较、公开状态脱敏、订阅编码、VLESS 请求格式、管理动作认证及 TLS 终止后的请求处理。生命周期测试启动真实的 Node 子进程作为测试替身，验证退出后重启、进程存活但无监听时重启、每轮重启次数上限、固定截止时间、初始化期间取消，以及停止后端口和临时凭据回收。还测试真实本机 HTTP upgrade 转发和初始数据、域名证明失败、VLESS 响应分片及错误版本。

原预检逻辑的八项回归测试也包含在总数中。

## 尚未验证

- 本地 `npm ci --offline` 返回 `ENOTCACHED`，依赖 tarball 未全部缓存；当前环境的外部 registry 下载也受限。因此未完成本次完整 Prisma SDK 安装、Bun 打包或 Composer 图加载/类型校验。这些需由已有 GitHub Actions 在部署时验证。
- 生命周期测试中的 child、Cloudflare readiness 和域名校验部分使用明确的测试替身，**不代表已经连接真实 Cloudflare**。
- 未使用用户的真实域名、Tunnel Token、UUID 或管理密钥，未启动真实固定隧道，也未替用户修改远程 GitHub 仓库或平台变量。
- 实际公网 WSS、原生 Xray 的 VLESS 转发、Cloudflare Access 等额外规则、真实客户端、跨实例和长期在线需要用户配置后验证。
- 用户此前提供的九项 Prisma 预检全部通过，证明了该实例的原生执行和 TCP 基础条件；本次新加的认证、连接和实际转发仍是下一轮验证的对象。

程序在真实启动时会验证原生 Xray 配置；管理页面只有实际链路各项检查通过才报告 ready。每轮固定 15 分钟，不通过 HTTP 状态轮询续期。部署成功或订阅生成均不直接等于端到端可用。
