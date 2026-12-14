---
title: 样本研判笔记：MIMICRAT——把 C2 藏进“网站统计”的五段式链
date: 2026-12-14 16:05:00
author: Niu_yuxuan
postDesc: 一条 ClickFix 链，从两个被入侵的正经网站投递，五段之后落在自研远控 MIMICRAT 上。它最值得记的不是 22 条命令，而是 C2 把回连流量伪装成了网站统计接口。
tags:
- 恶意软件分析
- 威胁情报
- SOC
- ClickFix
categories:
- 安全分析
---

## 为什么记这个样本

2026 年 2 月，Elastic Security Labs 披露了一条 ClickFix 活动，终点是一个自研远控 **MIMICRAT**。多数分析盯着“22 条命令”“SOCKS5 隧道”，但真正该抄进研判笔记的是另一件事：**这条链的每一段都在伪装成正常 Web 流量**。

## 投递：两个正经网站，一次也没下载文件

入口是正规的 BIN 码校验站 `bincheck.io`——被入侵后注入 JS，从另一个被入侵的站点 `investonline.in/js/jq.php` 拉取脚本。后者是印度一家共同基金平台，脚本故意叫 `jq.php`，冒充 jQuery 混进页面既有资源。

拉下来的就是 ClickFix 老套路：假的 Cloudflare 人机验证页，让你按提示把命令粘进 Win+R。**全程没有任何文件落地下载**，浏览器下载防护完全插不上手。这个页面支持 17 种语言，按浏览器语言动态切换，受害者里既有美国的高校，也有中文用户。

注意这条链的分工：面向受害者的是一个站，投放脚本的是另一个站。单独查任何一个，都只是“一个被黑的正经网站”。这也是只盯钓鱼域名列表的防守方会漏的原因——投递页面挂在别人的正经站点上，黑名单里根本没有它。

## 五段链，两处最该记

第一段是一行压得极短的 PowerShell。它不写明文域名，而是拿一个种子字符串做切片和算术索引，运行时才拼出 `xMRi.neTwOrk`。这种混大小写的域名（第二个域名 `WexMrI.CC` 同样如此）是同一个操作者的习惯。顺带一个便宜的检索点：它连参数都写成 `-WInDo Min` 这种大小写混排，在命令行日志里非常不自然。

第二段下载回来的脚本，把**字符串全部改成算术表达式算出来的 ASCII**，静态看就是一堆数字。它的动作顺序值得背下来：先反射把 `m_enabled` 置 0 打掉 ETW，再设 `amsiInitFailed` 为真关掉 AMSI 扫描，**还多做了一步**——用 `Marshal.Copy` 直接改 `ScanContent` 的方法指针，把检测函数指到空实现。前两步是烂大街的写法，第三步相对少见，说明作者不满足于“能过就行”。

之后 base64 的 ZIP 解到 `%ProgramData%\knz_{随机}` 并起 `zbuild.exe`（内置 Lua 5.4.7，XOR 解密后按非标准 base64 还原 shellcode，内存执行）；shellcode 带 Meterpreter 特征，负责反射加载 MIMICRAT。

## 难查在哪：网络层像分析请求

MIMICRAT 的配置全在 `.data` 段，C2 主机名经 RC4 加密，前端是 `d15mawx0xveem1.cloudfront.net`，443、10 秒心跳，RSA-1024 换密钥、AES 加密正文——都不稀奇。

稀奇的是它的 HTTP profile：上线走 `GET /intake/organizations/events?channel=app`，回传走 `POST /discover/pcversion/metrics?clientver=ds`；UA 里带 `Cortana`、`Edge/18.19045`，Cookie 是 `AFUAK`/`BLA`/`HFK`，Referer 指向 `google.com/?q=dj1`。

单看一条会话，这就是个在调统计接口的浏览器。检测若只写“访问 CloudFront 可疑”，误报会把你淹掉。

## 3 条 IOC

| 类型 | 值 | 说明 |
|------|-----|------|
| 域名 | `xMRi.neTwOrk`（解析到 `45.13.212.250`） | 一阶段下载 |
| 域名 | `d15mawx0xveem1.cloudfront.net` | RAT 的 C2 中继 |
| IP / 域名 | `23.227.202.114` / `www.ndibstersoft.com` | 后渗透 C2 |

**一条提醒**：`bincheck.io` 和 `investonline.in` 是受害站，别整域拉黑，要封就封 `investonline.in/js/jq.php` 这个路径。

拿到这三条先去 EDR 和代理日志里回溯：`ProgramData` 下 `knz_` 开头的随机子目录、以及那对统计接口 URI，往往比单看哈希更容易在存量主机里翻出东西。

## 结语

这个样本没有黑科技，行为全集中在隐藏和借壳：借两个正经网站的信任，借统计接口的形状，借 CloudFront 的干净 IP。带给研判人员的经验是，在看到关键参数`channel=app` 时，要注意统计异常流量，多问一句：**这台机器上，是谁在跑“网站统计”？**

> 出处：Elastic Security Labs（2026-02-19），[MIMICRAT: ClickFix Campaign Delivers Custom RAT via Compromised Legitimate Websites](https://www.elastic.co/security-labs/threat-command/mimicrat-custom-rat-mimics-c2-frameworks)。本文只做公开报告梳理，未下载或运行任何样本。

