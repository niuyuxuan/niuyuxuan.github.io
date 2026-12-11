---
title: Python 速查：Elasticsearch 常用代码片段
date: 2024-10-11
updated: 2026-12-11 16:50:00
categories:
  - 开发笔记
tags:
- python
- Elasticsearch
- 代码片段
---

做日志分析和规则运营时，反复要写的其实就是这几段：全量导出、建/删索引、拍平嵌套列表、批量写入、IP 网段归并。下面把它们整理成可直接复制的版本。

代码基于 **elasticsearch-py 8.x**；7.x 的差异（主要是 `source_includes` 要写成 `_source_includes`）在对应段落里注明。

## 1. 按 scroll 全量导出数据

`scroll` 适合“一次拉几十万条”的场景。注意两个坑：**用完要清 scroll 上下文**（否则占用 ES 资源），以及**不要在循环里无限累加内存**——量大时用生成器逐个产出。

```python
# coding=utf-8
from elasticsearch import Elasticsearch


class EsScroll:
    """按 scroll 方式把索引里的数据全量捞出来"""

    def __init__(self, hosts, index, query=None, source_fields=("message",)):
        self.client = Elasticsearch(hosts=hosts)
        self.index = index
        self.query = query or {"match_all": {}}
        self.source_fields = list(source_fields)
        self.scroll_id = None

    def first_query(self, size=1000, keepalive="1m"):
        resp = self.client.search(
            index=self.index,
            query=self.query,
            size=size,
            source_includes=self.source_fields,  # 7.x 写 _source_includes
            scroll=keepalive,
            request_timeout=200,
        )
        self.scroll_id = resp["_scroll_id"]
        return resp["hits"]["hits"]

    def scroll_query(self, keepalive="1m"):
        resp = self.client.scroll(
            scroll_id=self.scroll_id,
            scroll=keepalive,
            request_timeout=200,
        )
        self.scroll_id = resp["_scroll_id"]
        return resp["hits"]["hits"]

    def iter_docs(self, size=1000):
        docs = self.first_query(size=size)
        try:
            while docs:
                for doc in docs:
                    yield doc["_source"]
                docs = self.scroll_query()
        finally:
            # scroll 上下文不会自己过期，用完主动释放
            if self.scroll_id:
                self.client.clear_scroll(scroll_id=self.scroll_id)


if __name__ == "__main__":
    es = EsScroll(
        hosts=["https://es.example.com:9200"],
        index="logs-*",
        query={"range": {"@timestamp": {"gte": "now-1d"}}},
    )

    count = 0
    for source in es.iter_docs():
        print(source.get("message"))
        count += 1
    print("日志数量", count)
```

## 2. 创建与删除索引

```python
# coding=utf-8
from elasticsearch import Elasticsearch

es = Elasticsearch(hosts=["https://es.example.com:9200"])
index = "demo-index"

# 创建：单分片单副本，小索引够用
es.indices.create(
    index=index,
    settings={"number_of_shards": 1, "number_of_replicas": 1},
)

# 删除：加 ignore_unavailable，索引本来就不存在时不报错
es.indices.delete(index=index, ignore_unavailable=True)
```

## 3. 把多层嵌套列表拍平成一维字符串列表

日志里的 `message` 经常是“列表套列表”，用递归 `extend` 拍平；遇到 dict 之类非序列类型直接当叶子节点保留。

```python
def get_string_list(lst):
    """获取列表中的所有元素（递归拍平）"""
    result = []
    for item in lst:
        if isinstance(item, (list, tuple)):
            result.extend(get_string_list(item))
        else:
            result.append(item)
    return result


# >>> get_string_list([["a", "b"], ["c", ["d"]]])
# ['a', 'b', 'c', 'd']
```

## 4. 批量写入数据

`helpers.bulk` 会自己攒批、并发推送，比循环 `index()` 快一个数量级。`actions` 用生成器，几百万条也不会把内存吃满。

```python
# coding=utf-8
from elasticsearch import Elasticsearch, helpers


def bulk_upload(es, docs, index):
    """docs 是可迭代的 dict 序列；成功返回 (成功数, 失败列表)"""
    actions = (
        {
            "_index": index,
            "_source": doc,
        }
        for doc in docs
    )
    return helpers.bulk(es, actions, request_timeout=200)


if __name__ == "__main__":
    es = Elasticsearch(hosts=["https://es.example.com:9200"])
    docs = [{"@timestamp": "2026-12-11T10:00:00Z", "message": "hello"}]
    print(bulk_upload(es, docs, index="demo-index"))
```

## 5. 把 IP 与 /24 掩码组合成网段

判断“这个 IP 属于哪个 /24”是威胁情报归并里最常做的一步。不要手写字符串切割，用标准库 `ipaddress` 一次搞定，还能顺手校验格式。

```python
import ipaddress


def ip_with_mask24(ip: str) -> str:
    """10.0.0.7 -> 10.0.0.0/24；非法 IP 会抛 ValueError

    strict=False 表示允许主机位非零（10.0.0.7/24 不报错）
    """
    return str(ipaddress.ip_network(f"{ip}/24", strict=False))


if __name__ == "__main__":
    for ip in ["10.0.0.7", "192.168.1.255", "8.8.8.8"]:
        print(ip, "->", ip_with_mask24(ip))
    # 10.0.0.7 -> 10.0.0.0/24
    # 192.168.1.255 -> 192.168.1.0/24
    # 8.8.8.8 -> 8.8.8.0/24
```

如果需要把多个 IP 归并成尽量少的网段集合，可以套一层 `ipaddress.collapse_addresses`。注意它会**真的合并**相邻网段——两个相邻的 /24 会合成一个 /23：

```python
import ipaddress

nets = [ipaddress.ip_network(f"{ip}/24", strict=False)
        for ip in ["10.0.0.7", "10.0.0.9", "10.0.1.3"]]
print(list(ipaddress.collapse_addresses(nets)))
# [IPv4Network('10.0.0.0/23')]   ← 10.0.0.0/24 与 10.0.1.0/24 被合并
```

## 6. 一个安全提醒：别为了跑通就关证书校验

很多示例里会写 `verify_certs=False`，或者开头来一句 `warnings.filterwarnings('ignore')`。这两件事都会把真正的问题藏起来：**前者让中间人攻击成为可能，后者让你看不到连接退化、版本弃用等告警**。

自签证书或内网 CA 的正确做法是指定 CA，而不是关校验：

```python
from elasticsearch import Elasticsearch

es = Elasticsearch(
    hosts=["https://es.internal:9200"],
    ca_certs="/etc/ssl/certs/internal-ca.pem",  # 换成你自己的 CA
    basic_auth=("user", "password"),            # 8.x 写法；7.x 用 http_auth
)
```

只有在**完全隔离的实验环境**里、且明确知道自己要验证什么时，才临时关校验，并且不要提交进仓库。