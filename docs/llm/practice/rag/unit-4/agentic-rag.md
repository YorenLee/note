# Agentic RAG（智能体式 RAG）

RAG 成熟后，可以把系统拆成多个 LLM，各自负责流程中的一步。这种用多个 LLM 协作完成任务的系统，叫 agentic workflow（智能体工作流）。

## 和普通调用有什么不同

普通用法：给 LLM 一个 prompt，它返回一个回答。

Agentic 系统有两个变化：

1. **任务被拆成一系列步骤和决策**，每一步可以交给不同的 LLM。
2. **LLM 能使用工具** —— 代码解释器、浏览器，或者 RAG 里的向量数据库。

## 一个典型工作流

```mermaid
flowchart TD
    Q[用户 Prompt] --> R[Router LLM<br/>需要检索吗？]
    R -- 否 --> G[LLM 直接生成回答]
    R -- 是 --> V[向量数据库检索]
    V --> E[Evaluator LLM<br/>文档够吗？]
    E -- 不够 --> V
    E -- 够 --> A[构造增强 Prompt]
    A --> G2[LLM 生成回答]
    G2 --> C[LLM 添加引用]
```

每一步的职责：

- **Router LLM** —— 判断这个 prompt 是否真的需要查向量数据库，只输出 yes / no。
- **不需要检索** → 直接交给生成 LLM 回答。
- **需要检索** → 先查向量数据库。
- **Evaluator LLM** —— 判断检索到的文档是否足以回答问题；不够就继续检索。
- **生成 LLM** —— 信息足够后，构造增强 prompt 并生成回答。
- **引用 LLM** —— 最后给回答补上引用来源。

## 两个关键点

**把系统当流程图设计** —— 每个 LLM 仍然只是文本进、文本出，只是各自负责流程中的一个任务。

**不同步骤可以用不同模型** —— Router 和 Evaluator 任务简单，用轻量、快速、便宜的模型即可；生成回答可以用更大的模型；引用则可以用专门擅长引用的模型。

## 常见工作流模式

| 模式 | 结构 | 例子 |
| --- | --- | --- |
| Sequential（顺序） | 输出线性流过多个 LLM | query parser → query rewriter → citation generator |
| Conditional（条件） | 用 LLM 决定走哪条路径 | router 判断是否需要检索，或选择最适合的模型 |
| Iterative（迭代） | 把结果送回流程前段，形成循环 | 写代码 → evaluator 检查 → 带反馈重写，直到通过 |
| Parallel（并行） | orchestrator 拆任务，多个 LLM 并行处理，synthesizer 合并 | 对比两篇论文：分别总结，再合并结论 |

```mermaid
flowchart LR
    subgraph Sequential
        S1[Parser] --> S2[Rewriter] --> S3[Citation]
    end
    subgraph Parallel
        O[Orchestrator] --> P1[LLM A]
        O --> P2[LLM B]
        P1 --> Y[Synthesizer]
        P2 --> Y
    end
```

## 落地方式

简单的工作流，自己写代码控制流程即可。系统变复杂后，可以用专门的框架、库或平台来管理和编排。

更重要的是思路转变：LLM 不再是一个独立解决方案，而是**大流程里的模块**。这时你会更愿意使用小而专的模型 —— 只要它的能力正好匹配负责的那一步，就足够了。

Agentic 组件带来的灵活性，能让 RAG 系统做到比单一「检索 → 生成」更强的能力。