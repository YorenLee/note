# 查询解析（Query Parsing）

用户对着 RAG 系统说话，像在跟人聊天；检索器需要的却是精确的搜索词。两者之间差一步：把用户原话解析、改写成适合检索的 query。

## 为什么用户 query 不适合直接检索

- **口语化** —— 带大量背景和无关细节。
- **指代模糊** —— 缺关键术语，检索器抓不住重点。
- **意图藏在叙述里** —— 用户讲了一个故事，真正要问的可能只有一句。

医疗知识库的例子：

| | 内容 |
| --- | --- |
| 用户原话 | I was out walking my dog, a beautiful black lab named Poppy, when she raced away from me and yanked on her leash hard while I was holding it. Three days later, my shoulder is still numb and my fingers are all pins and needles. What's going on? |
| 改写后 | Experience a sudden forceful pull on the shoulder resulting in persistent shoulder numbness and finger numbness for three days. What are the potential causes or diagnoses such as neuropathy or nerve impingement? |

改写后删掉了狗的名字和散步场景，补上了 neuropathy、nerve impingement 这类医学词，命中知识库的概率高得多。

## LLM 查询重写

最简单、也最广泛使用的方案：检索前先让 LLM 改写 query。

```mermaid
flowchart LR
    Q[用户原话] --> L[LLM 改写]
    L --> R[检索器]
```

rewrite prompt 通常要求四件事：

- 澄清模糊说法
- 换成领域术语（医疗场景就换医学词）
- 补同义词，提高命中率
- 删掉无关、干扰信息

代价是每次查询多一次 LLM 调用；收益通常明显大于这点成本，值得默认开启。prompt 需要按业务迭代。

## 命名实体识别（NER）

Named Entity Recognition（命名实体识别）：识别 query 里属于特定类别的信息，比如人名、地点、日期、书名、角色。

- **模型** —— 课程用 GLiNER，一个通用 NER 模型。输入一段文本加一张实体类型列表，模型返回标注好类别的 query。
- **用途** —— 实体既能帮向量搜索聚焦，也能交给后面的元数据过滤，比如限定地点或日期。
- **代价** —— 每次查询多一点延迟；质量提升通常对得起这点开销。

## HyDE（Hypothetical Document Embeddings）

Hypothetical Document Embeddings（假设文档嵌入）：先让 LLM 生成一篇「理想答案文档」，再把它向量化，用这个向量去检索。

```mermaid
flowchart LR
    Q[query] --> L[LLM 生成假设文档]
    L --> E[向量化]
    E --> S[向量检索]
```

**为什么有效** —— 原本是拿 query 去匹配文档，两种文本形态差异大，相当于拿苹果比橘子。假设文档和知识库里的文档长得像，比较的是同类文本，匹配更准。

**代价** —— 多一次 LLM 生成和向量化，延迟和算力都增加。

## 怎么选

- **默认先做 LLM 查询重写** —— 几乎每个 RAG 系统都能受益，复杂度也最低。
- **NER、HyDE 按需加** —— 更复杂、更慢，不保证一定更好。
- **用评测说话** —— 上线前用 [检索评测](../unit-2/retrieval-evaluation.md) 对比有无该步骤的效果，别一上来就堆技术。