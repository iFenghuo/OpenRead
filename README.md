# OpenRead

**自部署的电子书阅读器**

OpenRead 基于 [Readest](https://github.com/readest/readest)，部署在自己的 Cloudflare Workers 上，书籍和阅读数据存进自己的私有 R2 桶。不用注册 Readest 账号，也不用配置 WebDAV 或订阅官方服务。本项目只维护 Web 和 PWA，不提供原生客户端。

## 可以做什么

- 在浏览器阅读 EPUB、PDF 或导入 TXT，也可以添加到主屏幕，当作 PWA 使用。TXT 会转换成可阅读的 EPUB。
- 上传后，书架、阅读进度和笔记会在同一站点的设备间后台同步。已缓存的书可以离线阅读。
- 点书架右上角的「用量」查看当前占用。点「刷新」后，书籍按占用从大到小显示。免费容量上限仅作提醒，实际额度以 Cloudflare 为准。

## 构建

本项目随 Git 仓库更新，不使用独立发行版版本号。可通过「关于 → 获取此部署的源码」查看当前部署对应的提交。

新部署默认 Worker 名为 `openread`，私有 R2 桶名为 `openread-library`。升级已有站点时，沿用原 Worker 名及已绑定的桶，避免连到空书库。

### 一、手动部署到 Cloudflare（从零开始）

**开始前：** 在浏览器里分别登录 GitHub 和 Cloudflare。下面以第一次部署为例，不用安装软件，也不用买域名。已有站点只想升级？保留现有 Worker 和 R2 桶，不要按新建流程重来。

#### 第 1 步：在 GitHub 复制一份 OpenRead

1. 打开 [OpenRead 原仓库](https://github.com/inkzer0/OpenRead)，点右上角 **Fork**。已经 fork 过的，直接打开自己那份仓库，跳到本步第 3 条。
2. 在 **Owner（所有者）** 里选自己的账号。仓库名保留 `OpenRead` 就行，然后点 **Create fork（创建 fork）**。
3. 确认打开的是**你自己的仓库**：左上角斜杠前是你的 GitHub 用户名，分支选 `main`，文件列表里有 `wrangler.toml`。下一步在 Cloudflare 要选的就是这份仓库。

#### 第 2 步：创建一个私有 R2 桶

1. 登录 Cloudflare，在左侧进入 **R2 对象存储（R2 Object Storage）**。第一次用 R2，先按 Cloudflare 的页面提示开通服务。
2. 点 **创建存储桶（Create bucket）**，名称填 `openread-library`，其余选项保持默认，然后创建。
3. 打开这个桶的设置，确认没有启用 **Public Development URL**，也没有绑定公开自定义域名。用户访问的是 Worker 的网址，不是存储桶的网址。

> 如果同一账号里已经有这个名字的桶，先核对是不是这套 OpenRead 的桶。不要清空或拿别的应用的桶来用。若自行改桶名，也要把自己 fork 根目录的 `wrangler.toml` 里的 `bucket_name` 改成同一个名字；绑定名 `BUCKET` 不改。

#### 第 3 步：让 Cloudflare 连接自己的 OpenRead 仓库

1. 打开 [Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)，点击 **创建应用程序（Create application）**，选择 **GitHub / 导入现有仓库（Import an existing repository）**。创建的是 **Worker**，不要选 Pages。
2. 如果跳到 GitHub，按提示授权 **Cloudflare Workers and Pages**。如果只授权部分仓库，记得勾上自己的 OpenRead fork。
3. 回到仓库列表，选 **你自己的 OpenRead fork**。如果列表里没有，先检查 GitHub 授权范围，不要选另一个仓库凑数。

#### 第 4 步：照表填写，然后部署

| 页面字段 | 填什么 |
| --- | --- |
| Worker 名称 / 项目名 | `openread`（必须与自己仓库根目录 `wrangler.toml` 的 `name` 一致） |
| 生产分支 | `main` |
| 根目录 | 仓库根目录 `/`；如果留空就代表根目录，保持默认即可 |
| 构建命令 | **留空**。仓库的 `wrangler.toml` 已经写好了构建步骤 |
| 部署命令 | `npx wrangler deploy` |
| 构建变量 | 新增一条普通变量：**名称** `SKIP_DEPENDENCY_INSTALL`，**值** `true` |

如果创建页面没显示构建变量，到这个 Worker 的 **设置 → 构建 → 构建变量和机密** 添加，再重试构建。这个变量只让 Cloudflare 跳过它自己的自动安装，依赖仍由项目脚本安装；这里不填站点密钥。

1. 核对表格里的设置，点 **部署（Deploy）**。等待构建结果显示 **成功（Success）**。如果显示失败，点开构建日志，按下表排查。
2. 回到这个 Worker 的 **概览（Overview）**，复制它的 `workers.dev` 网址。这是之后打开阅读器用的地址。
3. 点 Worker 的 **绑定（Bindings）**，确认有一条 **R2 存储桶**绑定：**变量名**是 `BUCKET`，**存储桶**是第 2 步建的 `openread-library`。桶由你手动创建，**绑定由部署时的 `wrangler.toml` 自动完成，不用点「添加绑定」**。如果没看到这条，先确认最新一次部署成功、连的是自己的 OpenRead 仓库，再核对配置里的 `binding` 和 `bucket_name`，修正后重新部署。
4. 确认绑定后就完成部署了。不用自己上传网页文件；如果暂时不设置访问密钥，站点会保持锁定。

#### 卡住了先看这里

| 看到什么 | 下一步 |
| --- | --- |
| 在 Cloudflare 里找不到自己的 fork | 检查 GitHub 账号和 Cloudflare GitHub App 的仓库授权，再回 Cloudflare 刷新列表 |
| 日志说 `Could not detect a directory containing static files` | 先看「设置 → 构建」连的是不是自己的 OpenRead fork 和 `main`，根目录是不是仓库根目录。不要先去找或上传静态文件 |
| 找不到 R2 桶，或书架突然空了 | 核对 Cloudflare 账号、`BUCKET` 绑定和 `wrangler.toml` 里的桶名；不要为了重试删除原桶或重复导入 |
| 构建显示成功，打开网页却提示 `OpenRead site key required` | 部署已完成，站点只是还没设置访问密钥。需要使用时，按下文「首次访问」设置 |

### 二、本地构建

使用 Node.js 24 和仓库锁定的 pnpm 版本。只构建 Web/PWA 不需要 Rust、Android SDK 或 Xcode。

```sh
node scripts/prepare-openread-sources.mjs
pnpm --filter @readest/readest-app... install --frozen-lockfile
pnpm --filter @readest/readest-app build:openread
```

产物在 `apps/readest-app/out`。要检查完整上游工作区的开发脚本，可改用
`pnpm install --frozen-lockfile` 安装全部工作区。本地验收可运行
`node --test cloudflare/*.test.mjs`、`pnpm --filter @readest/readest-app lint`，
以及构建后的 `node scripts/test-openread.mjs`（需要 Playwright Chromium，只使用模拟桶）。

## 首次访问

部署完成后，站点默认锁定。部署者需要打开阅读器时，自行设置站点密钥：

1. 在 Cloudflare 打开刚部署的 Worker，进入 **设置（Settings）→ 变量和机密（Variables and Secrets）→ 添加（Add）**。不要进「构建变量和机密」。
2. 类型选 **Secret（机密）**，名称填 `OPENREAD_SITE_KEY`，值填自己生成的长随机密钥。点击保存；如果页面要求部署这次设置变更，点 **Deploy** 使其生效。不要把密钥写进 GitHub。
3. 复制 Worker 概览里的站点地址，在末尾加上 `/#key=你的密钥`（已有末尾斜杠就不用再加）。例如 `https://openread.example.workers.dev/#key=替换成你自己的密钥`。在浏览器地址栏直接打开这个完整地址。
4. 看到书架，而且地址栏里的 `#key=…` 已经消失，就表示解锁成功。这个浏览器会记住访问状态 7 天。不要公开分享带密钥的链接；更换密钥后，每个设备都要重新解锁。

**想确认书真的存进了 R2？** 在书架导入一本小 EPUB 或 TXT，等上传完成。再换一个浏览器或开无痕窗口，用同样的方式解锁。能在新窗口看到并打开这本书，就不是只存在原浏览器里。

## 数据与备份

- **离线阅读：** 在要使用的浏览器或已安装的 PWA 里，先联网打开需要离线读的书，等它加载完再离线。别的浏览器或设备上的缓存不会跟过去，未缓存的书仍要联网。清除站点数据会移除本地缓存、未补传任务和设备偏好。
- **上传中断：** 同一浏览器恢复联网可继续补传。在书架的「导入 → 待上传」可查看状态、手动重试和保存待传副本。TXT 等已转换的格式保存的是待传版本，不一定是最初选中的文件。取消只移除这个浏览器的待传副本，不删除云端文件。
- **删除和用量：** 从书架移除后，云端文件仍可能占空间。用量页会区分书架书籍、已移除书籍及其他文件；大桶扫描未完成时会注明。免费容量上限只是提醒，不是本桶的硬上限或账户剩余额度。
- **升级和备份：** 升级应保留原 Worker 的私有桶绑定。若书架突然变空，先核对绑定，不要直接重复导入。重要书籍请自行保留正文和书架、阅读配置的备份；回滚 Worker 不会回滚桶内数据。已连接 Git 分支的 Worker 可能随分支推送自动部署。
- **常见错误：** 提示访问过期时，重新打开管理员提供的完整访问链接；提示元数据太大时，待传副本会保留，可先保存副本。更多规则见[书库维护与存储设计](docs/openread-r2-safety.md)；本地前后对比见[性能记录](docs/openread-web-metrics.md)。

同一个站点共用一个书架，持有密钥的人都能访问。

## 开源协议与源码

OpenRead 基于 [Readest](https://github.com/readest/readest) 修改，适配 Cloudflare Workers，修改日期：2026-12-14。

本项目保留上游版权声明和第三方许可，按 GNU Affero General Public License 第 3 版或更新版本（AGPL-3.0-or-later）发布。完整条款见 [LICENSE](LICENSE)。

**获取源码：** [OpenRead 源码仓库](https://github.com/inkzer0/OpenRead)。站点的「关于 → 获取此部署的源码」链接到构建时的 GitHub 仓库与提交。自行部署修改版时，请把对应源码发布到用户能免费下载的仓库，并检查该链接；若源码仓库与构建仓库不同，可用构建变量 `OPENREAD_SOURCE_REPOSITORY` 指定公开的 GitHub 源码仓库。源码包含构建和部署所需的脚本及子模块版本，不包含部署密钥、书库或阅读数据。

感谢 Readest、Foliate 及下列开源项目的维护者与贡献者。

<details>
<summary>依赖和字体致谢</summary>

The following libraries and frameworks are used in this software:

- [foliate-js](https://github.com/johnfactotum/foliate-js), which is MIT licensed.
- [zip.js](https://github.com/gildas-lormeau/zip.js), which is licensed under the BSD-3-Clause license.
- [fflate](https://github.com/101arrowz/fflate), which is MIT licensed.
- [PDF.js](https://github.com/mozilla/pdf.js), which is licensed under Apache License 2.0.
- [daisyUI](https://github.com/saadeghi/daisyui), which is MIT licensed.
- [marked](https://github.com/markedjs/marked), which is MIT licensed.
- [next.js](https://github.com/vercel/next.js), which is MIT licensed.
- [react-icons](https://github.com/react-icons/react-icons), which has various open-source licenses.
- [react](https://github.com/facebook/react), which is MIT licensed.
- [tauri](https://github.com/tauri-apps/tauri), which is MIT licensed.

The following fonts are utilized in this software, either bundled within the application or provided through web fonts:

[Bitter](https://fonts.google.com/specimen/Bitter), [Fira Code](https://fonts.google.com/specimen/Fira+Code), [Inter](https://fonts.google.com/specimen/Inter), [Literata](https://fonts.google.com/specimen/Literata), [Merriweather](https://fonts.google.com/specimen/Merriweather), [Noto Sans](https://fonts.google.com/specimen/Noto+Sans), [Roboto](https://fonts.google.com/specimen/Roboto), [LXGW WenKai](https://github.com/lxgw/LxgwWenKai), [MiSans](https://hyperos.mi.com/font/en/), [Source Han](https://github.com/adobe-fonts/source-han-sans/), [WenQuanYi Micro Hei](http://wenq.org/wqy2/)

We would also like to thank the [Web Chinese Fonts Plan](https://chinese-font.netlify.app) for offering open-source tools that enable the use of Chinese fonts on the web.

</details>
