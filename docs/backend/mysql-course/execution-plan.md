# 第 03 课 · 执行计划与查询优化

## 本课状态

**已完成**。本课已完成执行计划、索引访问、排序、临时结果、回表和分页的综合推演。

## 知识体系总结

```text
执行计划与查询优化
├── EXPLAIN
│   ├── type：访问方式，关注 ALL、ref、range 等
│   ├── key：实际选中的索引，NULL 表示未选索引
│   ├── rows：优化器估算要检查的行数
│   └── Extra：Using where、Using index、Using filesort、Using temporary
├── 索引访问边界
│   ├── 裸列等值或范围条件更容易使用索引
│   ├── 列上套函数或 CAST 可能破坏直接定位
│   ├── 固定前缀 LIKE 可以形成连续范围
│   └── 联合索引的列顺序要同时服务筛选和排序
├── 结果读取
│   ├── 覆盖索引：查询列都在索引条目中，可以避免回表
│   ├── 回表：二级索引拿到主键后回聚簇索引读取整行
│   └── Using filesort：按索引之外的顺序额外排序
├── 聚合与中间结果
│   ├── GROUP BY 维护分组结果，可能出现 Using temporary
│   └── 按聚合值排序，可能继续出现 Using filesort
└── 分页
    ├── OFFSET 分页：先跳过大量记录，深页重复成本高
    └── 游标分页：携带上一页排序键，直接定位下一段范围
```

**记忆口诀：先看 `type` 和 `key`，再看 `rows`，最后看 `Extra`。估算要用 `EXPLAIN`，真实执行要用 `EXPLAIN ANALYZE`。**

## 本课目标

- 读懂 `EXPLAIN` 的访问类型、估算行数和使用索引
- 解释 `Using filesort`、临时表和回表
- 识别函数、隐式类型转换和前缀通配符造成的索引问题
- 处理深分页和排序不稳定

```sql
EXPLAIN
SELECT id, status, total_amount, created_at
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

### 课堂推演 01 · 读懂一行执行计划

假设看到两种简化的执行计划：

```text
计划 A
 type: ALL
 key: NULL
 rows: 50000000
 Extra: Using where; Using filesort
```

```text
计划 B
 type: ref
 key: idx_orders_user_created
 rows: 120
 Extra: Using where
```

哪种说法更准确？

- A. 计划 A 更可能扫描大量订单且需要额外排序，计划 B 更可能利用联合索引缩小范围
- B. 计划 A 更好，因为 `ALL` 表示扫描所有索引
- C. 两个计划没有本质区别，`rows` 只是最终返回行数

你先说了 B，随后改成 **A**。正确答案是 **A**。

<details>
<summary>展开讲解与纠偏</summary>

- `type = ALL` 表示全表扫描
- `type = ref` 表示通过索引做等值定位，通常能缩小扫描范围
- `key = NULL` 表示没有选用索引
- `key = idx_orders_user_created` 表示实际选用了这个联合索引
- `rows` 是优化器估计需要检查的行数，不是最终返回行数
- `Using where` 表示还要按条件过滤
- `Using filesort` 表示需要额外排序，不代表一定写磁盘。数据较小时可能在内存完成，数据较大时才可能使用磁盘临时空间

**面试表达**　计划 A 可能扫描 5000 万行并额外排序。计划 B 估计只检查约 120 行，并使用联合索引缩小范围。真实行数和耗时还要用 `EXPLAIN ANALYZE` 验证。

</details>

### 课堂推演 02 · 估算计划和真实执行

下面哪种说法更准确？

- A. `EXPLAIN` 主要展示估算计划，`EXPLAIN ANALYZE` 会实际执行并报告真实耗时和行数
- B. `EXPLAIN ANALYZE` 只检查语法，不会执行查询
- C. 两者都只显示最终返回的 20 行，不会展示扫描过程

你的判断是 **A**。你说明了 `EXPLAIN` 是估算，`EXPLAIN ANALYZE` 会真正执行查询，并报告真实耗时和行数。

<details>
<summary>展开讲解</summary>

`EXPLAIN` 主要展示优化器选择的访问路径和估算值。`EXPLAIN ANALYZE` 会实际执行查询，补充真实耗时、实际行数和各步骤的执行情况。

如果估算和实际差距很大，通常要检查统计信息是否过期、数据分布是否倾斜，以及优化器对条件选择性的判断是否准确。使用 `EXPLAIN ANALYZE` 前要确认查询是安全的读操作，因为它会消耗真实查询资源。

</details>

### 课堂推演 03 · 估算和实际差距很大

假设 `EXPLAIN` 显示：

```text
rows: 120
```

但 `EXPLAIN ANALYZE` 发现实际检查了约 1,200,000 行。下面哪种解释更合理？

- A. 优化器估算与实际数据分布差距很大，可能需要更新统计信息并重新分析索引选择
- B. 说明索引文件一定损坏了
- C. 说明 `LIMIT 20` 被数据库完全忽略了

你的选择是 **A**。

<details>
<summary>展开讲解</summary>

估算 120 行、实际检查 120 万行，说明优化器对数据分布或条件选择性的判断严重偏差。常见原因包括统计信息过期、数据倾斜和索引选择性变化。不能直接推断索引损坏，也不能说 `LIMIT` 完全失效。

</details>

### 课堂推演 04 · 统计信息不准确时先做什么

发现表数据刚经历大量导入和更新，`EXPLAIN` 估算与实际差距很大。下面哪种行动更合理？

- A. 先更新或重新收集表的统计信息，再重新检查 `EXPLAIN`
- B. 立刻删除所有索引，让查询自动恢复
- C. 只修改 Node.js 连接池大小，不检查数据库计划

你的选择是 **A**。你说明先更新或重新收集表统计信息，再重新检查 `EXPLAIN`。

<details>
<summary>展开讲解</summary>

常见处理顺序是：

```sql
ANALYZE TABLE orders;
```

然后重新执行 `EXPLAIN`。如果仍然可疑，再对安全的读查询使用 `EXPLAIN ANALYZE`，比较估算行数和实际行数。统计信息更新是在修正优化器的判断依据，不保证一定选择某个索引。

</details>

### 课堂推演 05 · 列上套函数为什么影响索引

已有索引：

```sql
CREATE INDEX idx_orders_created ON orders (created_at);
```

下面哪种写法通常更容易利用 `created_at` 的范围索引？

- A. `WHERE DATE(created_at) = '2026-01-01'`
- B. `WHERE created_at >= '2026-01-01' AND created_at < '2026-01-02'`
- C. 两种写法完全没有差别

你的选择是 **B**。你指出 `created_at` 是一个时间范围。

<details>
<summary>展开讲解与 SQL 拆解</summary>

```sql
CREATE INDEX idx_orders_created
ON orders (created_at);
```

这句 DDL 可以拆成四段：

- `CREATE INDEX` 表示创建索引
- `idx_orders_created` 是索引名称，只是给索引树起的名字
- `ON orders` 表示索引建在 `orders` 表上
- `(created_at)` 表示索引按照 `created_at` 这一列组织

索引名称本身没有特殊作用，真正决定索引内容的是 `(created_at)`。它会建立一棵按 `created_at` 排序的 B+Tree。

`WHERE created_at >= ... AND created_at < ...` 可以让数据库跳到范围起点，再沿叶子节点读取到终点。`WHERE DATE(created_at) = ...` 需要先对每行的 `created_at` 调用函数，通常难以直接利用原始时间列的有序范围。

</details>

### 课堂推演 06 · 前缀匹配和索引

已有索引：

```sql
CREATE INDEX idx_orders_no ON orders (order_no);
```

下面哪种查询通常更容易利用 `order_no` 的 B+Tree 顺序？

- A. `WHERE order_no LIKE '2026%'`
- B. `WHERE order_no LIKE '%2026'`
- C. 两种写法完全相同

你的选择按 **A** 记录。你指出前缀是固定的，因此 `LIKE '2026%'` 更容易利用索引顺序。

<details>
<summary>展开讲解</summary>

`LIKE '2026%'` 的左侧前缀已经确定，数据库可以在 B+Tree 中定位到以 `2026` 开头的连续范围，再沿索引读取。

`LIKE '%2026'` 的开头是任意字符串，数据库不知道应该从哪个索引位置开始，通常需要扫描更多记录后再判断结尾。

</details>

### 课堂推演 07 · 列上做类型转换

假设 `user_id` 是 `BIGINT`，并且有索引：

```sql
CREATE INDEX idx_orders_user ON orders (user_id);
```

下面哪种写法通常更容易使用这个索引？

- A. `WHERE user_id = 42`
- B. `WHERE CAST(user_id AS CHAR) = '42'`
- C. 两种写法完全相同

你的选择是 **A**。你指出 `user_id` 是数值类型，直接用数值比较更合适。

<details>
<summary>展开讲解</summary>

类型兼容确实有帮助，更核心的是 A 保留了索引列本身：

```sql
WHERE user_id = 42
```

优化器可以把 `42` 定位到 `user_id` 的 B+Tree 中，执行等值查找。

B 把函数套在索引列上：

```sql
WHERE CAST(user_id AS CHAR) = '42'
```

数据库需要先把列值转换成字符再判断，通常难以直接按原来的 `BIGINT` 索引定位。实际项目中还要让绑定参数类型尽量和列类型一致，避免额外的类型转换。这里讨论的是显式对列做 `CAST` 的情况，不能把它泛化成所有隐式转换都会让索引失效。

</details>

### 课堂推演 08 · 深分页为什么会越来越慢

假设 `orders` 有适合 `created_at` 的索引，接口需要查询很靠后的页面：

```sql
SELECT id, created_at, status
FROM orders
ORDER BY created_at DESC
LIMIT 1000000, 20;
```

下面哪种判断更合理？

- A. 即使能沿索引读取，数据库通常仍要先跳过前 1,000,000 条，再返回 20 条，偏移量很大时会变慢
- B. `LIMIT` 保证数据库只读取 20 条索引记录，所以页码大小不会影响耗时
- C. 数据库会让 Node.js 先把全部订单读出来，再由 JavaScript 截取 20 条

你的选择是 **A**。你说明数据库会先沿索引跳过前面的大量记录，再返回 20 条，所以偏移量很大时会变慢。

<details>
<summary>展开讲解</summary>

`LIMIT offset, count` 中的 `offset` 是需要跳过的记录数：

```sql
LIMIT 1000000, 20
```

数据库即使使用了 `created_at` 索引，也通常要读取并丢弃前 1,000,000 个索引位置，再把接下来的 20 条交给上层。页码越靠后，重复跳过的工作越多。`LIMIT` 约束的是最终返回数量，不代表执行过程中只访问 20 条记录。Node.js 也不会自动先接收全部订单再截取，主要工作仍在 MySQL 执行。

</details>

### 课堂推演 09 · 用游标分页替代大偏移量

第一页已经返回了最后一条记录，它的排序键是 `created_at = '2026-01-20 10:00:00'`，`id = 9000`。为了查询下一页，表上有联合索引：

```sql
CREATE INDEX idx_orders_created_id
ON orders (created_at DESC, id DESC);
```

下面哪种写法更符合游标分页的思路？

- A. `ORDER BY created_at DESC, id DESC LIMIT 1000000, 20`
- B. `WHERE (created_at, id) < ('2026-01-20 10:00:00', 9000) ORDER BY created_at DESC, id DESC LIMIT 20`
- C. 先把所有订单查到 Node.js，再由 JavaScript 截取下一页

你的选择是 **B**。你说这是猜的，并提出想先理解“分页”和“偏移量”。这个判断的核心如下。

<details>
<summary>展开讲解：分页、偏移量和游标</summary>

#### 1. 什么是分页

订单接口通常不会一次返回所有订单，而是每次返回固定数量。例如每页 20 条：

```text
第 1 页：第 1～20 条
第 2 页：第 21～40 条
第 3 页：第 41～60 条
```

前端点击“下一页”时，后端再次查询一小段记录，这就是分页。

#### 2. 什么是偏移量

偏移量就是“先跳过多少条”。传统分页会这样写：

```sql
-- 第 1 页
LIMIT 0, 20

-- 第 2 页
LIMIT 20, 20

-- 第 3 页
LIMIT 40, 20
```

如果请求第 50,001 页，偏移量就是 `1,000,000`：

```sql
LIMIT 1000000, 20
```

数据库需要先按照排序顺序找到前 1,000,000 条并跳过，再把后面的 20 条交给上层。索引能帮助它按顺序读取，无法让这 1,000,000 条跳过工作凭空消失。

#### 3. 什么是游标

游标分页会记住上一页最后一条记录的排序键。这里的排序键由两个字段组成：

```text
上一页最后一条：created_at = '2026-01-20 10:00:00', id = 9000
```

下一页直接从这条记录之后继续读取：

```sql
WHERE (created_at, id) < ('2026-01-20 10:00:00', 9000)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

因为排序是从新到旧，`<` 表示读取更早的记录。这个条件可以被理解成：

```text
created_at 更早
或者 created_at 相同且 id 更小
```

这样数据库能沿着 `(created_at DESC, id DESC)` 索引直接定位到下一段范围，不需要每次从第一页开始重复跳过。

#### 4. 为什么要把 id 一起放进排序键

多个订单可能拥有相同的 `created_at`。只按时间排序时，同一时间的记录边界不稳定，翻页可能重复或漏掉记录。加入唯一的 `id` 后，排序顺序和下一页的起点都确定了。

Node.js 接口通常把这两个值编码成一个 `nextCursor` 返回给前端。前端下一次请求带回这个游标，服务端把它放回 `WHERE` 条件中。

</details>

### 课堂推演 10 · 为什么游标分页需要稳定的排序键

有两个订单的 `created_at` 完全相同：

```text
订单 A：created_at = '2026-01-20 10:00:00', id = 9000
订单 B：created_at = '2026-01-20 10:00:00', id = 8999
```

如果只写：

```sql
ORDER BY created_at DESC
```

下面哪种做法更适合稳定地实现游标分页？

- A. 只保存 `created_at`，下一页用 `WHERE created_at < 上一页时间`
- B. 使用 `ORDER BY created_at DESC, id DESC`，游标同时保存 `created_at` 和 `id`
- C. 去掉排序，让数据库自然返回记录

你的选择是 **B**。你判断需要同时使用 `created_at` 和 `id`，这样相同时间的订单也能有稳定顺序。

<details>
<summary>展开讲解</summary>

只按 `created_at` 排序时，同一时间的多条记录之间没有确定顺序。翻页边界可能在两次查询之间发生变化，结果就可能重复或遗漏。

使用：

```sql
ORDER BY created_at DESC, id DESC
```

并把上一页最后一条的 `(created_at, id)` 一起作为游标，下一页就能准确从这个二元排序键之后继续读取。`id` 最好是唯一键，这样整个排序顺序才能确定。

</details>

### 课堂推演 11 · 排序列不在索引顺序中

已有联合索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

查询条件和排序如下：

```sql
SELECT id, user_id, created_at, status
FROM orders
WHERE user_id = 42
ORDER BY status
LIMIT 20;
```

下面哪种判断更合理？

- A. `user_id` 可以帮助缩小扫描范围，但索引没有按 `status` 排序，可能仍需要 `Using filesort`
- B. 只要用了联合索引，任何 `ORDER BY` 都能直接按索引顺序返回
- C. Node.js 会自动替 MySQL 完成排序，所以执行计划不会出现排序开销

你的选择是 **A**。你判断索引可以先按 `user_id` 缩小范围，但索引内部的顺序是 `created_at`，无法直接提供 `status` 的排序顺序。

<details>
<summary>展开讲解</summary>

联合索引：

```text
(user_id, created_at)
```

在 `user_id = 42` 的范围内，记录是按 `created_at` 排列的。查询的 `ORDER BY status` 要求按另一列重新排列，因此 MySQL 可能先使用索引找出用户范围，再进行额外排序，`EXPLAIN` 的 `Extra` 里可能出现 `Using filesort`。

如果业务经常需要“按用户筛选，再按状态排序”，可以评估更匹配的索引，例如：

```sql
CREATE INDEX idx_orders_user_status
ON orders (user_id, status);
```

最终是否采用它仍要结合选择性、返回列、数据量和统计信息判断。`Using filesort` 表示执行了额外排序，名字里有 `file` 不代表一定写磁盘。

</details>

### 课堂推演 12 · `GROUP BY` 为什么可能出现临时表

查询每个用户的订单状态数量，并按数量从高到低返回：

```sql
SELECT status, COUNT(*) AS total
FROM orders
WHERE user_id = 42
GROUP BY status
ORDER BY total DESC;
```

已有索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

下面哪种判断更合理？

- A. 先筛选用户后还要分组和按聚合结果排序，执行计划可能出现 `Using temporary` 和 `Using filesort`
- B. 只要有 `user_id` 索引，分组和按 `COUNT(*)` 排序都能直接沿索引完成
- C. `COUNT(*)` 会在 Node.js 中执行，MySQL 只负责返回明细行

你的选择是 **A**。你判断先筛选用户后还要完成分组和聚合排序，因此可能出现 `Using temporary` 和 `Using filesort`。

<details>
<summary>展开讲解</summary>

`idx_orders_user_created` 可以帮助 MySQL 快速找到 `user_id = 42` 的订单范围。接下来还要做两件额外工作：

1. `GROUP BY status` 需要为不同状态维护分组结果和 `COUNT(*)`。
2. `ORDER BY total DESC` 需要按照聚合后的数量重新排序，原来的 `created_at` 顺序无法直接满足它。

因此 `EXPLAIN` 可能出现：

```text
Using temporary; Using filesort
```

`Using temporary` 表示执行过程中需要临时保存中间结果，`Using filesort` 表示需要额外排序。临时结果可能在内存中，也可能因为大小等原因落到磁盘。`COUNT(*)` 和分组逻辑由 MySQL 执行，Node.js 只负责发起查询和接收最终结果。

</details>

### 课堂推演 13 · `Using index` 和覆盖索引

已有二级索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

查询如下：

```sql
SELECT id, user_id, created_at
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

下面哪种判断更合理？

- A. 查询列都能从二级索引条目中得到，可能出现 `Using index`，并且可以避免回表
- B. 只要用了二级索引就一定要回表，`Using index` 不可能出现
- C. `ORDER BY` 会让 MySQL 必须先把整张表读完再排序

你的选择是 **A**。你判断查询需要的列都在二级索引条目中，因此可能直接完成索引扫描，不需要回表。

<details>
<summary>展开讲解</summary>

二级索引：

```text
(user_id, created_at) + 主键 id
```

它的叶子条目中包含 `user_id`、`created_at` 和主键 `id`。本题查询的三列正好都能从索引得到：

```sql
SELECT id, user_id, created_at
```

因此 MySQL 可以沿索引找到 `user_id = 42` 的范围，按 `created_at` 的索引顺序读取，并直接返回结果。`EXPLAIN` 的 `Extra` 可能出现 `Using index`，这表示覆盖索引读取，避免了根据主键再访问聚簇索引整行。

</details>

### 课堂推演 14 · 多查一个索引外的列

把查询改成：

```sql
SELECT id, user_id, created_at, status
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

仍然只有索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

下面哪种判断更合理？

- A. `status` 不在这个二级索引条目中，找到主键后通常还要回到聚簇索引取整行
- B. 只要 `id` 在二级索引里，`status` 也会自动被索引覆盖
- C. 索引会自动把所有查询过的列永久加入索引，不需要维护成本

你的选择是 **A**。你说明 `status` 不在二级索引中，拿到主键后还要回到聚簇索引读取整行，这就是回表。

<details>
<summary>展开讲解</summary>

执行路径可以写成：

```text
二级索引 (user_id, created_at)
  → 找到 user_id = 42 的索引条目
  → 从索引条目拿到主键 id
  → 回到聚簇索引按 id 读取包含 status 的整行
```

如果返回列经常包含 `status`，可以评估把它加入索引来形成覆盖索引，但索引会变大，插入和更新也会增加维护成本。索引设计要根据真实查询和写入代价取舍。

</details>

### 课堂推演 15 · 综合阅读一段执行计划

某查询的 `EXPLAIN` 结果如下：

```text
type:  ref
key:   idx_orders_user_created
rows:  1200000
Extra: Using where; Using filesort
```

下面哪种判断更合理？

- A. MySQL 确实使用了索引定位用户范围，但估算要检查的行很多，而且还需要额外排序，应继续核对统计信息、数据分布和 `ORDER BY` 是否匹配索引
- B. 只要 `key` 有值，就说明查询已经没有性能问题
- C. `Using filesort` 表示 Node.js 在排序，数据库没有排序开销

你的选择是 **A**。你说明 `type = ref` 和 `key` 表示确实使用了索引，`rows = 1200000` 说明估算扫描量仍然很大，`Using filesort` 说明还存在额外排序。

<details>
<summary>展开讲解</summary>

可以按下面的顺序排查：

1. 看 `type` 和 `key`，确认访问方式与实际使用的索引。
2. 看 `rows`，再用 `EXPLAIN ANALYZE` 对比真实检查行数，判断统计信息是否过期或数据是否倾斜。
3. 对照 `WHERE` 和 `ORDER BY`，确认联合索引的列顺序能否同时缩小范围并提供排序。
4. 看查询列是否被索引覆盖，避免不必要的回表。
5. 检查是否存在函数、类型转换、前缀通配符或深分页，防止查询条件破坏索引访问。

</details>

## 本课复盘

本课从一条订单查询出发，逐步建立了执行计划的阅读顺序：先判断扫描范围，再判断排序和聚合是否需要额外工作，最后检查回表和分页代价。你已经能解释 `ALL`、`ref`、`key`、`rows`、`Using index`、`Using filesort`、`Using temporary`，也能说明统计信息更新、游标分页和覆盖索引的作用。

```text
SQL
  → MySQL 优化器选择访问路径
  → InnoDB 沿聚簇索引或二级索引读取
  → 过滤 / 回表 / 分组 / 排序
  → LIMIT 返回结果
```

[回到 MySQL 学习地图](../mysql.md)
