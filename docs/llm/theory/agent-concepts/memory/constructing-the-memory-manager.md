# 构建 Memory Manager

**Agent 技术栈** —— 应用层 / 数据层 / 基础设施层；讲 agentic，就把数据层换成**记忆层（Memory Layer）**，里面装 Memory Core 和 Memory Manager。

**Memory Manager** —— 数据库之上的一层抽象，管读写记忆库的控制逻辑；**Memory Operations** 是它调用的增删改查方法。

**记忆库** —— 四类各占一张表：对话、知识库、工作流、摘要。对话存关系表；知识库那类要多一个存**向量嵌入（vector embedding）**的字段。

**两类执行方式** —— 确定性（Deterministic，程序按日程或预设条件一定执行）、Agent 触发（Agent Triggered，当工具交给 Agent 自己决定何时用）。

**记忆单元（Memory Unit）** —— 库里最小的原子单位：对话单元是时间戳 + 角色 + 内容；工作流单元是步骤内容 + 类型 + 时间戳 + 向量表示。

**上下文工程 vs 记忆工程** —— 前者挑哪些内容进上下文窗口，追求高信噪比；后者是建和维护整套记忆系统的学科，管记忆生命周期的所有环节。

**记忆生命周期** —— 原始数据 → 摄取 → 富化 → 存储 → 组织（索引、关系）→ 检索 → 交给 LLM → 输出又变回记忆，首尾相接就是持续学习的循环。

**支撑学科** —— 数据库工程（ACID、持久化）、Agent 工程、机器学习工程（重排、持续学习）、信息检索（向量索引、检索策略）。

**从记忆增强到记忆感知** —— 四步：system prompt 告诉它有哪些记忆库；把记忆操作当工具交给它；能对记忆生命周期做推理；把上下文窗口按记忆类型分成若干区。

**课上实现** —— Oracle AI Database 26ai + LangChain，embedding 用 `paraphrase-mpnet-base-v2`；`StoreManager` 建好各记忆的向量存储（距离度量 cosine），再用 memory manager 的读写方法存取知识库。读回来的不只是内容，还带着"这是哪类记忆、该怎么查、LLM 该怎么用"。
