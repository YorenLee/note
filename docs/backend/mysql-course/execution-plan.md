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

请先选择一个，并说明理由。

[回到 MySQL 学习地图](../mysql.md)
