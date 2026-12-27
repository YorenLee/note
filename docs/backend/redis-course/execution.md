# 07 · 并发控制

## 知识体系总结

✅ 表示已学过。第 10 课重点复习报错后的执行结果，以及锁和幂等标记的区别。

```text
并发控制
├── 原子性 ✅
│   ├── 单条命令 → INCR、HINCRBY、APPEND
│   ├── Lua 脚本 → 判断和写入期间其他命令无法插入
│   └── 不支持自动回滚 → Lua 未捕获错误后中止，之前的写入保留
├── Pipeline ✅
│   └── 减少网络往返 → 不保证整批隔离
├── Redis 事务 ✅
│   ├── MULTI / EXEC → 先排队，再连续执行
│   ├── 入队错误与执行错误 → 前者整批拒绝，后者其余命令继续
│   └── WATCH 乐观锁 → 先监视再读，冲突后重读重算
├── 幂等性 ✅
│   ├── SET NX → 只有登记成功才执行业务
│   ├── 唯一请求编号 → 同一业务重试时复用
│   └── 去重有效期 → 覆盖重试窗口
└── 分布式锁 ✅
    ├── 互斥加锁 → 同一资源同一键，每次加锁用新标识
    ├── 原子设置过期时间 → SET NX EX
    ├── Lua 安全解锁 → 比较标识和删除一起执行
    └── 自动续期 → 看门狗定期校验并续期，线程阻塞可能导致失效
```

**同一个 SET NX，为什么既能加锁又能去重？**

Redis 原子地完成「键不存在才写入」。键代表什么、什么时候删除，由业务决定。

| 用途 | Redis 命令示例 | 什么时候删除 |
| --- | --- | --- |
| 锁：谁正在处理这份资源 | `SET lock:product:9 token_A NX EX 10` | 做完后校验 token 再释放 |
| 去重：这次请求登记过吗 | `SET seen:request:42 1 NX EX 300` | 做完仍保留，覆盖重试窗口 |

单条命令的原子性不延伸到后续业务。若登记后、扣库存前宕机，标记存在也不能证明扣减成功。

**错误处理记忆口诀**

- **普通 Pipeline**　单条报错，后续照跑，成功的不回滚。
- **事务入队错误**　整批放弃，一条都没执行。
- **事务执行错误**　遇错继续，前面保留。
- **Lua 执行错误**　遇错停止，前面保留（使用 `redis.call` 且未捕获错误）。

复习时先看错误发生在入队还是执行阶段，再看后续命令是否继续。[对照代码和最终结果](#报错速查)

[自增代码对照](#incr-和-incrby-怎么写) · [报错速查](#报错速查) · [读写冲突](#用-watch-检查读完以后有没有人改过) · [分布式锁演进](#分布式锁的完整演进过程) · [锁过期](#锁过期后谁能解锁) · [重试去重](#同一次阅读重试怎样只计一次) · [面试复习](#面试复习)

## 报错速查

**先问有没有开始执行，再问出错后还会不会继续。** 这里的原子执行指执行期间其他客户端的命令不能插入。已经执行的写入能否撤销，需要单独判断。

假设每一轮都从同一份数据开始。标题是「旧标题」，阅读量误存为 `hello`，状态是 `draft`。依次做三件事：改标题、阅读量加一、发布。第二步会失败。复习时先遮住最后两列，猜标题和发布状态。

| 执行方式 | 第二步发生什么 | 第一步的标题 | 第三步的状态 |
| --- | --- | --- | --- |
| 普通 Pipeline，三条都已送达 | INCR 返回错误，后续照常执行 | 新标题 | published |
| MULTI 中 INCR 多传一个参数 | 入队报错，EXEC 拒绝整批 | 旧标题 | draft |
| 全部入队，EXEC 时 INCR 遇到 hello | 该项报错，下一条继续 | 新标题 | published |
| Lua 用 redis.call，错误未捕获 | 脚本在第二步中止 | 新标题 | draft |
| Lua 用 redis.pcall，收到错误仍继续写 | 脚本按代码选择继续 | 新标题 | published |
| WATCH 发现监视的键已被改过 | EXEC 放弃，三步都没执行 | 本次不改 | 本次不改 |

**最容易混淆的三种结果**：整批没开始、执行到一半停下、某条失败但继续。只有后两种已经写入了新标题。网络超时另算，客户端没收到结果，不能据此断定 Redis 没执行。

### Lua 报错时，前后两次写入分别怎样

**课堂自测 · 报错后还会写入成功状态吗？** 初始 views 为 hello，另外两个键不存在。

```js
const script = `
  redis.call('SET', 'request:001', '1')
  redis.call('INCR', 'views')
  redis.call('SET', 'status', 'success')
`
await redis.eval(script)
```

- A. 第一条回滚，第三条不执行。
- B. 第一条保留，第三条不执行。
- C. 第一条保留，第三条继续执行。

<details>
<summary>展开核对</summary>

B。第二行的错误未捕获，脚本中止。request:001 仍是 1，views 仍是 hello，status 不存在。同样三条命令若在 MULTI 中都已入队，EXEC 会继续执行第三条，结果是 C。

</details>


```text
redis.call('SET', KEYS[1], '新标题')     -- 第一步已生效
redis.call('INCR', KEYS[2])             -- 第二步遇到 hello，抛错
redis.call('SET', KEYS[3], 'published') -- 不会运行到这里
```

可以把未捕获的错误类比为 JavaScript 函数里的 throw。后面的语句不再执行，之前做过的修改仍然存在。把第二行改成 `local result = redis.pcall('INCR', KEYS[2])` 后，Redis 命令错误会作为值交回脚本。如果代码不检查错误而继续执行，第三行仍会发布文章。两种调用都不提供自动回滚。

**假如不希望标题被部分修改**，应先检查参数、计数器类型和允许的数值范围，再开始写入。把校验和修改放在同一段短脚本中，避免检查后数据被别的客户端改掉。长脚本会让其他请求等待。

参考 [Redis Lua API](https://redis.io/docs/latest/develop/programmability/lua-api/) 和 [Redis 事务错误处理](https://redis.io/docs/latest/develop/using-commands/transactions/)。

## 一条命令和一次请求相差多远

**课堂自测 · 重学 · 两次阅读**　文章 42 的阅读量是 100。两位不同读者各打开一次，没有重试。两个 Node.js 请求都执行下面的函数。

```js
async function addView() {
  const views = Number(await redis.get('views:42'))
  await redis.set('views:42', views + 1)
}
```

Redis 依次执行 A 的 GET、B 的 GET、A 的 SET、B 的 SET。最终阅读量是多少？两次 SET 各写入什么值？

<details>
<summary>展开核对</summary>

你答对了 101，并指出 B 的局部变量仍是 100。A 和 B 各自在 Node.js 中算出 101，发给 Redis 的都是 SET views:42 101。第二次写入覆盖第一次结果，造成丢失更新。

</details>

[第 01 课](./request.md)讲过，Redis 主线程可以依次执行许多客户端发来的命令。两个用户的 HTTP 请求会分别经过应用代码、客户端连接、网络和 Redis。Redis 只看到到达自己的命令，看不到「这一段 JavaScript 要算作一个整体」的意图。

假设两个进程都用「取当前值，在本地加一，写回」的算法。把一次执行按 Redis 收到命令的顺序排好。

```mermaid
%%{init: {'theme':'base', 'sequence':{'mirrorActors':false,'width':112,'actorMargin':32}, 'themeVariables': { 'primaryColor': '#f9fafb', 'primaryTextColor': '#1f2937', 'primaryBorderColor': '#9ca3af', 'lineColor': '#4b5563', 'actorBkg': '#f9fafb', 'actorTextColor': '#1f2937', 'actorLineColor': '#4b5563', 'signalColor': '#4b5563', 'signalTextColor': '#1f2937', 'labelBoxBkgColor': '#f9fafb', 'labelBoxBorderColor': '#9ca3af', 'labelTextColor': '#1f2937', 'loopTextColor': '#1f2937', 'noteBkgColor': '#fef3c7', 'noteTextColor': '#1f2937', 'noteBorderColor': '#9ca3af' }}}%%
sequenceDiagram
    participant A as 进程甲
    participant R as Redis
    participant B as 进程乙
    rect rgb(248, 250, 252)
        A->>R: 读计数
        R-->>A: 100
        B->>R: 读计数
        R-->>B: 100
        A->>R: 写入 101
        B->>R: 写入 101
        Note over R: 两次点击只增加了 1
    end
```

| Redis 执行顺序 | 进程甲的本地变量 | 进程乙的本地变量 | Redis 中的值 |
| --- | --- | --- | --- |
| 甲读取 | 100 | 未读 | 100 |
| 乙读取 | 100 | 100 | 100 |
| 甲写回 101 | 101 | 100 | 101 |
| 乙写回 101 | 101 | 101 | 101 |

没有两条命令同时执行，但两个「读取到写回」的区间重叠了。即使只有一个 Node.js 进程，函数等待异步读取期间，其他请求也可以继续运行。

### INCR 和 INCRBY 怎么写

同一篇文章，两种写法都从 100 开始。下面用 `node-redis`，每个请求各调用一次。先对照 Node.js 发出去的内容。

```js
// 写法一：Node.js 算出最终值，再交给 Redis 覆盖
async function addInNode(delta) {
  const old = Number(await redis.get('views:42'))
  await redis.set('views:42', old + delta)
}

// 写法二：把增量交给 Redis，在执行时读取当前值并累加
async function addInRedis(delta) {
  return redis.incrBy('views:42', delta)
}

// 只加 1 时，下面两行是等价写法，任选一行
await redis.incr('views:42')
// await redis.incrBy('views:42', 1)
```

**同样是 A 加 2、B 加 5，Redis 收到什么？** 每列独立推演。左边假设两个 GET 都先于写入。

| 顺序 | A、B 调用 addInNode | A、B 调用 addInRedis |
| --- | --- | --- |
| 1 | A 发 `GET views:42` → 100 | A 发 `INCRBY views:42 2` → 102 |
| 2 | B 发 `GET views:42` → 100 | B 发 `INCRBY views:42 5` → 107 |
| 3 | A 发 `SET views:42 102` → OK | 已完成 |
| 4 | B 发 `SET views:42 105` → OK | 已完成 |
| 最终值 | **105**，B 用旧值计算，覆盖了 A 的增量 | **107**，B 从 102 接着加 |

**Redis 内部怎样加？** 用 JavaScript 伪代码描述一条 INCRBY 的效果。假设键已存在且存的是小整数。下面的 read 和 write 都在 Redis 内部，整个过程只占一条命令，其他客户端的命令无法插到中间。

```js
function incrByInsideRedis(key, delta) {
  const current = Number(read(key))
  const next = current + delta
  write(key, next)
  return next
}
```

**课堂自测 · 重学 · 把加法交给 Redis**　阅读量重新设为 100，A、B 各执行一次 `await redis.incr('views:42')`。INCR 在 Redis 中读取当前值、加一并写回。假设 A 先执行，B 执行时从多少开始加？为什么这次和 GET 后再 SET 不同？

<details>
<summary>课堂答疑 · 两次都说 A 先执行，为什么结果不同？</summary>

你问两种写法是否都处于并发条件下。是的，A、B 同时发起请求，A 的第一条命令都先到。区别在于轮到 B 的第一条命令时，A 做完了什么。

| Redis 执行顺序 | Node.js 先读再写 | 直接自增 |
| --- | --- | --- |
| 1 | A GET 返回 100，Redis 中的值仍是 100 | A INCR 把 100 改成 101 |
| 2 | B GET 也返回 100 | B INCR 把 101 改成 102 |
| 3 | A SET 101 | 已完成 |
| 4 | B SET 101 | 已完成 |

若 A 的 GET 和 SET 全做完才轮到 B 的 GET，第一种写法也会得到 102。它依赖执行顺序。INCR 把读取、加一、写回合成一条命令，两次自增各执行一次时，谁先谁后都得到 102。

</details>

**课堂答疑 · INCRBY 为什么换个顺序也一样？** 你问为什么 A 先或 B 先，两条命令都能成功一次。「各成功一次」是这道题给定的前提，Redis 不保证网络请求恰好执行一次。假设只有这两次写入，A 发 `INCRBY views 2`，B 发 `INCRBY views 5`。A 先时 100 → 102 → 107，B 先时 100 → 105 → 107。每条命令只携带增量，执行时才读取当前值。两种顺序的中间结果不同，最终值相同。

**课堂复述 · 发增量还是发结果？** 你说对了，INCR 在 Redis 执行命令时读取当前值并加一。GET 也会读到执行当时的值，但 Node.js 拿到的是当时的副本。等 SET 写回时，这份副本可能已经过时。两个请求分别发 SET views 101 会相互覆盖，分别发 INCR views 则会在当前值上各加一次。

**课堂自测 · 重学 · 请求重试**　初始值 100，A 的加 2 成功后回复丢失，A 原样重试且成功，B 的加 5 成功一次。没有去重，最后是 107 还是 109？

```js
// A 的两次调用和 B 的一次调用分开触发
const addTwo = () => redis.incrBy('views:42', 2)
const addFive = () => redis.incrBy('views:42', 5)

try {
  await addTwo() // 假设已生效，但客户端等待回复超时
} catch (error) {
  // 仅复现本题的超时场景，实际业务不能对所有错误盲目重试
  await addTwo()
}
await addFive() // B 的请求
```

<details>
<summary>展开核对</summary>

你选对了 109（另一个选项是 107），并指出原子性不保证幂等性。A 丢失的是回复，第一次加 2 已经生效。重试再加 2，B 加 5，合计 100 + 2 + 2 + 5 = 109。

</details>

把计算交给 [INCR](https://redis.io/docs/latest/commands/incr/)，Redis 执行第一次加一时得到 101，执行第二次时从 101 加到 102。每次读取、修改、写回都在一条命令里，其他客户端的命令插不进去。这是此处所说的**原子性**。

### DECR 为什么仍可能超卖

```js
// 课堂反例：两个请求都可能通过判断
async function buy() {
  const stock = Number(await redis.get('stock:iphone'))
  if (stock <= 0) return '售罄'
  await redis.decr('stock:iphone')
  return '购买成功'
}
```

**课堂自测 · 最后一台手机**　库存为 1，A、B 都先 GET 到 1，再各自 DECR 并返回购买成功。最终库存是多少？Redis 单线程为什么仍会超卖？

<details>
<summary>展开核对</summary>

你判断会超卖。最终为 -1。两个 DECR 各自原子，本地判断和扣减之间却能插入其他请求。

</details>

单条 DECR 是原子的。要保证库存不为负，需要让「检查库存大于零」和「扣减库存」整体执行，中间不能插入另一笔扣减。

**课堂自测 · 单进程**　只运行一个 Node.js 进程，A 在 await GET 时能否处理 B？如果加锁，应该保护哪一段？

<details>
<summary>展开核对</summary>

你提出加锁，也判断能处理 B。所有请求要共享同一把商品锁，从查询前一直保护到判断和扣减完成。

</details>

`await` 暂停的是当前异步函数。A 发出 GET 后，B 可以在 A 恢复前也发出 GET。于是同一个进程里的两个请求也可能先后读到 1。进程内互斥锁要由所有扣减同一商品的请求共享，从 GET 前一直持有到扣减完成。若只锁 DECR，两个请求仍可能拿着旧库存依次扣减。

## 四种工具分别解决什么问题

### Pipeline 省掉了哪些等待

**课堂自测 · 重学 · 两条独立命令**　Node.js 已经知道要给文章 42 加 2 次阅读量，给文章 43 加 5 次。两条 INCRBY 用同一连接发送，每轮网络往返 2 ms，忽略计算和数据传输时间。逐条 await 和用普通 Pipeline 连续发出各要等多久？省掉的是哪段等待？

<details>
<summary>展开核对</summary>

你记得先收集再提交。用 node-redis 时，直接在队列上调用命令方法，最后调用 execAsPipeline()。

```js
const batch = redis.multi()
batch.incrBy('views:42', 2)
batch.incrBy('views:43', 5)
const [views42, views43] = await batch.execAsPipeline()
```

逐条等待约 4 ms，流水线约 2 ms。客户端省去了收到第一条回复后才发第二条的等待。

</details>

**课堂自测 · 重学 · 发送和执行**　后台要读取一个大集合的全部成员，同时给文章 43 增加 5 次阅读量。使用同一条连接，假设第一条命令在 Redis 主线程上执行了 50 ms（题设，不含网络传输）。

```js
const batch = redis.multi()                 // 在 Node.js 里创建队列
batch.sMembers('readers:42')                // 排入读取全部读者 ID 的命令
batch.incrBy('views:43', 5)                 // 排入阅读量加 5 的命令
const [ids, views] = await batch.execAsPipeline() // 发出两条命令，等结果
```

Redis 按下面的顺序收到命令。假设第二条已经到达。

```text
SMEMBERS readers:42
INCRBY views:43 5
```

第一条占用主线程的 50 ms 内，第二条能开始执行吗？为什么？

- A. 串行执行，第二条等待第一条完成。
- B. 并行执行，第二条在第一条运行期间执行。

<details>
<summary>展开核对</summary>

你抓住了命令仍在主线程串行执行这一点，选 A。即使第二条已到达，它也要等 SMEMBERS 执行完才能开始。它无需等 Node.js 收到第一条回复。Pipeline 省去的是客户端等待网络回复的时间。

</details>

假设浏览器只发一次商品列表请求，Node.js 已经知道三个商品编号，需要通过同一条已建立的 Redis 连接查库存。下面画的是 Node.js 和 Redis 之间的通信。

```js
const a = await client.get('stock:42')
const b = await client.get('stock:18')
const c = await client.get('stock:7')
```

第一行的 `await` 暂停当前异步函数，其他 HTTP 请求还能运行。问题在于这个函数明明已经知道第二个键，却要等第一条回复回来，才调用第二个 GET。

假设单程传输需要 1 毫秒，一次往返（RTT）需要 2 毫秒，暂时忽略执行时间、序列化和传输体积。

```text
逐条等待
0 ms  发 GET 42  →  2 ms  收到 8
2 ms  发 GET 18  →  4 ms  收到 3
4 ms  发 GET 7   →  6 ms  收到 0

流水线
0 ms  连续发 GET 42、GET 18、GET 7
1 ms  Redis 依次执行，依次生成回复 8、3、0
2 ms  客户端按顺序把回复交给对应的请求
```

**发下一条命令之前，无需等待上一条的回复。** 这就是 [Pipeline](https://redis.io/docs/latest/develop/using-commands/pipelining/)。同一连接上可以有多条命令同时等待回复。普通命令仍然依次执行，Redis 收到完整命令就可以开始处理，不需要等所有命令到齐。一批命令也可能拆成多个 TCP 包。

```js
// node-redis，同一个客户端、同一轮事件循环
const [a, b, c] = await Promise.all([
  client.get('stock:42'),
  client.get('stock:18'),
  client.get('stock:7')
])
```

三个 GET 调用都在等待之前发生。[node-redis 会自动合并同一轮事件循环中的命令](https://redis.io/docs/latest/develop/clients/nodejs/transpipe/)。`Promise.all` 负责汇总结果，是否使用流水线取决于客户端和连接。若发的是三个 HTTP 请求，单靠 Promise.all 也不会把它们变成一个 HTTP 请求。

#### Node.js 里怎么显式使用 Pipeline

你问「Pipeline 怎么用？」可以先看 [node-redis 的显式写法](https://redis.io/docs/latest/develop/clients/nodejs/transpipe/)。用户 7 打开商品 42 的详情，页面要显示库存和购物车里已选的件数。两个键和字段都已知。

```js
const batch = client.multi()
batch.get('stock:42')
batch.hGet('cart:7', '42')
const [stock, quantity] = await batch.execAsPipeline()
// 假设结果是 ['8', '2']
```

前面两次调用只在客户端排好命令，尚未取回数据。调用 execAsPipeline() 才提交这批命令，Redis 依次执行 GET 和 HGET，客户端按提交顺序交回两个结果。这里 multi() 创建命令队列，结尾用 execAsPipeline() 选择普通流水线。Redis 收到的仍是两条普通命令，无需发送名为 PIPELINE 的命令。

如果改成先查锁再有条件地删除，关键就在提交时机。一起提交 GET 和 DEL 后，Node.js 拿到结果时已经无法撤回 DEL。只有需要无条件执行的操作才适合这样直接组批。

**课堂自测 · 哪一步需要等？** 如果改成仅当购物车里有商品 42 才查库存，用 Node.js 判断，应该在哪一步等待结果？

<details>
<summary>展开核对</summary>

你答对了，第二条依赖第一条的结果。这里已经知道库存键 `stock:42`，但还不知道是否应该查询。若要求购物车里没有该商品就不发 GET，Node.js 必须先等 HGET 返回，确认结果不是 null 再发 GET。若只要求页面不展示库存，可以一起查再忽略结果，代价是可能多读一次。

</details>

**为什么只查三个库存时还可以用 MGET？** 在单机上，三个 String 键可直接用一条 `MGET` 读取。Pipeline 则可以连续发送不同命令，例如读库存、查会员是否收藏、查排行榜名次。它保留每条命令各自的回复。实际耗时还取决于数据量和服务器负载，大批量操作要分批，避免积压回复占用过多内存。

**课堂自测 · 购物车**　只知道用户 7 的 ID。查昵称、查购物车，再逐件查 100 件商品的库存。102 条命令能一次发出吗？怎么分批？

<details>
<summary>展开核对</summary>

起初想全部一起发。经提示后答对两批。先 GET 昵称与 SMEMBERS 购物车，得到商品 ID 后再发 100 条库存查询。

</details>

判断能否一起发，先问自己「现在能把每条命令的参数都写全吗？」即使参数齐全，若前一条的结果决定后一条该不该执行，普通 Pipeline 也无法替应用做这个判断。

如果要求「库存大于零时才减一」，即使把读和写放在同一批发送，第二条命令也不知道第一条返回了什么。选工具前先判断**后一步依赖谁的结果**。

| 需求 | 合适的机制 | 还要考虑什么 |
| --- | --- | --- |
| 发送一批独立命令，少等网络 | Pipeline | 普通流水线不保证整批隔离，有的客户端另有事务选项 |
| 已知道要做哪些修改，希望执行时没人插入 | `MULTI` 排队，`EXEC` 集中执行 | 某条命令执行时报错，其他修改不会自动回滚 |
| 先读再决定，期间有变化就放弃这次提交 | `WATCH` 关注键，读值后用事务提交 | 冲突时重读重算，竞争激烈时要限制重试 |
| 在 Redis 内完成短小的条件判断和修改 | Lua 脚本 | 同一实例执行期间其他普通命令要等待，先校验再写 |

### 登记没成功，加一会跳过吗

**课堂自测 · Pipeline 的边界**　阅读量已经是 101，第一次登记的标记还在。客户端用相同编号重试。

```js
const batch = redis.multi()
batch.set('seen:{42}:abc-123', '1', { NX: true, EX: 300 })
batch.incr('views:{42}')
const [marked, views] = await batch.execAsPipeline()
```

Redis 收到的命令如下。

```text
SET seen:{42}:abc-123 1 NX EX 300
INCR views:{42}
```

第一条因键存在而未写入，第二条会自动跳过吗？最终阅读量是 101 还是 102？

<details>
<summary>展开核对上次的回答</summary>

重学时你忘了这个特点，已回顾普通 Pipeline 不会根据前一条结果跳过下一条。`NX` 条件不满足时，第一条命令返回空回复。这是正常结果。第二条命令已经发出，Redis 收到的指令里没有「只有登记成功才加一」这个条件。

| 怎样执行这两条命令 | 重试后的阅读量 | 为什么 |
| --- | ---: | --- |
| 普通 Pipeline | 102 | 两条命令都执行，减少网络等待 |
| 直接包进 MULTI / EXEC | 102 | 两条命令先排队，EXEC 时连续执行，结果最后一起返回 |
| Lua 中判断 SET 的结果再决定是否 INCR | 101 | 脚本发现标记已存在，跳过加一 |

</details>

判断能不能直接合并发送，可以问自己：还没拿到第一条回复时，能否确定下一条命令要不要发、参数是什么？普通 Pipeline 也不保证执行期间没有其他客户端插入。

**课堂自测 · Pipeline 中途报错**　第三条还会执行吗？最终 name 和 age 各是什么？

```js
const batch = redis.multi()
batch.set('name', 'Yoren')
batch.incr('name')
batch.set('age', '25')
await batch.execAsPipeline()
```

<details>
<summary>展开核对</summary>

你答对了。SET NX 条件不满足是正常的空回复，这里的 INCR 则是命令报错。已发送的第三条仍会执行，即使客户端报告错误。

```text
SET name Yoren → OK
INCR name      → ERR value is not an integer or out of range
SET age 25     → OK
```

最终 name 是 Yoren，age 是字符串 25。

</details>

## 事务与乐观锁

先看同一个发布流程换成事务后，为什么第三步仍有机会执行。

### 从 Lua 到 MULTI 和 EXEC

MULTI 开始排队，EXEC 让 Redis 依次执行队列里的命令。若在 EXEC 前主动放弃，可用 DISCARD 丢弃队列。QUEUED 只说明命令已入队。比较 Lua 与事务时，分别看报错前的写入是否保留、报错后的命令是否继续。

**课堂自测 · 重学 · 换成事务**　重新开始，name 和 age 都不存在。同样的三条命令，最后改用 exec()。三条都成功入队，EXEC 时第二条报错。最终两个键各是什么？

```js
const tx = redis.multi()
tx.set('name', 'Yoren')
tx.incr('name')
tx.set('age', '25')
await tx.exec()
```

```text
MULTI          → OK
SET name Yoren → QUEUED
INCR name      → QUEUED
SET age 25     → QUEUED
EXEC           → ?
```

- A. 全部回滚，name 和 age 都不存在。
- B. 第一条成功，第二条报错，第三条停止执行。
- C. 第一条成功，第二条报错，第三条继续执行。

<details>
<summary>展开核对</summary>

重学时你选了 B，正确答案是 C。INCR name 的参数个数正确，执行时才发现 Yoren 无法自增。EXEC 的三项结果依次是 OK、整数转换错误、OK。

| 同样的三步，初始两个键都不存在 | name | age |
| --- | --- | --- |
| MULTI / EXEC | Yoren | 25 |
| Lua 逐条使用 redis.call，错误未捕获 | Yoren | 不存在 |

两种方式都保留第一步。区别在第三步，事务继续执行，Lua 脚本在出错处中止。

</details>

**课堂自测 · 重学 · 只多写一个参数**　仍假设两个键最初都不存在。这次另外两条 SET 还会执行吗？

```text
MULTI          → OK
SET name Yoren → QUEUED
INCR name 1    → ERR wrong number of arguments
SET age 25     → QUEUED
EXEC           → ?
```

<details>
<summary>展开核对</summary>

你答对了，两条 SET 都不会执行。INCR 只接受一个键，多出来的 1 在入队时就会被发现。EXEC 返回 EXECABORT，队列被丢弃，两个键仍不存在。对照上一题，INCR name 能入队，直到执行时才发现 Yoren 无法自增，所以其余两条照常执行。

</details>

**课堂自测 · 中间一条命令失败**　初始标题是「旧标题」，阅读量是 hello，状态是 draft。下面三条命令都成功入队。

```text
MULTI
SET article:42:title 新标题
INCR article:42:views
SET article:42:status published
EXEC
```

INCR 执行时报错。标题会恢复吗？最后的状态是 draft 还是 published？

- A. 三条命令全部回滚。
- B. 第一条成功，第二条失败，第三条停止执行。
- C. 第一条成功，第二条失败，第三条继续执行。

<details>
<summary>展开核对</summary>

你选了 A，正确答案是 C。三条命令都已入队。EXEC 依次返回三个结果，第二项是错误，Redis 仍会执行第三条。

| 命令 | EXEC 中对应的结果 | 最终值 |
| --- | --- | --- |
| SET 标题 | OK | 新标题 |
| INCR 阅读量 | 错误，值无法转成整数 | hello |
| SET 状态 | OK | published |

普通 Redis 事务不会根据上一条的返回值决定是否继续。对比上一段 Lua，未捕获的 redis.call 错误会中止脚本。两者都不会自动撤销之前成功的写入。

</details>

**课堂答疑 · 入队阶段报错，也会收到 QUEUED 吗？**

从 MULTI 返回 OK 到发送 EXEC 之前，Redis 会为当前连接暂存待执行的普通命令。每发一条，Redis 都会先回复这一条能否排进队列。QUEUED 是 Redis 发回的「已排队」回执，不需要自己输入。报参数错误的那条命令没有入队，所以它不会同时收到 QUEUED。

| 假设阅读量的值是 hello | 入队时的回复 | 原因 |
| --- | --- | --- |
| `INCR article:42:views` | QUEUED | 参数个数正确，等真正做加法时才发现 hello 不能自增 |
| `INCR article:42:views 1` | ERR wrong number of arguments | INCR 只收一个键，光看命令就知道多传了参数 |

**课堂自测 · 入队时就报错**　重新从旧标题和 draft 开始。下面每一行左边是客户端发送的内容，右边是 Redis 当时的回复。

```text
MULTI                             → OK
SET article:42:title 新标题        → QUEUED
INCR article:42:views 1           → ERR wrong number of arguments
SET article:42:status published   → QUEUED
EXEC                              → ?
```

- A. 拒绝执行整个事务。
- B. 跳过错误命令，执行另外两条。
- C. 执行第一条，然后停止。

<details>
<summary>展开核对</summary>

你选对了 A。参数数量错误让 Redis 标记这次事务有入队错误。即使后面的 SET 收到 QUEUED，EXEC 也会返回 EXECABORT，丢弃队列。标题仍是「旧标题」，状态仍是 draft。没有命令执行过，所以不涉及回滚。

- 入队时就出错，整批不执行。
- 全部入队后，EXEC 执行某条命令时才出错，前面的修改保留，后续命令继续执行。

</details>

**课堂自测 · 还没执行，怎么知道入队有错？** 假设 count 原本不存在。INCR count 在入队还是执行时出错？为什么？

```text
MULTI
SET count hello
INCR count
SET age 25
EXEC
```

<details>
<summary>展开核对</summary>

你选对了执行阶段，理由是「还没有 count」。入队时 Redis 能检查命令名和参数数量，INCR count 格式正确，返回 QUEUED。EXEC 时先执行 SET，随后 INCR 读到 hello，无法转成整数才报错。最后 SET age 25 继续执行。

对照：如果 count 不存在，单独执行 INCR count 会按 0 加 1，返回 1。即使入队前已有 count，本题的 SET 也会先把它改为 hello，结果相同。

</details>

### 执行前读到的值会过时吗

**课堂自测 · 两个编辑改同一篇文章**　A 在 Node.js 中先 GET 到标题「Redis」，准备在末尾加「入门」。B 抢先把标题改为「Redis 进阶」。A 随后执行 MULTI、SET title "Redis 入门"、EXEC。没有其他操作。A 的事务能发现自己依据的是旧标题吗？最终标题是什么？

本次重学的 Node.js 代码如下。a 和 b 是两个独立的 Redis 客户端，初始标题为 Redis。

```js
const title = await a.get('title')
const draft = title + '入门'
await b.set('title', 'Redis进阶')
const tx = a.multi()
tx.set('title', draft)
await tx.exec()
```

- A. Redis 入门
- B. Redis 进阶
- C. Redis 进阶入门
- D. 事务执行失败，因为数据被修改了

<details>
<summary>展开核对</summary>

这题还没独立答出。答案是 A。A 的 Node.js 进程拿到的是一个字符串副本，拼好「Redis 入门」后，SET 会把整个标题替换掉。B 改的是 Redis 里的值，A 手里的字符串不会自动更新。普通 MULTI / EXEC 不会检查之前 GET 的值是否已过时。

</details>

**课堂答疑 · 谁需要 WATCH？** 你提到了 B 没有使用 WATCH。B 的 SET 默认只返回 OK，不知道 A 手里还有一份旧草稿。A 需要根据读取的值生成新标题，所以应由 A 在 GET 前用同一连接执行 WATCH。B 不需要配合。普通事务不会自动把之前的 GET 纳入冲突检查。

### 用 WATCH 检查读完以后有没有人改过

| 顺序 | A 的连接 | B 的连接 |
| --- | --- | --- |
| 1 | WATCH title，开始监视 | |
| 2 | GET title，读到 Redis | |
| 3 | | SET title "Redis 进阶" 成功 |
| 4 | MULTI，排入 SET title "Redis 入门" | |
| 5 | EXEC 发现被监视的键已被修改，放弃执行 | |

WATCH 不阻止 B 写入。A 在同一连接上先 WATCH 再 GET，让监视覆盖读取到提交的整个过程。此例中 Redis 保留「Redis 进阶」，不会自动合并标题。应用可以提示编辑者发生冲突，或重新读取后再决定如何处理。

**课堂答疑 · A 先开始，为什么 B 没有覆盖 A？** 你说得对，若 A 全做完再由 B 写，B 会覆盖 A。并发时先发起请求的一方未必先写入。A 的 GET 只读，事务里的 SET 只排队，直到 EXEC 成功执行才写入。

```js
// 两段各自从 Redis 开始。a 和 b 是独立连接。
// 串行：A 已提交，B 才写
await a.multi().set('title', 'Redis入门').exec()
await b.set('title', 'Redis进阶') // 最终 Redis进阶

// 并发的一种交错：A 先读，B 先写，A 的 WATCH 太晚
const old = await a.get('title')
await b.set('title', 'Redis进阶')
await a.watch('title')
await a.multi().set('title', old + '入门').exec() // 最终 Redis入门
```

若把第二段的 WATCH 移到 GET 之前，B 照常写入，A 的 EXEC 因冲突放弃。此时只有 B 写成功。

**课堂自测 · 监视开始得太晚**　A 先 GET 到「Redis」，B 改成「Redis 进阶」，随后 A 才 WATCH title，再用 MULTI / EXEC 写入「Redis 入门」。从 WATCH 到 EXEC 没人再改标题。A 能发现 B 刚才的修改吗？

<details>
<summary>展开核对</summary>

你判断对了。B 的写入在 A 的 GET 之后、WATCH 之前。WATCH 只看开始监视后发生的变化，不能追溯之前的修改。没有后续冲突，A 的 EXEC 成功，旧草稿「Redis 入门」覆盖了「Redis 进阶」。要保护本次读取，顺序应是 WATCH → GET → 根据读到的值计算 → MULTI → SET → EXEC。

</details>

**课堂自测 · 两个客户端都 WATCH**　标题原为 Redis。A 和 B 使用独立连接，都已监视并读取同一个键。没有其他写入。两个事务都能成功吗？

| 时间 | A | B |
| --- | --- | --- |
| T1、T2 | WATCH title | WATCH title |
| T3、T4 | GET title → Redis | GET title → Redis |
| T5 | MULTI | MULTI |
| T6 | SET title Redis入门 → QUEUED | SET title Redis进阶 → QUEUED |
| T7 | EXEC | |
| T8 | | EXEC |

<details>
<summary>展开核对</summary>

你判断 A 会成功，抓住了 EXEC 的顺序。关键在于 A 提交时真的修改了 B 正在监视的键。T6 只是排队，标题仍为 Redis。T7 A 写入 Redis入门。T8 B 发现监视期间发生过修改，整批放弃，标题仍是 Redis入门。若 A 只读而没有改动被监视的键，单纯先执行 EXEC 并不会让 B 失败。

</details>

**课堂自测 · 冲突后怎样重试**　这次 A 先 WATCH 再 GET，B 修改标题后，A 的 EXEC 因冲突放弃。假设业务要求自动在最新标题末尾追加「入门」，哪种重试方式能保留 B 的修改？为什么？

- A. 重新 WATCH，直接提交上次拼好的「Redis 入门」。
- B. 重新 WATCH，再 GET 最新标题，重新拼接后提交事务。

<details>
<summary>展开核对</summary>

你选对了方案 B，但说反了丢失的内容。假设重试期间没有其他修改，当前标题是「Redis 进阶」。

| 方案 | A 提交的完整标题 | 结果 |
| --- | --- | --- |
| A 复用旧草稿 | Redis 入门 | 保留了「入门」，覆盖了 B 写的「进阶」 |
| B 重新读取并拼接 | Redis 进阶入门 | 两次修改都保留 |

WATCH 不会刷新 Node.js 中的旧草稿。重试要重新执行「监视、读取、计算、提交」整个过程。

</details>

**课堂自测 · 重学时交换角色**　A 已把标题改为 Redis入门。B 的事务因冲突放弃，现在要在最新标题末尾追加「进阶」。选哪种方案？方案 A 会保留「入门」吗？

```js
// 方案 A：B 直接重交旧草稿
await redis.watch('title')
await redis.multi().set('title', 'Redis进阶').exec()
```

```js
// 方案 B：B 在同一连接上重新监视、读取、计算、提交
await redis.watch('title')
const title = await redis.get('title')
await redis.multi().set('title', title + '进阶').exec()
```

<details>
<summary>展开核对</summary>

你选对了 B，也指出 A 会用 Redis进阶 覆盖 Redis入门。假设重试期间没有新冲突，B 读到 Redis入门，拼接后写入 Redis入门进阶。WATCH 只检测冲突，重新计算才保留了先前的修改。

</details>

### 只追加文字时可以省掉事务

```js
// 两个独立请求，各执行一次
await a.append('title', '入门') // A 发 APPEND title 入门
await b.append('title', '进阶') // B 发 APPEND title 进阶
```

**课堂自测 · 只追加文字**　假设标题是一个已存在的 String，业务只要求在末尾追加「入门」。Redis 的 `APPEND title "入门"` 能直接在当前值末尾追加文字。还需要先 WATCH、GET 再 SET 吗？为什么？

<details>
<summary>展开核对</summary>

初次学习时你认为冲突「概率小」。重学时你指出关键是直接在末尾追加。即使两个请求同时到达，只要各执行一次 APPEND，也能保留两段文字。客户端只发送后缀，Redis 每次在执行时的当前值上追加。初始标题为 Redis，先追加「进阶」再追加「入门」得到「Redis进阶入门」，反过来得到「Redis入门进阶」。单条命令能完成操作，省去了客户端读取旧值再覆盖的风险。最终顺序取决于执行顺序。

</details>

**课堂自测 · 追加请求重试**　标题最初是 Redis。APPEND title "入门" 已经成功，但响应丢失。客户端原样重试一次，没有去重。最终标题是什么？APPEND 的原子性能防止重复追加吗？

<details>
<summary>展开核对</summary>

你答对了「两个入门，有原子性，没有幂等性」。第一次已经写成 Redis入门，丢失的是回复。重试又执行了一次完整的 APPEND，得到 Redis入门入门。

</details>

**课堂自测 · 重学 · 追加前检查状态**　只允许给草稿追加文字。A 使用下面的代码，B 在两条命令之间把状态改成 published。

```js
const status = await a.get('status') // GET status → draft
await b.set('status', 'published')   // SET status published
if (status === 'draft') {
  await a.append('title', '进阶')    // APPEND title 进阶
}
```

APPEND 本身是原子命令。它能阻止 A 给已经发布的文章追加文字吗？为什么？

<details>
<summary>展开核对</summary>

你指出 B 修改后的状态没有同步到 A。GET 返回的字符串保存在 A 的局部变量中，值仍是 draft。APPEND 只负责追加，无法知道业务要求文章必须是草稿。

</details>

### 用 Lua 检查草稿状态再追加

```js
const script = `
  if redis.call('GET', KEYS[1]) ~= 'draft' then
    return 0
  end
  redis.call('APPEND', KEYS[2], ARGV[1])
  return 1
`
// A 点击「修改标题」
async function editTitle() {
  return redis.eval(script, {
    keys: ['status', 'title'],
    arguments: ['进阶']
  })
}

// B 点击「发布」
async function publish() {
  return redis.set('status', 'published')
}
```

Node.js 发送一次 EVAL。Redis 在脚本中读取 status，若不等于 draft 就返回 0，否则追加文字并返回 1。其他客户端的 SET 不能插在检查与追加之间。原来的 A 先读、B 发布、A 再追加的交错顺序不再可能。

**课堂自测 · 重学 · 发布与脚本谁先执行**　初始状态 draft，标题 Redis。若 Redis 先执行 A 的整段脚本，再执行 B 的 `SET status published`，最终标题是什么？这违反「只允许在草稿状态修改」吗？

<details>
<summary>课堂答疑 · 两人执行的代码不同，为什么还会互相影响？</summary>

之前的阅读量例子是两人调用同一个函数。这里是同一个编辑页面的两个按钮，调用两个函数。A 读 status 来判断能否改标题，B 写的正是这个 status。即使 B 只发普通 SET，同一个 Redis 实例也不会在 A 的 Lua 脚本中途执行它。

| Redis 执行顺序 | 最终标题 | 最终状态 |
| --- | --- | --- |
| A 先改，B 再发布 | Redis进阶 | published |
| B 先发布，A 再尝试改 | Redis | published |

两种顺序都符合规则。约束看的是修改发生时文章是否为草稿。所有修改标题的入口都要遵守这个检查，Lua 不会自动拦截绕开脚本直接写标题的命令。

</details>

### 条件判断遇到并发怎么推演

你问的是带条件的请求如何推演。先标出判断读的是哪个值，再看检查与写入之间能插入什么命令。以下余额只用于演示并发。

**课堂自测 · 两次扣款**　余额 100 元，两个请求各扣 80 元。执行顺序为 A 读、B 读、A 扣、B 扣，最终余额是多少？

```js
async function pay() {
  const balance = Number(await redis.get('balance'))
  if (balance >= 80) {
    await redis.decrBy('balance', 80)
  }
}
```

<details>
<summary>展开核对</summary>

你答对了 −60 元。两个请求在本地判断的都是 100，DECRBY 按执行时的当前值扣减。

```text
A  GET balance        → 100
B  GET balance        → 100
A  DECRBY balance 80  → 20
B  DECRBY balance 80  → -60
```

</details>

**课堂自测 · 待答 · 把检查也放进脚本**　余额重置为 100，A、B 各调用一次下面的函数，Redis 先执行 A 的脚本。B 判断时看到多少？还会扣款吗？

```js
async function payWithLua() {
  return redis.eval(`
    local balance = tonumber(redis.call('GET', KEYS[1]))
    if balance >= 80 then
      return redis.call('DECRBY', KEYS[1], 80)
    end
    return '余额不足'
  `, { keys: ['balance'] })
}
```

<details>
<summary>课堂答疑 · A 执行到 GET 时，B 也提交了脚本怎么办？</summary>

两个 Node.js 进程可以并发发送 EVAL，脚本由同一个 Redis 实例串行执行。A 读到 100，扣掉 80，返回 20。B 必须等 A 的脚本结束才能读取余额，读到 20 后返回「余额不足」。脚本里的 redis.call 不会把控制权交回 Node.js。

</details>

**课堂自测 · 慢脚本**　假设 A 的 Lua 脚本在同一实例上运行 5 秒。B 在第 1 秒读取无关的商品标题，能立即执行吗？

```js
// A 的进程
await a.eval(script, { keys: ['balance'] })
// B 的进程独立发出请求
await b.get('product:42:title') // GET product:42:title
```

<details>
<summary>展开核对</summary>

你答对了，普通 GET 也要等，因为脚本在 Redis 内执行，占用的是同一实例的命令执行线程。脚本超过配置的忙碌阈值时，普通请求还可能收到 BUSY 错误。实际脚本应短小，避免无界循环和全量扫描。

</details>

### 把条件判断放在哪里

假设只剩最后一张体验券，库存和领取记录都在同一个 Redis 实例。仅用于解释并发，不承担真实订单的最终记账。

- 用 [WATCH 和事务](https://redis.io/docs/latest/develop/using-commands/transactions/)时，先关注库存键，再读到余量为 1。甲提交成功后，乙提交时发现关注的键已改动，事务放弃执行。乙需要重新读取，发现余量为 0 才能回答「已领完」。关注、读取和提交要使用同一连接。
- 用[短 Lua 脚本](https://redis.io/docs/latest/develop/programmability/eval-intro/)时，把「检查是否领过、余量是否足够、扣减、记录领取」交给 Redis 连续执行。第二个人进来时就能看见前一次处理的结果。运行中途报错并不会自动撤销之前的写入，所以先核对类型、参数和业务条件。

上述原子范围只在 Redis 内部。使用 Redis Cluster 时，相关键还需要落在同一槽。如果领取结果最终由 MySQL 保存，数据库仍要在自己的事务里检查余量、执行带条件的扣减并约束同一用户重复领取。

**课堂自测 · 重学综合题**　只有 views:42 存在，值为 hello。以下脚本运行后，三个键各是什么？

```js
const script = `
  if redis.call('SET', KEYS[1], '1', 'NX', 'EX', 300) then
    redis.call('INCR', KEYS[2])
    redis.call('SET', KEYS[3], 'success')
  end
`
await redis.eval(script, { keys: ['request:001', 'views:42', 'status'] })
```

<details>
<summary>展开核对</summary>

你判断对了执行顺序。request:001 保留字符串 1，带 300 秒有效期。views:42 仍为 hello，status 不存在。登记成功不代表整个脚本成功，调用方会收到错误。

</details>

## 为什么加锁后还会重复执行

### 分布式锁的完整演进过程

| 遇到的问题 | 解决方案 |
| --- | --- |
| 多台服务器无法共享内存锁 | Redis |
| 多台服务器同时抢锁 | SET NX |
| 服务宕机后锁无法释放 | EX 设置过期时间 |
| 加锁后没来得及设置过期时间 | SET NX EX |
| 分不清锁属于谁 | 唯一 token |
| 误删别人的锁 | Lua 安全解锁 |
| 锁过期后旧数据覆盖新数据 | Lua 安全写入 |
| 业务没做完，锁就过期了 | 看门狗自动续期 |

**课堂自测 · 重学 · 阅读榜缓存重建**　两台 Node.js 实例都发现同一份阅读榜缓存过期。每个进程各自加载下面的代码，最初 rebuilding 都为 false。A 正在等数据库返回时，B 也调用 rebuild()。

```js
let rebuilding = false
async function rebuild() {
  if (rebuilding) return
  rebuilding = true
  try {
    const top = await queryTopArticles()
    await redis.set('rank:articles', JSON.stringify(top), { EX: 60 })
  } finally {
    rebuilding = false
  }
}
```

B 会被 A 的 rebuilding 挡住吗？为什么？

<details>
<summary>展开核对</summary>

你判断 B 读到 false，也想到了共享 Redis 锁。准确说，rebuilding 是进程内标记。A 改自己的变量，B 仍会查库。要跨进程互斥，两个实例可以向同一个 Redis 申请同一个键。

</details>

**课堂自测 · 重学 · 谁能重建排行榜**　两台服务各调用一次下面的函数。只看申请锁这一步，锁键最初不存在，A 的命令先执行，B 紧接着执行，期间锁未释放也未过期。

```js
import { randomUUID } from 'node:crypto'

async function tryLock() {
  const token = randomUUID()
  const result = await redis.set('lock:rank:articles', token, {
    NX: true, EX: 10
  })
  return { token, result }
}
```

```text
SET lock:rank:articles token_A NX EX 10
SET lock:rank:articles token_B NX EX 10
```

两个 token 不同，B 能拿到锁吗？NX 检查的是键还是值？

<details>
<summary>展开核对</summary>

你判断 B 拿不到锁。NX 只检查键是否存在。A 写入成功，node-redis 返回 'OK'。B 收到 null，锁的值仍是 token_A。不同的 token 用于后续校验锁的归属。

</details>

**课堂自测 · 重学 · 加锁后进程退出**　A 在第 0 秒执行第一条命令，第 2 秒宕机。Redis 正常运行，没有其他客户端操作这把锁。B 在第 3 秒和第 11 秒分别申请一次，哪次能成功？为什么？

```text
SET lock:rank:articles token_A NX EX 10
SET lock:rank:articles token_B1 NX EX 10
SET lock:rank:articles token_B2 NX EX 10
```

<details>
<summary>展开核对</summary>

你答对了。第 2 秒 A 宕机不会删除 Redis 中的键。第 3 秒还剩约 7 秒，B 返回 nil，失败的 NX 不会重置倒计时。第 10 秒锁到期，第 11 秒 B 再申请返回 OK。

</details>

**课堂自测 · 两个进程**　两台 Node.js 各有一把进程内锁，能保护同一件商品吗？你会把锁放在哪里？

<details>
<summary>展开核对</summary>

你提出把锁放 Redis。进程内的锁互相不可见，两边需要竞争同一把锁。Redis 不会自动拦截绕过锁的 DECR，所有扣库存的入口都得遵守同一规则。

</details>

**课堂自测 · 持锁者崩溃**　A 执行 `SET lock:iphone request_A NX` 后宕机。B 用同一个键、不同的值重试，能成功吗？怎样让锁自动失效？

<details>
<summary>展开核对</summary>

你问「A 不是写入锁了吗？」正因为 A 写入成功，B 才不能覆盖它。断开连接不会删除普通键，NX 只看键是否存在。你随后提出设置过期时间，并联系到了惰性删除和定期删除。

**课堂口答 · 是否需要等后台清理？** 学员提出设置过期时间，并联系到惰性删除和定期删除。A 用 `SET lock:iphone request_A NX EX 10` 在加锁时同时设置 10 秒有效期。即使后台还没清理，过期后 B 在主节点执行 SET NX 时，Redis 也会发现旧键已过期，按键不存在处理。若没有其他请求抢先，B 就能成功。定期删除负责主动检查过期键，无须为每把锁单独设置定时器。

</details>

### 创建锁和设置有效期

重学时沿用排行榜场景。两种写法各自独立，假设第一次申请成功。

```js
const key = 'lock:rank:articles'
// 方案 A
const ok = await redis.set(key, token, { NX: true })
if (ok) await redis.expire(key, 10)

// 方案 B
await redis.set(key, token, { NX: true, EX: 10 })
```

若方案 A 的 SET 成功后，进程在发出 EXPIRE 前宕机，第 11 秒其他服务还能拿到锁吗？

**课堂自测 · 加锁方案 A/B**　假设 A 只在第一条成功后才发第二条。哪种写法能避免加锁成功却没设有效期？指出故障发生在哪一步。

**方案 A**

```text
SET lock:iphone request_A NX
EXPIRE lock:iphone 10
```

**方案 B**

```text
SET lock:iphone request_A NX EX 10
```

<details>
<summary>展开核对</summary>

你问「A 是两条指令吗？」是的。若第一条成功后、第二条发出前进程崩溃，锁就没有过期时间。重学时你判断第 11 秒服务 B 仍拿不到锁，并选对方案 B。SET NX EX 把加锁和设置有效期合成一条原子命令。

</details>

### 同一份代码为什么有不同的锁标识

你问「都是同一份代码，只不过在不同的机器，为什么会有 request_A 和 request_B？」这两个名字代表两次调用生成的值。就像同一个 Vue 组件的两个实例各自运行 setup，函数体相同，每次调用的局部变量却是独立的。

```js
import { randomUUID } from 'node:crypto'

async function tryLock(productId) {
  const key = `lock:product:${productId}`
  const token = randomUUID()
  const ok = await redis.set(key, token, { NX: true, EX: 10 })
  return ok === 'OK' ? { key, token } : null
}
```

同一商品使用同一个键。每次独立申请都生成新 token，即使在同一台机器上也是如此。拿到锁后，本次续期、写缓存和解锁都沿用这一个 token。

**课堂自测 · 如果所有实例都写 1**　A 的锁过期，B 用同一个键重新加锁。两次的值都是字符串 1。A 恢复时用 Lua 比较标识，能认出锁已经换人吗？

<details>
<summary>展开核对</summary>

你答对了，无法区分。A 保存的是 1，B 写入的也是 1，比较会通过。即使 Lua 原子执行，A 仍会误删 B 的锁。

</details>

### 锁过期后谁能解锁

重学时沿用排行榜例子。两个服务都运行以下代码，假设 A 的任务耗时 15 秒，B 在第 11 秒拿到锁，第 15 秒仍在运行。

```js
const key = 'lock:rank:articles'
const token = randomUUID()
const ok = await redis.set(key, token, { NX: true, EX: 10 })
if (ok) {
  try {
    await rebuildRanking()
  } finally {
    await redis.del(key) // DEL lock:rank:articles
  }
}
```

**课堂自测 · 误删别人的锁**　第 0 秒 A 拿到 10 秒的锁，第 11 秒 B 获得同一把锁，第 15 秒 A 才做完并执行 DEL。删掉谁的锁？B 再 DEL 会报错吗？如果 C 趁机加锁呢？

<details>
<summary>展开核对</summary>

重学时你明确指出「没有判断值」。DEL 只收到键名，无法区分 token_A 和 token_B。

你判断对了会删 B 的锁。若无人重新加锁，B 的 DEL 返回 0。若 C 已拿到锁，B 直接 DEL 还会误删 C 的锁。

</details>

回到 [商品详情重建](./cache.md)。同一份缓存刚过期，十个 Node.js 进程都想查库。若每个进程内合并后仍超出数据库容量，可以试着在进程间挑一个重建者。

一次设置里要求键不存在才写入，同时写入本次请求的唯一标识和过期时间。对应 Redis 的 `SET` 配合 `NX` 和 `PX`。其他进程只等有限时间，再读缓存或降级。获得锁的进程应先复查缓存，避免上一位刚好已重建完成。带到期时间的临时使用权叫**租约**。

| 时间 | 事件 | 还有效的持有者 |
| --- | --- | --- |
| 第 0 秒 | 甲得到有效期 3 秒的锁，开始查库，随后暂停 | 甲 |
| 第 3 秒 | 锁到期 | 无 |
| 第 4 秒 | 乙得到新锁，开始重建 | 乙 |
| 第 5 秒 | 甲恢复，继续执行原来的代码 | 乙 |

**课堂自测 · 安全解锁**　A 加锁时写入 request_A，B 加锁时写入 request_B。沿用手机库存的例子，现在 A 准备释放锁，应该先做什么，才能知道这把锁还是不是自己的？

<details>
<summary>展开核对</summary>

你指出 A 加锁时写入了 `request_A`。A 本地保存的是当初的标识，Redis 中的值代表当前持有者。第 15 秒读取 `lock:iphone` 得到 `request_B`，与本地标识不同，A 应直接结束，不能删除。键已过期且无人接手时也无需删除。

</details>

把排行榜的解锁逻辑换成下面的代码。假设使用普通 GET 和 DEL 两条独立命令。

```js
const owner = await redis.get(key) // 第 9 秒，返回 token_A
if (owner === token) {
  // A 已经通过判断，在发出 DEL 之前暂停
  await redis.del(key) // 第 12 秒才发出
}
```

**课堂自测 · 判断后再删除**　换个时序。第 9 秒 A 用 GET 读到 `request_A`，本地判断相等，随后进程暂停。第 10 秒锁到期，第 11 秒 B 加锁成功。第 12 秒 A 恢复，接着发出 DEL。这个判断还能保护 B 的锁吗？为什么？

<details>
<summary>展开核对</summary>

重学时你判断仍会误删，并主动提出用 Lua 保证原子性。初学时你判断「不会，值不一样」。第 12 秒 Redis 中确实是 `request_B`，但第 9 秒 GET 返回的字符串仍是 `request_A`。A 已经进入 if，恢复时直接执行 `DEL lock:iphone`。这条命令只接收键名，不会再比较标识，所以会误删 B 的锁。若 A 第 12 秒才第一次 GET，才会因标识不同而跳过删除。

</details>

**课堂自测 · 再查一次够吗？** 如果在 DEL 前再加一次 GET 和本地比较，但比较与删除仍分开执行，能彻底避免误删吗？为什么？

<details>
<summary>展开核对</summary>

你判断不能。无论查几次，最后一次判断通过后、DEL 执行前，A 都可能暂停。把暂停点挪到最后一次判断之后，仍能复现误删。

</details>

### 用 Lua 把比较和删除放在一起

**课堂答疑 · unlockScript 在哪里定义？** 它是自己在 Node.js 里声明的字符串变量。反引号内是 Lua 代码，调用 redis.eval 时才发送给 Redis 执行。

```js
const unlockScript = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`

const removed = await redis.eval(unlockScript, {
  keys: ['lock:rank:articles'], // KEYS[1]
  arguments: [token]           // ARGV[1]，加锁时保存的标识
})
// 1 表示删除成功，0 表示锁已不存在或属于别人
```

即使 A 在发送脚本前暂停，到第 12 秒才发出请求，Redis 也会在执行脚本时读取当前值。若已经是 `request_B`，脚本返回 0，保留 B 的锁。若仍匹配，Redis 在比较和删除之间不会执行其他客户端的命令。这就是[安全解锁](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)所需的原子性。

**课堂自测 · Pipeline 能替代脚本吗？** A 把 GET 和 DEL 都放进普通 Pipeline 一起发出。此时锁已属于 B。客户端收到 GET 的结果后，还能阻止这批里的 DEL 吗？为什么？

<details>
<summary>展开核对</summary>

你答对了，DEL 已经发出。Node.js 等到 `execAsPipeline()` 返回时，两个回复都已收到。若 GET 读到 `request_B` 且没有其他操作插入，结果就是 `['request_B', 1]`。第二个值说明已经删了一个键。Lua 则在 Redis 内部先比较标识，只有匹配时才执行 DEL。

</details>

**课堂自测 · 旧请求还能写库存吗？** 手机只剩 1 台。A 持锁读到 1 后暂停，锁到期。B 拿到锁，把库存扣到 0。A 恢复后沿用之前的判断执行 DECR，最后才用 Lua 安全解锁。即使 A 没有误删 B 的锁，还会超卖吗？为什么？

<details>
<summary>展开核对</summary>

你判断会超卖。第 12 秒 B 把库存扣到 0。第 15 秒 A 仍沿用暂停前的判断，DECR 却针对 Redis 中的当前值执行，库存变为 -1。第 16 秒 Lua 只检查能否删锁，无法撤销已经发生的扣减。锁到期不会取消正在执行的 Node.js 请求。

</details>

**课堂自测 · 怎样阻止过期请求扣库存？** 假设锁和库存都在同一台 Redis，要求只有当前持锁者才能扣库存。两种方案都使用 Lua，哪种能避免上面的超卖？为什么？

A. Node.js 先执行 DECR，解锁时用 Lua 校验持有者再删锁。

B. 在同一个 Lua 脚本里检查持有者和当前库存，只有标识匹配且库存大于 0 才执行 DECR。

<details>
<summary>展开核对</summary>

你选对了 B，理由是「整体一起执行」。第 15 秒 A 恢复后，脚本重新读取当前锁和库存。锁已属于 B，A 的标识不匹配，脚本拒绝扣减。即使锁仍属于 A，库存为 0 也会被拒绝。其他客户端无法在检查通过后、扣减前插入命令。应用只有在脚本返回扣减成功时才能确认购买。

</details>

### 同一份排行榜代码，为什么旧数据后写入

**课堂答疑 · A 和 B 在哪，IP 在哪？** 假设两台机器部署同一份 Node.js 代码。A（10.0.0.11）和 B（10.0.0.12）各处理一个请求。两边的 redis 客户端都已连接到 10.0.0.20:6379。IP 用来说明部署位置，锁值仍用每次生成的 token。

```js
const unlockScript = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`

async function rebuildRanking() {
  const key = 'lock:rank:articles'
  const token = randomUUID()
  const ok = await redis.set(key, token, { NX: true, EX: 10 })
  if (!ok) return
  try {
    const data = await queryTopArticles()
    // A 在此暂停，查询已完成，data 留在 A 的内存里
    await redis.set('rank:articles', JSON.stringify(data))
  } finally {
    await redis.eval(unlockScript, { keys: [key], arguments: [token] })
  }
}
```

| 时间 | A 的执行 | B 的执行 | Redis 中的榜单 |
| --- | --- | --- | --- |
| 0 秒 | 加锁 10 秒 | 尚未调用 | 空 |
| 3 秒 | 查到旧榜单 [甲, 乙] 后暂停 | 尚未调用 | 空 |
| 10 秒 | 锁到期，A 仍暂停 | 尚未调用 | 空 |
| 11 秒 | 仍暂停 | 获得锁，查到新榜单 [乙, 甲] 并写入 | [乙, 甲] |
| 15 秒 | 恢复后用自己的 data 执行 SET | 已写完 | [甲, 乙] |
| 16 秒 | 解锁脚本返回 0 | | [甲, 乙] |

两次 SET 用同一个榜单键。解锁脚本只检查另一个键 lock:rank:articles，无法撤销已经写入的旧榜单。这里超时指任务超过锁的有效期，进程不会自动停止。

**课堂自测 · 解锁时校验 token 能保护前面的写入吗？** A 手里是旧榜单，B 已写入新榜单。A 恢复后依次执行下面两行，能覆盖 B 的数据吗？

```js
await redis.set('rank', JSON.stringify(data))
await redis.eval(`
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`, { keys: ['lock:rank'], arguments: [token] })
```

<details>
<summary>展开核对</summary>

你知道 data 仍是旧值，但以为解锁时检查 token 就能防止覆盖。第一行没有检查 token，已经覆盖了 rank。第二行只保护 lock:rank，无法撤销第一行。

</details>

### Lua 对照：安全解锁与安全写缓存

两段脚本都在 Redis 内先比较 `GET lock:rank` 与本次加锁的 token。判断和后续操作在同一段脚本里完成。

| 知识点 | 标识相同时执行 | 防止什么 |
| --- | --- | --- |
| 安全解锁 | `DEL lock:rank` | 误删别人的锁 |
| 安全写缓存 | `SET rank data` | 失去锁后仍覆盖别人的数据 |

下面是两段独立的 Lua 脚本。KEYS[1] 是锁键，ARGV[1] 是自己的 token。

```text
-- 解锁
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
end

-- 写缓存：KEYS[2] 是缓存键，ARGV[2] 是待写入的数据
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[2], ARGV[2])
end
```

你已经抓住了写入前要检查锁归属。解锁时才检查，保护不了此前的写入。

**课堂自测 · Lua 到底保护了哪一步？** A 用下面的代码加锁成功后暂停。锁过期，B 重新加锁并写入新榜单，仍持有锁。A 恢复后执行最后两行。

```js
const token = crypto.randomUUID()
const key = 'lock:rank'
const unlockScript = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`
const ok = await redis.set(key, token, { NX: true, EX: 10 })
// 已知 ok 为 OK。A 在这里暂停，B 在锁过期后接手
await redis.set('rank', '旧榜单')
await redis.eval(unlockScript, { keys: [key], arguments: [token] })
```

最后 B 的锁和新榜单分别还在吗？如果要保护两者，你会把哪一步移进 Lua 的 if 里，放在 DEL 前还是后？

<details>
<summary>展开核对</summary>

你判断 A 不会误删 B 的锁，也提出合并到 Lua。注意 A 写回的是自己暂停前拿到的旧数据，覆盖了 B 的新榜单。查询仍在 Node.js 中完成。把原来的独立 SET 和解锁调用一起替换为下面的代码。

```js
const publishScript = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then
    return 0
  end
  redis.call('SET', KEYS[2], ARGV[2], 'EX', 60)
  return redis.call('DEL', KEYS[1])
`
const published = await redis.eval(publishScript, {
  keys: [key, 'rank'],
  arguments: [token, '旧榜单']
})
```

A 的标识不匹配，返回 0，既不写榜单也不删锁。60 秒是缓存的有效期，锁的有效期仍是 10 秒。

</details>

### 分布式锁自动续期

**课堂答疑 · Node.js 宕机，锁和业务怎么办？** 客户端定时发起续期，Redis 用 Lua 原子校验 token 并重置 TTL。客户端宕机，最后一次设置的 TTL 仍生效。到期后其他实例可以重新竞争锁，但未完成的业务不会自动恢复。若只是暂停后恢复，旧请求写入前仍要校验归属。


**课堂答疑 · Node.js 也有看门狗吗？** Java 的 [Redisson](https://redisson.pro/docs/data-and-services/locks-and-synchronizers/index.html) 提供锁看门狗。Node.js 中可用 [redlock 的 using 方法](https://github.com/mike-marcacci/node-redlock)自动续期。单独执行 SET NX EX 不会自动续期。续期失败时库会通过 AbortSignal 通知业务，旧任务仍需在写缓存时校验锁归属。

**排行榜例子 · 续期一次发生了什么？** A 的锁有效期为 10 秒，排行榜查询要 30 秒。下面只演示一次续期。假设 A 已用 token_A 拿到锁，客户端每 3 秒调用一次这段代码。间隔仅为教学示例。

```js
const renewScript = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('EXPIRE', KEYS[1], 10)
  end
  return 0
`
const renewed = await redis.eval(renewScript, {
  keys: ['lock:rank'], arguments: ['token_A']
})
```

返回 1 表示续期成功，0 表示锁已不属于 A 或已不存在。第 3 秒将剩余 7 秒重置为 10 秒，到期时刻变成第 13 秒。第 6 秒再次成功，到期时刻变成第 16 秒。

**课堂自测 · 慢任务与宕机**　Node.js 重建商品缓存，通常用 2 秒，偶尔要 30 秒。希望任务正常运行时锁持续有效，进程崩溃后其他实例最多等约 10 秒就能接手。假设 Redis 可用，正常运行时定时器能准时触发，哪种更合适？为什么？

- A. 加锁时固定设置 60 秒有效期，完成后主动解锁。
- B. 加锁时设置 10 秒有效期，工作期间每 3 秒确认仍持有锁并原子地把剩余有效期重置为 10 秒，完成后主动解锁。

<details>
<summary>展开核对</summary>

你选择续期，因为任务耗时很难预估。重学时你指出 Node.js 宕机后看门狗也停止了。Redis 仍按最后一次成功设置的 TTL 计时。假设第 6 秒刚续期成功，进程就崩溃了。固定 60 秒的锁还要等约 54 秒才失效。续期方案最后一次把到期时间设为第 16 秒，进程退出后没人再续，约 10 秒后其他实例就可以竞争锁。如果第 6 秒没来得及续，最后一次成功在第 3 秒，锁在第 13 秒就失效。

</details>

续期把剩余有效期重置为 10 秒。可以用 Lua 原子地比较请求标识并执行 EXPIRE，避免旧持有者延长别人的锁。续期任务要能按时运行，业务完成后停止续期并安全解锁。

下面用同一进程的定时器模拟续期调度，沿用上面的 renewScript。只演示主线程阻塞，不是完整的锁实现。

```js
// 第 0 秒 A 拿到锁，每 3 秒尝试续期
setInterval(() => redis.eval(renewScript, {
  keys: ['lock:rank'], arguments: ['token_A']
}), 3000)

// 第 4 秒开始同步计算，持续 11 秒
setTimeout(() => {
  const end = Date.now() + 11000
  while (Date.now() < end) {}
}, 4000)
```

**课堂自测 · 进程还在，续期却迟到了**　续期定时器和业务代码运行在同一个 Node.js 事件循环上。第 3 秒续期成功，第 4 秒开始的同步计算一直占用主线程到第 15 秒。原定第 6 秒的续期回调能准时执行吗？第 14 秒另一台服务来抢锁，能拿到吗？

<details>
<summary>展开核对</summary>

你指出同步计算阻塞了 Node.js 主线程。定时器到点不代表回调能立即执行。A 最后一次续期成功在第 3 秒，锁在第 13 秒到期。Redis 和 B 独立运行，若没有其他竞争者，第 14 秒 B 可以用 SET NX 获得锁。第 15 秒 A 即使恢复执行，也不再持有那把锁。

</details>

**课堂自测 · 旧任务恢复**　A 读到 100 元后主线程阻塞，商家把价格改成 80 元。第 13 秒 A 的锁过期，第 14 秒 B 拿锁并将 80 元写进 Redis。第 15 秒 A 恢复，准备写回 100 元。锁和缓存都在同一台 Redis。只在解锁时校验持有者够吗？如何阻止旧价覆盖新价？

<details>
<summary>展开核对</summary>

这题尚未独立答出。假如 A 先 SET 100，再用 Lua 安全解锁，脚本即使拒绝删锁，价格也已经变成 100。应该在写缓存时就检查 A 是否仍持有锁。沿用解锁脚本的思路，把要保护的操作从 DEL 换成 SET。

```text
-- KEYS[1] 是锁键，KEYS[2] 是商品缓存键
-- ARGV[1] 是本次加锁的唯一标识，ARGV[2] 是待写入的价格
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
    return 0
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', 60)
return 1
```

A 传入 request_A 和 100。若锁里是 request_B，或者 B 已释放锁、键不存在，脚本都返回 0，A 丢弃旧结果，缓存仍为 80。比较和写入在同一脚本内执行，避免其他客户端在两步之间改锁。示例中的 60 秒是商品缓存的有效期，与锁的有效期无关。这个检查只能判断当前持有者，不能判断数据库中的价格版本。

</details>

**课堂自测 · 留题 · 新持有者已解锁**　B 写入 80 元后已释放锁。A 恢复时发现锁键不存在，能直接把先前读到的 100 元写入缓存吗？为什么？

**课堂自测 · 锁还在，价格却变了**　A 持有缓存重建锁，读到 100 元。商家改价不经过这把锁，已把 MySQL 改为 80 元。A 的锁一直有效。只校验锁归属的 Lua 能阻止旧价回填吗？

<details>
<summary>展开核对</summary>

你判断不能。锁标识只能回答「现在谁有权写」，不能回答「这份价格还是最新版吗」。沿用第 06 课的例子，A 读到 100 元（第 7 版），若 Redis 的独立版本键已经更新为 8，Lua 就能在同一脚本内核对锁、比较版本并拒绝旧值。这个方案依赖版本信息及时到达 Redis。

</details>

**课堂自测 · 版本更新迟到**　MySQL 已提交第 8 版，Redis 版本键仍是 7，A 持锁拿着第 7 版来回填。只检查锁归属和 Redis 中的版本，能发现价格已过时吗？为什么？

<details>
<summary>展开核对</summary>

你答出了 7。A 手里的版本和 Redis 里的版本都是 7。Lua 无法从这两个值推断出 MySQL 已经提交第 8 版。锁校验解决持有者问题，版本校验还依赖版本信息及时更新。

</details>

## 重试时，先问上一次有没有生效

接口超时只说明调用方没能按时拿到结果。假设加一成功后响应丢了，客户端又发一次。两次自增各自都原子地完成，计数多加了一次。

**幂等性**关心同一个业务操作被重复提交后，最终效果是否保持不变。展示阅读量可以接受少量误差。领取权益、创建订单则要用稳定的业务请求号识别重试，并让判重和业务写入一起生效。若最终写入 MySQL，可以使用唯一约束配合事务，重试时返回同一笔记录的结果。

### 锁和去重标记分别记录什么

**课堂自测 · 重试时哪个标识要换**　订单 42 购买商品 9。第一次请求的锁到期后，同一订单重试并重新申请锁。订单幂等键、锁 Key 和锁 Value 分别应该保持不变还是重新生成？为什么？

<details>
<summary>展开核对</summary>

这题尚未独立答出。分别看订单、商品和本次持锁编号。

| 标识 | 第一次请求 | 重试并重新加锁 | 判断依据 |
| --- | --- | --- | --- |
| 订单幂等键 | `order:42` | `order:42` | 同一笔订单，要能查到先前的处理记录 |
| 锁 Key | `lock:product:9` | `lock:product:9` | 争用同一件商品的库存，必须竞争同一把锁 |
| 锁 Value | `uuid-001` | `uuid-002` | 新一轮持锁，旧请求不能凭原标识释放新锁 |

假设重试已取得新锁。第一次请求恢复后拿 uuid-001 去解锁，Redis 当前值为 uuid-002，Lua 比较失败，保留新锁。即使是同一订单、同一台机器，两个执行过程也必须能区分。一次持锁期间续期或解锁则沿用本次 token。

</details>

**课堂自测 · 换一笔订单**　昨天订单 42 购买商品 9，今天又主动下了订单 43，也购买商品 9。幂等键、锁 Key、锁 Value 中哪一个仍然要相同？为什么？

<details>
<summary>展开核对</summary>

你选了订单幂等键。重试 42 时确实要复用它，但今天下的是新订单 43。若沿用 order:42 且旧标记还在，系统会把新购买误判为重复请求。

| 场景 | 订单幂等键 | 锁 Key | 锁 Value |
| --- | --- | --- | --- |
| 首次提交订单 42 | order:42 | lock:product:9 | uuid-001 |
| 重试订单 42 并重新加锁 | order:42 | lock:product:9 | uuid-002 |
| 新订单 43 购买同一商品 | order:43 | lock:product:9 | uuid-003 |

只有锁 Key 始终相同，因为三次操作涉及同一份商品库存。

</details>

**课堂答疑 · 幂等键和锁 Key 容易搞混**

把咖啡店的已处理小票和库存操作分开想。订单 42 扣过库存后，保留 `order:42` 这张小票，重试时可以认出它。操作咖啡库存时临时占用 `lock:coffee`，做完就释放。此时小票还在，锁已经空闲。新订单 43 有自己的小票，但要操作同一份咖啡库存，仍用同一个锁名。锁名相同不代表锁从昨天一直持有到今天。

**课堂自测 · 认出真正的重试**　只考虑幂等性，没有使用分布式锁。同一用户早上买了一杯咖啡，下午又主动买一杯。若用用户 ID 和商品 ID 组合做幂等键，保留一天，下午能正常购买吗？

<details>
<summary>展开核对</summary>

你判断不能，又猜「应该有锁了」。这道题没有锁。早上订单 42 写入 purchase:7:9，下午订单 43 也生成 purchase:7:9。标记还在，SET NX 写入失败，程序把新订单误判为重试。即使咖啡机空闲也会如此。按订单号登记才能区分复购与重试。

</details>

**课堂自测 · 第 10 课留题 · 咖啡机空闲**　改用订单号去重。咖啡机空闲，订单 42 的完成记录仍在。此时收到订单 42 的重试和全新的订单 43。哪一笔应该制作？依据是什么？

### 同一次阅读重试，怎样只计一次

**课堂自测 · 锁释放后的重试**　文章阅读量保存在 Redis。A 拿锁后执行 INCR，随即释放锁，但响应丢失。同一请求立即重试，没有保存请求编号。只用这把锁能保证只加一次吗？

<details>
<summary>展开核对</summary>

你答对了 102。第一次从 100 加到 101 后已经释放锁。重试时锁是空闲的，请求再次获得锁，阅读量从 101 加到 102。两次执行完全错开，互斥生效了，但同一次阅读被计了两次。锁记录谁正在处理，去重标记记录哪个请求已经处理过。

</details>

**课堂自测 · 标记该留多久？** 同一次阅读的重试沿用请求号 abc-123。Lua 登记成功才加一，标记有效期 300 秒。

你问「一共执行多少秒，哪里出问题？」原题没有给出执行耗时。为便于推演，假设以下时间都从第一次请求发出时算起。

| 时间 | 发生了什么 |
| --- | --- |
| 第 0 秒 | 前端发出请求，阅读量为 100 |
| 第 0.1 秒 | Redis 已完成登记和计数，阅读量为 101。Node.js 返回成功响应，但响应在发往前端的途中丢失 |
| 第 10 秒 | 前端等到超时，使用同一请求号重试 |

0.1 秒是示例中从发请求到完成计数的时间，10 秒是前端的超时设置，300 秒是标记从写入起的有效期。Redis 没有持续执行 10 秒。

- A. 计数成功后像释放锁一样立即删除标记。
- B. 计数成功后保留标记，等它过期。

第 10 秒重试后，两种方案的阅读量分别是多少？为什么？

<details>
<summary>展开核对</summary>

你答对了 A 会多加一次。A 已删标记，重试时 SET NX 成功，阅读量从 101 变为 102。B 的标记还在，SET NX 未写入，Lua 跳过 INCR，阅读量仍为 101。锁用完要释放，让下一个请求能执行。去重标记要覆盖可能的重试时间，才能认出已处理过的请求。

</details>

**课堂自测 · 延迟重试**　假设客户端断网，直到第 360 秒才用同一编号重试，期间没有其他请求。方案 B 的标记只保留 300 秒，还能挡住这次重试吗？选择有效期时要看业务执行耗时，还是最晚可能重试的时间？

<details>
<summary>展开核对</summary>

你选的是业务可能发生重试的时间。第 360 秒重试时，300 秒的标记已过期。SET NX 再次成功，INCR 把阅读量从 101 加到 102。TTL 要覆盖从首次登记到最晚需要拦截的重试到达 Redis 的时间，并给网络延迟留余量。若允许离线重试且没有时间上限，有限 TTL 只能提供限时去重。

</details>

**课堂自测 · 标记在，计数却没加**　阅读量初始为 100。Node.js 分两步发送命令，SET NX EX 600 成功后、发出 INCR 前进程崩溃。第 10 秒同一请求被另一台服务重试，只有登记成功才加一。最终阅读量是多少？怎样让 Node.js 不必在两条命令之间接手？

<details>
<summary>展开核对</summary>

你答对了 100，也选对了 Lua。第一次已登记却没加一，第二次被现存标记挡住。你说「锁和 +1」，这里更准确的说法是「登记请求，登记成功才加一」。同一次阅读重试沿用 abc-123，新阅读换新编号。计数后保留标记，不主动解锁。

</details>

Node.js 一次提交下面的脚本。KEYS[1] 是本次阅读的标记 `seen:{42}:abc-123`，KEYS[2] 是文章计数器 `views:{42}`。

```text
if redis.call('SET', KEYS[1], '1', 'NX', 'EX', 600) then
    return redis.call('INCR', KEYS[2])
end
return nil
```

| 到达顺序 | 登记结果 | 处理 | 阅读量 |
| --- | --- | --- | ---: |
| 首次请求 | 键不存在，登记成功 | 执行 `INCR views:{42}` | 101 |
| 回复丢失，同一编号重试 | 键已存在，跳过登记 | 跳过自增 | 101 |
| 新阅读使用另一个编号 | 新键登记成功 | 自增 | 102 |

Redis 收到脚本并开始执行后，不再需要 Node.js 发第二条命令。其他客户端的命令不会插入脚本中间。标记过期或被提前淘汰后会失去去重依据。

**课堂自测 · 脚本中途报错**　假设计数器被误写成字符串 hello。脚本的 SET NX 成功，接着 INCR 报错。Redis 会自动撤销刚才写入的标记吗？

- A. 会，因为 Lua 具有原子性。
- B. 不会，第一步写入的数据依然存在。

<details>
<summary>展开核对</summary>

你选对了 B。脚本执行期间其他客户端的命令不能插入。INCR 报错时，redis.call 会让这段脚本中止，但不会撤销之前成功的 SET。即使修好计数器，在标记有效期内用相同编号重试，NX 仍会挡住加一。

</details>

## 选读：扣库存时的数据库保障

复习 Redis 时可直接跳到[面试复习](#面试复习)。下面的推演只解决一个问题：最终写入 MySQL 时，Redis 中的标记能证明什么？

### Redis 与 MySQL 一致性总结

**普通缓存**　商品详情更新时先提交 MySQL，再删除缓存。删除失败要重试，TTL 兜底。旧值回填见[第 06 课](./cache.md)。

#### 库存一致性的完整演进过程

| 遇到的问题 | 解决方案 |
| --- | --- |
| 高并发冲击数据库 | Redis 库存预扣 |
| Redis 并发超卖 | Lua 原子校验并扣减 |
| MySQL 并发超卖 | SQL 条件更新 |
| 重复提交同一订单 | 订单号唯一约束 |
| 多个数据库操作要一起生效 | MySQL 事务 |
| Redis 预扣成功，订单明确失败 | 退回预扣库存 |
| 补偿任务重复执行 | 幂等标记 + Lua |
| Node.js 宕机导致补偿任务丢失 | [本地任务表](#取消订单和创建补偿任务) |
| 网络超时，订单结果未知 | 状态机 + 条件更新 |
| 数据长期存在差异 | 定时对账 |

只有一笔预扣时，MySQL 库存 100、Redis 可售 99 可以同时正确。订单确认后两边都为 99，订单取消并完成补偿后两边都为 100。直接用数据库的 100 覆盖 Redis 会抹掉尚未完成的预扣。

### 学 Redis 为什么讲到 MySQL

**课堂答疑**　你问过订单案例和 Redis 有什么关系。关键看两次写入发生在哪里。

- 阅读量和去重标记都在 Redis。用一段 Lua 执行 SET NX，登记成功才 INCR。这样 Node.js 不用在两步之间接手，其他请求也插不进来。
- 订单标记在 Redis，库存在 MySQL。SET NX 成功只能证明标记写入了 Redis，Lua 管不到随后发给 MySQL 的 UPDATE。若数据库已能可靠判重，Redis 可以用来减少重复请求，也可以省去这一层。

### 锁和库存分属两个系统

**课堂自测 · 库存搬到 MySQL**　锁仍在 Redis。A 用 Lua 确认自己持有锁，随后 Node.js 暂停。锁过期后 B 获得锁，把 MySQL 库存从 1 扣到 0。A 恢复后直接执行下面的 SQL。假设库存列允许负数，也没有其他约束，之前的 Lua 检查还能阻止超卖吗？为什么？

```sql
UPDATE products SET stock = stock - 1 WHERE id = 42
```

<details>
<summary>展开核对</summary>

你判断不能。Lua 返回 true 只说明检查时 A 持有锁。A 恢复后，Node.js 使用的是之前的结果，MySQL 收到的 SQL 只检查商品 ID，库存为 0 仍能减到 -1。Redis 脚本的原子性无法覆盖之后发给 MySQL 的命令。

</details>

**重学 · 如何判断扣减成功？** 你主动提出加 `stock > 0`。把条件放进同一条 UPDATE，MySQL 扣减时会检查当前库存。假设商品存在，每次只买 1 件。

```js
// mysql2/promise
const [result] = await db.execute(
  'UPDATE products SET stock = stock - 1 WHERE id = ? AND stock > 0',
  [42]
)
console.log(result.affectedRows) // 实际更新的行数
```

**课堂答疑 · affectedRows 是什么？** 读作 affected rows，意为受影响的行数。它是这次 SQL 返回的结果字段。这里每次匹配一行就会扣减一件，所以它能反映有没有扣到库存。

| 同一条 UPDATE | 执行前库存 | 执行后库存 | affectedRows |
| --- | --- | --- | --- |
| B 先买 | 1 | 0 | 1 |
| A 再买 | 0 | 0 | 0 |

B 改动了一行，虽然剩余库存已经是 0，返回的 affectedRows 仍是 1。A 没有找到满足 stock > 0 的行，SQL 正常执行但没有扣到货。

**课堂自测 · 库存从 10 减到 9，affectedRows 是 1 还是 9？**

<details>
<summary>展开核对</summary>

你答对了 1，因为只改动商品 42 这一行。若一次买 3 件，库存从 10 变为 7，仍只改动一行。

</details>

**课堂自测 · 一次买 3 件**　假设库存列允许负数，商品 42 只剩 2 件。下面的条件能防止超卖吗？应该怎样改？

```sql
UPDATE products SET stock = stock - 3 WHERE id = 42 AND stock > 0;
```

<details>
<summary>展开核对</summary>

你判断不能防止超卖。2 大于 0，原语句会把库存扣到 -1。买 3 件要检查 stock >= 3。假设购买数量已经校验为正整数，扣减和判断使用同一个数量。

```js
const quantity = 3
const [result] = await db.execute(
  'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
  [quantity, 42, quantity]
)
// 库存只有 2 件时，result.affectedRows 为 0，库存仍为 2
```

</details>

**课堂自测 · 两人各买 3 件**　商品 42 有 5 件，A、B 各执行一次上面的条件更新。A 先扣减并提交。B 的 affectedRows 是多少？为什么？

<details>
<summary>展开核对</summary>

你判断不会超卖。A 提交后只剩 2 件，B 的条件 2 >= 3 不成立，affectedRows 为 0，库存仍是 2。应用不能给 B 返回扣减成功。

</details>

**课堂自测 · 去掉 Redis 锁**　仍是 5 件库存，两人各买 3 件。两台服务都直接向同一 MySQL 主库的 InnoDB 表发送这条 SQL，id 是主键。只考虑库存不能扣成负数，还需要 Redis 锁吗？为什么？

```sql
UPDATE products SET stock = stock - 3 WHERE id = 42 AND stock >= 3;
```

<details>
<summary>展开核对 · 那为什么还需要 Redis？</summary>

你判断不需要。InnoDB 对同一行的更新会互斥，条件与扣减在同一条 UPDATE 内完成。只有一个请求能扣掉 3 件。若数据库能承受流量，直接执行这条 SQL 即可。

秒杀时若库存已经为 0，后续大量请求仍可能反复查库。可以在确认售罄后用 Redis 短暂缓存售罄状态。

```js
if (await redis.get('soldout:42') === '1') return '已售罄'
// 没有售罄标记，继续执行上面的 MySQL 条件更新
```

注意 B 买 3 件失败时还剩 2 件，不能据此设置售罄标记。补货时要清理标记，否则可能暂时误拦购买。

</details>

**课堂自测 · 秒杀预扣**　Redis 中 stock:42 初始为 100，每次购买 1 件。10 万个请求到来，如何让最多 100 次预扣成功？

<details>
<summary>展开核对</summary>

你提出分布式锁。锁能让请求轮流进入，但还需要检查库存。数据和判断都在同一 Redis 实例时，可以一次执行 Lua，无须另争一把锁。

```js
const reserve = `
  local n = tonumber(redis.call('GET', KEYS[1]))
  if not n or n < 1 then return 0 end
  redis.call('DECR', KEYS[1])
  return 1
`
const accepted = await redis.eval(reserve, { keys: ['stock:42'] })
```

假设库存不被重置或补充，成功返回 1 才继续处理订单。第 100 次成功把库存从 1 减到 0，后面的请求返回 0。预扣成功不等于订单已提交。

</details>

**课堂自测 · 预扣后下单失败**　Redis 预扣了 1 件，MySQL 明确回滚了订单。如果不处理，Redis 的可售库存会偏多还是偏少？

<details>
<summary>课堂答疑 · MySQL 回滚后能直接删缓存吗？</summary>

你想到删缓存，又担心不合适。假设 A、B 各预扣 1 件，Redis 从 100 降到 98。A 的事务明确回滚，B 仍在下单。只应退回 A 的 1 件，剩余 99。若删除后直接用 MySQL 的 100 重建，就把 B 的名额也放回去了。

```js
// 仅演示算术：假设键仍存在、A 确实预扣且只补偿一次
await redis.incr('stock:42') // INCR stock:42 → 99
```

实际补偿要按订单号记录预扣状态，原子地检查尚未退回、加回数量并标记已退。超时未确认是否提交时先核实订单结果。

</details>

**课堂自测 · 退回库存前宕机**　Redis 已预扣 1 件，MySQL 明确回滚。下面用原题简化代码表示故障位置。若 Node.js 在发送补偿命令前退出，把 INCR 换成 Lua 有用吗？

```js
try {
  await createOrder()
} catch (error) {
  // 假设已确认回滚，进程在这里退出
  await redis.incr('stock:42')
}
```

<details>
<summary>展开核对</summary>

你判断库存不会自动恢复，并提出用 Lua。此时 Redis 连 EVAL 都没收到，脚本无法自行启动。可以在预扣时用 Lua 同时登记订单号和待确认状态。独立后台任务定期检查超时记录，确认订单已终止且不会再提交后，再用 Lua 检查仍待补偿、加回库存并标记已退。仅凭超时不能判定失败。

</details>

**课堂自测 · 重复补偿**　后台任务已成功加回 1 件并标记已退，但回复丢失。它再次处理同一订单时，应先检查什么？

<details>
<summary>展开核对</summary>

你想到分布式锁。两次补偿可以先后拿到锁。第一次把库存从 99 加回 100 并释放锁，第二次若直接加一就变成 101。要按订单号做幂等校验。假设订单 42 已确认失败，库存键存在，补偿状态和库存都在同一 Redis 实例，以下用 Lua 把检查、退回和标记放在一起。

```js
const refund = `
  if redis.call('GET', KEYS[1]) ~= '待补偿' then return 0 end
  redis.call('INCR', KEYS[2])
  redis.call('SET', KEYS[1], '已补偿')
  return 1
`
await redis.eval(refund, { keys: ['order:42:refund', 'stock:9'] })
```

第二次读到已补偿，跳过加一。锁管同时执行，幂等管重复生效。

</details>

**课堂自测 · 创建订单超时**　Redis 已为订单 42 预扣一件。假设 createOrder 在等待 MySQL 提交结果超时时抛出错误，refundStock 是上面的幂等补偿逻辑。

```js
try {
  await createOrder(42)
} catch (error) {
  await refundStock(42)
}
```

如果 MySQL 已提交成功，只是回复丢了，catch 里直接退回库存会有什么后果？

<details>
<summary>展开核对</summary>

你判断直接补偿不合理。MySQL 已提交，库存是 99，误补偿会让 Redis 显示 100。幂等只能避免多退，不能判断该不该退。超时先保留待确认状态，由后台按订单号核实最终结果。

</details>

**课堂自测 · 查不到订单**　订单 42 已登记为待确认。后台查询 MySQL 主库时，原事务可能还未提交。下面的 rows 为空，能立即退回预扣库存吗？

```js
const [rows] = await db.execute('SELECT id FROM orders WHERE id = ?', [42])
```

<details>
<summary>展开核对</summary>

你提出以数据库为准。原事务还没提交时，另一个连接可能查不到订单，但原事务仍可能提交。比如第 3 秒查不到，第 4 秒订单提交成功。若第 3 秒就退回库存，会多出一个可售名额。应保留待确认记录，确认订单最终失败且不会再生效后才幂等补偿。

</details>

**课堂自测 · 多查几次够吗？** 后台连续查了 3 次都没找到订单，但原事务仍可能提交。能仅凭次数判定失败吗？

<details>
<summary>展开核对</summary>

你判断不能。第 1、2、3 秒都查不到订单，第 4 秒补偿，第 5 秒原事务仍可能提交。重查可以发现已提交的结果，次数不能证明订单已失败。

</details>

**改进方案 · 让确认和取消竞争同一条记录**　假设 MySQL 已提前提交订单 42 的 PENDING 记录，Redis 已预扣。下单事务只能从 PENDING 改成 CONFIRMED，且必须更新成功才能在同一事务里完成数据库扣减。超时任务只能从 PENDING 改成 CANCELLED。

```js
const [result] = await db.execute(
  "UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND status = 'PENDING'",
  [42]
)
```

**课堂自测 · 取消失败**　下单事务已先提交 CONFIRMED。取消任务执行上面的 SQL，affectedRows 为 0。它能以本次取消成功为依据退回 Redis 库存吗？为什么？

<details>
<summary>展开核对</summary>

课堂讲解：订单已确认，取消影响 0 行，不能退库存。若取消先提交，确认也无法再从 PENDING 转出。0 行本身不说明最终状态，必要时查订单确认。

</details>

#### 取消订单和创建补偿任务

**课堂自测 · 任务写在哪一步**　如果先提交取消订单，再单独插入补偿任务，两步之间进程崩溃，后台还能靠任务表找到这笔补偿吗？

<details>
<summary>展开核对 · 这两步放进同一个 MySQL 事务吗？</summary>

对。分开提交时可能留下已取消的订单，却没有任务可查。假设订单已预扣库存，两张表都是 InnoDB，任务表按订单号和操作类型唯一。下面用同一个 mysql2 连接执行两个写操作。

```js
async function cancelOrder(conn, orderId) {
  await conn.beginTransaction()
  try {
    const [result] = await conn.execute(
      "UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND status = 'PENDING'",
      [orderId]
    )
    if (result.affectedRows !== 1) {
      await conn.rollback()
      return
    }
    await conn.execute(
      "INSERT INTO compensation_tasks (order_id, action) VALUES (?, 'RESTORE_STOCK')",
      [orderId]
    )
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  }
}
```

</details>

**事务内只登记任务，提交后再退库存。** 提交前若进程退出、连接断开，未提交的修改会回滚。提交成功后即使进程退出，后台仍可查到任务，按订单号幂等地退回 Redis 库存，再标记任务完成。

**课堂答疑 · Redis 已退库存，MySQL 任务还没标完成就宕机，会重复退吗？**

后台会再次拿到任务。若每次只执行 INCR，库存就会从 99 加到 100，再误加到 101。沿用上面的幂等补偿脚本，订单 42 的同一笔库存补偿重试时始终使用同一个补偿标记。

```js
// refund 是上文的 Lua 脚本。假设库存和补偿状态都还在
const result = await redis.eval(refund, {
  keys: ['order:42:refund', 'stock:9']
})
// 故障点：Redis 已补偿，进程在更新 MySQL 前退出
```

| 执行 | Redis 补偿状态 | 可售量 | 后台下一步 |
| --- | --- | --- | --- |
| 第一次 | 待补偿 → 已补偿 | 99 → 100 | 宕机，MySQL 任务仍待处理 |
| 重试 | 已补偿 | 100 → 100 | 跳过加一，补记 MySQL 任务完成 |

旧脚本返回 0 只能说明状态不是「待补偿」。要区分「已补偿」和标记缺失，只有明确已补偿才补记完成。标记应覆盖整个重试期；若丢失，先对账，不能盲目再加。

**课堂自测 · 最后一件库存**　只考虑库存不能扣成负数。MySQL 使用 InnoDB，商品 42 只剩 1 件，两个请求都想买 1 件。哪种做法能挡住第二次扣减？第二个请求凭什么判断是否扣到了货？

**方案 A**　两个请求都先查到 1，Node.js 判断通过后各自执行 UPDATE。

```sql
SELECT stock FROM products WHERE id = 42;
UPDATE products SET stock = stock - 1 WHERE id = 42;
```

**方案 B**　两个请求各自执行一条带条件的 UPDATE。

```sql
UPDATE products SET stock = stock - 1 WHERE id = 42 AND stock > 0;
```

<details>
<summary>展开核对</summary>

你选对了 B，判断其中一个请求会遇到库存为 0。假设 id 是主键，两个请求都正常完成，先更新的事务将库存从 1 减到 0，提交后释放行锁。另一个请求如果遇到锁就等待，随后按当前库存检查条件。0 不满足 stock > 0，所以不会再扣。前者 affectedRows 为 1，后者为 0。库存为 0 表示最后一件已售出，影响 0 行表示这次没扣到。这个条件只防止扣成负数，不能识别同一订单的重试。

</details>

回到缓存重建的例子。即使甲没有误删锁，仍有机会把旧结果写回去。若写回 Redis，可以在同一原子操作内检查所有权再发布结果。若写到其他系统，目标系统需要自行拒绝过期写入，例如检查业务版本。更严格的做法是让可靠的协调服务发递增编号，接收方记录已处理的最大编号，拒绝倒退的操作，这叫[隔离令牌（fencing token）](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)。随机的锁标识只能识别持有者，不能比较新旧。

### 重试怎样造成重复扣减

**课堂自测 · 同一订单超时重试**　库存改为 2 件，订单 42 只买 1 件。第一次条件更新已经提交，但响应丢失。系统没有记录订单是否扣过库存，重试时又执行同一条带 stock > 0 的 UPDATE。最终库存是多少？这次条件判断能挡住重复扣减吗？

<details>
<summary>展开核对</summary>

你说「库存还有，但是数据库是 0 了，少卖了」。订单只买 1 件，实际还应有 1 件可售。第一次提交让库存从 2 变成 1。重试时 1 仍大于 0，第二次扣减也成功。账面库存变成 0，页面可能提前显示售罄。两次更新都符合库存条件，错在同一笔订单生效了两次。

</details>

**课堂自测 · 用什么识别重试？** 假设每笔订单只扣一次库存。用户 7 先提交订单 42，超时后重试订单 42，随后又主动下了订单 43。三次请求买的都是商品 9。用哪一个标识去重，才能挡住第二次请求，又允许第三次购买？

- A. 用户 ID 和商品 ID 的组合
- B. 每次发送 HTTP 请求时新生成的 UUID
- C. 同一订单重试时保持不变的订单号

<details>
<summary>展开核对</summary>

你选对了 C，也指出 B 每次生成的 UUID 都不同。你问 A 的缺点，关键看第三次请求。假设标记仍然存在，三种方案都用 SET NX，结果如下。

| 方案 | 首次提交 42 | 重试 42 | 新订单 43 |
| --- | --- | --- | --- |
| A 用户和商品 | purchase:7:9 成功 | purchase:7:9 拦截 | purchase:7:9 误拦 |
| B 每次新 UUID | purchase:u1 成功 | purchase:u2 漏拦 | purchase:u3 成功 |
| C 订单号 | purchase:order:42 成功 | purchase:order:42 拦截 | purchase:order:43 成功 |

A 把同一用户的两笔购买当成了一笔。幂等键要让同一笔业务的重试共用一个值，不同业务使用不同值。UUID 也可以，只要同一订单重试时复用它。

</details>

**课堂自测 · 标记成功就算扣减成功吗？** 订单 42 的 SET NX 成功后，Node.js 在执行 MySQL 扣库存之前崩溃。重试时标记仍在，程序见 NX 失败就跳过扣减。订单 42 最终扣了几次库存？这条标记能证明什么？

<details>
<summary>展开核对</summary>

你判断重试会被 NX 拦住。第一次在执行 SQL 前崩溃，重试又因键已存在而跳过，合计扣了 0 次。NX 是写入条件，留下来的是订单标记。它只能证明请求登记过，不能证明 MySQL 已经扣减成功。

</details>

**课堂自测 · 先扣库存再登记呢？** 库存有 2 件，订单 42 只买 1 件。每次请求先查 Redis，标记不存在时才在 MySQL 扣 1 件，提交后再写 Redis 标记。第一次扣减已提交，写标记前进程崩溃。没有其他去重机制，重试一次并顺利执行完，最终库存是多少？调换顺序解决问题了吗？

<details>
<summary>展开核对</summary>

你判断调换顺序仍然不行。两种方案都在第一步成功、第二步尚未执行时崩溃。初始库存 2 件，订单只买 1 件。

| 顺序 | 重试时看到的状态 | 最终库存 |
| --- | --- | --- |
| 先写 Redis 标记 | 标记已在，跳过尚未执行的扣减 | 2，漏扣 |
| 先提交 MySQL 扣减 | 标记缺失，再扣一次 | 0，重复扣减 |

</details>

### 让扣减记录和库存一起提交

假设一单只扣一次，两张表都使用同一个 MySQL 实例的 InnoDB。给库存扣减记录表的订单号加唯一约束。在同一个事务里先插入订单 42 的扣减记录，插入成功再执行带库存条件的 UPDATE。恰好扣到 1 件才提交，否则回滚。若插入时订单号重复，结束本次事务并查询已有结果，不再扣减。唯一约束负责拦住重复订单，事务保证记录和扣减一起生效或一起撤销。Redis 标记可以加快查询，缺失时仍由数据库判重。

**课堂自测 · 提交后响应丢失**　库存原有 2 件。订单 42 买 1 件，事务已成功提交，Node.js 在返回响应前宕机。用户用订单 42 重试，哪一步会拦住重复扣减？最终库存是多少？

<details>
<summary>展开核对</summary>

你指出 order_id 的唯一约束会拒绝第二次插入。首次提交后库存为 1。重试命中该订单号的唯一约束时，应用要停止扣减并回滚本次事务，再查出原订单的成功结果返回。第一次提交的结果不受影响。普通 INSERT 的重复键错误通常只让这条语句失败，不能指望它自动阻止后面的 UPDATE。

</details>

**课堂自测 · 换一笔订单**　库存只剩 1 件，订单 42 和 43 各买 1 件。两笔订单号都没出现过，扣减记录都能插入。哪一步阻止它们把同一件商品卖两次？没扣到库存的那笔记录该怎么处理？

<details>
<summary>展开核对</summary>

这题课堂上没答出来。关键是两笔订单写入不同的扣减记录，却要修改同一行库存。假设商品 9 的主键是 id，两个 InnoDB 事务各自执行下面的语句。

```sql
UPDATE products SET stock = stock - 1 WHERE id = 9 AND stock > 0;
```

| 步骤 | 订单 42 | 订单 43 |
| --- | --- | --- |
| 登记 | 插入 42，未提交 | 插入 43，未提交 |
| 争用库存行 | 先锁住商品 9，库存从 1 减到 0 | 等待同一行的锁 |
| 处理结果 | 影响 1 行，应用提交事务 | 等到锁释放，检查当前库存，0 不满足条件，影响 0 行 |
| 最终结果 | 保留 42 的扣减记录 | 应用主动回滚，撤销 43 的扣减记录 |

影响 0 行不代表 SQL 报错。应用必须检查 affectedRows，不能只看是否抛异常。这里回滚的是本次事务中未提交的扣减记录，不会恢复另一笔已提交的库存。

</details>

### 唯一约束、条件更新和事务各管什么

在上面两笔订单争抢最后一件商品的例子里，记住这三句话。

- **唯一约束**管的是同一笔订单能不能重复处理。
- **条件更新**管的是不同订单能不能抢到同一件库存。
- **事务**管的是扣减记录和库存修改能不能一起生效。

**课堂自测 · 程序只看有没有报错**　订单 43 的 UPDATE 正常返回，affectedRows 为 0。假如程序没检查这个值就提交，扣减记录表会留下什么错误信息？

<details>
<summary>展开核对</summary>

你指出用户可能以为买到了。订单 43 的 INSERT 成功，UPDATE 却没扣到货。如果直接提交，库存仍为 0，扣减记录表却同时保留 42 和 43，各记 1 件。实际只扣了 1 件，账上却记了 2 件。重试时若把已有记录视为成功，还会重复返回错误结果。应用应在提交前检查 affectedRows，只有更新 1 行才提交，否则回滚本次事务。

</details>

**课堂自测 · Redis 去重标记丢了**　订单 42 已在 MySQL 成功提交，扣减记录仍在，Redis 中的标记却过期了。旧请求重试时，即使 SET NX 成功，哪一步仍能拦住重复扣减？

<details>
<summary>展开核对</summary>

你判断不会重复扣减，理由是「没库存了」。上一题库存确实是 0，但这里先插入扣减记录，再更新库存。订单 42 的记录仍在，重复插入时就会触发订单号唯一约束。应用应结束这次事务，返回原订单的处理结果，根本不会执行库存 UPDATE。库存条件防止卖出不存在的商品，订单号约束识别已处理过的购买。

</details>

**课堂自测 · 补货后的重试**　第二天库存补到 10 件。Redis 标记已过期，MySQL 仍保留订单 42 的扣减记录。先收到订单 42 的重试，再收到用户新下的订单 43，各买 1 件。哪笔会执行扣减？最终还剩几件？

<details>
<summary>展开核对</summary>

你说「能扣」，没有区分两次请求。补货改的是库存表，订单 42 的扣减记录仍在。重试 42 时，插入记录遇到唯一约束冲突，应用停止本次处理，库存仍是 10。新订单 43 能插入记录，条件更新成功并提交，库存从 10 变成 9。

</details>

**课堂自测 · 扣减记录也被清理了呢？** 假设库存仍有 10 件，Redis 标记已过期。若订单 42 的扣减记录也被清理，且没有其他去重机制，旧请求重试时，订单号唯一约束还能拦住它吗？为什么？

<details>
<summary>展开核对</summary>

你判断拦不住。唯一约束仍然有效，但表里已经没有订单 42，重新插入不会冲突。若库存充足，旧请求就会再扣一次。只要系统还接受这笔订单的重试，就需要有可靠的记录判断它是否已经生效。清理前要确认还有哪些数据能提供这个判断。

</details>

### 用订单状态防止重复扣减

**课堂自测 · 保留订单状态**　Redis 标记和扣减记录都已清理，但 MySQL 订单表还在。订单 42 的状态为「已扣库存」，只有「待扣库存」的订单可以扣减。如果旧请求再次到达，能否根据这条状态拦住它？你会怎么判断？

<details>
<summary>展开核对</summary>

你提到「SQL 后面有个判断条件」。防超卖时用 `stock > 0` 检查商品还有没有货。防重复扣减时，把订单当前状态也写进 UPDATE 的 WHERE 条件。

```sql
UPDATE orders
SET stock_status = '已扣库存'
WHERE order_id = 42 AND stock_status = '待扣库存';
```

订单 42 已扣过，影响 0 行，跳过扣减。换成待扣的订单 43，影响 1 行才继续扣库存。状态更新和库存扣减必须在同一个事务里，两步都成功才提交。若扣库存失败，回滚状态更新，避免订单显示已扣、实际却没扣。

</details>

**课堂自测 · 同一订单并发重试**　订单 43 处于待扣状态，库存有 10 件。两个请求同时执行上面的条件更新，先更新的事务成功扣减并提交。后一个请求还能把状态更新成功吗？为什么？

<details>
<summary>展开核对</summary>

两个请求带的是同一个订单号 43，因此都要改订单表里的同一行。假设订单号是主键，A 先拿到这行的写锁。

| 时刻 | 请求 A | 请求 B |
| --- | --- | --- |
| A 开始更新 | 订单是待扣状态，改成已扣，影响 1 行 | 尝试更新同一行，等待 A 结束事务 |
| A 扣库存并提交 | 库存从 10 变成 9，提交后释放锁 | 现在可以继续检查订单 43 |
| B 继续执行 | 已完成 | 当前状态是已扣，不满足 WHERE 条件，影响 0 行，应用跳过扣减 |

行锁让 B 等待，WHERE 条件决定等完以后还能不能改。两个请求都能发出 SQL，只有一个请求把订单从待扣改成了已扣。即使还有 9 件库存，这笔订单也已经处理完了。

</details>

**课堂自测 · 选读留题 · 如果 A 回滚呢？** A 修改订单状态后、扣库存前发生异常，事务已回滚。B 等到锁释放后，订单 43 处于什么状态？B 能继续扣库存吗？

## 面试复习

<details>
<summary>Lua 执行到一半出错、EXEC 中一条命令出错、客户端超时，分别如何处理？</summary>

先检查执行结果。Lua 未捕获的运行时错误会中止脚本，之前的写入保留。EXEC 中单条命令报错，其他命令仍会执行，要逐项核对结果。超时只能说明没拿到回复。涉及计数、支付等操作时，要先用业务编号确认之前是否生效，再决定能否重试。

</details>

<details>
<summary>为什么有了 Lua 安全解锁，仍可能写回过期数据？</summary>

解锁时验证身份，只能防止误删别人的锁。旧进程恢复后可能先写错数据，再去解锁。应在写入那一刻原子验证持有者。若价格已从别的渠道更新，还要核对版本，并考虑版本同步延迟。

</details>

<details>
<summary>综合口答 · 为什么禁用提交按钮、Redis 加锁和订单号唯一约束会同时出现？</summary>

禁用按钮减少页面内重复点击，无法阻止网络重试和多个标签页同时提交。锁可以减少并发执行的工作，过期后旧任务仍可能继续。数据库对稳定的业务请求号设唯一约束，可以阻止同一次购买落成两条订单。若每次重试都重新生成编号，数据库看到的是不同请求，约束就失去了作用。对外扣款还要使用支付方支持的幂等机制，并核对最终结果。

</details>

**第 10 课回看**　试着不看答案，讲出 [EXEC 两种错误的区别](#从-lua-到-multi-和-exec)、[锁标识和幂等键为什么不同](#锁和去重标记分别记录什么)，再口述 [Lua 如何避免重复计数](#同一次阅读重试怎样只计一次)。

[上一课 · 缓存设计](./cache.md) · [学习地图](../redis.md) · [下一课 · 高可用](./reliability.md)

## 思维导图

```mindmap height=640 foldLevel=3
# 并发控制
## 原子性
### 单条命令 · INCR、HINCRBY、APPEND
### Lua 脚本 · 判断与写入之间不能插队
### Lua 未捕获错误 · 后续停止，前面不回滚
## Pipeline
### 连续发命令，减少网络往返
### 不保证整批隔离，不会按结果跳过下一条
## Redis 事务
### MULTI 排队，EXEC 连续执行
### 入队报错 · 整批不执行
### 执行时报错 · 后续继续，前面不回滚
### WATCH 乐观锁 · 先监视再读，冲突后重算
## 幂等性
### SET NX 登记成功才计数
### 同一业务重试复用编号，新业务换编号
### 去重标记保留到重试窗口结束
## 分布式锁
### 互斥加锁 · 同一资源同一键，每次加锁用新标识
### SET NX EX · 加锁和设置有效期一起完成
### Lua 安全解锁 · 原子校验标识并删除
### 看门狗自动续期 · 线程阻塞可能错过续期
```
