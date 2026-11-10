# 大语言模型与文本生成（LLMs and Text Generation）

检索器负责找资料，LLM 才是真正「动脑」的部分 —— 它要把检索到的内容用起来，生成高质量回答。

这个模块从 LLM 的底层讲起，再逐步落到 RAG 里的实际用法：

- Transformer 架构怎么工作
- 怎么在代码里调用 LLM，并用采样参数控制输出
- 怎么选模型
- 怎么写 RAG 的 prompt，以及进阶技巧
- 怎么处理幻觉、怎么评测 LLM 的表现
- Agentic RAG，以及 RAG 与微调怎么选

## 课程目录

| 课程 | 主题 |
| --- | --- |
| Transformer architecture | LLM 的基础架构 |
| LLM sampling strategies | temperature、top-k、top-p 等采样参数 |
| Exploring LLM capabilities | 代码示例：调用与对比模型 |
| Choosing your LLM | 选型考虑 |
| Prompt engineering: building your augmented prompt | 构造 RAG prompt |
| Prompt engineering: advanced techniques | 进阶 prompt 技巧 |
| Prompt engineering | 代码示例 |
| Handling hallucinations | 幻觉的成因与缓解 |
| Evaluating your LLM's performance | LLM 输出评测 |
| Agentic RAG | 让 LLM 主动决定检索与生成 |
| RAG vs. Fine-Tuning | 两种方案的选择 |