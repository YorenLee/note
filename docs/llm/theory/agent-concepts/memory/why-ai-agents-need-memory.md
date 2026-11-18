# 为什么 Agent 需要记忆

无状态（stateless）是 LLM 的天性，Agent 要跨会话"记得"，就得把记忆放到模型外面。

**AI Agent** —— 感知输入、通过工具行动、用 LLM 推理，外加一份**增强记忆（augmented memory）**，能跨会话存取知识。

**无状态的毛病** —— 课上例子：第一轮问附近餐厅，Agent 推荐了几家；第二轮说"订第一家"，它完全不记得，只好反问。四个毛病：完不成**长周期任务（long-horizon tasks）**；没有跨会话上下文；新信息后面用不上；每轮都要重塞历史，成本更高。

**有记忆之后** —— 历史存进外部数据库：能做完长任务、**持续的上下文感知（sustained context awareness）**、只传检索到的相关信息更省、多步流程更可靠。

**对话记忆（Conversational Memory）** —— 最朴素的形式：带时间戳的 user / assistant 消息，按时间顺序取回。上下文窗口 = system prompt + 检索回的对话记忆 + 用户 prompt。

**但它不够** —— 窗口有限而用户关系不是；有价值的信息不都在对话里（地点、人、关系）；要的是结构化、可查询的知识，不是聊天记录。

**记忆的形式** ——

- 短期：语义缓存（semantic cache，用向量搜索复用相似问题的旧答案）、工作记忆（working memory，会话级暂存，会话结束即失）
- 长期：程序性（procedural，工作流步骤与工具调用）、语义（semantic，领域知识库）、情景（episodic，带时间戳的对话记忆）

**Agent 记忆本身** —— embedding 模型 + 数据库 + LLM，加上控制机制和 harness，让它能存、能取、能回忆。流程和 RAG 是一路货；落到实现上，记忆类型就是数据库里的表，由 memory manager 把增删改查抽象成工具。

**Agent Memory Core** —— 记忆存在三处：LLM 的参数化知识、embedding 模型、数据库。数据库流量最大，是负责存储、检索与优化的核心基础设施。
