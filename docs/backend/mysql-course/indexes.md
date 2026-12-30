# 第 02 课 · 索引与 B+Tree

## 本课状态

**学习中 · 第一题待回答**。第 01 课复习题 02 暂停保留，当前先学习索引为什么选择 B+Tree。

## 本课目标

- 解释 InnoDB 聚簇索引和二级索引的关系
- 推导回表、联合索引和最左匹配
- 判断什么时候能使用覆盖索引
- 说明索引带来的写入、空间和维护代价

## 先分清三个名词

### InnoDB 是什么

InnoDB 是 MySQL 的存储引擎。一次查询可以分成三层：

```text
Node.js
  ↓ 发送 SQL
MySQL Server
  ↓ 解析 SQL、选择执行计划
InnoDB
  ↓ 读取表数据、索引、事务、锁、日志
磁盘或内存页
```

MySQL Server 负责接收和优化 SQL。InnoDB 负责表数据和索引怎样保存和读取，也负责事务、行锁、MVCC、redo log 和崩溃恢复。

### 主键、自增键和聚簇索引

这三个概念经常一起出现，但职责不同：

- `AUTO_INCREMENT` 负责自动生成越来越大的 ID
- `PRIMARY KEY` 表示某列或某组列是主键
- InnoDB 默认使用主键对应的 B+Tree 作为聚簇索引

例如：

```sql
id BIGINT AUTO_INCREMENT PRIMARY KEY
```

这里 `AUTO_INCREMENT` 是生成值的方式，`PRIMARY KEY` 是约束，`id` 对应的主键 B+Tree 才是聚簇索引。

即使没有自增属性：

```sql
id BIGINT PRIMARY KEY
```

`id` 仍然对应聚簇索引。反过来，自增属性本身也不是索引类型。

如果没有主键，InnoDB 会选择合适的非空唯一索引作为聚簇索引。再没有合适索引时，InnoDB 会生成隐藏的行 ID。

### 聚簇索引和二级索引

以 `orders` 表为例：

```sql
CREATE TABLE orders (
  id BIGINT PRIMARY KEY,
  user_id BIGINT,
  status VARCHAR(20),
  total_amount DECIMAL(10, 2),
  created_at DATETIME
);
```

InnoDB 按主键建立聚簇索引。聚簇索引的叶子节点保存完整订单行：

```text
id
user_id
status
total_amount
created_at
```

如果再建立：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

二级索引的叶子节点保存 `user_id`、`created_at` 和主键 `id`。查询需要 `status`、`total_amount` 等索引外的列时，先从二级索引拿到主键，再回聚簇索引读取完整行，这一步叫回表。

**记忆句**　聚簇索引叶子放整行，二级索引叶子放索引列加主键。

### 有没有三级索引、四级索引

“二级索引”不是 B+Tree 的第二层。它表示除聚簇索引之外的普通索引、联合索引和唯一索引。一张表可以有多个二级索引，每个索引自己都是一棵 B+Tree。

B+Tree 内部的根节点、非叶子节点和叶子节点属于树的层级，通常称为树高，不叫三级索引或四级索引。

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

你的选择是 **B**。你指出先通过 `user_id` 和 `created_at` 找到主键，查询整行的其他列时再回表。

<details>
<summary>展开讲解</summary>

InnoDB 的二级索引叶子节点保存索引列 `user_id`、`created_at` 和主键 `id`。查询先在二级索引中找到主键，再用这个主键去聚簇索引读取 `status`、`total_amount` 等索引之外的列，这就是回表。

二级索引不会保存整张表的所有列。只有查询需要的列都包含在索引中时，才可能形成覆盖索引并避免回表。

</details>

### 课堂推演 03 · 聚簇索引叶子节点保存什么

继续使用 InnoDB 的 `orders` 表，假设主键是 `id`。下面哪种说法更准确？

- A. 聚簇索引的叶子节点保存完整的订单行，主键顺序决定数据的组织方式
- B. 聚簇索引的叶子节点只保存 `id`，所有列都要再去另一个表读取
- C. 聚簇索引和二级索引的叶子节点内容完全相同

你的选择是 **B**，认为聚簇索引叶子节点只保存 `id`，其他列需要回表。正确答案是 **A**。

<details>
<summary>展开讲解与纠偏</summary>

在 InnoDB 中，主键 B+Tree 的叶子节点就是完整的表记录，里面包含 `id`、`user_id`、`status`、`total_amount`、`created_at` 等列。聚簇索引本身已经保存完整行，从它读取数据时不需要再次回表。

二级索引叶子节点保存二级索引列和主键值。只有从二级索引跳到聚簇索引读取索引外的列时，才叫回表。

**记忆句**　聚簇索引叶子放整行，二级索引叶子放索引列加主键。

</details>

### 课堂推演 04 · 主键长度为什么影响二级索引

假设 `orders` 有 5 个二级索引。现在比较两种主键：

```sql
id BIGINT PRIMARY KEY
```

```sql
id CHAR(36) PRIMARY KEY
```

哪种说法更准确？

- A. `CHAR(36)` 主键更长，会让每个二级索引条目更大，增加索引空间和回表定位成本
- B. 主键只存在聚簇索引中，不会进入二级索引
- C. 主键长度只影响插入速度，不影响二级索引大小

你暂时不知道这题，先补充结论。正确答案是 **A**。

<details>
<summary>展开讲解</summary>

InnoDB 的二级索引叶子节点保存二级索引列和主键值。主键会重复出现在每一个二级索引中，所以 `CHAR(36)` 主键会让所有二级索引条目变大。

索引条目变大后，每个索引页能容纳的记录变少，磁盘空间和缓存压力增加，插入、更新和索引维护的成本也会增加。回表时需要携带和比较的主键值也更长。

</details>

### 课堂推演 05 · 自增主键和随机 UUID

`orders` 表持续写入新订单。现在比较两种主键：

```sql
id BIGINT AUTO_INCREMENT PRIMARY KEY
```

```sql
id CHAR(36) PRIMARY KEY // 每次生成随机 UUID
```

哪种说法更准确？

- A. 自增主键通常追加到聚簇索引末端，随机 UUID 可能把写入分散到不同索引页
- B. 两者写入位置完全相同，只是字符串更长
- C. 随机 UUID 一定比自增主键更适合 InnoDB 聚簇索引

你的选择是 **B**，认为两者写入位置相同，只是字符串更长。正确答案是 **A**。

<details>
<summary>展开讲解与纠偏</summary>

自增主键通常越来越大，新记录大多追加到聚簇索引的末端，写入位置比较集中。随机 UUID 的大小关系没有连续性，新记录可能插入 B+Tree 的不同叶子页，带来更多随机写和页分裂。

随机 UUID 的问题不只在于字符串更长，还在于它破坏了聚簇索引写入的局部顺序。实际影响还取决于 UUID 版本、存储类型和是否做了时间有序编码。

**面试表达**　InnoDB 聚簇索引按主键组织数据。自增整数通常追加写入，随机 UUID 可能造成随机页访问和页分裂。主键设计要同时考虑全局唯一性、索引宽度、写入局部性和业务暴露风险。

</details>

### 课堂推演 06 · 页分裂发生了什么

假设某个 B+Tree 叶子页已经写满，现在插入一条主键位于这个页中间的新记录。哪种说法更准确？

- A. 数据库会分裂或重新组织页面，把记录分配到新的页，并更新父节点的导航信息
- B. 数据库直接覆盖页中一条旧记录
- C. 数据库忽略这条新记录，等下一次查询再写入

你的选择是 **A**。

<details>
<summary>展开讲解</summary>

叶子页写满后，InnoDB 会分配新页，把部分记录搬过去，让两页继续保持有序，再修改父节点中的分隔键和子页指针。这个过程会产生额外的页面写入和日志记录，必要时还可能向更高层传播。

因此随机 UUID 的问题不只是写入位置分散，还可能增加页分裂和索引维护成本。

</details>

### 课堂推演 07 · 页分裂为什么影响写入性能

下面哪种解释更准确？

- A. 页分裂可能增加数据页、父节点和日志的写入，造成更多随机 I/O 和维护工作
- B. 页分裂只改变内存中的排序，不会写磁盘或日志
- C. 页分裂会删除旧记录，因此写入反而一定更快

你的选择是 **A**。

<details>
<summary>展开讲解</summary>

页分裂可能增加数据页、父节点和日志的写入，造成更多随机 I/O 和索引维护工作。自增主键通常减少中间位置插入，随机 UUID 更容易触发这种额外成本。

</details>

### 课堂推演 08 · 一次完整的二级索引查询

已有索引：

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at);
```

查询如下：

```sql
SELECT id, status, total_amount, created_at
FROM orders
WHERE user_id = 42
ORDER BY created_at DESC
LIMIT 20;
```

哪种执行路径最准确？

- A. 在二级索引中定位用户 42 的时间范围，拿到主键后回表读取所需列，拿够 20 行后停止
- B. 直接在二级索引中读取整张订单表，不需要聚簇索引
- C. 忽略二级索引，从聚簇索引扫描所有订单后再排序

你的选择是 **A**。你描述了二级索引先定位时间范围，再拿主键回表，拿够 20 行后停止。

<details>
<summary>展开讲解与概念复习</summary>

InnoDB 按主键 `id` 建立聚簇索引。聚簇索引的叶子节点保存完整订单行，一张表只有一棵聚簇索引树。

```text
聚簇索引叶子节点
├── id
├── user_id
├── status
├── total_amount
└── created_at
```

`(user_id, created_at)` 是二级索引。它的叶子节点保存 `user_id`、`created_at` 和主键 `id`，一张表可以有很多棵二级索引树。

```text
二级索引 (user_id, created_at)
→ 定位 user_id = 42 的范围
→ 按 created_at 从新到旧读取
→ 得到主键 id
→ 回聚簇索引取 status、total_amount
→ 满 20 行后停止
```

**记忆句**　聚簇索引叶子放整行，二级索引叶子放索引列加主键。回表就是从二级索引拿主键后，再去聚簇索引取完整行。

</details>

### 课堂复习 10 · 主键和聚簇索引的关系

表定义如下：

```sql
CREATE TABLE orders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT,
  status VARCHAR(20)
);
```

这里哪个说法最准确？

- A. `AUTO_INCREMENT` 本身就是聚簇索引
- B. `id` 的主键 B+Tree 是聚簇索引，`AUTO_INCREMENT` 只是生成 ID 的方式
- C. `user_id` 会自动成为聚簇索引

你的选择按 **B** 记录。你确认了 `id` 的主键 B+Tree 是聚簇索引，`AUTO_INCREMENT` 只是生成 ID 的方式。

<details>
<summary>展开讲解</summary>

`AUTO_INCREMENT` 不是索引类型。`PRIMARY KEY` 定义主键，InnoDB 默认使用主键对应的 B+Tree 作为聚簇索引。`user_id` 只有在显式建立索引后才会成为二级索引列。

</details>


### 课堂复习 09 · 判断是否需要回表

已有索引：

```sql
(user_id, created_at)
```

下面两条查询中，哪一条更可能直接从二级索引返回，不需要回表？

- A. `SELECT user_id, created_at FROM orders WHERE user_id = 42 ORDER BY created_at DESC LIMIT 20`
- B. `SELECT user_id, created_at, status FROM orders WHERE user_id = 42 ORDER BY created_at DESC LIMIT 20`
- C. 两条查询都一定需要回表

你的选择是 **A**。因为查询只需要 `user_id` 和 `created_at`，这两列已经在二级索引中，所以可以直接从索引返回。查询 `status`、`total_amount` 等索引外列时才需要回表。

<details>
<summary>展开讲解</summary>

这种情况叫覆盖索引。索引已经覆盖查询所需的列，MySQL 可以沿二级索引定位和读取结果，不必再根据主键访问聚簇索引。覆盖索引能减少回表，代价是需要额外维护更宽的索引。

</details>

## 第 02 课知识体系总结

```text
索引与 B+Tree
├── B+Tree
│   ├── 键有序
│   ├── 叶子节点可顺序遍历
│   └── 支持等值、范围和排序
├── InnoDB
│   ├── 聚簇索引叶子保存完整行
│   └── 二级索引叶子保存索引列加主键
├── 查询路径
│   ├── 二级索引定位范围
│   ├── 按索引顺序读取
│   ├── 主键回表读取索引外列
│   └── 覆盖索引可以省略回表
├── 主键选择
│   ├── 自增主键通常追加写入
│   ├── 随机 UUID 可能造成页分裂
│   └── 更长主键会放大所有二级索引
└── 写入代价
    ├── 索引越多，维护越多
    └── 页分裂会增加页面、父节点和日志写入
```

**记忆句**　聚簇索引叶子放整行，二级索引叶子放索引列加主键。

[回到 MySQL 学习地图](../mysql.md)
