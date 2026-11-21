# 个人技术博客

站点：<https://hjr-ovo.github.io/>

这个仓库只放网站本身和它的本地写作工具。技术文章写的是实际踩过的坑，
会过时的内容（版本号、命令、报错原文）都在正文里标了日期。

## 目录

| 路径 | 是什么 |
|---|---|
| `site/` | Astro 站点源码：页面、样式、文章、构建配置 |
| `文章管家/` | 本地写作工具，把 Markdown 整理入库（Node 服务，端口 5678） |
| `.github/workflows/deploy.yml` | push `main` 后自动构建 `site/` 并发布到 GitHub Pages |
| `预览.bat` | Windows 双击启动本地站点，浏览器自动打开 |
| `文章管家.bat` + `launch-hidden.vbs` | Windows 双击启动写作工具，顺带拉起站点预览、不留控制台窗口 |

## 本地运行

环境要求 Node ≥ 22.12（见 `site/package.json` 的 `engines`）。

```bash
cd site
npm install
npm run dev          # http://localhost:4321
```

完整构建（含站内搜索索引）：

```bash
npm run build        # astro build && pagefind --site dist
npm run preview      # 预演构建产物
```

写作工具：

```bash
cd 文章管家
npm install
node src/server.mjs  # http://127.0.0.1:5678
```

首次自动把中文标题翻成英文时会下载 Opus-MT 权重（约 290 MB）到
`文章管家/models/`，该目录不入库，缺失时自动从镜像重新下载。

两处容易踩的地方：

- `dev` 与 `build` 不要同时开，构建会卡在 `Collecting build info`；
- 探测端口用 `localhost`，dev server 只绑 `::1`，`127.0.0.1` 连不上。

## 文章放在哪

`site/src/content/posts/` 下，一篇一个 `.md`，frontmatter 形如：

```yaml
---
title: 哈希算法
description: 简单介绍了在数据结构中的哈希算法。
pubDate: 2026-10-31
updatedDate: 2026-10-31
categories: [数据结构]
tags: [哈希算法]
draft: false
---
```

字段校验在 `site/src/content.config.ts`。注意这个文件名是 Astro 现行约定，
写成 `src/content/config.ts` 不会报错，也不会生效。

## 技术栈

- **Astro 7** + 手写 CSS（无 UI 框架、无 Tailwind）
- **Markdown 扩展**：`site/src/utils/remark-*.mjs`、`rehype-*.mjs`，负责 Obsidian 语法适配
  （`==高亮==`、callout、图片宽度、代码分组）、表格横向滚动
- **搜索**：Pagefind，构建时生成索引，`dev` 模式下没有
- **数学公式**：KaTeX
- **部署**：GitHub Actions → GitHub Pages

写作流程、设计取舍与故障记录属于本地文档，不在本仓库。
