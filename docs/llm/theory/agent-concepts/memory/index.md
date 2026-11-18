# Agent 记忆

```mindmap height=600 foldLevel=2
# Agent 记忆 知识地图
## 为什么需要记忆
### 无状态的毛病
- 完不成 long-horizon tasks（长周期任务）
- 没有跨会话上下文
- 新信息后面用不上
- 每轮重塞历史，成本更高
### 有记忆之后
- 持续的上下文感知（sustained context awareness）
- 只传检索到的相关信息，更省
- 多步流程更可靠
### 对话记忆（最朴素的形式）
- 时间戳 + user / assistant 消息，按时间序取回
- 不够：窗口有限、信息不全在对话里
- 要的是结构化可查询的知识，不是聊天记录
### 记忆的形式
#### 短期记忆
- 语义缓存（semantic cache）：复用相似问题的旧答案
- 工作记忆（working memory）：会话级暂存，会结束即失
#### 长期记忆
- 程序性（procedural）：工作流步骤与工具调用
- 语义（semantic）：领域知识库
- 情景（episodic）：带时间戳的对话记忆
### Agent Memory Core
- 记忆在三个地方：LLM 的参数化知识、embedding 模型、数据库
- 数据库流量最大，是核心基础设施
## 记忆的架构
### 记忆层（Memory Layer）
- Memory Core（存） + Memory Manager（管）
### Memory Manager
- 数据库之上的抽象，管读写记忆库的控制逻辑
### Memory Operations
- 对记忆库的增、查、改、删
- 确定性（deterministic）：程序按日程或条件一定执行
- Agent 触发（agent triggered）：当工具交给 Agent 自选
### 记忆库
- 对话记忆：关系型 SQL 表
- 知识库 / 工作流 / 摘要：多一个存向量的字段
### 记忆单元（Memory Unit）
- 库里最小的原子单位：时间戳 + 角色 + 内容
### 记忆感知四步
- system prompt 告诉它有哪些记忆库
- 把记忆操作当工具交给它
- 能对记忆生命周期做推理
- 上下文窗口按记忆类型分区
## 工具即记忆
### 工具一多就出问题
- 上下文混乱与膨胀（Context Confusion / Bloat）
- 工具选择退化（Tool Selection Degradation）
- 延迟和 token 一起涨
### Toolbox 模式
- 工具定义（name / description / parameters）编码入库
- 用 query 做相似度搜索，选出最合适的工具
- 等于工具版的语义搜索
### 记忆单元增强（Memory Unit Augmentation）
- 先让 LLM 增强 name 和 description，再 embedding
- 工具可分性更好、召回更高
## 记忆操作
### 上下文工程（Context Engineering）
- 挑哪些内容进上下文窗口，追求高信噪比
### 上下文窗口缩减
- 摘要（summarization）：过一遍 LLM 压缩，有损
- 压缩（compaction）：存库 + ID + 描述，需要时再取
### 工作流记忆（Workflow Memory）
- 一套步骤做过一次就能复用
- 模型不必每次现场想怎么做
## Memory Aware Agent
### Agent 循环（Agent Loop）
- 组装上下文 → LLM 推理 → 采取动作
- 动作：回复 / 调工具 / 追问
- 停止条件：最终答案、出错、超时
### Agent Harness
- 循环内外操作 + 记忆操作 = 可靠执行的程序化脚手架
### 循环外的操作
- 读各类记忆组装上下文
- 上下文到 80% 就确定性触发摘要
- 只检索相关工具，少给无用的
- 写入本轮 query
### 循环内的操作
- Agent 按需调工具
- 工具日志移出循环存库（上下文卸载）
### 循环后的操作
- 写工作流：走了几步、结果如何
- 写实体、写最终答案
### 记忆感知的关键
- system prompt 里讲清有哪些记忆、窗口怎么分区
- 每类记忆用 markdown 小标题隔开，各自说明何时用
```

## 整体流程

```mermaid
flowchart TD
    A[原始数据 / 对话] --> B[摄取 Ingestion]
    B --> C[富化：embedding 模型 / LLM]
    C --> D[记忆库<br/>对话 / 知识库 / 工作流 / 摘要]
    D --> E[组织：建索引、映射关系]
    E --> F[检索：向量 / 文本 / 混合]
    F --> G[组装上下文窗口]
    G --> H[LLM 推理]
    H --> I[动作：回复 / 调工具]

    I -->|输出又变回记忆| B

    subgraph 循环外
      G
      F
    end

    subgraph 循环内 Agent Loop
      H
      I
    end
```

## 学习资料

**第一手** —— [DeepLearning.AI · Agent Memory: Building Memory-Aware Agents](https://www.deeplearning.ai/courses/agent-memory-building-memory-aware-agents)，讲师 Richmond Alake、Nacho Martínez（Oracle），本目录笔记按课程节次逐节整理。
