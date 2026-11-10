# 生产环境中的 RAG（RAG Systems in Production）

会设计、会搭建之后，把 RAG 推上生产还会遇到一批新问题：怎么持续评测、怎么观测、怎么在成本、内存和延迟之间取舍，以及怎么处理多模态数据。

这个模块围绕「让 RAG 系统达到生产可用」展开：

- 生产环境难在哪里
- RAG 的评测策略与评测平台
- 日志、监控与可观测性
- 用真实流量构建定制评测集
- 量化（quantization）压缩模型
- 成本、延迟与回答质量之间的取舍
- 安全
- 多模态 RAG

## 课程目录

| 课程 | 主题 |
| --- | --- |
| What makes production challenging | 生产环境的额外挑战 |
| Implementing RAG evaluation strategies | 组件级 / 系统级评测与平台 |
| Logging, monitoring, and observability | 日志、监控、链路追踪 |
| Tracing a RAG system | 代码示例：追踪每次调用 |
| Customized evaluation | 用应用流量构建评测集 |
| Quantization | 模型量化与资源占用 |
| Cost vs Response Quality | 成本与质量取舍 |
| Latency vs Response Quality | 延迟与质量取舍 |
| Security | 生产 RAG 的安全问题 |
| Multimodal RAG | 图片、PDF 等非文本知识库 |