/**
 * sitemap 的 <lastmod>：astro.config.mjs 的 @astrojs/sitemap serialize 呼叫。
 *
 * - 文章、K8s 課程：updateDate，沒有就 publishDate。
 * - 列出文章的頁面（/、/blog/、/about/、topic 頁）：列出的文章最新日期與頁面原始檔最後 commit 日期取較晚者。
 * - 其他頁面：頁面原始檔（含它讀的資料檔）最後 commit 日期。
 *
 * 這支會在 astro.config 載入，不能 import 依賴 import.meta.env 的模組（例如 ./url）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { getAllPublishedPosts } from './firestore';
import { getAllK8sLessons } from './k8s';
import { topics } from './topics';

type DateMap = Map<string, string>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const toDate = (value: string | undefined): string | undefined =>
  value && DATE_RE.test(value) ? value.slice(0, 10) : undefined;

const latest = (dates: readonly (string | undefined)[]): string | undefined =>
  dates.filter((d): d is string => Boolean(d)).sort().at(-1);

/** 頁面除了自己的 .astro 之外還讀了哪些原始檔（內容改了也算頁面更新）。 */
const PAGE_DEPENDENCIES: Record<string, string[]> = {
  '/': ['src/components/AboutBio.astro', 'src/data/portfolio.ts', 'src/data/services.ts'],
  '/about/': ['src/components/AboutBio.astro', 'src/data/portfolio.ts'],
  '/services/': ['src/data/services.ts'],
  '/blog/topics/': ['src/lib/topics.ts'],
};

const gitDateCache = new Map<string, string | undefined>();

function gitLastCommitDate(file: string): string | undefined {
  if (gitDateCache.has(file)) return gitDateCache.get(file);
  let date: string | undefined;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { encoding: 'utf8' });
    date = toDate(out.trim());
  } catch (error) {
    console.warn(`[sitemap-lastmod] git log 失敗：${file}`, error);
  }
  gitDateCache.set(file, date);
  return date;
}

/** `/services/` → src/pages/services.astro；`/blog/` → src/pages/blog/index.astro。 */
function pageSourceFile(pathname: string): string | undefined {
  const trimmed = pathname.replace(/\/$/, '');
  const candidates = trimmed === '' ? ['src/pages/index.astro'] : [`src/pages${trimmed}.astro`, `src/pages${trimmed}/index.astro`];
  return candidates.find((file) => existsSync(file));
}

function sourceDate(pathname: string): string | undefined {
  const files = [pageSourceFile(pathname), ...(PAGE_DEPENDENCIES[pathname] ?? [])].filter(
    (f): f is string => Boolean(f),
  );
  return latest(files.map(gitLastCommitDate));
}

async function buildIndex(): Promise<DateMap> {
  const index: DateMap = new Map();
  const posts = await getAllPublishedPosts();
  const lessons = getAllK8sLessons();

  const postDate = new Map(posts.map((p) => [p.slug, toDate(p.updateDate) ?? toDate(p.publishDate)]));
  for (const [slug, date] of postDate) if (date) index.set(`/blog/${slug}/`, date);
  for (const lesson of lessons) {
    const date = toDate(lesson.updateDate) ?? toDate(lesson.publishDate);
    if (date) index.set(`/blog/k8s/${lesson.slug}/`, date);
  }

  const newestPost = latest([...postDate.values()]);
  const newestContent = latest([newestPost, ...lessons.map((l) => toDate(l.updateDate) ?? toDate(l.publishDate))]);

  for (const path of ['/', '/about/']) index.set(path, latest([newestPost, sourceDate(path)])!);
  index.set('/blog/', latest([newestContent, sourceDate('/blog/')])!);

  const topicSource = gitLastCommitDate('src/lib/topics.ts');
  for (const topic of topics) {
    const slugs = new Set(topic.articleSlugs);
    const tags = new Set(topic.tagMatchers);
    const matched = posts
      .filter((p) => slugs.has(p.slug) || p.tags.some((t) => tags.has(t)))
      .map((p) => postDate.get(p.slug));
    const date = latest([...matched, topicSource, sourceDate('/blog/topics/x/')]);
    if (date) index.set(`/blog/topics/${topic.slug}/`, date);
  }
  return index;
}

let indexPromise: Promise<DateMap> | null = null;

/** 依網址 pathname（不含 base，尾斜線）回傳 YYYY-MM-DD；查不到日期回傳 undefined。 */
export async function lastmodFor(pathname: string): Promise<string | undefined> {
  indexPromise ??= buildIndex();
  const index = await indexPromise;
  return index.get(pathname) ?? sourceDate(pathname);
}
