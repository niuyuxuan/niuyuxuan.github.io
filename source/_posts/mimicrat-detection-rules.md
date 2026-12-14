---
title: 从研判笔记到能跑的规则：用 Sigma 与 EQL 落地 MIMICRAT 检测
date: 2026-12-14 17:40:00
author: Niu_yuxuan
postDesc: 上一篇给了 3 条 IOC，这一篇讲怎么把它变成三条真能跑的检测规则：从挑检测点的三条标准，到 Sigma 与 EQL 的逐行拆解，再到不碰真样本的验证方法。
tags:
- 检测工程
- Sigma
- EQL
- 威胁情报
categories:
- 安全分析
---

上一篇[《样本研判笔记：MIMICRAT》](/2026/12/mimicrat-sample-triage-note/)给了 3 条 IOC。这一篇讲下一步：怎么把它变成规则，以及为什么绝大多数新手在这一步会卡住。

## 一、为什么不能把 IOC 直接抄成黑名单

拿到 3 条 IOC，最直觉的动作是丢进黑名单，然后合上电脑。这个动作没错，但它有三个问题：

- **域名会过期**。攻击者换域名的成本接近零，很多投放域名只活几天。
- **IP 会误伤**。`45.13.212.250` 属于云厂商的地址段，同段上的其他 IP 可能是别人正常的业务。
- **换个变种就全废**。只需换一个前端域名，这三条 IOC 就一条都不剩。

能沉淀下来的不是“攻击者用了哪个域名”，而是“攻击者不得不做什么”。比如他要关掉 AMSI，就必须碰 `amsiInitFailed` 这个字段——这件事比域名稳定得多。这类稳定特征叫 **TTP**。

先把后面会反复出现的术语列清楚，新手卡壳多半卡在这些词上：

| 术语 | 含义 |
|------|------|
| IOC | 失陷指标，可观测的物证（哈希、域名、IP）。指向“某次攻击用过的具体物件”。 |
| TTP | 战术、技术与过程。描述“攻击者怎么做”，比 IOC 稳定得多。 |
| Sigma | 厂商中立的检测规则格式，用 YAML 写，再用 sigma-cli 等工具转成各家 SIEM 的查询。 |
| EQL | Elastic 的事件查询语言，在 Elasticsearch 和 Elastic Security 里可直接用。 |
| 日志源（logsource） | 规则该去哪类日志里找证据。写错这一项，规则永远不会响。 |
| 误报（False Positive） | 规则触发了，但实际情况并不恶意。误报率决定一条规则能不能活下来。 |
| AMSI | 反恶意软件扫描接口，Windows 提供的脚本内容扫描机制。 |
| ETW | Windows 事件跟踪，是脚本块日志和 EDR 采集的主要数据来源之一。 |
| 反射（Reflection） | .NET 在运行时读写类型和字段的能力。攻击者用它绕过检查，因为只改内存、不动文件。 |
| 脚本块日志 | PowerShell 的事件 ID 4104，记录脚本原文。不去开它，`ps_script` 类规则就是空跑。 |

## 二、挑检测点：三条标准

不是每个行为都值得写成规则。我的取舍标准就三条：

1. **稳定**：换个变种还在不在。改域名容易，“把监控关掉”这件事很难绕开。
2. **便宜**：日志是不是已经有了。要新买一个数据源才能跑的规则，通常排到队尾。
3. **可解释**：能不能对着告警说清“为什么这可疑”。说不清的规则，迟早被当噪音关掉。

按这三条，我从那条五段链里挑三个点：**防御规避**（关 AMSI/ETW）、**落地执行**（ProgramData 随机目录）、**外联**（伪装成统计接口的 C2）。

## 三、规则一：抓“主动关掉监控”

二阶段脚本用反射把 `m_enabled` 置 0、把 `amsiInitFailed` 置真。这两个动作有个共同点：一定会在脚本里留下 AMSI 的字段名和 ETW 提供者的类名。这就是可写的锚点。

```yaml
title: PowerShell 通过反射关闭 AMSI 与 ETW
id: 6e554ce0-412a-4888-bb1c-5a0ca443d117
status: experimental
description: 脚本中出现 .NET 反射调用，把 AMSI 的 amsiInitFailed 置真，或把 ETW Provider 的 m_enabled 置零
references:
  - https://www.elastic.co/security-labs/threat-command/mimicrat-custom-rat-mimics-c2-frameworks
author: Niu_yuxuan
date: 2026-12-14
tags:
  - attack.defense_evasion
  - attack.t1562.001
  - attack.t1562.002
logsource:
  product: windows
  category: ps_script
  definition: 必须开启 PowerShell 脚本块日志（事件 ID 4104）
detection:
  selection_amsi:
    ScriptBlockText|contains|all:
      - 'AmsiUtils'
      - 'amsiInitFailed'
  selection_etw:
    ScriptBlockText|contains|all:
      - 'PSEtwLogProvider'
      - 'm_enabled'
  condition: selection_amsi or selection_etw
falsepositives:
  - 红队与渗透测试工具的常规操作
  - 少数安全产品的兼容性脚本
level: high
```

逐段看，新手最需要理解的是这四个部分：

- **logsource**：`product` 和 `category` 决定去哪种日志里找。`ps_script` 对应脚本块日志，所以 `definition` 那句不是装饰，是前提说明。日志没开，规则写得再对也不会响。
- **selection**：同一个 selection 里的多个字段是 **AND** 关系；写成列表则是 **OR**。
- **三段式写法**：`ScriptBlockText|contains|all` 就是三段——字段名 + 修饰符 + 逻辑。`contains` 是“包含子串”，`all` 是“列表里每个值都要命中”。少了 `all` 就退化成“命中一个就算”，误报会明显变多。
- **condition**：组合各个 selection。这里用 `or`，因为两个动作任一发生都值得看。

还有一个新手常搞错的点：`falsepositives` **不会被转成查询**。它只是写给人看的备注，不会自动帮你过滤。要过滤得写 `filter` 并在 `condition` 里排除。

实际效果：正常软件几乎不会在脚本里同时出现 `PSEtwLogProvider` 和 `m_enabled`，所以这条规则误报很低，可以直接定 `high`。

## 四、规则二：抓“随机目录 + 落地执行”

载荷解压到 `%ProgramData%\knz_{随机}` 再执行。目录名是随机的，写不了死路径，但 `knz_` 这个前缀是稳定的。

```yaml
title: ProgramData 下 knz_ 随机目录执行可执行文件
id: d96d8984-dc50-4f14-bc2f-5d61b0c64a45
status: experimental
description: 进程映像位于 %ProgramData%\knz_{随机}\ 目录，该命名来自 ClickFix 链的二阶段解压
references:
  - https://www.elastic.co/security-labs/threat-command/mimicrat-custom-rat-mimics-c2-frameworks
author: Niu_yuxuan
date: 2026-12-14
tags:
  - attack.execution
  - attack.t1204.002
logsource:
  product: windows
  category: process_creation
detection:
  selection:
    Image|contains: '\ProgramData\knz_'
  condition: selection
falsepositives:
  - 理论上极低；命中后先查清该目录由哪个安装程序创建
level: high
```

三个要点：

- `category: process_creation` 依赖 Sysmon 事件 1，或安全日志 4688（4688 还得额外开命令行审计）。
- `Image` 是进程映像的完整路径。这里用 `contains` 而不是 `endswith`，因为文件名会变——`zbuild.exe` 只是这一批的名字，**目录前缀才是稳定特征**。
- 成本很低：一次进程创建事件就能判断，不用解析任何脚本内容。

它的局限也要说清楚：攻击者换个前缀（比如 `kbz_`）规则就失效。所以这条属于“低成本快速止血”，不是长期防线。

## 五、规则三：用 EQL 抓伪装成统计接口的外联

C2 走 HTTPS 443，URI 是 `/intake/organizations/events?channel=app`，看起来就是在调网站统计。网络层能依赖的，是这对 URI 的形状。

```eql
network where
  url.path in ("/intake/organizations/events", "/discover/pcversion/metrics")
```

拆开看：

- EQL 的结构是“事件类别 + `where` + 条件”。`network` 表示只在网络类事件里找。
- `in (...)` 是**精确匹配列表，区分大小写**。所以路径要写全，而且不要带 `?channel=app` 那一段——查询字符串通常不进 `url.path`。
- 字段名来自 **ECS**（Elastic Common Schema）。Elastic 的代理、Zeek、Suricata 集成会映射到 `url.path`；自己拼的日志如果只有 `message` 字段，就必须先做字段提取，否则规则永远不响。

想再收紧，可以叠加 UA。这个样本的 UA 里带 `Cortana`，正常浏览器不会这么写：

```eql
network where
  url.path in ("/intake/organizations/events", "/discover/pcversion/metrics")
  and user_agent.original : "*Cortana*"
```

注意运算符变了：`in` 精确匹配，`:` 是**不区分大小写的通配匹配**，要配 `*` 用。这是 EQL 最容易踩的坑——想精确比较就用 `in` 或 `==`，别指望 `:` 区分大小写。

还有一个上手就会撞上的报错：**字段不存在时 EQL 直接报错**。不确定某数据源有没有这个字段，就用 `?` 把字段标成可选：

```eql
network where ?url.path != null
```

字段不存在时按 `null` 处理，不会让整条查询失败。

为什么不用单看域名？因为前端是 CloudFront，`d15mawx0xveem1.cloudfront.net` 这类域名每天承载大量正常业务。单看域名要么误报爆炸，要么放过变种；URI 形状比域名稳定。

## 六、规则写完了，怎么验证（不用碰真样本）

这点值得单独说：**验证规则不需要运行恶意样本**。三种无害做法：

1. **文本回放**：把规则里的关键字符串（`m_enabled`、`PSEtwLogProvider`）拼进一个无害测试脚本，在隔离的测试机上跑，看规则是否命中。只许在隔离环境做，别在生产机试。
2. **造事件**：往测试索引写几条与真实日志结构一致的文档，跑 EQL 看是否命中。
3. **查历史**：上线前先拿 30 天历史数据跑一遍，看命中量。

第三条最重要，也最常被跳过。**命中 3 条和命中 3 万条，是完全不同的上线决定**。规则写完只是开始，第一天的命中量级才决定它能不能活。

## 七、结语

三条规则对应三种粒度：规则一抓“攻击者必须碰的字段”，最稳；规则二抓“这一批样本的落地习惯”，便宜但易失效；规则三抓“流量的形状”，要依赖数据质量。

新手最容易犯的错，是把规则当成一次性交付物。实际上规则是活的：要有命中量、要有人看误报、要跟着变种改。上一篇讲“一个样本长什么样”，这一篇讲“把它变成防守动作”——中间那段，就是检测工程。

> 规则参考：Elastic Security Labs（2026-02-19），[MIMICRAT: ClickFix Campaign Delivers Custom RAT via Compromised Legitimate Websites](https://www.elastic.co/security-labs/threat-command/mimicrat-custom-rat-mimics-c2-frameworks)；Sigma 规范见 [sigmahq.io](https://sigmahq.io/docs/basics/rules.html)，EQL 语法见 [Elastic 官方文档](https://www.elastic.co/docs/reference/query-languages/eql/eql-syntax)。本文未下载或运行任何样本。
