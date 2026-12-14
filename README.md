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

### 一、手动构建

1. 在 GitHub fork [OpenRead](https://github.com/inkzer0/OpenRead)。已经 fork 的话，直接用自己的仓库。
2. 在 Cloudflare 开通 R2，创建私有桶 `openread-library`。升级已有站点时保留原桶，不要新建空桶替换它。
3. 打开 [Cloudflare Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)，选择「创建应用程序 → 从 GitHub 导入现有仓库」。授权 GitHub 后，选自己的 OpenRead fork 和 `main` 分支。新部署的 Worker 名用 `openread`，与 `wrangler.toml` 一致。
4. 按下表填写构建设置，然后点击部署。

   | 设置 | 值 |
   | --- | --- |
   | 根目录 | `/` |
   | 构建命令 | 留空 |
   | 部署命令 | `npx wrangler deploy` |
   | 构建变量 | 名称：`SKIP_DEPENDENCY_INSTALL`；值：`true` |

   这项只用于构建：跳过 Cloudflare 的自动依赖安装，由 OpenRead 的构建脚本安装。这里不填站点密钥。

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

1. 部署完成后，确认 Worker 已绑定 `BUCKET` 和 `ASSETS`。站点默认锁定。需要使用时，由部署者在 Worker 的「设置 → 变量和机密」新增 `OPENREAD_SITE_KEY`，类型选 **Secret（机密）**，值填自己生成的长随机密钥。这是站点运行时的设置，不是构建变量。不要把密钥写进仓库，也不要公开存储桶。
2. 首次在设备上打开 `https://你的站点/#key=你的密钥`。验证成功后，地址栏会移除密钥，浏览器会话有效期为 7 天。不要公开分享带密钥的链接；换密钥后，设备需要重新验证。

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
