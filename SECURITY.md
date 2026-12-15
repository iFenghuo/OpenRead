# OpenRead 安全说明

OpenRead 提供部署在 Cloudflare Workers 上的 Web 和 PWA 阅读器。项目随 Git 提交更新。请通过「关于 → 获取此部署的源码」确认正在运行的仓库和提交，报告问题时请注明该版本。

## 访问与数据

- 同一站点的密钥持有者共用一个书库。站点密钥用于访问控制，不能隔离不同读者的书籍或笔记。
- 将 `OPENREAD_SITE_KEY` 保存在 Worker 运行时机密中，并保持 R2 桶私有。不要在截图、工单或日志中公开带有 `#key=` 的链接。
- 如果密钥泄露，请尽快更换 Worker 机密并使新配置生效。旧会话将失效，已下载到设备上的副本仍可能保留。
- 离线书籍和待上传副本可能保存在浏览器中。清除站点数据前，请先保存待上传文件。升级或恢复前请阅读[书库维护与存储设计](docs/openread-r2-safety.md)。

## 私下报告安全问题

请勿在公开的 Issue、PR 或讨论中发布漏洞细节、真实密钥、Cookie、私有书籍或个人阅读记录。

先查看 [OpenRead 的安全页面](https://github.com/inkzer0/OpenRead/security)。如果有 **Report a vulnerability** 入口，可用它私下提交。若未开放，请通过 [OpenRead 维护者](https://github.com/inkzer0)公布的私密联系方式联系。若没有可用的私密渠道，请保留细节，等待维护者提供渠道。

报告中请注明受影响的提交、浏览器及系统版本、影响范围和最小复现步骤。请使用自己的测试部署、虚构数据和临时密钥复现。

如果问题来自独立部署的站点配置，请联系该站点的部署者。若确认上游 Readest 也受影响，请参考 [Readest 的安全政策](https://github.com/readest/readest/blob/main/SECURITY.md)协调报告。
