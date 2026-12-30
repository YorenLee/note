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

请先选一个，并说明理由。

[回到 MySQL 学习地图](../mysql.md)
