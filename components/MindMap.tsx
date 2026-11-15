import { useEffect, useRef, useState } from 'react';

type MarkmapElement = HTMLElement & {
  markdown: string | null;
  colorScheme: string | null;
  toolbar: boolean;
  options: Record<string, unknown>;
};

type MindMapProps = {
  /** Markdown 大纲（大写空格无所谓，会自动去掉整体缩进） */
  content?: string;
  /** 也可直接写在标签里：`<MindMap>{`# 根`}</MindMap>` */
  children?: string;
  /** 画布高度，默认 420px */
  height?: number | string;
  /** 是否显示右上角工具条（缩放、展开/折叠） */
  toolbar?: boolean;
  /** 初始展开到第几层（0 表示只露根节点），默认全展开 */
  foldLevel?: number;
};

const isDark = () =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

/** 去掉 markdown 的整体缩进和首尾空行 */
const dedent = (text: string) => {
  const lines = text.replace(/^\n+|\s+$/g, '').split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(min)).join('\n');
};

export default function MindMap({
  content,
  children,
  height = 420,
  toolbar = true,
  foldLevel,
}: MindMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const text = dedent(content || (typeof children === 'string' ? children : ''));

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !text) return;

    let disposed = false;
    let observer: MutationObserver | undefined;

    import('@markmap/element')
      .then(() => {
        if (disposed) return;

        const el = document.createElement('markmap-view') as MarkmapElement;
        el.style.display = 'block';
        el.style.width = '100%';
        el.style.height = '100%';
        el.toolbar = toolbar;
        if (foldLevel !== undefined) el.options = { foldLevel };
        el.colorScheme = isDark() ? 'dark' : 'light';
        el.markdown = text;
        host.appendChild(el);

        // 跟随站点明暗切换
        observer = new MutationObserver(() => {
          el.colorScheme = isDark() ? 'dark' : 'light';
        });
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class'],
        });
      })
      .catch((e: unknown) => {
        if (!disposed) setError(String((e as Error)?.message ?? e));
      });

    return () => {
      disposed = true;
      observer?.disconnect();
      host.innerHTML = '';
    };
  }, [text, toolbar, foldLevel]);

  if (error) {
    return (
      <pre style={{ color: 'var(--rp-c-danger, #e5484d)', overflow: 'auto' }}>
        MindMap 渲染失败：{error}
      </pre>
    );
  }

  return (
    <div
      ref={hostRef}
      className="mindmap"
      style={{
        height: typeof height === 'number' ? `${height}px` : height,
        margin: '16px 0',
        border: '1px solid var(--rp-c-divider, rgba(128,128,128,0.25))',
        borderRadius: '12px',
        overflow: 'hidden',
      }}
    />
  );
}
