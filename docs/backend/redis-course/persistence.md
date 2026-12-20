# 05 · 持久化

> 商品 42 原价 100 元。Redis 正在保存数据，服务端删除了旧商品缓存。保存完成后突然断电，只用这份快照重启，旧价格还会出现吗？

先假设只有一台 Redis，机器断电后磁盘完好。浏览器里，如果购物车只存在 JavaScript 变量中，刷新页面就会丢失。如果提前存到本地，下次打开就能读回来。Redis 的数据平常也放在内存里，持久化解决的就是重启时从哪里恢复的问题。与保存个人购物车相比，Redis 还要应对许多用户的持续写入，保存过程本身也可能拖慢请求。

## RDB 还原哪个时刻的数据

**RDB 保存某一时刻的数据快照。** 例如，后台快照在 10:00:00 开始，10:00:06 完成。商品缓存在 10:00:03 被删除。如果只靠这份快照恢复，且重启时原来的过期时间还没到，旧商品仍会出现。快照反映的是开始时的数据，文件写完的时间晚了六秒。快照还会记录键的绝对过期时刻。例如键在 10:01 到期，单机在 10:02 才恢复，这个键已经过期，重启不会重置它的 TTL。

```mermaid
%%{init: {'theme':'base', 'sequence':{'mirrorActors':false,'width':112,'actorMargin':32}, 'themeVariables': { 'primaryColor': '#f9fafb', 'primaryTextColor': '#1f2937', 'primaryBorderColor': '#9ca3af', 'lineColor': '#4b5563', 'actorBkg': '#f9fafb', 'actorTextColor': '#1f2937', 'actorLineColor': '#4b5563', 'signalColor': '#4b5563', 'signalTextColor': '#1f2937', 'labelBoxBkgColor': '#f9fafb', 'labelBoxBorderColor': '#9ca3af', 'labelTextColor': '#1f2937', 'loopTextColor': '#1f2937', 'noteBkgColor': '#fef3c7', 'noteTextColor': '#1f2937', 'noteBorderColor': '#9ca3af' }}}%%
sequenceDiagram
    participant A as Redis 主进程
    participant B as 快照子进程
    participant C as 磁盘
    rect rgb(248, 250, 252)
        A->>B: 10时00分00秒 创建子进程，此时价格为 100 元
        A->>A: 03秒 删除商品缓存
        B->>C: 06秒 写完起始时刻的快照，仍有 100 元
    end
```

在 Linux 上，Redis 做后台快照时通过 `fork` 创建子进程。父子进程起初共享内存页。父进程继续处理写请求，操作系统在页面被修改时才复制相应的页，让子进程仍能读到旧内容。这叫**写时复制**。创建子进程本身可能让主线程短暂停顿。快照时间越长、期间改动的页面越多，额外的内存开销也可能越大。[Redis 对后台持久化延迟的说明](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/)

## AOF 里的写入何时能抵御断电

**AOF 追加记录写操作。** 重启时 Redis 重放记录来重建状态。操作系统收到写入后，数据可能还在内存里。Redis 可以用 `fsync` 要求操作系统把数据同步到存储设备，这一步常叫刷盘。

| AOF 刷盘策略 | 收到成功回复后突然断电，可能发生什么？ |
| --- | --- |
| `always` | 正常情况下，Redis 在回复前完成这批写入的刷盘，写请求要承担等待成本 |
| `everysec` | 通常每秒刷盘，可能丢掉最近约一秒的写入。磁盘卡顿时不能把一秒当成硬上限 |
| `no` | 由操作系统决定何时刷盘，丢失窗口取决于系统行为 |

一个计数器从零累加一万次，恢复时只需要知道结果是一万。**AOF 重写**就利用这个原理，从当前数据生成新的基础文件，减少恢复时要重放的操作。Redis 7.0 起采用多文件 AOF。重写期间的新变更写入增量文件，完成后通过清单切换到新的一组文件。基础文件还可以采用 RDB 格式。

同时启用 RDB 和 AOF 时，正常重启优先用 AOF 恢复。选择时先问业务能接受丢多久的数据，再问能等多久恢复。纯商品缓存可以从 MySQL 重建，但重建期间的回源流量可能超过数据库容量。[Redis 持久化与恢复](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

## 课堂答疑与常见误区

**摸底时把 RDB 记成了「全量复制」，两者有什么联系？** 可以先问数据要送到哪里。单机把某一刻的快照存到磁盘，供将来重启恢复，讨论的是持久化。主节点把快照交给新副本，再补上后来的写入，讨论的是全量同步。两个过程都可以使用 RDB 格式。副本怎样继续追赶主节点，见[第 08 课](./reliability.md)。

## 面试追问

<details>
<summary>口答 · 如果删除后已经收到成功回复，怎样判断重启时旧价格还会不会出现？</summary>

先看恢复依据。只用开始于删除之前的 RDB 快照，旧值可能重新出现，前提是原定过期时间还没到。如果恢复用的 AOF 已完整记录并刷盘了那次删除，且后面没有重新写入旧值，重放后就没有这条缓存。采用每秒刷盘时，成功回复本身不能证明这次删除已落盘。

</details>

<details>
<summary>换个条件 · 快照在后台生成，为什么用户请求仍可能变慢？</summary>

主线程要先创建子进程。之后父进程继续接收写入，写时复制会增加内存消耗。子进程还要占用处理器和磁盘带宽。排查时可以对照延迟升高的时段与快照创建时间、写流量和内存变化。

</details>

## 思维导图

```mindmap height=360 foldLevel=2
# 单机恢复
## RDB 快照
### 起点决定恢复状态
### fork 与写时复制
### 绝对过期时刻不变
## AOF 记录变更
### 成功回复与刷盘时机
### 基础文件与增量文件
## 恢复代价
### 能接受多大的数据缺口
### 数据库能承受多少回源
```

---

[回到学习地图](../redis.md) · [用面试题复习](./interview.md)
