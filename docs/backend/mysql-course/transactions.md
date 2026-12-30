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

你的选择是 **A**。你说明订单插入失败时，前面的库存扣减不会自动回滚。

<details>
<summary>展开讲解</summary>

默认自动提交时，每条 SQL 都会在执行成功后提交自己的事务：

```text
UPDATE inventory ...  → 独立事务提交
INSERT orders ...    → 另一个事务，失败只影响自己
```

MySQL 不会根据两条 SQL 是否来自同一个 Node.js 函数，自动推断它们属于一个业务操作。库存和订单就可能失去一致性。

</details>

### 课堂推演 02 · 显式事务怎样保证一起成功或一起失败

要让库存扣减和订单创建具备“全成功或全失败”的效果，下面哪种流程更合理？

- A. 从连接池取得同一个连接，执行 `START TRANSACTION`，完成库存和订单写入后执行 `COMMIT`，任一步失败就执行 `ROLLBACK`
- B. 每执行一条 SQL 就立刻 `COMMIT`，这样可以更快释放锁
- C. 只在 Node.js 代码里把两条 `execute` 写在同一个 `try` 中，不发送事务命令

你的选择是 **A**。你说明 `COMMIT` 让整组操作一起提交，任一步失败就用 `ROLLBACK` 把本次事务的修改整体撤销。

<details>
<summary>展开讲解</summary>

Node.js 中要让连接池里的 SQL 属于同一个事务，需要固定使用同一个连接：

```js
const connection = await pool.getConnection();

try {
  await connection.beginTransaction();
  // UPDATE inventory ...
  // INSERT INTO orders ...
  await connection.commit();
} catch (error) {
  await connection.rollback();
  throw error;
} finally {
  connection.release();
}
```

`COMMIT` 不是让多条 SQL 同时执行，而是在所有步骤成功后确定本次事务的结果。`ROLLBACK` 会撤销从事务开始到回滚时尚未提交的修改。提交完成后，原事务不能再用 `ROLLBACK` 撤销。

</details>

### 课堂推演 03 · 两个请求同时读取最后库存

库存表中 `product_id = 7` 的 `stock` 是 1。两个事务都要先读取库存，再决定是否扣减：

```sql
START TRANSACTION;

SELECT stock
FROM inventory
WHERE product_id = 7;

-- 应用判断 stock > 0 后再 UPDATE
```

如果两个事务都需要基于这次读取结果安全地扣减库存，哪种读取方式更合适？

- A. `SELECT stock ...` 普通读取即可，两个事务可以同时基于同一个值更新
- B. `SELECT stock FROM inventory WHERE product_id = 7 FOR UPDATE`，读取时锁住这条记录，事务结束后释放
- C. 把查询结果先放进 Node.js 全局变量，其他请求复用这个值

你的选择是 **B**。你判断 `SELECT ... FOR UPDATE` 会锁住这条库存记录，让另一个事务等待当前事务结束。

<details>
<summary>展开讲解</summary>

普通 `SELECT` 通常是快照读取：

```sql
SELECT stock FROM inventory WHERE product_id = 7;
```

它一般不会为了这次读取阻塞其他事务，两个事务可能同时看到 `stock = 1`。

`FOR UPDATE` 是锁定读取：

```sql
SELECT stock
FROM inventory
WHERE product_id = 7
FOR UPDATE;
```

它会读取当前版本并对匹配记录加排他性的行锁。第二个事务执行同一条锁定读取时通常需要等待，直到第一个事务 `COMMIT` 或 `ROLLBACK`。锁只在事务范围内有效，事务结束后释放。

</details>

### 课堂推演 04 · 可重复读下的两次普通读取

MySQL InnoDB 使用 `REPEATABLE READ` 隔离级别。事务 T1 先开始：

```sql
-- T1
START TRANSACTION;
SELECT stock FROM inventory WHERE product_id = 7; -- 看到 1
```

然后事务 T2 修改并提交：

```sql
-- T2
START TRANSACTION;
UPDATE inventory SET stock = 0 WHERE product_id = 7;
COMMIT;
```

此时 T1 再执行同一条普通 `SELECT`，下面哪种结果更符合 `REPEATABLE READ`？

- A. T1 通常仍看到 1，因为两次普通读取使用同一个事务快照
- B. T1 一定看到 0，因为任何已提交数据都会立即覆盖旧读取
- C. T1 会因为 T2 提交而自动回滚

你的回答先提到了“已提交数据会立即覆盖旧读取”，随后又犹豫选择 B。正确答案是 **A**。

<details>
<summary>展开讲解与纠偏</summary>

在 `REPEATABLE READ` 下，T1 的两次普通 `SELECT` 通常使用同一个事务快照。T2 提交的新版本已经存在，但不会改变 T1 这次一致性读取所看到的历史版本，因此 T1 通常仍看到 `stock = 1`。

如果第二次读取看到了 0，就说明两次读取之间看到了另一事务提交的新版本，这更接近 `READ COMMITTED` 的行为。这个现象叫不可重复读，指同一事务两次读取同一条件得到不同结果。

</details>

### 课堂推演 05 · `READ COMMITTED` 下的第二次读取

现在把 T1 的隔离级别改成 `READ COMMITTED`：

```sql
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
START TRANSACTION;

SELECT stock FROM inventory WHERE product_id = 7; -- 看到 1
```

T2 把库存改为 0 并提交后，T1 再执行同一条普通 `SELECT`。下面哪种结果更符合 `READ COMMITTED`？

- A. T1 可能看到 0，因为每次普通读取都查看已经提交的最新版本
- B. T1 一定仍看到 1，因为所有隔离级别都固定使用第一次读取的快照
- C. T1 会自动获得 `FOR UPDATE` 的行锁

你的选择是 **A**。你说明 T1 会读取 T2 已经 `COMMIT` 的最新版本。

<details>
<summary>展开讲解</summary>

`READ COMMITTED` 的普通读取通常在每次语句执行时创建或获取新的可见性判断。只要 T2 在 T1 的第二次 `SELECT` 前已经提交，T1 就可能看到 `stock = 0`。

对照上一题：

```text
REPEATABLE READ  → 同一事务通常保持第一次普通读取的快照
READ COMMITTED   → 每次普通读取查看当时已经提交的版本
```

这里的“可能”取决于 T2 是否已经在第二次读取前提交。`READ COMMITTED` 不等于自动加锁，锁定读取仍需要 `FOR UPDATE` 或其他锁定语句。

</details>

### 课堂推演 06 · 读取到尚未提交的数据

事务 T2 修改库存但还没有提交：

```sql
-- T2
START TRANSACTION;
UPDATE inventory SET stock = 0 WHERE product_id = 7;
-- 暂时不 COMMIT
```

事务 T1 使用最宽松的隔离级别读取：

```sql
-- T1
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
START TRANSACTION;
SELECT stock FROM inventory WHERE product_id = 7; -- 读到 0
```

如果 T2 随后执行 `ROLLBACK`，下面哪种现象最准确？

- A. T1 读到了最终没有提交的数据，这是脏读
- B. 同一事务两次读取结果不同，这是不可重复读
- C. 查询结果多出一批新行，这是幻读

你表示暂时不知道，课堂直接补讲。正确答案是 **A**。

<details>
<summary>展开讲解</summary>

T1 读到的 `stock = 0` 来自 T2 尚未提交的修改。T2 回滚后，数据库最终仍是原来的库存，但 T1 已经基于这个临时值做出了判断，这就是**脏读**。

`READ UNCOMMITTED` 允许读取其他事务尚未提交的版本，等待更少，但读取结果可能在之后被回滚，可靠性最低。

三个概念可以这样区分：

```text
脏读       → 读到了最终会回滚的数据
不可重复读 → 同一事务两次读同一行，结果不同
幻读       → 同一事务两次按条件查询，匹配的行集合多了或少了
```

</details>

### 课堂推演 07 · 按条件查询时多出一行

事务 T1 在 `READ COMMITTED` 下查询某个用户的订单数：

```sql
-- T1
START TRANSACTION;
SELECT COUNT(*) FROM orders WHERE user_id = 42; -- 看到 10
```

事务 T2 插入一条同样属于用户 42 的订单并提交：

```sql
-- T2
INSERT INTO orders (user_id, status) VALUES (42, 'paid');
COMMIT;
```

T1 再次执行同样的 `COUNT(*)`，结果变成 11。这个现象属于哪一种？

- A. 脏读，因为 T1 读取了 T2 的未提交数据
- B. 不可重复读，因为同一事务两次读取的结果不同
- C. 幻读，因为按条件查询时匹配的行集合发生了变化

请选择一个，并说明它和“同一行的字段值变化”有什么区别。

[回到 MySQL 学习地图](../mysql.md)
