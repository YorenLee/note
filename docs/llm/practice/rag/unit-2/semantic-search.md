# 语义搜索

语义搜索按**意思**找文档，不按字面词。

```mermaid
flowchart LR
    subgraph 离线
        D[文档] --> M1[Embedding Model] --> V[(向量索引)]
    end
    subgraph 在线
        Q[Query] --> M2[Embedding Model] --> S[算相似度]
        V --> S
        S --> R[排序返回]
    end
```

**为什么需要它** —— 关键词搜索有三个问题：

- 同义词找不到：happy / glad
- 同形不同义分不开：Python 语言 / Python 蛇
- 换个说法就召回不到

**向量** —— embedding model（嵌入模型）把文本映射成向量，意思越近，向量越近。例：pizza → (3, 1)，bear → (5, 2)。真实模型是几百到几千维，画不出来，但几何关系一样。

**相似度**：

| 方法 | 看什么 | 范围 |
| --- | --- | --- |
| 欧氏距离（Euclidean Distance） | 两点直线距离，越小越像 | 0 ~ ∞ |
| 余弦相似度（Cosine Similarity） | 方向是否一致，不看长度 | -1 ~ 1 |
| 点积（Dot Product） | 方向 + 长度，越大越像 | -∞ ~ ∞ |

高维空间里点普遍离得远，所以常用余弦相似度。

## Embedding Model 怎么训练

靠对比训练（contrastive training）：给模型正样本对（positive pair）和负样本对（negative pair），拉近正样本、推远负样本。

```mermaid
flowchart LR
    R[随机初始化<br/>向量没有结构] --> F[取 positive / negative 对]
    F --> L[比较距离]
    L --> U[更新参数<br/>拉近正、推远负]
    U --> F
```

例：anchor = “he could smell the roses”

- positive = “a field of fragrant flowers” → 拉近
- negative = “a lion roared majestically” → 推远

训练几百万对之后，向量空间就按语义聚成簇。

**几个结论**：

- **高维有必要** —— 几百到几千维，才有空间表达细微的语义关系。
- **语义不绑定坐标** —— 换一套随机初始化重训，簇的形状类似，但位置会变。
- **向量是模型专属的** —— 不同模型产出的向量不能混着比较；训练数据、维度、初始化都不同。
- **实际多用现成模型** —— 距离计算通常由向量库完成，不需要自己实现。

**和关键词搜索比**：

| | 关键词搜索 | 语义搜索 |
| --- | --- | --- |
| 匹配依据 | 共同出现的词 | 向量表示的语义 |
| 同义词 | 找不到 | 能找到 |
| 型号、错误码 | 强 | 弱 |
| 成本 | 低 | 需要 embedding 和向量索引 |