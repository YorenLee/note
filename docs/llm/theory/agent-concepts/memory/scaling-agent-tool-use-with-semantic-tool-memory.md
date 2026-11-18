# 语义工具记忆：扩展 Agent 的工具使用

工具有上百个时，不能把定义全塞进 prompt——把工具当**程序性记忆**存起来，用时用语义搜索取回相关的那几个。

**工具调用（Tool Calling）** —— 模型并不执行代码，只输出结构化请求，由环境执行后把结果交回模型。

**工具一多就出问题** —— **上下文混乱与膨胀（Context Confusion / Bloat）**：上下文被工具定义淹没，留给输入输出的空间变少；**工具选择退化（Tool Selection Degradation）**：选错工具；延迟和 token 一起涨，整体性能退化。

**Toolbox 模式** —— 把工具的定义（name / description / parameters）编码入库，拿用户 query 做相似度搜索，选出最合适的工具再交给模型调用。等于工具版的语义搜索。

**记忆单元增强（Memory Unit Augmentation）** —— 先让 LLM 把 name 和 description 增强一遍，再用增强后的文本做 embedding 入库，工具在向量空间里的可分性更好、召回更高。课上做过对比：原始 docstring 只有一段描述，增强后连每个参数、每个返回值都有说明。

**实现** —— Toolbox 对象接收 memory manager、OpenAI client 和 embedding 模型；`register_tool` 注册工具（可选走 LLM 增强），`read_toolbox(query, k)` 检索。工具可以本地实现，也可以接第三方（如 Tavily 联网搜索）；arXiv 论文走 deep ingestion 分块入向量库，再写进 memory manager 扩充工具库。验证时问 "AI papers"，命中的就是取 arXiv 论文那个工具。
