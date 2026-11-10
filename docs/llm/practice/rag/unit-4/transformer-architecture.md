# Transformer 架构（Transformer Architecture）

LLM 建立在 Transformer 之上。它来自 2017 年的论文 *Attention Is All You Need*，最初解决的是机器翻译问题。理解它，才能明白 RAG 为什么有效、成本花在哪里。

## Encoder 和 Decoder

Transformer 最初有两个部件：

- **Encoder（编码器）** —— 处理原文，比如一段德语，建立深层的上下文理解。
- **Decoder（解码器）** —— 利用这份理解生成新文本，比如英文译文。

现在的 LLM 大多**只有 decoder**，因为它们只关心文本生成；encoder 则常见于 embedding model，用来生成语义表示。

## 一个 token 的旅程

以 decoder 为例，看 prompt 如何变成输出。

**1. 分词** —— prompt 被切成 token。

**2. 初始向量** —— 每个 token 分配一个 dense vector，作为对它的「第一猜」。这个向量是静态的：同一个 token 每次拿到的初猜都一样。

**3. 位置向量** —— 再给每个 token 一个 positional vector，记录它在 prompt 中的位置。

**4. Attention（注意力）** —— 每个 token 看向所有其他 token，同时看到它们的含义和位置，然后决定该关注谁。关注谁，就是让谁对自己的含义影响最大。

例如 “the brown dog sat next to the red fox”：

| token | 注意力分配（示例） |
| --- | --- |
| dog | brown 70%、sat 20%、其余 10% |
| fox | brown（描述关系）或 sat / next（空间关系） |

**5. 多头注意力** —— 实际模型有很多 attention head，各自关注不同类型的关系，比如「物体与描述」「物体与位置」。小模型 8–16 个头，大模型可能超过 100 个。这些关系不是人工指定的，而是训练中学出来的抽象模式。多个头意味着每个 token 会从多个角度反复审视全文。

**6. Feedforward（前馈层）** —— Transformer 里参数最多的部分。它结合 token 的初始向量、位置和注意力结果，输出更新后的向量 —— 对 token 含义的「第二猜」，这次带有上下文信息。

**7. 重复堆叠** —— 第二猜再送回 attention 和 feedforward，得到更精细的第三猜。典型 LLM 会重复 8–64 层，逐层精炼理解。

**8. 预测下一个 token** —— 基于精炼后的向量，模型计算词表中每个 token 成为下一个 token 的概率。词表可能有 10 万个 token，每个都会分到一个概率，尽管绝大多数接近 0。

**9. 采样** —— 按概率分布选一个 token。高概率的更容易被选中，但理论上任何 token 都有机会。

**10. 循环生成** —— 选中的 token 追加到 prompt 末尾，模型再跑一遍完整流程，这次同时考虑原始 token 和新 token。直到达到长度上限，或生成特殊的结束 token。

**11. 反分词** —— 生成的 token 还原成普通文本返回给用户。

```mermaid
flowchart TD
    P[Prompt] --> T[分词 Tokenize]
    T --> E[初始向量 + 位置向量]
    E --> A[Attention<br/>每个 token 关注其他 token]
    A --> F[Feedforward<br/>更新 token 向量]
    F --> D{重复 8–64 层}
    D -- 继续 --> A
    D -- 完成 --> N[计算下一个 token 概率]
    N --> S[按概率采样一个 token]
    S --> C[追加到 prompt]
    C --> A
    S --> O[达到上限 / 结束 token]
    O --> X[反分词 → 文本]
```

## 对 RAG 的启示

**RAG 为什么有效** —— attention 让模型能理解检索内容与问题的关系，feedforward 层又带着训练获得的世界知识。两者结合，LLM 才能读懂注入的文档并据此回答。

**LLM 仍然是随机的** —— 即使 prompt 里有正确资料，模型也可能不按资料生成。所以需要控制随机性，并验证回答确实 grounded（有据可依）。

**LLM 很贵** —— 生成一个 token 就要跑完整套计算，而且 prompt 或输出越长，成本越高：每个 token 都要看其他所有 token。RAG 系统的大部分成本，最终都花在这些 Transformer 模型上。