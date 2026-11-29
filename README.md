# Prisma Argo 兼容性预检包

这是为 **Prisma Compute** 准备的独立检测项目。先确认平台能否运行 cloudflared / Xray，再决定是否移植现有 Argo 程序。

**这个版本不会启动隧道，不生成节点订阅，不包含你的域名、Token、UUID，不修改现有 orkestr / Fly / Cloady 应用。检测通过也不等于 Argo 已能正常使用。**

## 通过 GitHub 网页上传

1. 解压 ZIP，进入其中的 `prisma-argo-probe` 文件夹。
2. 在 GitHub 新建仓库，例如 `prisma-argo-test`，分支使用 `main`。
3. 点击 **Add file → Upload files**，上传这个文件夹**里面的所有文件和子文件夹**。不要上传 ZIP 本身，也不要把外层文件夹套在仓库里。
4. 提交后，仓库首页应直接看到 `package.json`、`package-lock.json`、`module.ts`、`prisma.config.ts`、`src`、`scripts`、`test` 和 `.github`。
5. 根目录的 npm 锁文件是真实生成的有效文件，用来解决包管理器无法识别的问题。不要删除它，也不要再额外上传 Yarn / pnpm / Bun 的锁文件。

## 导入 Prisma

1. 在 Prisma Console 的新项目中选择这个**新仓库**，根目录使用仓库根目录（`.`）。
2. 允许 Prisma GitHub App 访问仓库。若 Console 创建了设置部署的 Pull Request，查看其中变更；已有的 `module.ts` 和 `prisma.config.ts` 是本包的 Composer 声明，应该保留。不要同时运行两份重复的部署工作流。
3. 本包已经带有 `.github/workflows/prisma-deploy.yml`，通过官方 OIDC 连接部署，不需要填写 Fly Token 或 Cloudflare Token。连接好项目后，在 GitHub **Actions → Prisma Probe Deploy → Run workflow** 启动一次。
4. 默认区域为 `ap-southeast-1`。如 Console 中选择其他区域，在**新仓库**的 `prisma.config.ts` 中同步修改；使用该平台当前支持的区域。
5. 构建命令使用 **`npm run build`**。Prisma 不使用 Dockerfile，也不直接运行 `npm start`；Composer 声明指向构建产生的 `dist/server.mjs`。
6. 部署日志必须出现实际的服务地址。仅有绿色 Actions、但日志出现 `skipped-no-credential`，表示仓库尚未与 Prisma 项目连接，未完成部署。

Prisma 的 SDK / Console 接口可能更新。若导入或构建失败，复制错误日志；这属于部署适配问题，尚不能据此认定 native 程序被禁止。不要把之前项目的 Token 填进日志。

## 部署后怎样检测

1. 打开 Prisma 分配的服务网址。
2. 点击页面的 **开始检测**，保持页面打开，通常需要 1–2 分钟。
3. 完成后点击 **下载检测报告**，保存 `prisma-argo-report.json`。
4. 将报告或失败项截图交给协助排查的人。

检测包含：

- 临时文件能否写入。
- 能否启动当前 runtime 的子进程。
- 能否监听本机端口并通过回环访问。
- `region1.v2.argotunnel.com` 和 `region2.v2.argotunnel.com` 的 DNS 解析。
- 到上述两个 Cloudflare 主机的出站 **TCP 7844** 连接。
- 从 Cloudflare 官方 GitHub 下载相应架构的 Linux cloudflared，执行 `--version`。
- 从 XTLS 官方 GitHub 下载 Xray ZIP，检查解压内容及 CRC，执行 `version`。

只支持 Linux x64 / arm64 的 native 检测。每份下载上限 96 MiB，单次下载最多等待 35 秒，版本命令最多 6 秒；超时子进程会被终止。每个实例最多启动一轮，后续点击返回已有结果，重启或换实例后才可重新检测。临时文件会在完成后清理。

检测任务使用短时 `waitUntil` 保活（最多 135 秒），结束后不继续占用保活接口。这里没有定时访问脚本或无限后台循环。检测仍会消耗平台的少量 CPU、内存和网络额度。

## 怎么解释结果

| 结果 | 含义 |
| --- | --- |
| 网页可访问 | 仅证明 HTTP 服务启动了 |
| 预检通过 | 本次实例中，文件、子进程、回环、DNS、TCP 和两个版本命令都通过 |
| native 下载 HTTP 403 / 超时 | 可能是官方 GitHub 下载链路或出站网络限制；还没实际执行该程序 |
| `EACCES` / `EPERM` | 检查临时目录的执行权限及平台对子进程的限制 |
| `ENOEXEC` / 缺少动态链接器 | 检查 CPU 架构、二进制格式及运行库 |
| TCP 7844 失败 | 当前测试无法建立隧道所需的 TCP 出站连接 |
| 报告各项通过 | **仍未验证** Cloudflare 握手、Token、代理转发、WebSocket 源站、长期在线或休眠后恢复 |

不会从网页接收任意主机、任意下载 URL、任意文件路径或任意 shell 命令；只访问代码中列明的官方目标。不要把本工具当成通用远程命令执行服务。

## 构建工具与锁文件说明

项目的本地 HTTP 服务、检测逻辑和测试只使用 Node/Bun 内置模块，根 `package.json` 没有第三方依赖，`package-lock.json` 与其一致，可用 `npm ci` 校验。

自带工作流先运行 `npm run prepare:prisma`，使用 npm 安装官方的 `@prisma/composer`、`@prisma/composer-prisma-cloud`、`@prisma/compute` 和 `prisma` 构建工具（`--save-dev --save-exact`）。这会在构建机器上更新 `package.json` 和 `package-lock.json`，使官方部署 Action 能发现本项目的 Prisma CLI，并用生成的完整锁文件执行 `npm ci`。随后 `npm run build` 由 Bun 将入口及 SDK 打包成单文件；单独执行构建也会先检查和安装这些工具。

安装发生在构建机器，不发生在运行中的 Compute 实例，也不会自动提交回 GitHub。每次新的构建机器首次准备工具时采用官方当前 `latest`，因此**ZIP 内没有锁定 SDK 的完整依赖树，不保证跨次构建可复现**；这是一份短期兼容性探针，成功适配后应另行提交生成的 SDK 版本和完整锁文件。不要把 ZIP 内的根锁文件理解成 SDK 的完整锁文件。保留自带工作流中的准备步骤；直接使用一份未经调整的默认工作流可能因缺少 Prisma CLI 声明而失败。

自带 GitHub workflow 会安装 Node 24 和 Bun，执行测试和构建，并调用官方 `prisma/cloud-deploy-action@v1`。本包不创建数据库，不使用其他项目的部署密钥。

## 本地预览（可选）

需要 Node.js 24.11+：

```bash
npm ci --ignore-scripts
npm test
npm start
```

访问 `http://localhost:3000`。本地结果只代表本地机器，不代表 Prisma。

要构建 Prisma 入口，需要可访问 npm 的网络和 Bun：

```bash
npm run build
```

## 已完成与未完成的验证

本包在交付前会运行本地 HTTP / 子进程超时 / 下载限制 / ZIP 校验等自动检查，并检查 ZIP 内容与 npm 锁文件。具体结果见 `VALIDATION.md`。

尚未登录你的 Prisma 账号、创建项目或进行真实云部署。交付环境访问 npm registry 受限，因此 Prisma SDK 安装、Bun 完整打包及 Composer 云端 API 兼容性需要在 GitHub Actions / Prisma 构建时验证。

## 官方资料

- [Prisma Composer 入门](https://www.prisma.io/docs/composer/getting-started)
- [Composer 服务公开 URL](https://www.prisma.io/docs/composer/deploying#make-a-service-public)
- [GitHub 自动部署](https://www.prisma.io/docs/compute/deploy-on-push)
- [有限后台任务保活](https://www.prisma.io/docs/compute/keeping-instances-awake)
- [Prisma 当前限制](https://www.prisma.io/docs/compute/limitations)
- [Cloudflare Tunnel 出站网络要求](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/)
