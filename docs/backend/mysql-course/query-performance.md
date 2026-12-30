# 第 01 课 · 一次查询为什么会慢

本课从订单列表接口开始，先区分 Node.js、MySQL Server 和 InnoDB 各自做什么，再推导全表扫描、过滤、排序和 `LIMIT` 的关系。

## 课堂目标

- 能画出一次 Node.js 查询到 MySQL 返回结果的基本链路
- 能解释为什么 `LIMIT 20` 不能保证只读取 20 行
- 能从业务条件推测扫描、过滤和排序的先后
- 为下一课理解索引如何缩小扫描范围做好准备

## 课堂状态

**复习中 · 首轮已完成，正在重新建立请求链路**

你表示首轮内容还没有完全记住，所以暂停第 02 课。复习会从最小链路重新开始，不要求先背索引术语。

### 复习题 01 · 先分清三层职责

前端请求用户 42 最近的 20 笔订单，Node.js 执行下面的调用：

```js
const [rows] = await pool.execute(
  `
  SELECT id, status, total_amount, created_at
  FROM orders
  WHERE user_id = ?
  ORDER BY created_at DESC
  LIMIT 20
  `,
  [42]
);
```

已知条件如下：

- `orders` 有 5000 万行
- 当前只有 `PRIMARY KEY (id)`
- `user_id` 和 `created_at` 没有索引
- Node.js 负责建立连接、绑定参数和发送 SQL

Node.js 把 SQL 发出去以后，究竟是谁决定扫描多少行？

- A. Node.js 先读取 20 行，再告诉 MySQL 扫描范围
- B. MySQL Server 的优化器选择执行计划，InnoDB 按计划访问和扫描数据
- C. Redis 决定 MySQL 应该扫描哪些订单

你的选择是 **B**。你判断出只有主键索引时会采用全表扫描，找到对应 `user_id` 后再取 20 行。你把“20 行”说成了“20 秒”，已按原意记录。

<details>
<summary>展开讲解与面试表达</summary>

Node.js 负责建立连接、绑定参数和发送 SQL。MySQL Server 接收 SQL 后，由优化器根据条件、索引和统计信息选择执行计划。InnoDB 再按这个计划访问表和索引。

当前只有 `PRIMARY KEY (id)`，`user_id` 和 `created_at` 没有索引，所以优化器可能选择扫描 `orders` 的大量聚簇索引记录，逐行筛选 `user_id = 42`，按 `created_at` 排序，最后返回最新 20 行。扫描范围由数据库的执行计划决定，不由 Node.js 或 Redis 决定。

**面试表达**　Node.js 只负责发起参数化查询。MySQL 优化器选择访问路径，InnoDB 执行扫描和读取。没有匹配索引时，查询可能扫描大量行，过滤和排序后再应用 `LIMIT`。

</details>

## 复习题 02 · `LIMIT 20` 为什么仍然可能慢

前端仍然请求用户 42 最近的 20 笔订单，Node.js 执行：

```js
const [rows] = await pool.execute(
  `
  SELECT id, status, total_amount, created_at
  FROM orders
  WHERE user_id = ?
  ORDER BY created_at DESC
  LIMIT 20
  `,
  [42]
);
```

条件如下：

- `orders` 有 5000 万行
- 当前只有 `PRIMARY KEY (id)`
- `user_id` 和 `created_at` 没有索引
- 查询结果只有 20 行
- 查询耗时从 10ms 变成了 1.2s

为什么结果只有 20 行，查询仍可能扫描大量数据？

- A. MySQL 直接定位到 `id`，读取 20 行
- B. MySQL 扫描大量订单，筛选 `user_id = 42`，再按 `created_at` 排序，最后取 20 行
- C. MySQL 只读取物理上最前面的 20 行，再判断它们是不是用户 42 的订单

请先选择一个，并说明执行顺序。

## 订单列表场景

前端请求用户最近的 20 笔订单，Node.js 把参数交给 MySQL。

```js
const [rows] = await pool.execute(
  `
  SELECT id, status, total_amount, created_at
  FROM orders
  WHERE user_id = ?
  ORDER BY created_at DESC
  LIMIT 20
  `,
  [42]
);
```

先固定条件：

- `orders` 有 5000 万行
- 只有 `PRIMARY KEY (id)`
- `user_id` 和 `created_at` 暂时没有索引
- 没有 Redis 缓存
- 结果从 10ms 变成了 1.2s
- `LIMIT 20` 没有改变

### 课堂推演 · 已答 B

为什么只要 20 行结果，查询仍然可能变慢？下面哪种执行过程最接近真实情况？

- A. MySQL 直接定位到 `id`，读取 20 行
- B. MySQL 扫描大量订单，筛选 `user_id = 42`，再按 `created_at` 排序，最后取 20 行
- C. MySQL 只读取物理上最前面的 20 行，再判断它们是不是用户 42 的订单

你的判断是 **B**。

<details>
<summary>展开讲解与面试表达</summary>

没有 `user_id` 和 `created_at` 索引时，InnoDB 没有办法按这两个条件直接定位。它通常需要扫描聚簇索引中的大量订单记录，逐行判断 `user_id = 42`，再把符合条件的记录按 `created_at DESC` 排序，最后截取 20 行。

`LIMIT 20` 是结果数量限制。它位于过滤和排序之后，不能单独保证只读取 20 行。订单主键按 `id` 组织，也不能代表 `created_at` 的先后，所以不能读到前 20 行就停止。

更准确地说，优化器可能采用维护前 20 名等方式减少排序开销，但只要没有能同时支持过滤和排序的访问路径，扫描范围仍然可能很大。

**面试表达**　`LIMIT` 只限制返回结果，无法替代索引。没有匹配 `WHERE` 和 `ORDER BY` 的索引时，MySQL 仍可能扫描大量数据、过滤和排序后再返回 20 行。

</details>

### 课堂推演 · 单列索引已答 C，纠偏为 B

现在增加一个索引：

```sql
CREATE INDEX idx_orders_user_id ON orders (user_id);
```

原查询保持不变。下面哪种描述更准确？

- A. 一定可以按 `created_at` 顺序直接取出最新 20 行
- B. 能先找到用户 42 的订单，但仍可能回表并按 `created_at` 排序
- C. 查询会变成主键查找，只读取一行

你的选择是 **C**，并指出还不清楚索引解决了哪一步。正确答案是 **B**。

<details>
<summary>展开讲解与纠偏</summary>

`INDEX(user_id)` 是按 `user_id` 排列的二级索引。它能先找到 `user_id = 42` 对应的一段索引记录，减少无关用户的扫描。

索引叶子节点主要保存 `user_id` 和主键 `id`。查询还需要 `status`、`total_amount`、`created_at`，所以 MySQL 得到主键后要回到聚簇索引取完整行，这一步叫回表。索引本身没有按 `created_at` 排序，拿到候选行后仍可能需要排序。

```text
按 user_id 找到候选订单
→ 根据主键回表
→ 取出 created_at
→ 按 created_at 排序
→ 返回最新 20 行
```

单列索引解决的是缩小筛选范围，没有同时解决按时间排序。优化器还会根据统计信息判断是否值得使用它。如果某个用户占了表中很大比例，使用索引后大量回表，成本可能接近甚至高于全表扫描。

</details>

### 课堂推演 · 联合索引已答 A

把索引改成：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

下面哪种说法更准确？

- A. MySQL 可以定位到用户 42 的索引范围，按 `created_at` 从新到旧读取，并在拿到 20 行后停止
- B. 联合索引只能帮助插入，不能影响查询顺序
- C. 只要表有 5000 万行，MySQL 仍然必须扫描全部订单

你的判断是 **A**。

<details>
<summary>展开讲解与面试表达</summary>

联合索引按 `(user_id, created_at)` 的字典序组织。`user_id = 42` 会对应 B+Tree 中的一段连续范围，范围内部再按 `created_at` 排列。MySQL 可以从这段范围的时间较新一端倒序读取，拿到 20 行后停止。

这个索引同时缩小了筛选范围、提供了时间顺序，并让 `LIMIT 20` 有机会提前停止。查询还需要 `status` 和 `total_amount`，所以读取这些列时仍可能回表。联合索引主要避免了无关用户扫描和额外排序。

**面试表达**　等值条件放在联合索引前部，能先确定连续范围，后续字段可以在范围内提供排序顺序。`LIMIT` 只有在访问路径已经按目标顺序读取时，才有机会提前停止。

</details>

### 课堂推演 · 联合索引字段顺序已答 B

现在有两个候选索引：

```sql
(user_id, created_at)
(created_at, user_id)
```

对于下面的查询，哪一个更适合？

```sql
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20
```

- A. 两个索引效果相同
- B. `(user_id, created_at)` 更适合，因为先按等值条件缩小范围，再利用时间顺序
- C. `(created_at, user_id)` 更适合，因为排序字段应该放在第一位

你的判断是 **B**，并说明先找到 `user_id`，再按 `created_at` 排查。更准确地说，是先定位用户范围，再按时间顺序读取。

<details>
<summary>展开讲解与面试表达</summary>

`(user_id, created_at)` 的第一列与 `WHERE user_id = 42` 对齐，MySQL 可以快速跳到用户 42 的连续范围。第二列在这个范围内按时间排列，可以支持倒序读取。

`(created_at, user_id)` 虽然也包含两个字段，但它先按所有用户的时间排列。查询没有办法先定位到用户 42 的连续区间，可能需要扫描很多时间记录后再筛选用户。字段都出现在索引里，不代表字段顺序适合查询条件。

**面试表达**　联合索引要结合等值条件、范围条件和排序条件设计。当前查询先按用户等值过滤，再按时间排序，所以 `(user_id, created_at)` 比反过来的顺序更合适。

</details>

### 课堂推演 · 最左匹配已答 A，纠偏为 B

已有索引：

```sql
(user_id, created_at)
```

查询改成：

```sql
SELECT id, user_id, created_at
FROM orders
WHERE created_at >= '2026-01-01'
ORDER BY created_at DESC
LIMIT 20;
```

没有 `user_id` 条件时，这个索引还能直接按 `created_at` 快速定位吗？

- A. 可以，因为 `created_at` 在索引里
- B. 通常不能高效定位，因为最左列 `user_id` 没有被约束
- C. 一定会变成主键查找

你的选择是 **A**，理由是 `created_at` 在索引中。正确答案是 **B**。

<details>
<summary>展开讲解与纠偏</summary>

字段存在于索引中，不代表它能作为当前查询的有效定位前缀。`(user_id, created_at)` 先按 `user_id` 分组，再在每个用户组内按 `created_at` 排列。不同用户的相同时间会分散在不同分组中，`created_at` 在整棵树上并不是全局连续有序的。

没有 `user_id` 条件时，MySQL 不能直接跳到“所有用户的 2026-01-01 之后”这一段。它可能扫描很多索引记录，再过滤或排序。只有先约束最左列，第二列才容易作为范围或排序条件使用。

**面试表达**　联合索引遵循最左前缀。第二列不是不能被读取，而是缺少第一列约束时，通常不能直接用第二列缩小 B+Tree 的连续范围。

</details>

### 课堂推演 · 调整索引顺序已答 A

如果专门为刚才的查询建立：

```sql
(created_at, user_id)
```

它会有什么变化？

- A. 可以按时间从新到旧扫描，再筛选用户 42，但用户订单很稀疏时仍可能扫描很多记录
- B. 无论用户订单多稀疏，都一定只读 20 行
- C. 和 `(user_id, created_at)` 完全没有区别

你的判断是 **A**。

<details>
<summary>展开讲解与面试表达</summary>

`(created_at, user_id)` 可以按时间从新到旧扫描，再判断每条记录是不是用户 42。用户 42 的订单很密集时，可能很快找到 20 条。用户 42 很稀疏时，则要扫描大量其他用户的订单才能凑够 20 条。

因此，`(user_id, created_at)` 适合“某个用户的最新订单”，`(created_at, user_id)` 适合“全局最新订单，再过滤用户”，但后者在匹配稀疏时扫描量不稳定。

**面试表达**　索引能提供顺序，不代表能快速得到足够多的匹配行。要同时看访问顺序和过滤条件的选择性。

</details>

### 课堂推演 · 进入 `EXPLAIN` 暂未作答，已补讲

对于原始订单查询，最先看哪组信息来判断索引是否真的被使用？

- A. `key`、`type`、`rows` 和 `Extra`
- B. 只看主键名称
- C. 只看 Node.js 接口代码

你暂时不知道这组字段的含义，先补充最小的阅读框架。

```sql
EXPLAIN
SELECT id, status, total_amount, created_at
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

| 字段 | 作用 |
| --- | --- |
| `type` | 访问方式。`ALL` 通常表示全表扫描，`ref` 或 `range` 表示利用索引定位 |
| `key` | 实际选择的索引。`NULL` 表示没有选索引 |
| `rows` | 优化器估计需要检查的行数，不是最终返回行数 |
| `Extra` | 额外动作。`Using filesort` 表示额外排序，`Using temporary` 表示临时表，`Using index` 表示覆盖索引 |

简化对比如下：

```text
没有合适索引
 type: ALL
 key: NULL
 rows: 50000000
 Extra: Using where; Using filesort
```

```text
使用 (user_id, created_at)
 type: ref
 key: idx_orders_user_created
 rows: 约等于用户 42 的订单数
 Extra: Using where
```

第一种需要扫描全表并排序。第二种先进入用户 42 的索引范围，通常能按时间顺序读取。真实 `rows` 会由统计信息估算，实际值可以用 `EXPLAIN ANALYZE` 验证。

### 课堂推演 · 全表扫描信号已答，数量级已纠正

如果看到：

```text
type: ALL
key: NULL
rows: 50000000
```

你的判断是：`ALL` 代表全表扫描，`NULL` 代表没有选择索引。你把 `rows` 说成了 5000 行，这里纠正为约 **5000 万行**。

<details>
<summary>展开讲解</summary>

`type = ALL` 表示访问方式是全表扫描。`key = NULL` 表示这次计划没有选用索引。`rows = 50000000` 是优化器估计要检查的行数，不是最终返回的行数，也不保证和实际扫描行数完全相同。

</details>

### 课堂推演 · `Using filesort` 已答 B

如果 `Extra` 显示：

```text
Using where; Using filesort
```

这里的 `Using filesort` 是什么意思？

- A. 一定把数据写入磁盘文件后再排序
- B. 需要额外执行排序，因为当前访问路径没有直接提供所需顺序
- C. 索引文件损坏了

你的选择按 **B** 记录。

<details>
<summary>展开讲解</summary>

`Using filesort` 是 MySQL 的历史命名，表示执行了额外排序。它不等于必然写入磁盘，数据较小时可能在内存中完成，数据较大时才可能使用磁盘临时空间。

它出现的根本原因是当前索引访问出来的顺序不等于 `ORDER BY` 要求的顺序。`(user_id, created_at)` 能为“用户 42 的最新订单”提供时间顺序，所以有机会消除 `Using filesort`。

</details>

### 课堂推演 · `Using index` 已答 A

假设查询改成：

```sql
SELECT user_id, created_at
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

已有索引：

```sql
(user_id, created_at)
```

如果 `Extra` 显示 `Using index`，它通常表示什么？

- A. 索引已经包含查询需要的列，可以不回表
- B. MySQL 没有使用索引
- C. 数据一定已经全部加载到内存

你的判断按 **A** 记录。

<details>
<summary>展开讲解</summary>

`Using index` 通常表示查询需要的列都能从索引叶子节点读取，形成覆盖索引，因此不需要回到聚簇索引取整行。它不表示所有数据都在内存里，也不代表查询一定很快。

</details>

### 课堂推演 · 覆盖索引的边界已答 A

当前索引是：

```sql
(user_id, created_at)
```

如果查询改成：

```sql
SELECT user_id, created_at, status, total_amount
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

`status` 和 `total_amount` 不在这个索引里。哪种判断更准确？

- A. 通常需要回表，不能只靠现有索引覆盖
- B. 仍然一定显示 `Using index`
- C. MySQL 会自动把两列加入索引

你的判断是 **A**。

<details>
<summary>展开讲解与面试表达</summary>

现有索引只能提供 `user_id`、`created_at` 和隐含的主键值。MySQL 先通过索引定位 20 个订单，再根据主键回到聚簇索引读取 `status` 和 `total_amount`，这就是回表。

如果把查询列补进索引，可以减少回表，但索引会变宽，占更多磁盘和缓存空间，插入、更新、删除时也要维护更多内容。覆盖索引应围绕高频查询设计，不能把所有字段都塞进去。

**面试表达**　覆盖索引可以减少随机回表，代价是索引空间和写放大。是否建立要看查询频率、返回列、选择性和写入压力。

</details>

### 课堂推演 · `EXPLAIN` 与 `EXPLAIN ANALYZE` 已答 A

下面哪种说法更准确？

- A. `EXPLAIN` 主要给出优化器估算的计划，`EXPLAIN ANALYZE` 会实际执行并补充真实耗时与行数
- B. 两者只是在输出格式上不同，执行行为完全相同
- C. `EXPLAIN ANALYZE` 只检查 SQL 语法，不会执行查询

你的判断是 **A**。

<details>
<summary>展开讲解</summary>

`EXPLAIN` 主要展示优化器选择的访问路径和估算值，不会真正执行这条查询。`EXPLAIN ANALYZE` 会执行查询，并补充实际耗时、实际行数和各步骤的执行情况。

估算和实际差异很大时，可能是统计信息过期、数据分布倾斜或条件选择性判断不准。`EXPLAIN ANALYZE` 会消耗真实查询资源，应先确认查询是安全的读操作。

</details>

### 第 01 课口述复盘 · 已完成

订单列表查询从 10ms 变成 1.2s。请按“原来的执行路径 → 计划中看什么 → 新索引改变什么”的顺序回答：

> 你会如何用 `EXPLAIN` 定位问题，并解释为什么 `(user_id, created_at)` 能改善查询？

你的回答抓住了原路径会扫描并逐行比对。完整面试表达如下：

> 没有合适索引时，InnoDB 可能扫描 `orders` 的大量聚簇索引记录，逐行判断 `user_id = 42`，再按 `created_at` 排序，最后应用 `LIMIT 20`。`EXPLAIN` 重点看 `type`、`key`、`rows` 和 `Extra`。如果看到 `type = ALL`、`key = NULL`、`rows` 接近 5000 万，并且 `Extra` 有 `Using filesort`，说明扫描范围很大，还需要额外排序。加上 `(user_id, created_at)` 后，MySQL 可以进入用户 42 的连续索引范围，按时间顺序读取，拿够 20 行后停止。查询还要返回索引之外的列时，再按主键回表。

## 本课知识体系总结

```text
查询变慢
├── 没有匹配索引
│   ├── 扫描大量行
│   ├── WHERE 逐行过滤
│   ├── ORDER BY 额外排序
│   └── LIMIT 最后限制返回数量
├── 单列 user_id 索引
│   ├── 缩小筛选范围
│   ├── 仍可能回表
│   └── 仍可能按 created_at 排序
├── 联合索引 (user_id, created_at)
│   ├── 等值条件定位连续范围
│   ├── 范围内按时间读取
│   ├── LIMIT 有机会提前停止
│   └── 查询列不全时仍需回表
└── EXPLAIN
    ├── type → 访问方式
    ├── key → 实际使用的索引
    ├── rows → 估算检查行数
    └── Extra → 排序、临时表、覆盖索引等额外动作
```

## 知识体系总结

```text
查询变慢
├── Node.js 发出 SQL
├── MySQL Server 解析和优化
├── InnoDB 选择访问路径
├── 扫描、过滤、排序、限制结果
└── 返回网络结果
```

本课的详细推导、课堂判断和面试表达会在回答后补充。

[回到 MySQL 学习地图](../mysql.md)
