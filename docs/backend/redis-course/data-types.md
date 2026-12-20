# 03 · Redis 数据类型

**跳读测试**　用户依次浏览商品 42、18、42。历史页想看最近三次访问，首页想看最近浏览的三件不同商品，详情页还要判断商品 42 是否已收藏。后端各自怎么存？如果用户收藏过十万件商品，怎样避免为了点亮一颗星，把十万个 ID 都发给浏览器？

## 先说出服务端要做的动作

前端收到的数组描述展示结果。服务端选 Redis 类型时，先说清**每次请求给了什么，想直接得到什么**。同一件商品可以出现在多个键里，每个键服务一种查询。

| 请求里最常见的动作 | 示例键 | 值的类型 | 代价容易出在哪里 |
| --- | --- | --- | --- |
| 按编号取整份商品详情 | `product:42` | String，字节串 | 只看价格也得取回整个 JSON |
| 按商品编号改购物车件数 | `cart:7` | Hash，字段到值的映射 | 取全车要读全部字段 |
| 判断用户是否收藏某件商品 | `favorites:7` | Set，无序且去重 | 列出全部成员、按时间排序 |
| 保留最近几次访问 | `visits:7` | List，允许重复的序列 | 找中间位置、按值删除 |
| 按热度取前十名 | `hot:today` | Sorted Set，常写作 ZSet | 每次改分都要维护顺序 |

看复杂度时，把 `N` 想成记录数。`O(1)` 表示这里讨论的操作开销通常不随记录数增加而增长。`O(N)` 表示工作量随记录数线性增长。两者都没告诉你网络要传多少字节。一次取回 2 MB 的详情，即使定位键只花常数时间，网络传输和 Node.js 解析也可能拖慢接口。

## 商品详情与购物车为什么选得不同

把一个 JavaScript 对象序列化为 JSON，Redis 的 [String](https://redis.io/docs/latest/develop/data-types/strings/) 就能保存这段字节。详情页每次都需要标题、图片和规格，后端用一次 `GET` 拿到整个快照就够了。商品从 100 元改为 80 元，应用可以在数据库提交后让旧快照失效，下次再按新数据生成。

购物车的操作不同。用户点一次加号，只改一件商品的数量。可以把用户 7 的购物车想成一个 `Map`，外层键是 `cart:7`，里面的字段是商品 ID，字段值是件数。[Hash](https://redis.io/docs/latest/develop/data-types/hashes/) 允许 `HGET` 单读一个字段，`HINCRBY` 直接给一个整数字段加减。少传了其他商品，也省去了整份 JSON 的解析和重写。要展示整车仍需读出所有相关字段。

看一次并发点击。起初购物车里有 2 件商品 42，两个请求各加 1 件。

| 时刻 | 应用取回 JSON 后自行计算 | Redis 执行两次字段自增 |
| --- | --- | --- |
| 甲请求开始 | 甲读到 2 | 甲加一，得到 3 |
| 乙请求开始 | 乙也读到 2 | 乙加一，得到 4 |
| 最终结果 | 甲乙先后都写入 3，少了一件 | 每次自增在一条命令内完成，结果为 4 |

解决丢更新的关键是**把读、计算、写收进一次原子操作**。换成 Hash 后先读再写，依然会丢更新。只统计商品总浏览量时，一个 String 计数器也能用 [INCR](https://redis.io/docs/latest/commands/incr/) 原子加一。Redis 按有符号 64 位整数处理这条命令，值超出 JavaScript 的安全整数范围时，客户端要避免直接转成 `Number`。

<details>
<summary>基础口答 · 点了一次加号，为什么最后可能多了两件？</summary>

第一次自增已经成功，响应在网络上丢了。客户端超时后重发一次，Redis 收到了两次合法的加一。原子性解决并发覆盖，防重还得知道两次请求来自同一次点击。可以让客户端为这次点击生成一个操作 ID，重试时沿用，服务端把判重和更新作为整体处理。两次真实点击应使用不同的 ID。

</details>

## 收藏、浏览记录与最近浏览

用户 7 依次打开 42、18、42。三种产品要求会给出三个不同的答案。

- **每次浏览都算**。用 List，每次把商品 ID 放到头部，结果为 `[42, 18, 42]`。只保留最近 20 次就用 [LTRIM](https://redis.io/docs/latest/commands/ltrim/) 裁掉索引 19 之后的记录。List 可以像数组一样写下标，但 [LINDEX](https://redis.io/docs/latest/commands/lindex/) 访问中间元素需要从一端走过去。若保留十万条历史，查正中间的代价会随列表长度增长。
- **每件商品只算一次，不关心先后**。用 Set，访问过的成员只有 42 和 18。同理，收藏按钮只需向收藏集合询问一次 [SISMEMBER](https://redis.io/docs/latest/commands/sismember/)，平均代价为 `O(1)`。把十万个 ID 都传给浏览器再做 `includes`，会让一次成员判断变成全量传输和遍历。Redis Set 也没有 JavaScript Set 的插入顺序保证。
- **每件商品只出现一次，最近打开的排前面**。用 ZSet，商品 ID 是唯一成员，最后一次访问时间是分数。再次打开 42 时，用 [ZADD](https://redis.io/docs/latest/commands/zadd/) 更新它的分数，按分数降序得到 `[42, 18]`。如果同一毫秒的两次访问也要严格分先后，可以改用服务端生成的递增序号。

如果历史里恰好只有三次访问，「最近三次」和「最近三件不同商品」的差异还不够明显。再往前加一次商品 9 的访问，最近三次仍是 `[42, 18, 42]`，最近三件不同商品却是 `[42, 18, 9]`。**先截三条再去重**会漏掉 9。

## 同分与翻页

把 ZSet 的分数换成当天销量，就能做热销榜。每售出一件，用 [ZINCRBY](https://redis.io/docs/latest/commands/zincrby/) 给对应商品加一。按名次取前十用 `ZRANGE` 的降序选项 `REV`，范围是 0 到 9，包含两端。

假设商品 A 卖出 12 件，B 和 C 各卖出 10 件，D 卖出 8 件。按 [ZRANGE 的同分规则](https://redis.io/docs/latest/commands/zrange/)，降序查询时同分成员也按字节字典序倒排，所以结果为 A、C、B、D。即使成员看起来像数字，Redis 也会按字节比较它们。

产品要求并列第二时，C 和 B 的展示名次都应是 2。用 [ZREVRANK](https://redis.io/docs/latest/commands/zrevrank/) 得到的是从 0 开始的不同位置。要展示 1、2、2、4，可以用 [ZCOUNT](https://redis.io/docs/latest/commands/zcount/) 统计分数严格高于当前商品的成员数，再加一。同一页批量展示时，也可以基于同一份榜单快照计算名次。

<details>
<summary>面试追问 · 每页两条，第一页是 A、C。翻页前 D 升到榜首，第二页会看到什么？</summary>

新顺序是 D、A、C、B。按位置取第 3、4 条会得到 C、B。C 看了两遍，D 一次也没看到。实时榜可以允许名次变化，刷新时重拉榜首。若要发奖或导出完整榜单，先固定结算时刻的榜单版本，再按这一版翻页。仅记住上一页最后一条的分数还会遇到同分边界，无法稳定区分 B 和 C。

</details>

## 统计访客时要不要知道谁来过

活动页今天被打开了 100 次，可能是同一个人刷了 100 次。`INCR` 能数打开次数，独立访客数还要按用户去重。选哪种结构，取决于接下来会问什么。

**用户 42 今天来过吗？** 如果用户编号连续，可以给每天建一张 [Bitmap 位图](https://redis.io/docs/latest/develop/data-types/strings/bitmaps/)。底层是 String，每个用户占一位。用户 42 到访就把偏移量 42 的位设为 1，重复来访仍是 1。`GETBIT` 查单个人，`BITCOUNT` 扫过指定范围，数出有多少个 1。编号从 0 到 999999 时，全部标记只需 125000 字节。若仅有一位访客，编号却是十亿，直接用它作偏移也要[分配约 125 MB](https://redis.io/docs/latest/commands/setbit/)。这时用 Set 保存实际来访的 ID 可能更省。

**今天大约有多少人来过？** [HyperLogLog](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/) 把 ID 哈希成一串二进制位，用其中一部分分组。在剩下的位里，从固定的一端数，遇到第一个 1 之前有几个连续的 0？连续出现十个 0 比出现两个 0 少见得多。不同访客越多，越容易观察到长串的 0。Redis 为每组保留最长纪录，综合这些纪录估计人数。同一 ID 重复出现，分组和位序列都一样，不会刷新纪录。

每个统计值最多约占 12 KB，标准误差约为 0.81%，单次结果也可能偏差更大。活动看板通常能接受近似值。若要按名单发券，就需要能查到具体用户的记录，HyperLogLog 无法还原名单。

## 断线后还要补消息吗

在 [Shrimp 的 Redis Stream 与 SSE](../../llm/practice/workplace/shrimp-agent-loop-sse-workflow-rendering.md) 中，模型生成的文本片段要送到页面。SSE 是服务端通过 HTTP 向浏览器持续推送事件的方式。用户短暂断线时，生成仍在继续，重连能否看到中间几句，取决于服务端如何保存和读取事件。

| 需求 | 机制 | 断线或崩溃后 |
| --- | --- | --- |
| 在线页面收到刷新提醒 | [Pub/Sub 发布订阅](https://redis.io/docs/latest/develop/pubsub/) | 不补发，页面可重新取最新状态 |
| 两个页面各自看到完整文本 | Stream 追加有 ID 的事件，各自用 [XREAD](https://redis.io/docs/latest/commands/xread/) 读 | 读者提供上次收到的 ID，继续取更大的、仍保留的事件 |
| 多个后台进程分担任务 | 同一消费组用 [XREADGROUP](https://redis.io/docs/latest/commands/xreadgroup/) 分配新消息 | 默认记录待确认消息，可由其他进程接管 |

甲页面收到的最后一条事件是 `100-0`。只要后续事件还在，重连时就能从这个位置接着读。

```mermaid
%%{init: {'theme':'base', 'sequence':{'mirrorActors':false,'width':112,'actorMargin':32}, 'themeVariables': { 'primaryColor': '#f9fafb', 'primaryTextColor': '#1f2937', 'primaryBorderColor': '#9ca3af', 'lineColor': '#4b5563', 'actorBkg': '#f9fafb', 'actorTextColor': '#1f2937', 'actorLineColor': '#4b5563', 'signalColor': '#4b5563', 'signalTextColor': '#1f2937', 'labelBoxBkgColor': '#f9fafb', 'labelBoxBorderColor': '#9ca3af', 'labelTextColor': '#1f2937', 'loopTextColor': '#1f2937', 'noteBkgColor': '#fef3c7', 'noteTextColor': '#1f2937', 'noteBorderColor': '#9ca3af' }}}%%
sequenceDiagram
    participant A as 标签页甲
    participant H as SSE 服务
    participant R as Redis Stream
    rect rgb(248, 250, 252)
        H-->>A: 收到事件 100-0
        Note over A,H: 甲断线
        Note over R: 新增 101-0、102-0
        A->>H: 重连，带上 100-0
        H->>R: XREAD 读取 100-0 之后的事件
        R-->>H: 返回 101-0、102-0
        H-->>A: 依次补发两个事件
    end
```

<details>
<summary>项目追问 · 两个标签页同时看回答，能把两条 SSE 连接放进同一个消费组吗？</summary>

如果同组两个消费者分到了不同的文本片段，各自看到的回答都会缺字。Shrimp 让每条 SSE 连接对应的服务端读取逻辑独立使用 `XREAD`。假设甲读到 `100-0`，乙读到 `102-0`，甲重连时仍有机会取回 `101-0` 和 `102-0`。如果 Stream 已裁剪或过期，缺失部分需要靠快照或数据库里的最终结果恢复。

换成发货任务，可以让同组进程分工。完成后用 [XACK](https://redis.io/docs/latest/commands/xack/) 移除该组的待确认记录。若发货成功后进程先崩溃，另一个进程[接管](https://redis.io/docs/latest/commands/xautoclaim/)后可能再做一次。因此发货系统还要按业务单号防重。

</details>

## 思维导图

```mindmap height=440 foldLevel=2
# 按操作选类型
## 读写商品数据
### String 存快照或计数
### Hash 按字段查询和更新
## 去重与排序
### Set 判断是否收藏
### List 保留每次浏览
### ZSet 按时间或销量排序
## 统计访客
### Bitmap 按编号精确标记
### HyperLogLog 估算独立人数
## 推送与重连
### Pub/Sub 广播在线提醒
### Stream 独立重放或分组消费
```

---

[回到学习地图](../redis.md) · [用面试题复习](./interview.md)
