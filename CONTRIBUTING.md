# 参与 OpenRead

OpenRead 基于 [Readest](https://github.com/readest/readest)，维护部署在 Cloudflare Workers 上的 Web 和 PWA 版本。提交改动前，请阅读[行为准则](CODE_OF_CONDUCT.md)。涉及安全或隐私的问题，请先看[安全报告说明](SECURITY.md)。

## 本地开发

1. Fork [OpenRead](https://github.com/inkzer0/OpenRead)，从自己的 Fork 克隆仓库，在最新的 `main` 上创建分支。
2. 按 [README 的本地构建步骤](README.md#本地构建)准备子模块和依赖，构建 Web 版。只做网页开发无需安装原生客户端工具链。
3. 根据改动运行相关测试。涉及部署、访问密钥或书库同步时，在仓库根目录运行以下命令。浏览器测试需要先完成网页构建并安装 Playwright Chromium。

```sh
node --test cloudflare/*.test.mjs
node scripts/test-openread.mjs
```

请用模拟桶和测试书籍验证读写。提交前检查差异，避免包含真实密钥、带密钥的链接、个人阅读数据或本地环境配置。修改存储路径或同步格式时，请说明旧书库如何继续使用。

## 提交改动

向 [OpenRead 的 main 分支](https://github.com/inkzer0/OpenRead/pulls)提交 PR。说明遇到的问题、复现步骤、修改范围和测试结果。界面变化可附脱敏截图。

当前外部贡献者的 [PR 检查](.github/scripts/pr-gate.mjs)要求关联 Issue。仓库未启用 Issues 时，此检查可能阻止后续 CI 运行，需要维护者处理。请勿为满足检查而在 Readest 仓库创建 OpenRead 专属问题。

## Contributing with a coding agent

现有检查还会核对外部贡献者最后一个非合并提交中的代理和模型署名。使用编码代理时，请在提交信息末尾按实际使用情况填写。

```text
Co-Authored-By: <agent> (<model>) <email>
```

未使用编码代理时，请向维护者说明情况，不要填写虚假署名。

本指南改编自 [Readest 贡献指南](https://github.com/readest/readest/blob/main/CONTRIBUTING.md)，原指南参考了 [Cloudflare Wrangler 的贡献指南](https://github.com/cloudflare/wrangler2/blob/main/CONTRIBUTING.md)。
