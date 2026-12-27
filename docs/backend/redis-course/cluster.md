# 09 · 分布式集群

## 知识体系总结

```text
Redis Cluster
├── 容量与可用性：横向分片，纵向复制，副本接管故障主节点
├── 数据定位：Key → 16384 个槽之一 → 负责该槽的主节点
├── 在线扩容：迁移数据 → 切换槽归属 → 客户端更新路由
├── 多键操作：Hash Tag 让相关键同槽，支持 MGET 和 Lua
└── 秒杀实战：库存分桶 → 原子预扣 → 订单提交 → 失败补偿与对账
```

## 秒杀系统的完整业务流程

假设每秒有 10 万次抢购请求，商品 42 共 1000 件，分成 10 桶。跟着订单 1001 看一次购买 1 件的过程。为便于推演，桶数固定，重试沿用同一订单号，不自动换桶。

```text
用户点击抢购
  ↓
Node.js 按订单号选桶：1001 % 10 = 1
  ↓
Redis Cluster 将请求路由到 1 号桶所在的主节点
  ↓
Lua 检查订单标记和库存，原子预扣并记录结果
  ├── 桶空 → 本次未抢到，其他桶可能还有货
  ├── 重复请求或超时 → 核实原请求，避免重复扣减
  └── 预扣成功 → 前端显示「处理中」
       ↓
MySQL 事务：订单号唯一约束 + 库存条件扣减 + 创建订单
  ├── 提交成功 → 前端显示「抢购成功」
  ├── 结果未知 → 先查订单，不能直接补回库存
  └── 确认最终失败且预扣未归还
       ↓
持久记录补偿任务 → 后台认领 → 发送 MQ 消息
       ↓
消费者找到原来的 1 号桶，Lua 检查补偿标记并归还 1 件
       ↓
重复消息跳过，异常记录由后台对账核实
```

**Redis 负责高并发预扣，MySQL 确认最终成交，MQ 传递补偿任务，补偿与对账帮助两边恢复一致。**

Redis 扣的是可抢额度，MySQL 扣的是实际库存。若预扣后进程退出，后台需要可追踪的预扣记录来核对订单。创建订单的事务一旦回滚，写在同一事务中的补偿任务也会消失。已存在的订单被取消时，可以把取消和创建补偿任务放在同一个成功提交的事务中。

**课堂自测 · 复习改编 · 重复下单**　沿用上面的 10 个固定桶，预扣标记仍在。Node.js 调用下文的扣减脚本。

```js
const keys = ['stock:{42:1}', 'dedup:{42:1}:1001']
const result = await cluster.eval(deduct, { keys })
// Redis: EVAL <扣减脚本> 2 stock:{42:1} dedup:{42:1}:1001 → DUPLICATE
```

订单 1001 已在 Redis 预扣成功。MySQL 已提交订单，但成功响应没到浏览器。用户用同一订单号重试，Lua 返回 DUPLICATE。Node.js 接下来怎么判断页面该显示什么？

- A. 直接告诉前端，抢购失败，请勿重复提交。
- B. 直接告诉前端，抢购成功。
- C. 根据订单编号查询 MySQL，再决定返回什么结果。

<details>
<summary>展开核对</summary>

你选 C，正确。DUPLICATE 说明预扣标记存在，不能证明订单已提交。本例查 MySQL 主库确认订单已创建后，返回原订单的成功结果，无需再扣库存。

</details>

```js
// Node.js 在重试请求中通过独立连接查询 MySQL 主库
const [rows] = await db.execute(
  'SELECT status FROM orders WHERE order_id = ?', [1001]
)
```

**课堂自测 · 订单尚未提交**　第一次请求的 MySQL 事务还在执行，重试请求查主库暂时没有订单。能立即判定下单失败并补回库存吗？为什么？

- A. 判定订单失败，立即补回 Redis 库存。
- B. 删除幂等标记，允许用户重新下单。
- C. 返回处理中，等待最终订单结果。

<details>
<summary>展开核对</summary>

你选 C。DUPLICATE 只表示已有预扣标记。事务稍后可能提交，过早补偿会多出一件可售库存。删除标记又可能导致重复预扣。

</details>

**课堂自测 · 前端等待结果**　后端返回订单 1001 的状态为 PROCESSING，页面展示「抢购处理中」。怎样让前端知道最终结果？

<details>
<summary>展开核对</summary>

你提出 SSE，方向正确。浏览器主动建立连接，后端确认最终状态后沿连接推送。也可以由前端定时查询，收到最终状态就停止。两者都只查状态，不重新提交订单。

</details>

```js
// 浏览器：约定后端用默认 message 事件发送 JSON
const events = new EventSource('/orders/1001/events')
events.onmessage = ({ data }) => {
  const { status } = JSON.parse(data)
  document.querySelector('#status').textContent = status
  if (['SUCCESS', 'FAILED'].includes(status)) events.close()
}
```

```js
// Node.js：已校验订单归属并建立 text/event-stream 响应
// 收到订单处理完成通知，确认 MySQL 已提交后发送
res.write('data: {"status":"SUCCESS"}\n\n')
```

首次连接或重连时，服务端应补发当前状态，避免错过断线期间的结果。订单处理和 SSE 分属不同实例时，需要共享通知渠道或查询状态。断线本身不能判定抢购失败。

**课堂自测 · 跨实例通知**　浏览器的 SSE 连接在 A，B 提交了订单 1001。B 如何通知 A？

<details>
<summary>展开核对</summary>

你想到 Redis Streams。它能保留消息供后续读取，但同一消费者组内，消息可能分给没有该 SSE 连接的实例。这里用 Pub/Sub 广播给在线订阅者，持有对应连接的实例负责推送。订单结果仍以 MySQL 为准。

</details>

```js
// A：示例只展示订单 1001。sub 为已连接的专用订阅客户端，res 为已鉴权的 SSE 响应
await sub.subscribe('order:1001', status => {
  res.write('data: ' + JSON.stringify({ status }) + '\n\n')
})
// Redis: SUBSCRIBE order:1001

// B：MySQL 提交成功后，用已连接的 pub 发布
await pub.publish('order:1001', 'SUCCESS')
// Redis: PUBLISH order:1001 SUCCESS
```

**记忆口诀：Pub/Sub 像广播，Streams 像消息记录。**

**课堂自测 · 通知丢失**　B 发布订单成功通知时，A 和 Redis 的订阅连接恰好断开。A 重新订阅后，应该怎样让仍在等待的浏览器看到最终结果？

<details>
<summary>展开核对</summary>

你提出前端轮询。A 与 Redis 断开时，浏览器到 A 的 SSE 可能还连着，不能只等 SSE 报错。页面进入处理中就启动超时计时，若迟迟未收到终态，主动查订单状态，别重新提交订单。

</details>

```js
// 浏览器：已有 SSE 连接 events。示例间隔 3 秒，实际可逐步延长
let done = false
function update(status) {
  if (done || !['SUCCESS', 'FAILED'].includes(status)) return
  done = true
  clearTimeout(timer)
  events.close()
  document.querySelector('#status').textContent = status
}
async function poll() {
  try {
    const res = await fetch('/orders/1001/status')
    if (res.ok) update((await res.json()).status)
  } catch { /* 网络错误不等于订单失败 */ }
  if (!done) timer = setTimeout(poll, 3000)
}
let timer = setTimeout(poll, 3000)
events.onmessage = e => update(JSON.parse(e.data).status)
```

**记忆口诀：推送保证实时性，轮询负责兜底，数据库确认最终结果。**

**课堂自测 · 轮询压力**　10 万个页面都在等结果，如果每个页面每秒查一次，状态接口会收到多少 QPS？如果每次都直接查 MySQL，会把什么问题重新带回来？你会怎么优化？

<details>
<summary>展开核对</summary>

你提出先查 Redis。每秒约 10 万次查询，全部直查 MySQL 会让数据库再次承受入口压力。只给预扣成功的请求开启等待流程，状态接口先读 Redis。注意每秒 10 万次抢购不等于有 10 万人需要轮询。

</details>

```js
// Node.js 状态接口，假设已校验订单归属
const status = await redis.get('order:1001:status') // GET order:1001:status → PROCESSING
if (status !== null) return { status }
// 未命中再核实 MySQL 订单状态
```

**课堂自测 · 状态缓存过期**　MySQL 已提交订单，Redis 里却还是 PROCESSING。假设后端只在缓存未命中时查库，这个键没有过期时间，也没有其他更新。前端一直轮询能看到 SUCCESS 吗？为什么？怎么解决？

<details>
<summary>展开核对</summary>

你提出设置过期时间。没有更新和过期机制时，每次都命中旧值。TTL 到期后，下一次 GET 返回空，由 Node.js 回源查询 MySQL。TTL 不会自动刷新状态。提交后主动删除旧缓存能缩短等待，TTL 在删除失败时兜底。

</details>

```js
// Node.js 第 0 秒写缓存，Redis 执行 SET order:1001:status PROCESSING EX 30
await redis.set('order:1001:status', 'PROCESSING', { EX: 30 })
// 第 2 秒 MySQL 提交成功，若只靠 TTL，第 3 秒 GET 仍返回 PROCESSING
```

**课堂自测 · 提交后主动失效**　第 0 秒缓存 PROCESSING，TTL 30 秒，第 2 秒 MySQL 提交成功。SSE 通知丢失，前端每 3 秒轮询，读取不续期。要让第 3 秒的查询看到 SUCCESS，提交后可以主动做什么？

<details>
<summary>展开核对</summary>

你答对了。先提交 MySQL，再删除订单状态缓存。假设删除成功且没有旧值回填，第 3 秒轮询未命中，查主库即可看到 SUCCESS。

</details>

```js
// 第 2 秒，Node.js 处理订单
await connection.commit() // MySQL COMMIT
await redis.del('order:1001:status') // Redis DEL order:1001:status → 1
// 第 3 秒，状态接口执行 GET order:1001:status → null
// MySQL 主库 SELECT status FROM orders WHERE order_id = 1001 → SUCCESS
```

**课堂自测 · 状态缓存和预扣标记**　同一笔订单还有预扣标记 dedup:{42:1}:1001。删除状态缓存时，要不要顺手把这个标记也删掉？如果用户立即重试会怎样？

- 方案 A：两个 Key 全部删除。
- 方案 B：只删除订单状态缓存，保留幂等标记。

<details>
<summary>展开核对</summary>

你选 B，指出删掉标记后重试可能重复扣减。状态缓存可以从 MySQL 重建。预扣标记要覆盖重试窗口，否则即使数据库唯一约束挡住重复订单，Redis 仍可能多扣一件。

</details>

```js
// Node.js 重试提交同一订单，仍路由到 1 号桶
const keys = ['stock:{42:1}', 'dedup:{42:1}:1001']
await cluster.eval(deduct, { keys })
// Redis: EVAL <扣减脚本> 2 stock:{42:1} dedup:{42:1}:1001 → DUPLICATE
// 库存保持 99，Node.js 查 MySQL 返回原订单结果
```

**记忆口诀：删状态缓存，让查询读到新结果。留预扣标记，让重试不再扣库存。**

## 秒杀系统的技术演进过程

| 遇到的问题 | 解决方案 | 对应课程 |
| --- | --- | --- |
| 所有抢购请求直达 MySQL，数据库压力过大 | 先在 Redis 预扣，拦下库存不足的请求 | 06 |
| 单台 Redis 容量或吞吐量不足 | Cluster 分片，让不同键分布到多个主节点 | 09 |
| 单个爆款库存键仍集中在一台机器 | 拆成多个库存桶，让桶号参与哈希计算 | 09 |
| 并发请求同时读到最后一件库存 | Lua 原子检查并预扣，MySQL 条件更新兜底 | 07 |
| 用户重复提交同一订单 | 复用订单号，结合幂等标记和数据库唯一约束 | 07 |
| Lua 要操作的库存键和订单标记跨槽 | 共享标签，例如 `stock:{42:1}` 和 `dedup:{42:1}:1001` | 09 |
| 重试落到别的桶，查不到原标记 | 固定选桶规则，允许换桶时持久记录实际桶号 | 09 |
| Redis 主节点宕机 | 副本接管原槽，客户端刷新路由，核对可能丢失的写入 | 08、09 |
| Redis 已预扣，MySQL 确认下单失败 | 向原桶归还库存 | 07 |
| 服务退出，补偿消息没有发出 | 持久记录任务，后台扫描补发，对账发现遗漏 | 07、09 |
| 多个服务同时抢到补偿任务 | MySQL 条件更新，只有影响一行的服务才认领成功 | 07、09 |
| 发送进程退出，任务卡在 SENDING | 设置租约，超时后允许其他服务重新认领 | 07、09 |
| MQ 重复投递，库存可能多加 | 消费者按补偿任务 ID 去重，用 Lua 在原桶执行补偿 | 07、09 |

## 从容量不足开始推演


**课堂自测 · 容量不足**　商品缓存共 30 GB，每台机器可存 20 GB。现有一个主节点，再加两台机器，哪种方案能装下全部数据？为什么？

- A. 增加两个副本。
- B. 增加两个哨兵。
- C. 增加两个主分片，把数据均匀分到三个主节点。

<details>
<summary>展开核对</summary>

你想到按槽分配数据，对应 C。槽数是 16,384。副本复制同一份数据，哨兵负责监控和切换，都不能把 30 GB 拆开。

</details>

## 分片和复制分别解决什么问题

**课堂自测 · 复习改编**　商品缓存从 18 GB 增长到 30 GB，每台可存 20 GB。沿用第八课的一主两副本，三台合计有 60 GB，能把这 30 GB 不同的商品数据全部缓存下来吗？为什么？怎么向老板解释？

<details>
<summary>展开核对</summary>

你想到了分片，但把当前的一主两副本理解成分别存不同数据。同步完成后，A、B、C 各有同一批 18 GB 商品，三台共占 54 GB，去重后仍只有 18 GB。

可以这样向老板解释：「三台机器里有两台保存主节点的副本，方便出故障时接手。每新增 1 GB 商品，三台都得各留 1 GB。所以这套架构最多放 20 GB 不同的商品。要装下 30 GB，我们得把不同商品分给不同主节点存。」

</details>

**课堂自测 · 复习改编**　如果把现有三台机器改成三个主分片，每台只存 10 GB 不同的商品，不配副本，C 宕机后 A、B 能直接接管 C 的商品数据吗？为什么？

<details>
<summary>展开核对</summary>

你判断不能，提到了槽已经分配。槽可以重新分配，但 A、B 没有 C 的那份商品数据。即使把槽交给 A，原来只存于 C 的商品价格也不会凭空出现在 A。若 C 有可用副本，副本就有机会带着已复制的数据接手。

</details>

副本保存对应主节点的数据，哨兵负责监控和协调。只有增加主分片并重新分配数据，才能让每个主节点少存一些。

假设每台机器能给商品数据留出 20 GB，商品总量已达 30 GB。一个主节点加两个副本仍要求每台机器容纳全部数据。采用三个主分片，如果数据均匀分布，每个主节点只需承担约 10 GB 商品数据。给每个主节点再配一个副本，则共需六个数据节点，另要预留运行和维护所需内存。

### 分片之后怎么保证高可用？

**横向通过分片来解决容量问题，纵向通过主从复制来解决数据冗余的问题。**

用六台机器部署三主三从。横着看，三个主节点分摊 30 GB 商品数据。竖着看，每个副本只复制上方主节点负责的那一份数据。

```mermaid
flowchart TB
    App["支持 Cluster 的客户端"] --> A["主节点 A · 约 10 GB<br/>槽 0～5460"]
    App --> B["主节点 B · 约 10 GB<br/>槽 5461～10922"]
    App --> C["主节点 C · 约 10 GB<br/>槽 10923～16383"]
    A -->|复制| RA["副本 A1 · 约 10 GB"]
    B -->|复制| RB["副本 B1 · 约 10 GB"]
    C -->|复制| RC["副本 C1 · 约 10 GB"]
```

如果 C 宕机，C1 已经有一份该分片的数据。C1 获得 A、B 的选举授权后，接管 10923～16383 号槽。商品的槽号不变，客户端更新路由后把写请求发给 C1。整个切换由 Cluster 协调，无需另配哨兵。

## 客户端如何找到负责某个键的节点

**课堂自测 · 为什么要有槽？** 假设 Node.js 自己给普通 Redis 实例分片，按 A、B、C、D 排列，编号从 0 开始。假设商品键的哈希值为 8，C 存有价格 100，其他节点没有这个键。新增 D 后尚未迁移数据。

```js
// Node.js 计算目标节点，Redis 执行 GET product:42
const nodes = [a, b, c]
await nodes[8 % nodes.length].get('product:42') // 8 % 3 = 2，C 返回 '100'
nodes.push(d)
await nodes[8 % nodes.length].get('product:42') // 8 % 4 = 0，A 执行 GET product:42 → null
```

如果直接用 hash(key) % 主节点数量定位商品，扩容前客户端读 C，扩容后却读 A。数据还在 C，此时会出现什么问题？如果大量 Key 都改变路由，缓存命中率和 MySQL 压力会怎样？

<details>
<summary>展开核对</summary>

你判断回源会增加数据库压力，猜是击穿或穿透。A 返回 null，C 的原值仍在。若大量不同键同时读不到且请求集中回源，命中率骤降，效果更像缓存雪崩。击穿强调单个热点键失效，穿透强调请求的数据在数据库中也不存在。复习时你想到雪崩和穿透。这里假设 MySQL 有商品 42，查库能拿到价格 100，所以属于缓存未命中，大量同时发生才可能引发雪崩式回源。

</details>

**课堂自测 · 复习改编**　扩容时只把 12432 号槽和其中的数据从 C 搬到 D。原本也在 C 的 13000 号槽没有迁移。Node.js 更新路由后，读取这两个槽里的商品分别会去哪里？

```js
// Node.js 简化示意，查槽对应的节点地址
const routes = { 12432: 'C', 13000: 'C' }
routes[12432] = 'D'
```

追问：原本属于 13000 号槽的商品，需要因为扩容重新计算哈希值或者迁移数据吗？为什么？

<details>
<summary>展开核对</summary>

你判断不用搬，也不用为扩容重算所有键，结论正确。原因是普通键的槽号由 CRC16(key) % 16384 决定，与在哪台机器计算无关。支持 Cluster 的 Node.js 客户端通常在发请求时算槽号，再查路由表。扩容后 12432 找 D，13000 仍找 C。正常请求仍可逐次算槽号。

</details>

Redis Cluster 固定用 16384 个槽。客户端先算槽号，再查槽归属。新增节点不改变键的槽号。

```js
// Node.js 使用 Cluster 客户端，Redis 执行 GET product:42
await cluster.get('product:42') // 扩容前：槽 12432 → C → '100'
// D 已加入，尚未迁槽
await cluster.get('product:42')
```

**课堂自测 · 空节点能分担内存吗？**　在真实 Redis Cluster 中，12432 号槽仍归 C。只加入空节点 D，还没有迁移任何槽。此时读 product:42 会去哪里？D 能分担 C 的内存压力吗？为什么？

<details>
<summary>展开核对</summary>

你说「不了吧」。D 尚未负责任何槽，C 仍存着商品数据。第二次 GET 仍由 C 返回 '100'。要让 C 释放这部分内存，需要把部分槽和对应的数据迁到 D。

</details>

```js
// 迁移已完成，Node.js 仍按旧路由向 C 发出 GET product:42
await cluster.get('product:42')
```

**课堂自测 · 迁移完成后**　12432 号槽和其中的商品已经迁到 D，集群已确认由 D 负责。Node.js 客户端还缓存着旧路由，第一次把 GET 发给 C。C 应该怎样回应，才能让客户端下次直接找到 D？

- A. 直接返回 null。
- B. C 帮客户端转发请求给 D。
- C. 告诉客户端数据已经搬到 D，让客户端重新请求 D。

<details>
<summary>展开核对</summary>

你提出让客户端重新请求 D，对应方案 C。C 返回 MOVED，支持 Cluster 的客户端库处理重定向并更新路由，业务代码通常只调用一次 get。

</details>

```text
Node.js 客户端 → C   GET product:42
C → 客户端           MOVED 12432 192.168.1.4:6379
Node.js 客户端 → D   GET product:42
D → 客户端           "100"
```

```js
// 改为迁移途中，Node.js 仍先发 GET product:42 给 C
await cluster.get('product:42')
```

**课堂自测 · 迁移途中**　迁移还没完成，12432 号槽仍归 C。product:42 已搬到 D，同槽的其他键还在 C。客户端这次要去 D 读商品，应该把整个槽的路由永久改成 D 吗？为什么？

同槽示意中 Key1、Key2 已到 D，Key3、Key4 还在 C。请求 Key1 时能用 MOVED 更新整个槽的路由吗？复习时，Node.js 调用 `await cluster.get(key1)`，C 收到 GET 后怎样处理？

- A. 返回 null，让业务查询 MySQL。
- B. 暂停所有请求，等待迁移完成。
- C. 告诉客户端，这次临时去 D 查询。

<details>
<summary>展开核对</summary>

选 C。你判断应重定向到 D，方向正确。槽仍归 C，返回 ASK，只让本次请求去 D。等槽归 D 后，旧请求发到 C 才返回 MOVED，提示客户端更新槽路由。

</details>

### 扩容时，槽里的商品数据去哪了？

你问把 12432 号槽从 C 分给新节点 D 时，原来的数据怎么办。经典迁槽时，工具分批找出槽里的键，让 C 用 MIGRATE 把键、值和剩余过期时间发给 D。正常迁移时 D 保存成功并确认后，C 才删除对应的键。13000 号槽不动。

```text
迁移工具 → C   CLUSTER GETKEYSINSLOT 12432 100   # 最多取 100 个键名
C → D          迁移本批数据，收到成功确认后删除源端对应键
```

```js
// Node.js 使用支持 Cluster 的客户端，迁移期间读取已搬走的商品
await cluster.get('product:42')
// GET product:42 → C 返回 ASK → 客户端向 D 发 ASKING、GET → "100"
```

若商品还在 C，C 直接返回值。两种情况下正常读都无需回源 MySQL。

### 什么时候才算迁移完成？

经典迁槽流程分两步。迁移工具先搬完这个槽的键，再正式变更槽归属。客户端无需等所有路由缓存都刷新。

```text
迁移工具 → C    CLUSTER COUNTKEYSINSLOT 12432 → 0
迁移工具 → D    CLUSTER SETSLOT 12432 NODE <D的节点ID>
迁移工具 → C    CLUSTER SETSLOT 12432 NODE <D的节点ID>
```

第一行只检查 C 还剩多少键。后两行先让 D 接管，再通知 C。D 会向集群传播新归属。[Redis 官方迁槽流程](https://redis.io/docs/latest/commands/cluster-setslot/)

```js
await cluster.get('product:42') // Node.js 向 C 发 GET product:42
```

**课堂自测 · 键已搬完，槽尚未交接**　C 上 12432 号槽的键已经全部搬完，但 C 仍处于 MIGRATING 状态，尚未收到归属变更。客户端此时向 C 请求 product:42，C 返回 ASK 还是 MOVED？为什么？

- A. ASK：临时重定向，不更新路由表。
- B. MOVED：永久重定向，更新路由表。

<details>
<summary>展开核对</summary>

你选了 B。正确选项是 A。C 仍认为槽归自己，且处于迁移状态，找不到这个键就返回 ASK。键数为 0 不会自动改变槽归属。等 C 确认槽归 D，旧请求发到 C 才会得到 MOVED。

</details>

```text
Node.js 客户端 → C    GET product:42
C → 客户端            ASK 12432 192.168.1.4:6379
客户端 → D            ASKING → OK
客户端 → D            GET product:42 → "100"（同一连接）
```

**课堂自测 · ASK 后的下一次读取**　C 仍在迁移，Key1 已到 D，Key3 还在 C，两者同槽。客户端刚按 ASK 去 D 读完 Key1，下一次读 Key3 应先找谁？

```js
// k1、k3 代表同槽的两个实际键名
await cluster.get(k1) // GET 先到 C，按 ASK 转去 D
await cluster.get(k3) // GET 先到哪台？
```

<details>
<summary>展开核对</summary>

你选 C，正确。ASK 只影响第一次读取，客户端保留原路由。第二次 GET 仍发给 C，C 本地有 Key3，直接返回。

</details>

扩容时把一部分槽和对应的键迁到新主节点，其他槽的归属可以保持不变。迁移数据需要占用带宽和节点处理能力，扩容时应分批迁移并观察延迟。

可以把路由表想成浏览器缓存的跳转信息。收到重定向后，客户端决定只改这次请求，还是连下次请求的目的地也改掉。Redis 的路由以槽为单位，一个槽里的多个键共用路由。迁移中即使某个键已经搬走，同槽其他键仍可能留在原节点。

| 客户端收到的响应 | 发生了什么 | 客户端如何处理 |
| --- | --- | --- |
| `MOVED` | 原节点认为这个槽已归其他节点负责 | 去目标节点重试，并更新槽路由 |
| `ASK` | 槽正在迁移，本次请求要去目标节点 | 先向目标节点发 `ASKING` 再重试本次请求，保留原路由 |

**记忆口诀**（从原节点 C 的角度记）

- **ASK：这次找他，下次还找我。**
- **MOVED：以后都去找他。**

「他」指目标节点 D。ASK 只影响本次请求，MOVED 更新这个槽的路由，直到归属再次变化。

## 多键操作和热点的边界

```js
// Node.js，假设扩容后槽 9954 和 15184 都归 C
await cluster.mGet(['product:42:title', 'product:42:price'])
// Redis 收到 MGET product:42:title product:42:price
```

**课堂自测 · 同节点不同槽**　迁移已结束。商品标题和价格在同一主节点的不同槽。Node.js 只发一条原生 MGET，不拆分请求。Redis Cluster 能一次返回两个值吗？为什么？

- A. 能，因为数据在同一个节点。
- B. 不能，因为数据不在同一个槽。

**重学 · 追问**　沿用上面的代码和 A、B 选项。先判断今天两个槽都在 C 时能否执行，再想想：如果明天只把价格所在的槽迁到 D，标题仍在 C，今天设计的这条原生 MGET 还能一直用吗？

<details>
<summary>展开核对</summary>

初学选 A，重学选对了 B，并提到原子性。MGET 一次原子地读取多个值。拆成两次 GET，中间可能插入写入。Redis Cluster 对这条命令直接检查槽号，不会协调多个节点做一次原子读取。集群按槽迁移数据，今天同属 C 的两个槽，明天可能分属不同节点。原生 MGET 要求所有键同槽，即使当前都在 C 也会检查。

</details>

```text
C → 客户端：CROSSSLOT Keys in request don't hash to the same slot
```

用哈希标签让同一商品的字段落在同一槽。假设下面两个新键已分别存有「耳机」和「199」，Redis 对两个键都只用花括号里的 42 计算槽号。

```js
await cluster.mGet(['product:{42}:title', 'product:{42}:price'])
// Redis：MGET product:{42}:title product:{42}:price → ["耳机", "199"]
```

**重学 · 整槽迁移完成**　标题和价格改用相同的 {42} 标签后，如果把槽 8000 整体迁到 D，迁移完成后这条原生 MGET 还能执行吗？为什么？

<details>
<summary>展开核对</summary>

你答对了。两个键都随槽 8000 迁到 D，槽号没变。客户端按新路由访问 D，就能一次读到两个值。

</details>

```js
// 经典迁槽途中，Node.js 客户端仍先向 C 发送命令
await cluster.mGet(['product:{42}:title', 'product:{42}:price'])
// Redis C 收到 MGET product:{42}:title product:{42}:price
```

**重学 · 迁移中的多键读取**　槽 8000 仍在迁移，标题已到 D，价格还在 C。客户端向 C 发出同一条原生 MGET，不拆分请求。C 能像单键 GET 那样，只回一个 ASK 让客户端去 D 取齐两个值吗？为什么？

- A. 分别从 C、D 查询，再合并结果。
- B. 返回 ASK，让客户端去 D 查询。
- C. 返回临时错误，让客户端稍后重试。

<details>
<summary>展开核对</summary>

你选对了 C。原生 MGET 要一次原子地读取两个值。两个节点各有一个键，转向 D 也读不全，拆开读取则无法保证同一次原子读取。

</details>

```text
C → 客户端：TRYAGAIN Multiple keys request during rehashing of slot
```

**记忆口诀：ASK 临时换地方，MOVED 更新路由，TRYAGAIN 稍后再试。** [Redis Cluster 规范](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/)

**重学 · 两个目标键都已搬走**　仍在迁槽，槽 8000 仍归 C，但这次标题和价格都已搬到 D，槽内还有其他键在 C。同一条 MGET 先发到 C，会收到 ASK、MOVED 还是 TRYAGAIN？为什么？

- A. ASK
- B. MOVED
- C. TRYAGAIN

<details>
<summary>展开核对</summary>

你选对了 A，注意到整个槽还没迁完。准确地说，C 确认槽归 D 后才会返回 MOVED。此时 C 仍负责该槽，D 已能一次读齐两个键，所以只需临时转向 D。

</details>

```text
Node.js 客户端 → C   MGET product:{42}:title product:{42}:price
C → 客户端           ASK 8000 192.168.1.4:6379
客户端 → D           ASKING → OK
客户端 → D           同一连接执行上述 MGET → ["耳机", "199"]
```

```js
// 只改变迁移进度，Node.js 仍先向 C 发送上述 MGET
await cluster.mGet(['product:{42}:title', 'product:{42}:price'])
```

**重学 · 两个目标键都还在 C**　槽 8000 正从 C 迁往 D，其他键已搬走，但标题和价格都还在 C。C 收到这条 MGET 后会直接返回两个值，还是要求客户端重试？为什么？

<details>
<summary>展开核对</summary>

你判断正确。两个同槽的键都还在 C，C 能一次原子地读齐。其他键的迁移不影响这条命令。

</details>

**经典迁槽复习表**　同一条 MGET 始终先发给 C，两个键均存在。

| 标题 | 价格 | C 认为槽归谁 | C 的响应 |
| --- | --- | --- | --- |
| C | C | C | 直接返回耳机和 199 |
| D | C | C | TRYAGAIN |
| D | D | C | ASK |
| D | D | D | MOVED |

**课堂自测 · 所有商品共用一个标签**　如果所有商品都用同一个标签，例如 product:{all}:42:title 和 product:{all}:99:price，商品越来越多时会有什么问题？

```text
product:{all}:1:title
product:{all}:2:price
product:{all}:3:stock
...
product:{all}:1000000:title
```

<details>
<summary>展开核对</summary>

你担心哈希计算量。相同数量的单键请求，无论用商品 ID 还是 all，都需要定位槽。问题在于计算输入都是 all，结果全部落在同一个槽。一个槽只归一个主节点负责，所以商品数据和写入压力无法分散，迁移这个槽也只是换一台机器承担压力。

</details>

```js
await cluster.set('product:{all}:1:title', '耳机') // SET product:{all}:1:title 耳机 → OK
await cluster.set('product:{all}:2:price', '199') // SET product:{all}:2:price 199 → OK（同一主节点）
```

**课堂自测 · 按商品分组**　每件商品的标题、价格需要一起 MGET，不同商品希望分散到不同槽。商品 42 和 99 的四个键该怎么写？

```text
product:____:title
product:____:price
product:____:title
product:____:price
```

<details>
<summary>展开核对</summary>

你口述了 42、42、99、99，分组正确。实际键名要保留花括号，否则 Redis 会用整个键计算槽号。不同标签也可能碰巧落在同一个槽。

</details>

```js
// 假设以下商品字段已写入
await cluster.mGet(['product:{42}:title', 'product:{42}:price'])
// Redis: MGET product:{42}:title product:{42}:price → ["耳机", "199"]，槽 8000
await cluster.mGet(['product:{99}:title', 'product:{99}:price'])
// Redis: MGET product:{99}:title product:{99}:price → ["音箱", "299"]，槽 6263
```

```js
await cluster.decr('product:{42}:stock') // Redis: DECR product:{42}:stock，库存 100 → 99
```

**课堂自测 · 迁槽能解决热键吗？**　商品 42 成了爆款，所有写请求都更新同一个库存键 product:{42}:stock。把它所在的槽从 A 迁到 D，能让 A 和 D 同时分担这个键的写请求吗？为什么？

假设该键每秒收到 10 万次 DECR，B、C 各有 1000 QPS，新增的 D 与 A 性能相同。

<details>
<summary>展开核对</summary>

你判断解决不了。迁移前 10 万次写入都去 A，迁移完成后都去 D。迁槽能卸下 A 的负担，但一个槽同一时刻只由一个主节点负责，无法把同一个键的写入分给两台机器。

</details>

```js
// 每个 Node.js 实例每秒刷新一次，Redis 执行 GET product:{42}:stock
let stock
setInterval(async () => {
  stock = await cluster.get('product:{42}:stock') // "1"
}, 1000)
```

**课堂自测 · 本地库存快照**　同样每秒 10 万次请求，商品详情允许显示 1 秒前的库存。若 10 个 Node.js 实例各自每秒只从 Redis 刷新一次库存快照，这种做法能用于展示吗？能直接根据快照决定是否扣库存吗？为什么？

<details>
<summary>展开核对</summary>

你担心多扣。若 A、B 都缓存了最后 1 件，A 卖出后 B 的快照仍可能显示 1。允许短暂延迟的展示可以用快照，最终扣减要在权威库存所在处把判断和扣减合成原子操作。假设库存以 MySQL 为准，可用第七课的条件更新，影响 1 行才表示扣减成功。

</details>

```sql
UPDATE product SET stock = stock - 1 WHERE id = 42 AND stock > 0;
```

```js
// 复习改编：假设只在 Redis 上模拟扣减，两个 Node.js 实例都执行这段代码
const key = 'product:{42}:stock'
const left = Number(await cluster.get(key)) // Redis: GET product:{42}:stock
if (left > 0) await cluster.decr(key) // Redis: DECR product:{42}:stock
```

**课堂自测 · 复习改编**　库存只有 1，A、B 处理两笔不同订单。两边都不用本地快照，改为先 GET 再判断，最后 DECR。假设两次 GET 都先读到 1，两次 DECR 都成功执行，最终库存是多少？为什么？

<details>
<summary>展开核对</summary>

你指出会超卖，并提出用 Lua 保证原子性。两个请求都通过判断，Redis 依次扣到 0、-1。要让第二个请求在判断时看到 0，必须把读取、判断和扣减放进同一段脚本。

</details>

```js
// Node.js 提交脚本，Redis 在持有该键的主节点执行
const script = `
  local stock = tonumber(redis.call('GET', KEYS[1]) or '0')
  if stock <= 0 then return 0 end
  redis.call('DECR', KEYS[1])
  return 1
`
const ok = await cluster.eval(script, { keys: ['product:{42}:stock'] })
// Redis: EVAL <脚本> 1 product:{42}:stock
// 初始库存 1，先执行者返回 1（成功），后执行者返回 0（售罄）
```

脚本避免并发超扣，所有请求仍由同一个主节点处理。

**重学 · 库存桶标签**　同一商品有 1000 件库存，分成 10 个桶。若目标是让不同主节点分担写入，选 A 还是 B？为什么？

```js
// Node.js 每次只扣一个桶，假设初始每桶 100 件。两种方案二选一。
await cluster.decr('stock:{42}:0') // A：DECR stock:{42}:0 → 99
await cluster.decr('stock:{42:0}') // B：DECR stock:{42:0} → 99
```

- A. `stock:{42}:0`、`stock:{42}:1`，依此类推。
- B. `stock:{42:0}`、`stock:{42:1}`，依此类推。

<details>
<summary>展开核对</summary>

你选 B，正确。A 全部按 42 计算，集中在槽 8000。B 让桶号参与计算，允许分散。不同标签可能算出同一槽，不同槽也可能归同一主节点。

</details>

按前例 A 负责槽 0～5460，B 负责 5461～10922，C 负责 10923～16383。方案 B 的前四个桶分别落在 4560、497、12690、8627，对应 A、A、C、B。

```js
// Node.js 准备传给 Redis EVAL 的两个键，脚本需要同时访问它们
const stockKey = 'stock:{42:0}'
const markerA = 'dedup:{1001}'
const markerB = 'dedup:{42:0}:1001'
```

**重学 · 订单幂等标记**　订单 1001 选中 0 号桶。要用一段 Lua 同时检查订单标记并扣减 stock:{42:0}，标记键该选 A. dedup:{1001} 还是 B. dedup:{42:0}:1001？为什么？

<details>
<summary>展开核对</summary>

你选 B，同槽判断正确。库存和标记的标签都是 42:0，因此可以交给同一段 Lua。脚本执行时其他命令不能插入。你提到防止误删锁，那是安全解锁时校验持有者的用途。本例保留订单标记供重试查询，不执行 DEL。

</details>

```js
// Node.js 提交，Redis 执行。假设库存和标记类型正确，写入均成功。
const deduct = `
  if redis.call('EXISTS', KEYS[2]) == 1 then return 'DUPLICATE' end
  if tonumber(redis.call('GET', KEYS[1]) or '0') < 1 then return 'EMPTY' end
  redis.call('DECR', KEYS[1])
  redis.call('SET', KEYS[2], 'done')
  return 'OK'
`
await cluster.eval(deduct, { keys: [stockKey, markerB] })
// EVAL <脚本> 2 stock:{42:0} dedup:{42:0}:1001
// 首次 OK，100 → 99。同桶重试 DUPLICATE，仍为 99。
```

**记忆口诀：锁管谁正在做，幂等标记管这笔事做没做过。**

**重学 · 换桶后还能去重吗？**　订单 1001 第一次扣减成功，标记仍在，但 Node.js 没收到回复。重试时如果换到 1 号桶，用 dedup:{42:1}:1001 检查，能识别上次扣减吗？为什么？

<details>
<summary>展开核对</summary>

你判断不能，因为换了桶。你还问两个桶是否一定在不同服务器。按前例，槽 4560 和 497 都由 A 负责。即使同一台服务器，两个标记键名不同，第二次 EXISTS 仍返回 0。

</details>

```js
// 假设两桶初始各 100 件，首次已在 0 号桶成功扣减
await cluster.eval(deduct, { keys: ['stock:{42:1}', 'dedup:{42:1}:1001'] })
// Redis: EVAL <脚本> 2 stock:{42:1} dedup:{42:1}:1001 → OK
// 两桶各剩 99，订单只买 1 件，却合计扣了 2 件
```

**重学 · 首次随机，重试取模**　订单 1001 第一次由 Node.js 服务 A 随机选中 0 号桶，扣减结果未知。重试到了服务 B，只有订单号，没有保存首次桶号。此时改用 1001 % 10 能找回原桶吗？为什么？应该如何设计？

<details>
<summary>展开核对</summary>

你判断找不回，但不确定如何设计。1001 % 10 得到 1，不能还原先前随机选的 0。对于这笔结果未知的旧请求，先核对扣减记录，不能直接换桶重扣。

</details>

**固定桶数且不换桶**时，所有服务从第一次就用同一规则。

```js
const bucket = 1001 % 10 // A 和 B 都得到 1
```

**允许随机选桶或换桶**时，先在共享的 MySQL 订单记录中确定桶号，再扣库存。假设订单行已存在，order_id 唯一，bucket_id 初始为空。两个服务即使同时提出不同桶号，也都读取数据库最终确定的结果。以下使用自动提交，读主库。

```js
const id = 1001
const candidate = Math.floor(Math.random() * 10)
await db.execute('UPDATE orders SET bucket_id = ? WHERE order_id = ? AND bucket_id IS NULL', [candidate, id])
const [[row]] = await db.execute('SELECT bucket_id FROM orders WHERE order_id = ?', [id])
const tag = '{42:' + row.bucket_id + '}'
await cluster.eval(deduct, { keys: ['stock:' + tag, 'dedup:' + tag + ':' + id] })
// 若首次记录为 0，重试还是 EVAL <脚本> 2 stock:{42:0} dedup:{42:0}:1001
// 首次成功且标记仍在时，重试返回 DUPLICATE
```

**先定桶，再扣减，超时查原桶。** 此例只演示首次绑定和同桶重试。换桶要另行协调，结果未知时不能换桶。保存桶号不等于扣减成功，Redis 标记丢失时还要核对可靠的业务记录。

**课堂自测 · 数据库放在入口会怎样？** 每秒 10 万次抢购都先访问 MySQL 确定库存桶，再去 Redis 扣减。这样做有什么性能问题？

<details>
<summary>展开核对</summary>

你指出 MySQL 可能扛不住。前例适合已有订单的重试。若每次抢购都执行一次 UPDATE 和一次 SELECT，每秒就会有约 20 万条 SQL 到达数据库，即使绝大多数请求抢不到。实际能否承受取决于部署和负载。

</details>

**复习改编 · 预扣后的页面状态**　先简化为固定 10 桶、不换桶，客户端重试沿用相同的请求编号。MySQL 是最终订单依据。

```js
const tag = '{42:' + (1001 % 10) + '}'
const result = await cluster.eval(deduct, { keys: ['stock:' + tag, 'dedup:' + tag + ':1001'] })
// Redis: EVAL <脚本> 2 stock:{42:1} dedup:{42:1}:1001 → OK
// Node.js 仅让首次预扣成功的请求进入 MySQL 下单流程
```

Redis 已预扣 1 件，MySQL 订单还没提交。此时前端应该显示「抢购成功」还是「处理中」？为什么？

- A. 抢购成功
- B. 抢购处理中，请稍候

<details>
<summary>展开核对</summary>

你选 B，因为订单还没创建成功。Redis 的 OK 只表示预留了库存。按本例的业务约定，MySQL 订单事务提交成功后才能显示抢购成功。

</details>

```js
// Node.js 已收到 Redis 预扣成功，随后 MySQL 下单失败
await connection.rollback() // MySQL 执行 ROLLBACK，确认订单未提交
return { status: 'FAILED' } // 此处还没处理 Redis
```

**课堂自测 · 订单失败后的库存**　Redis 预扣后库存从 100 变成 99。MySQL 明确回滚，订单最终失败，没有其他请求。只给前端返回失败，不处理 Redis，长期来看会造成什么问题？

<details>
<summary>展开核对</summary>

你判断会少卖，并提出用 MQ 异步补偿。MySQL 回滚只撤销本次数据库事务，Redis 仍为 99，MySQL 为 100。消费者收到消息后应核对这笔预扣，幂等地给原桶补回 1 件，避免重复投递时多加库存。

</details>

```js
// Node.js 伪代码，假设下单已明确失败
await connection.rollback() // MySQL: ROLLBACK 成功
// 故障点：进程在这里宕机
await mq.publish('restore-stock', { orderId: 1001, productId: 42, bucket: 1, qty: 1 })
```

**课堂自测 · 消息还没发出去**　MySQL 已确认回滚，Node.js 在发消息前宕机。假设没有其他补偿记录或对账机制，MQ 消费者能知道要给订单 1001 补库存吗？为什么？

<details>
<summary>展开核对</summary>

你问服务重新启动后怎么恢复。按原条件无法自动恢复。MQ 没收到消息，Node.js 重启也不会从断点继续。

</details>

### 本地消息表：重启后谁来补发？

「本地」指业务服务使用的同一个 MySQL 数据库。沿用[第七课取消订单](./execution.md#取消订单和创建补偿任务)：假设订单 1001 已存在，已预扣 1 号桶的一件库存。取消成功时，把发消息的任务一起提交。以下只演示一次有效取消。

```sql
START TRANSACTION;
UPDATE orders SET status = 'CANCELLED' WHERE id = 1001 AND status = 'PENDING';
-- Node.js 检查 affectedRows，只有 1 才继续，否则回滚并退出
INSERT INTO outbox (id, order_id, product_id, bucket_id, qty, status)
VALUES ('restore-1001', 1001, 42, 1, 1, 'PENDING');
COMMIT;
```

提交后即使 Node.js 退出，MySQL 里仍有这行记录。后台发送程序启动时和之后定期执行以下逻辑（单任务伪代码，publish 等待 MQ 确认）。

```js
const [[task]] = await db.query("SELECT * FROM outbox WHERE status='PENDING' LIMIT 1")
if (task) {
  await mq.publish('restore-stock', task)
  await db.execute("UPDATE outbox SET status='SENT' WHERE id=?", [task.id])
}
```

SENT 只表示 MQ 已确认接收。消费者按任务 ID 幂等补库存，重复投递也只能补一次。

**课堂自测 · 换一台机器能补发吗？** A 已提交订单 1001 的待发送记录，发消息前机器永久损坏。B 运行同一份 Node.js 后台程序，连接同一个仍可用的 MySQL。B 能接手吗？

<details>
<summary>展开核对</summary>

你认为「本地」意味着只有 A 能处理。这里的本地指订单表和消息表能参与同一个数据库事务。A 和 B 都能访问该库，B 启动扫描任务后可以查到 A 已提交的记录。前面 localStorage 的类比只说明持久化，不能用它推断共享范围。

</details>

```js
// 服务器 B 的 Node.js 后台任务
const [rows] = await db.query("SELECT id FROM outbox WHERE status='PENDING' AND order_id=1001")
// MySQL 返回 [{ id: 'restore-1001' }]
```

**课堂自测 · 两台服务同时扫描**　A、B 都执行上面的普通 SELECT，有可能查到同一条任务并重复发送吗？

<details>
<summary>展开核对</summary>

你判断有可能。A 查到 PENDING 后，若还没改状态，B 也可能查到 PENDING。查询没有让 A 独占任务。

</details>

让两个 Node.js 实例都先尝试认领，再决定是否发送。假设 id 是主键，MySQL 自动提交。

```js
const [result] = await db.execute(
  "UPDATE outbox SET status='SENDING' WHERE id=? AND status='PENDING'",
  ['restore-1001']
)
```

**课堂自测 · 认领任务**　A、B 都查到了同一条 PENDING 任务。A 先执行条件更新并提交，B 随后执行同一条 UPDATE。B 的 affectedRows 是多少？它还应该发消息吗？

<details>
<summary>展开核对</summary>

你判断 B 不该发送，行数的语音不清。A 把 PENDING 改成 SENDING，affectedRows 为 1。B 执行时 id 仍匹配，但状态条件不匹配，affectedRows 为 0。

</details>

```js
// Node.js 接上面的条件更新，仅展示发送前的判断
if (result.affectedRows === 0) return
await mq.publish('restore-stock', task)
```

**课堂自测 · 任务卡在发送中**　A 已把任务改为 SENDING，随后在发送前退出。B 只扫描 PENDING，能自动接手这条任务吗？为什么？

<details>
<summary>展开核对</summary>

你判断会卡在 SENDING。普通扫描只找 PENDING，所以 B 即使重启也看不到它。

</details>

给认领加一个期限（租约）。例如 A 在 10:00:00 认领，期限 30 秒。10:00:30 后若仍未标记 SENT，B 可以尝试接管。30 秒只是示例。扫描和认领都要包含超时任务。

```sql
SELECT id FROM outbox WHERE status='PENDING'
   OR (status='SENDING' AND lease_until <= NOW());
```

```js
// Node.js 每次认领生成新标识，MySQL 自动提交
const token = crypto.randomUUID()
const [claim] = await db.execute(`
  UPDATE outbox SET status='SENDING', token=?, lease_until=NOW()+INTERVAL 30 SECOND
  WHERE id=? AND (status='PENDING' OR (status='SENDING' AND lease_until<=NOW()))
`, [token, task.id])
if (claim.affectedRows !== 1) return
await mq.publish('restore-stock', task) // 等 MQ 确认
await db.execute("UPDATE outbox SET status='SENT' WHERE id=? AND token=?", [task.id, token])
```

新标识防止旧发送者覆盖新认领状态。租约到期只表示允许重试，不能证明上次没发出去。

**课堂自测 · 消费者重复收到补偿消息**　A 已发出消息，MQ 已接收，但 A 没来得及写 SENT。租约到期后 B 又发送了同一条 restore-1001。消费者能每收到一次就直接给库存加 1 吗？为什么？

```js
await redis.incr('stock') // INCR stock → 100
await redis.incr('stock') // 重复消费 → 101
```

<details>
<summary>展开核对</summary>

你提出 SET 或 SET NX。直接 SET stock 100 会覆盖其他订单的扣减。SET stock 100 NX 在库存键存在时不会写入。应该让 SET NX 判断同一笔补偿是否做过，让 INCR 归还一件库存。

</details>

```js
// Redis 执行，假设库存键存在且为正常范围的整数，标记保留至所有重试结束
const restore = `
  if not redis.call('SET', KEYS[2], '1', 'NX') then return 0 end
  redis.call('INCR', KEYS[1])
  return 1
`
// Node.js 两次收到同一任务时使用同一个标记，两个键同槽
await cluster.eval(restore, { keys: ['stock:{42:0}', 'restore:{42:0}:1001'] })
// EVAL <脚本> 2 stock:{42:0} restore:{42:0}:1001
// 首次返回 1，库存 99 → 100。重复返回 0，不再修改库存。
```

Lua 执行中途报错不会自动回滚。若 INCR 失败，前面的标记可能保留，需核实后修复。

```js
const marked = await cluster.set('restore:{42:0}:1001', '1', { NX: true })
// SET restore:{42:0}:1001 1 NX → OK
if (marked) await cluster.incr('stock:{42:0}') // INCR stock:{42:0}
```

**课堂自测 · 标记成功后进程退出**　如果把 SET NX 和 INCR 拆成两条 Node.js 调用，标记写成功后、执行 INCR 前进程退出。消息重投时，库存还能补回来吗？

```js
const result = await redis.set('restore:1001', '1', { NX: true })
// 首次 SET restore:1001 1 NX → "OK"，进程在这里退出
// 重投时同一命令返回 nil，Node.js 收到 null
if (result) await redis.incr('stock') // 重投时跳过 INCR stock
```

<details>
<summary>展开核对</summary>

你判断补不回来。重试会执行 if 条件判断，但 null 为假，跳过了分支里的 INCR。标记还在，库存仍是 99。Lua 把两步放到 Redis 内执行，消除了两次客户端调用之间的中断窗口。

</details>

**课堂自测 · Lua 运行时报错**　以下是单机 Redis 示例，标记最初不存在。

```js
await redis.set('stock', 'abc') // SET stock abc → OK
await redis.eval(`
  redis.call('SET', 'restore:1001', '1', 'NX')
  redis.call('INCR', 'stock')
  return 1
`, { keys: [] }) // EVAL <脚本> 0 → 整数类型错误
```

第一步写入的幂等标记还存在吗？第三步还会执行吗？

<details>
<summary>展开核对</summary>

你答对了后半题。redis.call 的错误未被捕获，脚本终止，return 1 不执行。第一步成功的写入不会自动回滚，GET restore:1001 仍返回 "1"，GET stock 仍返回 "abc"。上方带去重判断的正式脚本重试时会把它误判为已补偿。

</details>

**记忆口诀：出错前的写入保留，未捕获的错误让后续代码停止。**

**课堂自测 · 先检查库存**　假设库存为 "abc"，补偿标记不存在。

```js
const checkedRestore = `
  local stock = tonumber(redis.call('GET', KEYS[1]))
  if not stock then return -1 end
  if not redis.call('SET', KEYS[2], '1', 'NX') then return 0 end
  redis.call('INCR', KEYS[1])
  return 1
`
await cluster.eval(checkedRestore, { keys: ['stock:{42:0}', 'restore:{42:0}:1001'] })
// Redis: EVAL <脚本> 2 stock:{42:0} restore:{42:0}:1001 → -1
```

还会出现标记写入成功、库存补偿失败吗？

<details>
<summary>展开核对</summary>

你答对了。tonumber("abc") 返回 nil，脚本在写标记之前返回 -1。原子执行保证检查与后续操作之间没有其他命令插入，但 tonumber 只判断能否转成 Lua 数字。

</details>

**课堂自测 · 数字与整数**　只把库存改为 "1.5"，标记最初不存在。tonumber 能识别小数，INCR 只接受整数。脚本在哪一步停下？标记会留下吗？

<details>
<summary>展开核对</summary>

你答对了。tonumber("1.5") 能通过，SET NX 写入标记，INCR 报错。库存仍为 "1.5"，标记仍为 "1"。实际校验需符合库存的整数格式和允许范围。

</details>

**记忆口诀：事务一起提交，后台扫描补发，消费端去重。**

取消订单能提交事务。若创建订单本身已回滚，同事务的消息也会消失。原场景需要在预扣前独立提交可追踪的请求记录，后台核对未完成请求、订单和实际预扣结果，确认需要补偿后再创建消息。

**课堂自测 · 库存分桶**　商品 42 有 1000 件库存。如果拆成 10 个各有 100 件的库存键，命名为 product:{42}:stock:0 到 product:{42}:stock:9，能把写入分散到多个主节点吗？为什么？

<details>
<summary>展开核对</summary>

你发现随机分桶可能有的桶先空、有的还有库存。若只试一个桶就判定整个商品售罄，确实可能少卖。另一个问题是所有键共用标签 42，仍然集中在槽 8000。

</details>

**Hash Tag 有什么用？** 花括号决定用键名的哪部分计算槽号。标题和价格要一起 MGET，就用相同标签让它们同槽。独立扣减的库存桶要分散写入，可以去掉花括号，让桶号也参与计算。不同槽可能仍在同一主节点，实际分布看槽归属。

```text
product:{42}:stock:0 → 只算 42 → 槽 8000
product:{42}:stock:1 → 只算 42 → 槽 8000
product:42:stock:0   → 算完整键 → 槽 4540
product:42:stock:1   → 算完整键 → 槽 413
```

```js
// Node.js 调用上面的 Lua，Redis 只检查选中的桶
const result = await cluster.eval(script, { keys: ['product:42:stock:0'] })
// EVAL <脚本> 1 product:42:stock:0 → 0（该桶库存不足）
```

**课堂自测 · 一个桶空了怎么办？**　0、1、2 号桶分别剩 0、30、50 件。下单买 1 件，随机选中 0 号桶，Lua 明确返回 0。如何避免误判整个商品售罄？

<details>
<summary>展开核对</summary>

你说暂时没有思路。返回 0 只说明这个桶没有扣成功。换到 1 号桶，Lua 把 30 扣到 29，返回 1。此时立即停止，2 号桶仍有 50 件。

</details>

```js
// Node.js 按本次选桶顺序逐个尝试，Redis 执行上面的单桶 Lua
for (const id of [0, 1, 2]) {
  const key = 'product:42:stock:' + id
  const result = await cluster.eval(script, { keys: [key] })
  if (result === 1) break
}
// EVAL <脚本> 1 product:42:stock:0 → 0
// EVAL <脚本> 1 product:42:stock:1 → 1，停止
```

只在明确返回库存不足时换桶。超时可能已经扣成功，应停止尝试，按订单号核实扣减结果。示例只演示单次请求，不含跨桶订单去重。桶多时可以限制尝试次数，部分桶失败只能说明本次未抢到，不能断言全局售罄。

**课堂自测 · 跨桶重试**　订单 1001 只买 1 件。两个桶都有库存。为单独观察去重，假设第一次已扣成功，只有回复丢失，标记仍在。下面只展示去重步骤。

```js
// Node.js 首次选 0 号桶，Redis 执行成功，客户端超时
await cluster.set('dedup:{bucket0}:1001', '1', { NX: true })
// SET dedup:{bucket0}:1001 1 NX → OK，0 号桶已扣 1 件

// 另一次请求重试同一订单，选中 1 号桶
await cluster.set('dedup:{bucket1}:1001', '1', { NX: true })
// SET dedup:{bucket1}:1001 1 NX → ?
```

同一笔订单 1001 换桶重试，两个桶分别用 SET NX 去重。第二次能被拦住吗？为什么？

- A. 能，因为订单编号都是 1001。
- B. 不能，因为两个 Redis Key 不一样。

<details>
<summary>展开核对</summary>

你说不确定。选 B。假设两个标记最初都不存在，第一次只创建了 0 号桶的标记。第二次检查的是 1 号桶的完整键名，仍不存在，所以也返回 OK。如果成功就扣库存，同一笔订单会扣两次。

</details>

```text
SET dedup:{bucket0}:1001 1 NX  # 首次 OK
SET dedup:{bucket1}:1001 1 NX  # 换桶 OK
SET dedup:{bucket0}:1001 1 NX  # 原标记仍在，返回 nil
```

花括号里的标签决定槽号，完整键名决定是不是同一个键。订单级去重需要跨桶复用同一业务标识。单独写标记和扣库存仍可能中途失败，不能仅凭标记断定订单成功。

**课堂自测 · 订单标记与库存跨槽**　假设统一订单标记在 A，库存键在 B。一段 Lua 能原子完成去重和扣减吗？

```js
// Node.js 发起最小测试，只验证这两个键能否一起交给脚本
await cluster.eval('return 1', {
  keys: ['dedup:order:1001', 'product:42:stock:1']
})
// Redis: EVAL "return 1" 2 dedup:order:1001 product:42:stock:1
// → CROSSSLOT，脚本未执行
```

<details>
<summary>展开核对</summary>

你判断不同节点不能一起操作，正确。普通多键 EVAL 和原生 MGET 都要求键在同一个槽。同一节点也可能负责多个槽，所以只看节点还不够。

</details>

若订单固定在 1 号桶，可用 `dedup:{42:1}:1001` 和 `stock:{42:1}` 让两键同槽。这样只保证桶内操作可一起执行，换桶后仍需防止重复扣减。

**课堂自测 · 超时重试如何回到原桶？**　固定 10 个库存桶，订单 1001 首次请求超时，随后重试三次。没有额外保存桶号，Node.js 每次重新计算。选哪种方式？为什么？

```js
const orderId = 1001
// 方案 A：随机选择
const randomBucket = Math.floor(Math.random() * 10)
// 方案 B：根据订单编号取模
const stableBucket = orderId % 10
```

<details>
<summary>展开核对</summary>

你选了 A。随机结果可能是 1、7、2、1。第一次已在 1 号桶扣减并写入 dedup:{42:1}:1001，7 号桶检查的却是 dedup:{42:7}:1001，可能再次扣减。B 每次都是 1。取模只保证回到原桶，防重复仍依赖桶内 Lua 检查有效的订单标记。

</details>

**课堂自测 · 何时能换桶？**　订单 1001 按取模选中 1 号桶，首次请求后只有两种情况。A. Lua 明确返回库存不足，未扣减。B. 请求超时，是否扣减未知。哪种情况可以考虑换桶？为什么？

<details>
<summary>展开核对</summary>

选 A。假设同一订单没有其他并发尝试，1 号桶明确未扣，可以考虑换到 2 号桶。B 只说明没收到回复，库存可能已经扣减，直接换桶可能多扣。

</details>

取模只决定起始桶。允许换桶时，要为订单持久记录当前尝试的桶号，并防止并发切换。例如订单 1001 已从 1 号切到 2 号，2 号请求超时，就先查 2 号的处理记录，不能只靠取模回到 1 号，也不能直接尝试 3 号。

即便槽分配很均匀，单个爆款键的写请求仍集中在一个主节点。把这个键搬到新分片，写入压力也会跟着过去。若压力主要来自详情页读取，且允许短暂显示旧价格，可以让应用做短时本地缓存，或让部分请求读副本。两种办法都可能让用户晚一点看到新价格。[Redis Cluster 规范](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/)

## 主节点宕机后，谁接管这些槽

Cluster 自己检测故障。主节点失效时，符合条件的副本发起选举，拿到多数有投票权的主节点授权后才能自动接手。所以 Cluster 通常无需另配 Sentinel。分片本身不会生成冗余副本。主分片若没有可用副本，故障时就没有节点能自动接管它的槽。若失去有投票权的主节点的多数，集群也无法靠少数节点继续正常提供写服务。

**课堂答疑 · 分了槽，主节点挂了谁来读写？**

假设另加三台机器做副本。每个主节点负责多个槽。A 负责 0～5460，B 负责 5461～10922，C 负责 10923～16383。按 Redis 的槽算法，`product:42` 落在 12432 号槽，归 C。

| 阶段 | 写入 | 默认读取 | 可选副本读 |
| --- | --- | --- | --- |
| 正常 | C | C | C1 |
| C 故障，切换中 | 可能暂时失败 | 可能暂时失败 | 不保证可用 |
| C1 接管，客户端更新路由后 | C1 | C1 | 若没有其他副本，能否回退到主节点取决于客户端配置 |

C1 早已在复制 C 的数据。它获得 A、B 授权后接管 C 的全部槽，无需哨兵，也无需重新计算键的槽号。复制是异步的，最后几次写入可能未同步。开启副本读时，客户端要选择对应分片的副本，并在副本连接上使用 READONLY，允许读到旧值。

**课堂自测 · 重新分槽能恢复数据吗？**　如果只有 A、B、C 三个主节点，没有副本，C 宕机后，A、B 能仅靠重新分配槽号恢复 product:42 的原值吗？为什么？

<details>
<summary>展开核对</summary>

你判断不能，担心 A、B 内存不够。按前例每台可用 20 GB，均分 30 GB 后每台只需 15 GB，容量够。问题是 A、B 从没存过 C 的商品。把 12432 号槽交给 A，只能决定以后向谁请求，无法让 A 凭空得到 `product:42` 的原值 100。若 MySQL 有原始商品数据，可以另行回源重建缓存。

</details>

**课堂自测 · 槽不完整**　C 宕机且没有副本，C 的槽无人服务。A、B 都正常且能互相通信。你会选哪种方案？为什么？

- 方案 A：整个集群停止对外提供服务。
- 方案 B：只有 C 负责的槽不可用，A、B 继续提供服务。

<details>
<summary>展开核对</summary>

你希望 A、B 继续服务，对应方案 B，这样还能访问部分商品。Redis Cluster 默认要求全部槽都有节点服务。确认 C 故障后，集群进入失败状态，默认连 A、B 的普通读写也会被拒绝。设置 `cluster-require-full-coverage no` 可允许 A、B 继续服务自己的槽，前提是它们仍能联系到多数主节点。C 上的数据不会因此恢复。[官方配置说明](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/)

</details>

**课堂自测 · 网络分区**　另一种故障：A、B、C 都正常，但 A 与 B、C 之间网络断开。即使关闭全槽覆盖要求，A 在超过集群节点超时时间后还能继续接受写入吗？为什么？

<details>
<summary>展开核对</summary>

你判断正确，A 不再接受写入。三个负责槽的主节点中，多数至少是两个。A 只能看到自己，超时后停止接受写入。B、C 互通，占多数，关闭全槽覆盖要求后仍能服务自己的槽。允许缺槽没有取消多数派要求。

</details>

配置 `cluster-require-full-coverage no`，分区超时且状态稳定后，Node.js 分别直连 A 和 B，客户端均能到达目标节点。

```js
await a.set('product:1', '100') // Redis A 执行 SET product:1 100 → CLUSTERDOWN
```

```js
await b.set('product:3', '100') // Redis B 执行 SET product:3 100 → OK
```

**课堂自测 · 副本算一票吗？**　仍是三个主节点，关闭全槽覆盖要求。A 和自己的副本 A1 被隔在一起，B、C 在另一侧。超时后，Node.js 仍可直连 A。

```js
await a.set('product:1', '100') // Redis A 收到 SET product:1 100
```

A 多了 A1 这个同伴，能继续写吗？为什么？

<details>
<summary>展开核对</summary>

你回答「算」，认为 A1 也算一票。判断多数派时只数负责槽的主节点。A1 复制 A 的数据，没有独立负责的槽。A 这一侧仍只有 1 个主节点，达不到 3 个主节点中的多数（2 个）。超时后 A 拒绝这次 SET，返回 CLUSTERDOWN。

</details>

**记忆口诀：副本可以被选为主节点，但作为副本时没有投票权。**

## 课堂答疑与常见误区

**摸底时提到「算一下 key 落在哪个区间」。这个区间会随机器数量变化吗？** Redis Cluster 固定使用 16,384 个槽。加一台主节点后，键算出的槽号不变，变化的是谁负责这些槽。要真正分担旧数据，还要把部分槽及其中的键迁给新节点。若所有压力来自同一个键，迁槽只会把压力转移到另一台机器上。

## 面试追问

<details>
<summary>口答 · 为什么增加分片后，一个爆款商品的写请求仍然很慢？</summary>

分片能把不同键分给不同的主节点，但一个键只能归一个槽负责。迁移整个槽只会改变处理这个键的机器。如果写入是可以分段累加的浏览计数，可以按多个键分别计数，再汇总读取。代价是读取成本更高，跨槽汇总也很难得到同一瞬间的结果。涉及库存扣减时要另外设计如何防止超卖。

</details>

<details>
<summary>换个条件 · 迁移中刚收到 ASK，下次访问同槽另一个键，应该直接去新节点吗？</summary>

先按原路由访问。ASK 只告诉客户端本次请求要临时换节点，同槽别的键可能还在原节点。收到 MOVED 时再根据提示更新路由。

</details>

## 思维导图

```mindmap height=380 foldLevel=2
# Redis Cluster
## 扩容
### 不同主节点分担槽
### 迁移槽和对应的键
## 路由
### MOVED 更新路由
### ASK 临时重试
## 数据分布
### 同槽多键与哈希标签
### 单键热点
## 故障转移
### 副本与主节点多数授权
```

---

[回到学习地图](../redis.md) · [用面试题复习](./interview.md)
