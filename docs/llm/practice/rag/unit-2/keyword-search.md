# 关键词搜索

只看 query 和文档**共同出现的词**，不管语义和词序。

## 词-文档矩阵（倒排索引）

三篇文档：

- Document 1（文档 1）：`pizza pizza oven`（3 个词）
- Document 2（文档 2）：`pizza oven oven oven oven`（6 个词）
- Document 3（文档 3）：`pizza salad`（2 个词）

| 词 | Document 1 | Document 2 | Document 3 |
| --- | --- | --- | --- |
| pizza | 2 | 1 | 1 |
| oven | 1 | 4 | 0 |
| salad | 0 | 0 | 1 |

行是词，列是文档，格子里的数字是**这个词在这篇文档里出现了几次**。从词出发查一行（比如 `pizza`），就能找到哪些文档包含它——这就是倒排索引。

Query = `pizza oven`，所以只看 pizza 和 oven 两行。

## 从矩阵取数算分

下面三种是**由粗到细的三种算法**，不是同时要算的三列：

| 算法 | 怎么从矩阵取数 | Document 1 | Document 2 | Document 3 |
| --- | --- | --- | --- | --- |
| 命中就 1 分 | 格子 > 0 就记 1 分 | 2 | 2 | 1 |
| 按出现次数 | 把格子里的数字相加 | 3 | 5 | 1 |
| 除以文档长度 | 出现次数 ÷ 该文档词数 | 3/3 = 1.00 | 5/6 ≈ 0.83 | 1/2 = 0.50 |

- 只数命中：Document 1、Document 2 都是 2 分，分不出高低。
- 按次数：Document 2 得 5 分，但只是因为它词多。
- 出现次数 ÷ 词数：Document 1 的 1.00 最高，关键词占比大。

## TF-IDF（Term Frequency–Inverse Document Frequency，词频-逆文档频率）

关键词搜索的经典打分方法：**出现次数 × IDF**，给稀有的词加权。

IDF = 1 ÷ 文档频率。100 篇文档的语料里：

| 词 | 出现该词的文档数 | 文档频率 | IDF |
| --- | --- | --- | --- |
| pizza | 5 | 5/100 = 0.05 | 20 |
| oven | 50 | 50/100 = 0.5 | 2 |

**出现次数 × IDF**：pizza 这一行的三个出现次数（2、1、1）都乘 pizza 的 IDF（20），oven 这一行的三个出现次数（1、4、0）都乘 oven 的 IDF（2）；然后竖着把每一列相加，就是这篇文档的总分：

| 词 | IDF | Document 1 | Document 2 | Document 3 |
| --- | --- | --- | --- | --- |
| pizza | 20 | 2×20 = 40 | 1×20 = 20 | 1×20 = 20 |
| oven | 2 | 1×2 = 2 | 4×2 = 8 | 0 |
| **合计** | | **42** | **28** | **20** |

这张表就是 TF-IDF 矩阵（出现次数 × IDF），排序 Document 1 > Document 2 > Document 3。

**公式** —— 一个公式搞定：

```math
\text{Score}(q,d) = \sum_{t \in q} \text{TF}(t,d) \times \text{IDF}(t), \quad \text{IDF}(t) = \log\frac{N}{N_t}
```

其中 $\text{TF}(t,d)$（Term Frequency，词频）就是出现次数，即词 $t$ 在文档 $d$ 里出现几次；$\text{IDF}(t)$（Inverse Document Frequency，逆文档频率）衡量词 $t$ 的稀有度。$N$ 是文档总数，$N_t$ 是包含词 $t$ 的文档数。

上面例子为了好算，直接用了 $\text{IDF} = 1/\text{DF}$（$\text{DF}$ 即 Document Frequency，文档频率；pizza = 20、oven = 2）；实际通常取 log，避免超稀有词权重过大。

## BM25（Best Matching 25，最佳匹配 25）

TF-IDF 的改进版，解决 TF-IDF 的两个问题：

- **词频饱和（term frequency saturation）** —— 一个词出现 20 次，并不比出现 10 次相关两倍；次数越多，每次加分越少。
- **文档长度归一化（document length normalization）** —— 长文档仍然降权，但不会像 TF-IDF 那样被罚得过狠；关键词出现得够多，长文也能排上来。
- **两个可调参数** —— $k_1$ 控制词频饱和的速度，$b$ 控制文档长度的影响，按自己的语料调。

```math
\text{BM25}(q,d) = \sum_{t \in q} \text{IDF}(t) \cdot \frac{\text{TF}(t,d) \cdot (k_1 + 1)}{\text{TF}(t,d) + k_1 \left(1 - b + b \cdot \frac{|d|}{\text{avgdl}}\right)}
```

- $\text{TF}(t,d)$ —— 词 $t$ 在文档 $d$ 中的出现次数
- $|d|$ —— 文档长度，$\text{avgdl}$ —— 平均文档长度
- $k_1$ —— 词频饱和参数，常用 1.2–2.0
- $b$ —— 长度归一化参数，常用 0.75

注意：不是给 TF-IDF 乘个系数。BM25 把「词频增长」和「长度惩罚」都换成了会饱和的曲线，$k_1$、$b$ 是这两条曲线的旋钮。

**和 TF-IDF 比**：

| | TF-IDF | BM25 |
| --- | --- | --- |
| 词频 | 线性增长 | 饱和，涨得越来越慢 |
| 文档长度 | 直接除 | 平滑降权 |
| 参数 | 无 | $k_1$、$b$ 可调 |

效果通常明显好于 TF-IDF，算力差不多。

**关键词搜索的通病** —— 只认字面词：文档语义相关但没出现 query 的词，就召回不到。这也是要引入语义搜索的原因。