# 第 04 课 · 事务与隔离级别

## 本课状态

未开始。前置是第 03 课能从执行计划说明查询路径。

## 本课目标

- 用订单创建和库存扣减解释事务边界
- 区分原子性、一致性、隔离性和持久性
- 推演读未提交、读已提交、可重复读和串行化
- 判断脏读、不可重复读和幻读出现的条件

## 业务场景

两个请求同时购买最后一件商品。我们先只改变事务隔离级别，再观察两个事务看到的值和提交结果。

### 课堂推演 01 · 订单和库存为什么要放进一个事务

假设商品库存只有 1 件，Node.js 接口按下面的顺序执行 SQL。当前连接保持默认的自动提交模式：

```js
const [rows] = await pool.execute(
  'SELECT stock FROM inventory WHERE product_id = ?',
  [7],
);

if (rows[0].stock > 0) {
  await pool.execute(
    'UPDATE inventory SET stock = stock - 1 WHERE product_id = ?',
    [7],
  );

  // 这里可能因为唯一约束、网络或服务异常而失败
  await pool.execute(
    'INSERT INTO orders (product_id, user_id) VALUES (?, ?)',
    [7, 42],
  );
}
```

如果库存扣减成功，但插入订单失败，下面哪种判断更合理？

- A. 库存扣减已经单独提交，订单插入失败不会自动把库存加回去，可能出现库存和订单不一致
- B. MySQL 会识别这是同一个业务操作，自动把前面的库存更新回滚
- C. Node.js 的两次 `execute` 天然属于一个原子操作，不需要事务

请选择一个，并说明理由。

[回到 MySQL 学习地图](../mysql.md)
