# 检索器架构综述

信息检索与搜索基础（Information Retrieval and Search Foundations），按「过滤 → 关键词 → 语义 → 混合 → 评测」展开：

```mermaid
flowchart LR
    Q[Query] --> F[元数据过滤]
    F --> K[关键词搜索]
    F --> S[语义搜索]
    K --> H[混合搜索]
    S --> H
    H --> E[检索评测]
```

| 章节 | 内容 |
| --- | --- |
| [元数据过滤](./metadata-filtering.md) | 用结构化条件收窄搜索范围 |
| [关键词搜索](./keyword-search.md) | 倒排索引、TF-IDF、BM25 |
| [语义搜索](./semantic-search.md) | Embedding、相似度、对比训练 |
| [混合搜索](./hybrid-search.md) | 关键词 + 语义 + 元数据过滤，RRF 融合 |
| [检索评测](./retrieval-evaluation.md) | Precision、Recall、MAP、MRR |