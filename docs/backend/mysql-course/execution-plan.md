# 第 03 课 · 执行计划与查询优化

## 本课状态

未开始。前置是第 02 课理解索引的访问范围和回表。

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

[回到 MySQL 学习地图](../mysql.md)
