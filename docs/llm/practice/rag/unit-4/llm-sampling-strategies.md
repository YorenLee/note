# LLM 采样策略（Sampling Strategies）

LLM 每生成一个 token，都是一次**加权随机选择**。采样策略就是控制这个随机性的参数。用开源模型时可以直接看到每一步的概率分布。

假设 prompt 是 “The sky is”，下一个 token 的候选分布简化为六项。下面三节都用这组概率。

| token | 概率 |
| --- | --- |
| blue | 50% |
| bright | 25% |
| clear | 10% |
| dark | 7% |
| gray | 5% |
| cloudy | 3% |

- 曲线左侧**尖峰** → 概率集中在少数 token 上。
- 曲线**平坦** → 模型不确定，很多方向都可能，没有明显赢家。

## Greedy Decoding（贪心解码）

不做随机选择，永远选概率最高的 token。

- **优点** —— 确定性：同样的 prompt 永远得到同样的输出。
- **缺点** —— 文本可预测、平淡，甚至生硬；还容易陷入重复循环，反复输出同一串词。模型只挑当前最高概率，不会管整段话是否合理，也没有机制跳出循环。
- **适用** —— 需要高度确定性的场景，比如代码补全，或调试系统时临时使用。

## Temperature（温度）

最常用的随机性调节参数，作用是把概率分布曲线「压尖」或「摊平」。

| 温度 | 效果 |
| --- | --- |
| 0 | 退化为 greedy decoding，最高概率 token 100% 被选中 |
| 1（默认） | 原始分布 |
| 大于 0、小于 1 | 分布更尖，高概率 token 更容易被选中 |
| 大于 1 | 分布更平，冷门 token 更容易被选中 |
| 太高 | 几乎完全平坦，胡言乱语也可能被选中 |

当温度大于 0 时，**token 的概率排序保持不变**。

![三个温度下的 token 概率。温度越低，概率越集中在排名靠前的 token 上。](./assets/sampling-temperature.svg)

看左端的 `blue`。从上到下，`T=0.5` 对应 75.6%，`T=1` 对应 50%，`T=1.5` 对应 38.3%。再看右端的 `cloudy`，温度从 0.5 升到 1.5 时，它的概率从约 0.3% 升到 5.9%。

## Top-k 采样

只从概率最高的 **k 个 token** 里选。下图取 `T=1`、`k=2`，按概率排名保留前两项。

```mermaid
flowchart TD
    Ranked["按概率从高到低排序"]
    Ranked -->|第 1–2 名| Kept["保留<br/>blue 50%，bright 25%"]
    Ranked -.->|第 3–6 名| Dropped["排除<br/>clear、dark、gray、cloudy"]
    Kept --> Sample["重新归一化后抽样<br/>blue 66.7%，bright 33.3%"]
```

保留项的原始概率合计 75%。各自除以 75% 后，采样概率重新加起来等于 100%。

缺点：不管分布是什么形状，候选池大小都固定为 k。

## Top-p 采样（nucleus sampling）

从概率最高的 token 开始累加。累计概率**首次达到或超过 `p`** 时停下，保留截至这一项的所有 token。下图取 `T=1`、`p=0.85`。

```mermaid
flowchart TD
    Blue["blue 50%<br/>累计 50%"]
    Blue --> Bright["加入 bright 25%<br/>累计 75%"]
    Bright --> Clear["加入 clear 10%<br/>累计 85%，达到阈值"]
    Clear --> Sample["保留 blue、bright、clear<br/>重新归一化后抽样"]
```

比 top-k 更动态：

- 模型很确定、少数 token 概率很高 → 候选池自动变小。
- 模型不确定、分布平坦 → 候选池自动变大。

所以 top-p 通常比 top-k 更灵活。

同样设 `p=0.85`，如果先把温度降到 `0.5`，`blue` 和 `bright` 的累计概率约为 94.5%，候选数就从 3 个降到 2 个。

## 针对具体 token 的调整

**Repetition penalty（重复惩罚）** —— 降低已经出现过的词的概率，避免反复使用同一个词或短语，让文本更自然。

**Logit bias（logit 偏置）** —— 永久调高或调低特定 token 的概率：

- 不想让 RAG 系统输出脏话 → 把相关词的概率调低。
- 分类任务只允许几个类别 → 把这些类别的概率调高。

## 实用组合

课程给出的通用起点：

| 参数 | 值 |
| --- | --- |
| temperature | 0.8 |
| top_p | 0.9 |
| repetition_penalty | 1.2 |

这组设置偏保守：避开分布长尾，同时轻微惩罚重复。

**按场景调**：

- 代码生成、事实问答 → 较低 temperature + 较低 top_p。
- 创意写作 → 较高 temperature + 较高 top_p。
- 先用 temperature 和 top_p 定基调，再针对具体问题加 repetition penalty、logit bias 等。
