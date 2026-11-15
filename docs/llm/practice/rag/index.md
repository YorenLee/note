# RAG

```mindmap height=560 foldLevel=2
# RAG 知识地图
## 检索 · 混合搜索
### Keyword search 关键词搜索
#### 算分方式
- 出现次数相加
- 是否匹配（0 或 1）相加
- 出现次数 ÷ 文档词数
#### TF-IDF
- TF（Term Frequency，词频）：每个词在文档中出现的次数
- IDF（Inverse Document Frequency）：1 ÷ 文档频率，文档频率 = 出现该词的文档数 M ÷ 总文档数 N
- 文档得分：query 里每个词的 TF × IDF 相加
#### BM25
- TF-IDF 没说和文档长度有关
- 添加参数系数，调节词频和文档长度的影响
### Semantic search 语义搜索
#### Bi-Encoder
- 算法
  - KNN（k 近邻）：query 和文档算距离（cosine、点积、欧式距离），取前 K
    - 线性爆炸，算法不够快
  - ANN（近似最近邻）
    - 先建一张 proximity graph（邻近图）：随机选个点，算 dist(x, point)
    - HNSW（Hierarchical Navigable Small World）：逐层节点减少
- 打分
  - 欧式距离（两点距离）
  - Cosine（一般用这个）
  - 点积
#### Cross-encoder
- 拼接 query 和文档，Linear Layer 打分
- 问题在规模：打分依赖 query，每来一个 query 都要重新拼接
- 适合重排：少量候选文档，质量高、成本可控
#### ColBERT
- 文档和 query 都不合并成整篇一个向量，而是每个 token 一个向量
- 打分：MaxSim + Sum
- 问题在存储压力大
#### 选型
- Bi-encoder 仍是默认：质量、速度、存储最平衡
- Cross-encoder 不单独做检索，太慢，但作为重排器是质量天花板
- ColBERT 用存储换平衡：质量接近 cross-encoder，速度接近 bi-encoder
### 混合搜索
- Semantic search 和 keyword search 权重加权
- 排名计算（meta search 过滤）
## 分块
### 原因
- 很多 embedding model 对输入长度有上限
- 片段喂给 LLM 效果更好
### 策略
#### 简单策略
- 固定大小
- 固定大小 + 前后重叠
- 递归字符切分：按换行等字符切
#### 高级策略
- LLM 分块
- 语义分块
- 上下文增强分块：每个分块让 LLM 额外做说明
## 查询解析 Query Parsing
### 原因
- 用户口语化
- 指代模糊
- 意图藏在叙述里：说一大段，最后一句才是关键
### 做法
- LLM 重写
- NER（Named Entity Recognition，命名实体识别）
- HyDE（Hypothetical Document Embeddings，假设文档嵌入）：假设文档和知识库里的文档长得像，比较的是同类文本，匹配更准
## 评测
### 数对错
- 精确率：相关且被召回 ÷ 召回总数
- 召回率：相关且被召回 ÷ 知识库中全部相关文档
### 看排名
- RR（Reciprocal Rank）：第一个命中排多前
- AP（Average Precision）：每个命中位置上的精度取平均
- MRR：多个 query 的 RR 平均
- MAP：多个 query 的 AP 平均
```

## 整体流程

```mermaid
flowchart TD
    A[知识库文档] --> B[Chunking]
    B --> C[Embedding]
    B --> D[关键词索引]
    C --> E[向量索引 HNSW]

    F[用户 Query] --> G[Query Parsing]
    G --> H[Keyword Search]
    G --> I[Semantic Search]

    D --> H
    E --> I

    H --> J[Hybrid Fusion]
    I --> J

    J --> K[Reranking]
    K --> L[Top-K Context]
    L --> M[LLM Generation]

    subgraph Keyword
      H1[BM25 / TF-IDF]
      H --> H1
    end

    subgraph Semantic
      I1[Bi-Encoder / ANN]
      I --> I1
    end

    subgraph Reranker
      K1[Cross-Encoder / ColBERT]
      K --> K1
    end
```

## 学习路线

**分块与嵌入（Chunking & Embedding）** —— 分块策略与嵌入模型选择，检索效果的第一道关

**查询侧优化（Query-side）** —— 查询改写、查询扩展、HyDE（先假设答案再检索）

**多路召回与 Rerank** —— BM25 + 向量混合检索（RRF 融合）、Cross-Encoder 重排

**RAG 评测** —— 忠实度、答案相关性、上下文召回率，Ragas 等工具

**进阶架构** —— Agentic RAG、GraphRAG、Self-RAG

随学习进度补充笔记。

## 学习资料

**第一手** —— [DeepLearning.AI · Retrieval-Augmented Generation](https://www.deeplearning.ai/courses/retrieval-augmented-generation)，本目录笔记都出自这套课程，按 Module 1–5 逐节整理。
