# 第 03 课 · 执行计划与查询优化

## 本课状态

**学习中 · 第一题待回答**。第 02 课已完成，已掌握 B+Tree、聚簇索引、二级索引、回表和覆盖索引。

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

请先选择一个，并说明你会从 `type`、`key`、`rows` 和 `Extra` 中分别读出什么。

[回到 MySQL 学习地图](../mysql.md)
