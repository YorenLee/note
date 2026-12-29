# MySQL 学习地图

用 **1～2 周、约 8～10 小时**准备全栈面试。你已经学过 SQL 和第三范式，这套课程从一次真实查询开始，逐步把表设计、索引、执行计划、事务并发、日志恢复、复制高可用和 Redis 协作串成一条主线。

[从第 01 课开始](./mysql-course/query-performance.md) · [继续上次学习](#学习进度) · [看知识地图](#知识地图) · [做面试复习](./mysql-course/interview-review.md)

## 学习方式

沿用 Redis 课程的方式进行：

1. 先从 Node.js 接口或业务故障出发，给出必要条件、代码和 SQL。
2. 你先预测执行结果或选择方案，并说明理由。
3. 每轮只推进一个关键问题，再补数据库的内部原理、执行时序和边界。
4. 用 MySQL 命令、Node.js 调用和最小数据表把抽象概念落到可推演的场景。
5. 每课结束后整理知识体系、课堂判断、纠偏、面试表达和下一道待答题。

## 十课路线

| 课次 | 核心主题 | 需要掌握的知识 | 状态 |
| --- | --- | --- | --- |
| 01 | [一次查询为什么会慢](./mysql-course/query-performance.md) | 请求链路、全表扫描、过滤、排序、`LIMIT`、执行顺序 | **当前课，开课问题待回答** |
| 02 | [索引与 B+Tree](./mysql-course/indexes.md) | 聚簇索引、二级索引、回表、联合索引、最左匹配、覆盖索引 | 未开始 |
| 03 | [执行计划与查询优化](./mysql-course/execution-plan.md) | `EXPLAIN`、访问类型、估算行数、`filesort`、临时表、分页 | 未开始 |
| 04 | [事务与隔离级别](./mysql-course/transactions.md) | ACID、自动提交、脏读、不可重复读、幻读、隔离级别 | 未开始 |
| 05 | [MVCC 与锁](./mysql-course/mvcc-locks.md) | undo log、Read View、当前读、记录锁、间隙锁、死锁 | 未开始 |
| 06 | [日志与崩溃恢复](./mysql-course/logging-recovery.md) | redo log、binlog、WAL、刷盘、两阶段提交、恢复 | 未开始 |
| 07 | [表设计与约束](./mysql-course/schema-design.md) | 范式取舍、主键、唯一约束、外键、软删除、反范式 | 未开始 |
| 08 | [复制与高可用](./mysql-course/replication-ha.md) | binlog 复制、延迟、读写分离、读后写、故障切换 | 未开始 |
| 09 | [分库分表与分布式事务](./mysql-course/sharding-distributed.md) | 分片键、跨分片查询、扩容、幂等、Outbox、最终一致性 | 未开始 |
| 10 | [MySQL 与 Redis 综合面试](./mysql-course/mysql-redis.md) | 缓存旁路、订单库存、缓存一致性、性能排查、架构取舍 | 未开始 |

## 学习进度

**当前学习 · 第 01 课「一次查询为什么会慢」尚未开始**

已确认学习方式沿用 Redis 课程。SQL 语法和第三范式按已有基础处理，课程从 MySQL 查询性能开始。第一道课堂推演已经准备好，等你先判断 `LIMIT 20` 的查询执行过程。

### 当前课程位置

- 已完成：课程范围确认，确定以 MySQL/InnoDB 为主线
- 已验证：你选择 B，能判断没有匹配索引时需要扫描、过滤、排序后再应用 `LIMIT`
- 已纠偏：单列 `INDEX(user_id)` 不会变成主键查找，只能缩小筛选范围，仍可能回表和排序
- 已验证：你选择 A，能判断 `(user_id, created_at)` 可以定位用户范围、按时间读取并让 `LIMIT 20` 提前停止
- 已验证：你选择 B，能说明等值条件应先定位用户范围，再利用时间顺序
- 已纠偏：`created_at` 虽然在 `(user_id, created_at)` 中，但缺少最左列约束时通常不能直接用它定位范围
- 已验证：你选择 A，能判断 `(created_at, user_id)` 可以按时间扫描，但用户匹配稀疏时仍会扫描很多记录
- 已补讲：`EXPLAIN` 重点看 `type`、`key`、`rows` 和 `Extra`，并区分估算行数与返回行数
- 已验证：你能识别 `ALL` 是全表扫描、`NULL` 是未选索引，已纠正 `rows` 代表约 5000 万行估算
- 已补讲：按 B 记录，`Using filesort` 表示额外排序，不等于必然写入磁盘
- 已验证：你确认 A，能理解 `Using index` 通常表示覆盖索引，可以避免回表
- 当前节点：第 01 课，正在判断覆盖索引的边界
- 待回答：查询需要的列超出索引列时，是否必须回表
- 下一步：比较覆盖索引与回表，再进入 `EXPLAIN ANALYZE`

## 知识地图

```text
一次请求
├── Node.js 连接池与参数绑定
├── MySQL Server 接收 SQL、解析、优化
├── InnoDB 选择访问路径并读取数据
└── 返回结果

性能
├── 扫描范围 → 索引与 B+Tree
├── 排序和临时表 → 执行计划与查询改写
└── 连接、锁等待、复制延迟 → 端到端排查

正确性
├── 事务边界与隔离级别
├── MVCC 与当前读
├── 行锁、间隙锁与死锁
└── redo log、binlog 与崩溃恢复

系统设计
├── 表设计与约束
├── 复制与高可用
├── 分库分表与分布式事务
└── MySQL 与 Redis 的缓存和一致性
```

## 课程边界

这套课程以 MySQL 8.x 和 InnoDB 的面试原理为主。SQL 基础、第三范式和普通增删改查会在业务场景中复用，遇到会影响推导的部分再补齐。PostgreSQL、MongoDB、数仓和源码阅读暂不作为第一阶段主线。

---

[进入第 01 课](./mysql-course/query-performance.md)
