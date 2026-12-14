/**
 * /llms.txt 與 /llms-full.txt 共用的資料與文字（https://llmstxt.org/）。
 * 兩份檔案列的文章集合相同：Firestore 已發布文章 + 已發布的 K8s 系列。
 */
import { getAllPublishedPosts } from './firestore';
import { getAllK8sLessons } from './k8s';
import { withBase } from './url';

export interface LlmsDoc {
  title: string;
  url: string;
  excerpt: string;
  content: string;
  publishDate: string;
  updateDate?: string;
  section: string;
}

export const K8S_SECTION = 'Kubernetes 教學系列';

export async function getLlmsDocs(site: string): Promise<LlmsDoc[]> {
  const posts = (await getAllPublishedPosts()).map((post) => ({
    title: post.title,
    url: `${site}${withBase(`/blog/${post.slug}`)}`,
    excerpt: post.excerpt,
    content: post.content,
    publishDate: post.publishDate,
    updateDate: post.updateDate,
    section: post.category,
  }));
  const lessons = getAllK8sLessons().map((lesson) => ({
    title: lesson.title,
    url: `${site}${withBase(`/blog/k8s/${lesson.slug}`)}`,
    excerpt: lesson.excerpt,
    content: lesson.content,
    publishDate: lesson.publishDate,
    updateDate: lesson.updateDate,
    section: K8S_SECTION,
  }));
  return [...posts, ...lessons];
}

/** 兩份檔案共用的開頭：H1、摘要、作者、主要頁面。 */
export function llmsHeader(site: string): string {
  const link = (label: string, path: string) => `- [${label}](${site}${withBase(path)})`;
  return `# AI 講師陳彥彤YC — 部落格

> 繁體中文的 AI 工程實戰筆記。主題涵蓋 Claude Code / AI agent 工作流、Kubernetes 教學系列、Spring Boot 與前後端開發踩坑紀錄。所有文章皆為第一手實測,附可重現步驟。

作者:陳彥彤(YC),全國勞工聯合總工會（職訓局） K8s 實務班專任講師 + 全端開發者。

${[
  link('首頁', '/'),
  link('關於作者', '/about/'),
  link('顧問服務與內訓', '/services/'),
  link('文章列表', '/blog'),
  link('RSS', '/rss.xml'),
  link('全文版 llms-full.txt', '/llms-full.txt'),
].join('\n')}
`;
}

/** 依 section 分組，文章多的 section 在前。 */
export function groupBySection(docs: readonly LlmsDoc[]): [string, LlmsDoc[]][] {
  const groups = new Map<string, LlmsDoc[]>();
  for (const doc of docs) {
    groups.set(doc.section, [...(groups.get(doc.section) ?? []), doc]);
  }
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
}

export const siteOrigin = (site: URL | undefined): string =>
  (site?.toString() ?? 'https://yanchen.app/').replace(/\/$/, '');
