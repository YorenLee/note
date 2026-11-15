type MdNode = {
  type: string;
  lang?: string | null;
  meta?: string | null;
  value?: string;
  children?: MdNode[];
};

type Attr = Record<string, unknown>;

const walk = (node: MdNode, visit: (node: MdNode) => void) => {
  visit(node);
  node.children?.forEach((child) => walk(child, visit));
};

/** 数值直接给数字字面量，其余按字符串传 */
const attr = (name: string, raw: string): Attr => {
  const num = Number(raw);
  const isNum = raw.trim() !== '' && Number.isFinite(num);
  if (!isNum) return { type: 'mdxJsxAttribute', name, value: raw };
  return {
    type: 'mdxJsxAttribute',
    name,
    value: {
      type: 'mdxJsxAttributeValueExpression',
      value: String(num),
      data: {
        estree: {
          type: 'Program',
          sourceType: 'module',
          body: [
            {
              type: 'ExpressionStatement',
              expression: { type: 'Literal', value: num, raw: String(num) },
            },
          ],
        },
      },
    },
  };
};

/** 解析 fence 的 meta：```mindmap height=520 foldLevel=2 */
const parseMeta = (meta: string | null | undefined): Attr[] => {
  if (!meta) return [];
  return meta
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((pair) => {
      const [key, ...rest] = pair.split('=');
      return attr(key, rest.join('=') || 'true');
    });
};

/**
 * 把 ```mindmap 代码块换成 <MindMap content="..." />。
 * 组件由 markdown.globalComponents 自动引入，写法见 components/MindMap.tsx。
 */
export default function remarkMindmap(options: { tag?: string } = {}) {
  const tag = options.tag ?? 'MindMap';
  return (tree: MdNode) => {
    walk(tree, (parent) => {
      parent.children?.forEach((child, index) => {
        if (child.type !== 'code' || child.lang?.trim() !== 'mindmap') return;
        parent.children![index] = {
          type: 'mdxJsxFlowElement',
          name: tag,
          attributes: [
            { type: 'mdxJsxAttribute', name: 'content', value: child.value ?? '' },
            ...parseMeta(child.meta),
          ],
          children: [],
        };
      });
    });
  };
}
