# 第 02 课 · 索引与 B+Tree

## 本课状态

**学习中 · 第一题待回答**。第 01 课复习题 02 暂停保留，当前先学习索引为什么选择 B+Tree。

## 本课目标

- 解释 InnoDB 聚簇索引和二级索引的关系
- 推导回表、联合索引和最左匹配
- 判断什么时候能使用覆盖索引
- 说明索引带来的写入、空间和维护代价

## 业务场景

沿用订单列表接口，比较没有索引、单列索引和 `(user_id, created_at)` 联合索引的访问路径。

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

### 课堂推演 · 为什么用 B+Tree

假设索引只能选择一种结构。下面哪种说法更准确？

- A. 哈希结构适合等值查找，但不能自然支持 `created_at` 的范围和顺序读取
- B. 哈希结构和 B+Tree 在这个查询中的访问顺序完全相同
- C. B+Tree 只能判断某个 `user_id` 是否存在，不能返回有序记录

你的判断是 **C**，认为 B+Tree 只能知道 UID 是否存在，不能返回有序记录。正确答案是 **A**。

<details>
<summary>展开讲解与纠偏</summary>

B+Tree 的键按顺序组织，叶子节点之间通常有链表连接。它既能定位 `user_id = 42`，也能从某个位置开始按顺序读取一段范围，所以适合范围查询和 `ORDER BY`。

哈希结构适合判断某个键是否存在，但桶的位置不表达大小关系。要找一个时间范围或按时间排序，哈希结构通常需要额外扫描和排序。

**面试表达**　哈希索引擅长等值查找，B+Tree 同时支持等值、范围和有序遍历。订单列表需要按 `created_at` 排序，所以关系型数据库更常用 B+Tree。

</details>

### 课堂推演 02 · 二级索引叶子节点保存什么

当前建立联合索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

在 InnoDB 中，这个二级索引的叶子节点更接近下面哪种内容？

- A. 只保存 `user_id`，找到后无法知道是哪一行
- B. 保存 `user_id`、`created_at` 和主键 `id`，需要其他列时再按主键回表
- C. 保存整张 `orders` 表的所有列，因此永远不需要回表

请先选择一个，并说明理由。

[回到 MySQL 学习地图](../mysql.md)
