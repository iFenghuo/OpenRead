# OpenRead

**自部署的电子书阅读器**

OpenRead 基于 [Readest](https://github.com/readest/readest)，部署在自己的 Cloudflare Workers 上，书籍和阅读数据存进自己的私有 R2 桶。不用注册 Readest 账号，也不用配置 WebDAV 或订阅官方服务。本项目只维护 Web 和 PWA，不提供原生客户端。

## 可以做什么

- 在浏览器阅读 EPUB、PDF，也可以添加到主屏幕，当作 PWA 使用。
- 上传后，书架、阅读进度和笔记会在同一站点的设备间后台同步。已缓存的书可以离线阅读。
- 点书架右上角的「用量」查看当前占用。点「刷新」后，书籍按占用从大到小显示。免费容量上限仅作提醒，实际额度以 Cloudflare 为准。

## 构建

新部署默认 Worker 名为 `openread`，私有 R2 桶名为 `openread-library`。升级已有站点时，沿用原 Worker 名及已绑定的桶，避免连到空书库。

### 一、一键构建

[![一键部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Finkzer0%2FOpenRead)

首次部署可以点此按钮。Cloudflare 会在你的 GitHub 账户下新建一份仓库并连接 Worker。已有 fork 的话，走下面的手动构建，避免重复建仓库。

### 二、手动构建

1. 在 [Cloudflare Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) 开通 R2，然后选择「创建应用程序 → 从 GitHub 导入现有仓库」，选已有 fork 和分支。
2. 按下表填写构建设置。一键构建时也请核对这些项。

   | 设置 | 值 |
   | --- | --- |
   | 根目录 | `/` |
   | 构建命令 | 留空 |
   | 部署命令 | `npx wrangler deploy` |
   | 构建变量 | `SKIP_DEPENDENCY_INSTALL=true` |

### 三、本地构建

```sh
git submodule update --init packages/foliate-js packages/simplecc-wasm packages/js-mdict packages/qcms apps/readest-app/src-tauri/plugins/tauri-plugin-turso
pnpm install --frozen-lockfile
pnpm --filter readest-app build:openread
```

## 首次访问

1. 部署后确认 Worker 已绑定 `BUCKET` 和 `ASSETS`。在 Worker 的 **Settings → Variables and Secrets** 新增 Secret `OPENREAD_SITE_KEY`。可用 `openssl rand -hex 24` 生成密钥。不要把密钥放进仓库或构建变量，也不要公开存储桶。
2. 首次在设备上打开 `https://你的站点/#key=你的密钥`。验证成功后，地址栏会移除密钥，浏览器会话有效期为 7 天。不要公开分享带密钥的链接；换密钥后，设备需要重新验证。

## 数据与备份

同一个站点共用一个书架，持有密钥的人都能访问。上传中断后，同一浏览器恢复联网可继续补传。清除站点数据会删除本地缓存和待传队列；从书架移除一本书，不会立即释放桶里的空间。重要书籍请保留原文件备份。

## 开源协议与源码

OpenRead 基于 [Readest](https://github.com/readest/readest) 修改，适配 Cloudflare Workers，修改日期：2026-12-13。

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
