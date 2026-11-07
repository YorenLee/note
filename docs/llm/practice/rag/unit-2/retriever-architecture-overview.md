# 检索器架构综述

## 元数据过滤技术

> 一句话：元数据过滤是在向量/关键词召回之外，附加一个结构化谓词，把搜索空间限制在“事实上合法”的子集内。它回答**是不是**，不回答**像不像**。

### 一、元数据是什么

元数据（metadata）是随文档或 chunk 一起写入索引的结构化字段，常见维度：

| 类别 | 典型字段 | 用途 |
| --- | --- | --- |
| 身份/来源 | `doc_id`、`source`、`url` | 溯源、去重、按文档收敛 |
| 类型/格式 | `type`（pdf/md/faq）、`section` | 只在某类内容里检索 |
| 时间/版本 | `created_at`、`updated_at`、`version` | 时效性过滤、增量更新 |
| 权限/租户 | `tenant_id`、`user_id`、`acl` | 多租户隔离、越权防护 |
| 语言/地域 | `lang`、`region` | 跨语言、合规 |
| 业务维度 | `product`、`category`、`author`、`status` | 业务路由、状态过滤 |

过滤条件通常写成布尔表达式：

```text
tenant_id = "t_42" AND lang = "zh" AND created_at >= "2025-01-01"
```

### 二、三种执行时机

同样的过滤条件，放在检索流程的不同阶段，性能和召回差异很大：

| 策略 | 执行方式 | 优点 | 缺点 |
| --- | --- | --- | --- |
| **预过滤（pre-filter）** | 先按元数据筛出 id 集合/位图，再在子集内做 ANN 或 BM25 | 结果数可控；绝不越权；高选择性时极快 | 子集很小时 ANN 图索引优势丧失，退化为暴力扫描；需要标量索引 |
| **后过滤（post-filter）** | 先 ANN 取 topK，再丢弃不满足条件的 | 引擎无感知，实现最简单 | topK 被过滤后可能所剩无几甚至为空，召回断崖；只能靠放大 topK 兜底 |
| **融合过滤（single-stage）** | 遍历 HNSW 时用过滤条件剪枝，或标量索引与向量索引联合规划（Qdrant filterable HNSW、Milvus 标量索引、pgvector 的 WHERE 下推） | 兼顾效率与召回，能随选择性自适应 | 依赖引擎实现；过滤基数大、可过滤性差时性能依然退化 |

> 选型口诀：**硬约束、高选择性 → 预过滤；软条件、低选择性 → 后过滤/融合；不确定 → 交给引擎的融合过滤并压测**。

### 三、优点

1. **硬约束可靠**：权限、租户、时效、版本这类“必须满足”的条件交给结构化谓词，比任何语义模型都稳。只靠向量相似度做 multi-tenant RAG，是越权召回最常见的来源。
2. **缩小搜索空间**：高选择性过滤（例如只看某一篇文档的 chunk）能把百万级候选降到几十条，延迟和成本一起降。
3. **成本低、可解释**：字符串/数值比较比 rerank、LLM 抽取便宜几个数量级；命中与不命中都能给出明确理由，方便排查和审计。
4. **稳定性好**：不依赖 embedding 质量。换模型、query 改写失败时，硬条件依然是硬条件。
5. **正交可组合**：与 BM25、向量检索、rerank 互不冲突，天然拼成“过滤 → 混合召回 → 重排”的流水线；主流向量库都原生支持。
6. **便于数据治理**：软删除、版本切换、按时间窗归档、地域合规，都可以用元数据表达，无需重建索引。

### 四、缺点

1. **强依赖元数据质量**：字段缺失、抽取错误、口径不一致（`zh` vs `zh-CN`、时区、枚举拼写）会让过滤**静默失效**——最危险的是条件写错却不报错，只是悄悄少召回。
2. **语义鸿沟**：元数据只能表达你事先想到的结构化维度。“找讲企业文化的段落”无法用 `category` 精确表达；强行映射就把语义问题提前变成了分类/抽取问题，误差前置。
3. **选择性的两难**：条件太宽等于没过滤，太窄可能零召回（尤其是猜错用户隐含条件时）。必须有放宽重试的兜底。
4. **索引成本**：高基数字段（`user_id`、`doc_id`）的标量索引/位图会显著增加内存和写入开销；低选择性过滤反而拖慢查询。
5. **后过滤的召回断崖**：post-filter 的 k 是过滤前的 k，通过率为 p 时只剩约 k×p 条，最坏为空；靠放大 topK 补，又推高延迟和无关噪声。
6. **只管范围，不管排序**：过滤后的 top1 未必最相关，语义排序仍要交给向量相似度或 rerank。
7. **同步维护成本**：chunk 的元数据要和源文档保持一致（改名、改权限、删除），否则会召回陈旧甚至已无权限的片段。

### 五、工程实践

```mermaid
flowchart LR
    Q[Query] --> F[元数据过滤<br/>硬约束]
    F --> H[混合召回<br/>向量 + BM25]
    H --> RR[Rerank]
    RR --> L[LLM 生成]
    F -. 空召回 .-> FB[放宽软条件重试]
    FB --> H
```

- **硬软分离**：权限/租户/时间/版本 → 硬过滤；主题/风格/意图 → 语义检索 + rerank。不要用元数据硬过滤去表达模糊语义。
- **优先预过滤 + 标量索引**：为高频过滤字段建索引，确认引擎是否支持 filterable HNSW / 过滤下推。
- **按选择性分流**：用统计信息估算子集占比，极小 → 预过滤/暴力扫描；很大 → 后过滤。
- **保留 fallback**：过滤命中数低于阈值时，自动放宽或去掉软条件重试，避免空召回。
- **元数据自动抽取 + 校验**：LLM/规则抽取后做枚举收敛与人工抽检，统一 ISO 时间、小写语言码等规范。
- **监控三项指标**：过滤后候选数分布、零召回率、过滤通过率（selectivity），作为调参依据。

### 六、代码示例

以 Qdrant 的 HTTP 查询为例，过滤条件与向量检索在同一个请求里下推：

```http
POST /collections/docs/points/query
{
  "query": [0.013, 0.021, 0.007, 0.012],
  "filter": {
    "must": [
      { "key": "tenant_id", "match": { "value": "t_42" } },
      { "key": "lang", "match": { "value": "zh" } },
      { "key": "created_at", "range": { "gte": "2025-01-01T00:00:00Z" } }
    ]
  },
  "limit": 5,
  "with_payload": true
}
```

自然语言 → 过滤表达式的自动化，可以用 LangChain 的 `SelfQueryRetriever`：

```ts
import { SelfQueryRetriever } from "langchain/retrievers/self_query";
import { FunctionalTranslator } from "@langchain/core/structured_query";

const retriever = SelfQueryRetriever.fromLLM({
  llm: model,
  vectorStore,
  documentContents: "文章正文摘要",
  attributeInfo: [
    { name: "lang", type: "string", description: "语言代码，如 zh / en" },
    { name: "created_at", type: "string", description: "ISO 8601 时间" },
  ],
  structuredQueryTranslator: new FunctionalTranslator(),
});

// “最近三个月的中文 RAG 评测文章” → filter(lang=zh, created_at>=...) + 语义 query
const docs = await retriever.invoke("最近三个月的中文 RAG 评测文章");
```

### 七、小结

元数据过滤是检索器里**最便宜、最可靠**的一层约束，但它是“范围工具”而非“理解工具”：

- 优点集中在**硬约束、降本提速、可解释、能与语义检索正交组合**；
- 缺点集中在**元数据质量、语义表达力、选择性与后过滤召回**；
- 落地时把它当作**第一道闸门**，后面接向量/BM25 混合召回与 rerank，并用 fallback 兜住空召回。

## 关键词搜索

## 语义搜索
