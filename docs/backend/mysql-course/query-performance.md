# 第 01 课 · 一次查询为什么会慢

本课从订单列表接口开始，先区分 Node.js、MySQL Server 和 InnoDB 各自做什么，再推导全表扫描、过滤、排序和 `LIMIT` 的关系。

## 课堂目标

- 能画出一次 Node.js 查询到 MySQL 返回结果的基本链路
- 能解释为什么 `LIMIT 20` 不能保证只读取 20 行
- 能从业务条件推测扫描、过滤和排序的先后
- 为下一课理解索引如何缩小扫描范围做好准备

## 课堂状态

**待回答 · 第一道推演题**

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

### 下一步推演 · 联合索引

把索引改成：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

下面哪种说法更准确？

- A. MySQL 可以定位到用户 42 的索引范围，按 `created_at` 从新到旧读取，并在拿到 20 行后停止
- B. 联合索引只能帮助插入，不能影响查询顺序
- C. 只要表有 5000 万行，MySQL 仍然必须扫描全部订单

请先选一个，并说说联合索引的两个字段分别解决了什么。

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
