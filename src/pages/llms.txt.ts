/**
 * /llms.txt — 站點定位與文章清單（標題 + 摘要 + 連結），給 AI 引擎快速理解站點。
 * 全文版見 /llms-full.txt。build 時生成，與 rss.xml.ts 同資料源。
 */
import type { APIContext } from 'astro';
import { getLlmsDocs, groupBySection, llmsHeader, siteOrigin } from '../lib/llms';

export async function GET(context: APIContext): Promise<Response> {
  const site = siteOrigin(context.site);
  const docs = await getLlmsDocs(site);

  const sections = groupBySection(docs)
    .map(([section, list]) => {
      const items = list.map((doc) => `- [${doc.title}](${doc.url}): ${doc.excerpt}`).join('\n');
      return `## ${section}\n\n${items}`;
    })
    .join('\n\n');

  return new Response(`${llmsHeader(site)}\n${sections}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
