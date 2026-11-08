# 向量数据库（Vector Databases）

生产 RAG 里，向量通常不自己管，而是交给专门的向量数据库。

## 什么是向量数据库

- 从底层为**高维向量**设计，原生实现 ANN（Approximate Nearest Neighbors，近似最近邻）这类算法。
- 2020 年代初随着大模型和 embedding 普及而流行。
- 关系型数据库做语义搜索性能差，接近低效的 KNN；向量数据库专门优化邻近图构建和向量距离计算，规模大时快得多。
- 课程用 **Weaviate**（开源，可本地或云端）；换其他向量库，功能也大同小异。

## 准备流程

```mermaid
flowchart LR
    A[建库 / 连接实例] --> B[建 collection<br/>指定 vectorizer]
    B --> C[批量导入文档]
    C --> D[生成 sparse / dense 向量]
    D --> E[建 ANN 索引]
    E --> F[查询]
```

1. 建库或连接已有实例
2. 建 collection（集合），定义字段和类型，例如 `article` 存标题和正文
3. 指定 embedding model 或 vectorizer，导入时自动生成向量
4. 批量导入文档，同时统计错误
5. 建索引：sparse 向量供关键词搜索，dense 向量供语义搜索，ANN 索引（如 HNSW）供向量检索

## 查询方式

| 查询 | 说明 |
| --- | --- |
| 向量搜索 | 传文本 query，返回每条结果的 distance（query 向量与文档向量的距离） |
| 关键词搜索 | 自动建倒排索引，用 BM25 查，可指定 top 3 |
| 混合搜索 | 关键词和向量并行执行，用 `alpha` 加权 |
| 元数据过滤 | 对属性加条件，匹配的才返回 |

**混合搜索的 alpha** —— 课程例子 `alpha = 0.25`，表示向量搜索占 25%、关键词搜索占 75%，重排后返回 top 3。生产环境大多数公司用混合搜索，兼顾语义相似和字面精确匹配。它和 [混合搜索](../unit-2/hybrid-search.md) 里的 RRF 是两种融合方式。

```mermaid
flowchart LR
    Q[Query] --> K[关键词搜索<br/>BM25]
    Q --> V[向量搜索]
    K --> W[alpha 加权<br/>25% 向量 + 75% 关键词]
    V --> W
    W --> R[重排 → Top K]
```

## 完整流程

配置数据库 → 导入并索引数据 → 写查询（hybrid search + filters）。