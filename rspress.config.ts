import { defineConfig } from '@rspress/core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import katex from 'rspress-plugin-katex';
import mermaid from 'rspress-plugin-mermaid';
import remarkMindmap from './components/remark-mindmap';

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: process.env.RSPRESS_BASE ?? '/',
  root: 'docs',
  lang: 'zh',
  title: 'Yoren 的技术笔记',
  description: '记录前端、后端、LLM、工程实践与运维知识',
  globalStyles: path.join(dirname, 'styles/index.css'),
  plugins: [mermaid(), katex()],
  markdown: {
    // ```mindmap 代码块 → <MindMap />，可折叠思维导图
    remarkPlugins: [remarkMindmap],
    globalComponents: [path.join(dirname, 'components/MindMap.tsx')],
  },
  route: {
    cleanUrls: true,
    exclude: ['**/superpowers/**'],
  },
  themeConfig: {
    enableContentAnimation: true,
    enableAppearanceAnimation: true,
    socialLinks: [
      {
        icon: 'github',
        mode: 'link',
        content: 'https://github.com/YorenLee/note',
      },
    ],
  },
});
