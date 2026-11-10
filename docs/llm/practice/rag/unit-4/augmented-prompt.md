# 构建 RAG 的增强 Prompt（Building Your Augmented Prompt）

Prompt engineering（提示工程）是一类让 LLM 输出更高质量结果的技术统称。落到 RAG 里，第一步是把 system prompt、检索内容和用户问题组织成一个结构清晰的 prompt。

## Messages 格式

最常见的写法是 OpenAI 的 messages 格式：把 prompt 表示成一串 JSON 消息，每条消息有 `role` 和 `content`。

| role | 作用 |
| --- | --- |
| `system` | 高层行为指令，影响模型的整体表现 |
| `user` | 用户发来的消息 |
| `assistant` | 模型之前生成的回复 |

```json
[
  { "role": "system", "content": "你是一个只根据检索文档回答问题的助手。" },
  { "role": "user", "content": "RAG 的召回率怎么算？" }
]
```

**多轮对话的真相** —— LLM 并不真的记得之前说过什么。每次新提问，系统都会把整段对话按 messages 格式重新组装，新消息放在最后，然后整体提交给模型。

这些 JSON 消息最终会被转成一个文本字符串，也就是 chat template。模板用特殊标记（箭头、竖线等）区分每条消息的开始和结束，LLM 在训练时学会了识别这些标记。

## 写 System Prompt

System prompt 是给 LLM 的高层指令，决定它的语气、流程和边界。

知名聊天机器人的 system prompt 往往非常长，可能有好几页，内容包括：

- 模型训练数据的知识截止日期、当前日期，帮助它判断信息是否过时；
- 逐步推理、拒绝有害请求、用 Markdown 回复等流程要求；
- 性格设定，比如保持好奇、愿意和用户讨论。

RAG 场景可以加入这些约束：

- **只使用检索到的文档回答**，不要编造；
- 判断文档是否真的相关；
- 在回答中**引用来源**。

System prompt 会附加到每一次请求里，所以值得反复打磨。

## Prompt 模板

增强 prompt 包含多块内容，最好用模板固定结构，再往对应位置注入内容。

一个典型顺序：

1. **System prompt** —— 高层行为指导。
2. **历史消息** —— 如果支持多轮对话，放入之前的 user / assistant 消息。
3. **检索结果** —— retriever 返回的 top 5 或 top 10 chunks，以及处理这些内容的说明。
4. **当前用户问题** —— 模型这次要回答的内容。

```mermaid
flowchart TD
    S[System prompt] --> H[历史对话]
    H --> C[Top 5–10 检索 chunks]
    C --> Q[当前用户问题]
    Q --> L[LLM]
```

用模板的好处是**方便实验**：每次只改一个部分，观察最终回答怎么变，而不是把整段 prompt 当成一坨黑盒反复试。