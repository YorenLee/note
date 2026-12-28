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

### 课堂推演 · 待回答

为什么只要 20 行结果，查询仍然可能变慢？下面哪种执行过程最接近真实情况？

- A. MySQL 直接定位到 `id`，读取 20 行
- B. MySQL 扫描大量订单，筛选 `user_id = 42`，再按 `created_at` 排序，最后取 20 行
- C. MySQL 只读取物理上最前面的 20 行，再判断它们是不是用户 42 的订单

请先选一个，并说说你的执行顺序判断。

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
