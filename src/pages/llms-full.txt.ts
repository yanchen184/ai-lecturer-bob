/**
 * /llms-full.txt — 與 /llms.txt 同一組文章，附每篇的完整 Markdown 本文。
 * 每篇以 `## 標題` 開頭，篇與篇之間用 `---` 分隔。
 */
import type { APIContext } from 'astro';
import { getLlmsDocs, groupBySection, llmsHeader, siteOrigin, type LlmsDoc } from '../lib/llms';

const renderDoc = (doc: LlmsDoc): string => {
  const meta = [
    `- 網址：${doc.url}`,
    `- 發布：${doc.publishDate}`,
    ...(doc.updateDate && doc.updateDate !== doc.publishDate ? [`- 更新：${doc.updateDate}`] : []),
    `- 摘要：${doc.excerpt}`,
  ].join('\n');
  return `## ${doc.title}\n\n${meta}\n\n${doc.content.replace(/\r\n?/g, '\n').trim()}`;
};

export async function GET(context: APIContext): Promise<Response> {
  const site = siteOrigin(context.site);
  const docs = await getLlmsDocs(site);

  const body = groupBySection(docs)
    .flatMap(([, list]) => list)
    .map(renderDoc)
    .join('\n\n---\n\n');

  return new Response(`${llmsHeader(site)}\n---\n\n${body}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
