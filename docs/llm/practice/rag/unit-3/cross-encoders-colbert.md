# 交叉编码器与 ColBERT（Cross-Encoders and ColBERT）

前面讲的语义搜索都用同一种架构：query 和文档各生成一个向量，再比距离。这种架构叫 bi-encoder（双编码器）。还有两种更精细的架构 —— cross-encoder 和 ColBERT —— 用更多计算换更高的检索质量。

## Bi-Encoder：默认方案

- 每篇文档由 embedding model 编成**一个**语义向量，提前算好存进向量数据库。
- query 来了也只编成**一个**向量。
- 用 ANN 快速找出向量距离最近的文档。

「bi」指 query 和文档**分开**编码。好处是文档可以离线预计算，查询时只算 query，速度很快。质量不错、速度快、存储省，所以它是语义搜索的默认架构。

```mermaid
flowchart LR
    D[文档] --> ED[Embedding] --> V[(向量数据库)]
    Q[Query] --> EQ[Embedding] --> A[ANN 检索]
    V --> A
    A --> R[Top K 文档]
```

## Cross-Encoder：质量最好，但算不动

Cross-encoder 不分别编码，而是把 **query 和文档拼在一起**送进模型，直接输出一个 0–1 的相关性分数，可以理解为「这段文本是正确答案的概率」。

因为 query 和文档同时出现在输入里，模型能看到两者之间深层的上下文交互，这是 bi-encoder 抓不到的。

```mermaid
flowchart LR
    Q[Query] --> C[拼接<br/>Query + 文档]
    D[文档] --> C
    C --> M[Cross-Encoder] --> S[相关性分数 0–1]
```

例子：query 是 “great places to eat in New York”，知识库有三篇文档。把 query 依次拼到每篇文档前面，分别过一遍 cross-encoder：

| 文档 | 相关性分数 |
| --- | --- |
| 纽约餐厅推荐 | 0.70 |
| 其他主题文档 | 较低 |
| 其他主题文档 | 较低 |

**问题在规模** —— 没法预计算。文档向量不能提前算，因为打分依赖 query；每来一个 query，都要和知识库里的**每一篇**文档拼一次、跑一次模型。知识库有百万、十亿篇文档时，完全不可行。

所以 cross-encoder 不适合当默认检索，但非常适合给其他检索方式召回的结果做**重排（re-ranking）**：只对少量候选文档打分，质量高、成本可控。

## ColBERT：速度和质量的折中

ColBERT 全称 **Contextualized Late Interaction over BERT**（基于 BERT 的上下文延迟交互）。

思路：文档仍然提前编码，但不是整篇一个向量，而是**每个 token 一个向量**；query 也一样，每个 token 一个向量。

打分方式叫 **max-sim**：query 的每个 token 去文档里找最相似的那个 token，取最大相似度，再把所有 query token 的最大值加起来。

```math
\text{Score}(q,d) = \sum_{i \in q} \max_{j \in d} \; q_i \cdot d_j
```

例子：query 有 10 个 token，文档有 100 个 token，两两比较得到 1000 个相似度分数，组成一张网格。

- query 的 `New`、`York` 会和文档里的 `New York City` 对上；
- query 的 `Eat` 会和文档里的 `Cuisine` 对上。

每个 query token 取自己那一行的最大值，再求和，就是这篇文档的最终分数。

```mermaid
flowchart LR
    Q[Query tokens] --> G[两两相似度网格]
    D[文档 tokens] --> G
    G --> M[每个 query token 取最大]
    M --> S[求和 → 文档分数]
```

**优点** —— 质量接近 cross-encoder，速度接近 bi-encoder，能用于实时或近实时搜索。

**代价** —— 向量数量按 token 数增长。一篇 2000 token 的文档要存 2000 个向量，而 bi-encoder 只存 1 个。存储成本高一个数量级。

向量数据库越来越多地支持 ColBERT 或类似方案。法律、医疗这类对精度和深层上下文要求高的场景，用更多存储换质量通常值得。

## 三种架构对比

| 架构 | 编码方式 | 质量 | 速度 | 存储 | 典型用途 |
| --- | --- | --- | --- | --- | --- |
| Bi-encoder | query 和文档各一个向量 | 好 | 最快 | 最小 | 默认语义搜索 |
| Cross-encoder | query + 文档拼在一起编码 | 最好 | 最慢，无法预计算 | 不存文档向量 | 对候选结果重排 |
| ColBERT | 每个 token 一个向量，max-sim 打分 | 接近 cross-encoder | 较快 | 大，按 token 数增长 | 高精度检索 |

## 关键结论

- **Bi-encoder 仍是默认** —— 质量、速度、存储最平衡。
- **Cross-encoder 不单独做检索** —— 太慢，但作为重排器是质量天花板。
- **ColBERT 用存储换平衡** —— 质量接近 cross-encoder，速度接近 bi-encoder。
- 选型看场景：通用检索用 bi-encoder；精度优先且能接受存储成本时考虑 ColBERT；cross-encoder 留给 top-K 重排。