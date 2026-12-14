# OpenRead

**自部署的电子书阅读器**

OpenRead 基于 [Readest](https://github.com/readest/readest)，部署在自己的 Cloudflare Workers 上，书籍和阅读数据存进自己的私有 R2 桶。不用注册 Readest 账号，也不用配置 WebDAV 或订阅官方服务。本项目只维护 Web 和 PWA，不提供原生客户端。

## 可以做什么

- 在浏览器阅读 EPUB、PDF 或导入 TXT，也可以添加到主屏幕，当作 PWA 使用。TXT 会转换成可阅读的 EPUB。
- **单本上传上限为 100 MB（100,000,000 字节）**，与 [Cloudflare 免费版的单次请求上限](https://developers.cloudflare.com/workers/platform/limits/#request-limits)一致。导入时会检查原文件大小，TXT 转为 EPUB 后会再次检查。批量导入会跳过超限文件，其余书籍继续导入。已有书籍的阅读和下载不受此限制。
- 上传后，书架、阅读进度和笔记会在同一站点的设备间后台同步。已缓存的书可以离线阅读。
- 点书架右上角的「用量」查看当前占用。点「刷新」后，书籍按占用从大到小显示。免费容量上限仅作提醒，实际额度以 Cloudflare 为准。

## 部署教程

准备好 GitHub 账号和已开通 R2 的 Cloudflare 账号。首次开通 R2 时，Cloudflare 可能会要求填写付款信息。使用默认配置时，全程可以在浏览器里完成，无需在电脑上安装开发工具。

已有站点请直接看[如何更新](#如何更新)，保留原来的 Worker 和存储桶。

### 1. Fork 仓库

打开 [Fork OpenRead](https://github.com/inkzer0/OpenRead/fork)，选择自己的 GitHub 账号，点击 **Create fork**。已有 Fork 可以跳过。

### 2. 创建私有 R2 存储桶

登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 **R2 对象存储 → 创建存储桶**。名称填写 `openread-library`，位置和存储类别使用默认值。

保持公开访问关闭。Worker 通过绑定读写书库，无需创建 R2 API 密钥。

### 3. 连接 GitHub 并部署

在同一个 Cloudflare 账号下打开 [Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)，选择 **创建应用程序 → 导入现有仓库 → GitHub**。按提示授权，选择**自己账号下的 OpenRead 仓库**。

| 字段 | 填写内容 |
| --- | --- |
| Worker 名称 | `openread` |
| 生产分支 | `main` |
| 根目录 | `/`（仓库根目录） |
| 构建命令 | **留空** |
| 部署命令 | `npx wrangler deploy` |

在 **构建变量和机密** 中添加以下变量，然后点击 **部署**。

| 类型 | 变量名 | 值 |
| --- | --- | --- |
| 纯文本 | `SKIP_DEPENDENCY_INSTALL` | `true` |

这个变量让 Cloudflare 跳过默认的依赖安装。部署时，Wrangler 会按 [wrangler.toml](wrangler.toml) 里的 `[build]` 配置准备源码、安装网页版所需的依赖并构建网站，所以构建命令留空即可。

如果创建时看不到变量入口，先创建 Worker，再进入 **设置 → 构建 → 构建变量和机密** 添加变量，保存后重试构建。

部署成功后，在 Worker 的 **绑定** 页面确认 `BUCKET` 指向 `openread-library`。仓库已配置自动绑定，无需重复添加。

### 4. 设置访问密钥

站点默认锁定。打开 Worker 的 **设置 → 变量和机密 → 添加**，按下表填写并保存部署。

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Secret（机密） | `OPENREAD_SITE_KEY` | 自己生成的随机密钥 |

密钥长度为 24～128 个字符，只能使用英文字母、数字、下划线和连字符。建议用密码管理器生成并保存至少 32 位的随机密钥。也可以在装有 OpenSSL 的电脑上运行 `openssl rand -hex 24`，生成 48 位密钥。

> [!IMPORTANT]
> `OPENREAD_SITE_KEY` 是 Worker 运行时读取的机密。请勿将它填入上一步的构建变量、写进仓库或发到公开渠道。同一站点共用一个书架，持有密钥的人都能访问。

### 5. 首次访问

从 Worker 的 **概览** 打开 `workers.dev` 地址，输入访问密钥，点击 **解锁书库**。添加到主屏幕后，打开 PWA 也可以直接输入密钥。

也可以用下面的链接自动解锁。请替换域名和密钥，并妥善保管完整链接。

```text
https://openread.example.workers.dev/#key=你的访问密钥
```

页面会在验证前从地址栏移除密钥。验证成功后进入书库，会话有效期为 7 天。换设备或会话过期后，可再次输入密钥或打开完整链接。

## 配置说明

使用默认名称时，无需修改 [wrangler.toml](wrangler.toml)。

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `name` | `openread` | Worker 名称 |
| `bucket_name` | `openread-library` | `BUCKET` 绑定的私有 R2 存储桶 |
| `assets.directory` | `./apps/readest-app/out` | `ASSETS` 提供的网页静态文件 |
| `OPENREAD_UNLOCK_LIMIT` | 每 60 秒 10 次 | 限制解锁请求频率 |

<details>
<summary>自定义 Worker 名称、存储桶或域名</summary>

如果使用其他名称，请在部署前修改自己仓库根目录的 `wrangler.toml`，让顶层的 `name` 和 `[[r2_buckets]]` 下的 `bucket_name` 与实际资源一致。保留绑定名 `BUCKET`。

如需自定义域名，在 Worker 的 **设置 → 域和路由** 添加自定义域。绑定生效后，用新域名重新打开带密钥的链接。

</details>

## 如何更新

### 自动更新（推荐）

在直接从 `inkzer0/OpenRead` Fork 的仓库里打开 **Actions**，按提示启用工作流。确认 [Sync OpenRead](.github/workflows/sync-fork.yml) 已启用即可，无需配置变量或个人访问令牌。已有 Fork 如果看不到工作流，请先手动更新一次。

工作流每天北京时间 03:17 左右将上游 `main` 的新提交合并到你的 `main` 分支。若 Cloudflare 已监听该分支并开启自动部署，同步后可在 Cloudflare 查看部署结果。

| 操作 | 在自己的 Fork 中选择 |
| --- | --- |
| 立即同步 | Actions → Sync OpenRead → Run workflow → 选择 `main` |
| 关闭自动同步 | Actions → Sync OpenRead → ⋯ → Disable workflow |
| 重新开启 | Actions → Sync OpenRead → Enable workflow |

遇到合并冲突时，同步会停止，不会强制覆盖你的修改。若权限不足或分支保护阻止更新，请查看 Actions 日志并手动合并。公共仓库连续 60 天没有活动时，GitHub 可能暂停定时工作流，可按上表重新开启。

### 手动更新

1. 打开自己的 GitHub 仓库，点击 **Sync fork → Update branch**。如果改过 `wrangler.toml`，合并时保留自己的 Worker 名称和存储桶名称。
2. 已开启自动部署的 Worker 会随生产分支更新。若未开启，请在 Cloudflare 手动触发新构建。
3. 部署完成后，在站点的 **关于 → 获取此部署的源码** 核对提交，并确认原书架可以正常打开。

项目随 Git 仓库更新，不使用独立发行版版本号。更新前建议备份重要数据，回滚 Worker 不会回滚 R2 中的数据。

## 本地构建

<details>
<summary>在本地构建和测试 Web / PWA</summary>

准备 Git、Node.js 24 和仓库指定的 pnpm 版本。无需 Rust、Android SDK 或 Xcode。

```sh
git clone https://github.com/inkzer0/OpenRead.git
cd OpenRead
npm install -g pnpm@11.1.1
node scripts/prepare-openread-sources.mjs
pnpm --filter @readest/readest-app... install --frozen-lockfile
pnpm --filter @readest/readest-app build:openread
```

构建产物位于 `apps/readest-app/out`。构建成功后，可运行以下测试。浏览器测试使用本地模拟桶，不会读写线上书库。

```sh
node --test cloudflare/*.test.mjs
pnpm --filter @readest/readest-app exec playwright install chromium
node scripts/test-openread.mjs
```

如需完整工作区的开发依赖，运行 `pnpm install --frozen-lockfile`。检查网页代码可运行 `pnpm --filter @readest/readest-app lint`。

</details>

## 常见问题

<details>
<summary>Cloudflare 找不到仓库，或部署时提示找不到静态文件怎么办？</summary>

找不到仓库时，检查 Cloudflare 的 GitHub 应用是否获准访问自己的 Fork。缺少静态文件时，先确认仓库、生产分支和根目录，再查看构建日志中最早出现的错误，检查源码准备、依赖安装和网页构建是否成功。

</details>

<details>
<summary>设置了密钥，为什么仍然无法解锁？</summary>

确认 `OPENREAD_SITE_KEY` 保存到了当前 Worker 的运行时机密中，且已部署生效。检查密钥长度和字符范围，再手动输入或用包含 `/#key=` 的完整链接打开站点。更换密钥后，请使用新密钥重新解锁。

</details>

<details>
<summary>更新后书架突然变空怎么办？</summary>

先不要重复导入。确认访问的是原来的 Worker，再检查 `BUCKET` 是否仍指向原来的 R2 存储桶。新建的空桶不会自动继承旧桶里的书籍。

</details>

## 数据与备份

- **离线阅读：** 在要使用的浏览器或已安装的 PWA 里，先联网打开需要离线读的书，等它加载完再离线。别的浏览器或设备上的缓存不会跟过去，未缓存的书仍要联网。清除站点数据会移除本地缓存、未补传任务和设备偏好。
- **上传中断：** 同一浏览器恢复联网可继续补传。在书架的「导入 → 待上传」可查看状态、手动重试和保存待传副本。TXT 等已转换的格式保存的是待传版本，不一定是最初选中的文件。取消只移除这个浏览器的待传副本，不删除云端文件。
- **删除和用量：** 从书架移除后，云端文件仍可能占空间。用量页会区分书架书籍、已移除书籍及其他文件；大桶扫描未完成时会注明。免费容量上限只是提醒，不是本桶的硬上限或账户剩余额度。
- **升级和备份：** 升级应保留原 Worker 的私有桶绑定。若书架突然变空，先核对绑定，不要直接重复导入。重要书籍请自行保留正文和书架、阅读配置的备份；回滚 Worker 不会回滚桶内数据。已连接 Git 分支的 Worker 可能随分支推送自动部署。
- **常见错误：** 提示访问过期时，重新打开站点并输入密钥；提示元数据太大时，待传副本会保留，可先保存副本。更多规则见[书库维护与存储设计](docs/openread-r2-safety.md)；本地前后对比见[性能记录](docs/openread-web-metrics.md)。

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
