/**
 * 站主（Person）的單一來源：全站 Person schema、文章 author、/about/ 頁都從這裡取，
 * 讓所有 JSON-LD 指向同一個 `@id`。
 */
import { withBase } from './url';

export const PERSON_NAME = '陳彥彤 Bob Chen';

export const PERSON_ALTERNATE_NAMES = [
  '陳彥彤YC',
  '陳彥彤',
  'YC',
  'Bob Chen',
  'bobchen',
  'yanchen',
  'Yanchen Chen',
  'yanchen184',
  'bobchen184',
];

export const PERSON_SAME_AS = [
  'https://github.com/yanchen184',
  'https://www.linkedin.com/in/yanchen184/',
];

export const ABOUT_PATH = '/about/';

const origin = (site: URL | undefined): string => site?.toString().replace(/\/$/, '') ?? '';

export const aboutUrl = (site: URL | undefined): string => `${origin(site)}${withBase(ABOUT_PATH)}`;

export const personId = (site: URL | undefined): string => `${aboutUrl(site)}#person`;

/** 文章 author 欄位是否指站主本人（Firestore 的 author 多半寫「陳彥彤」）。 */
export const isSiteOwner = (name: string): boolean =>
  name === PERSON_NAME || PERSON_ALTERNATE_NAMES.includes(name);

/** 給 BlogPosting 的 author／publisher 用的 Person 參照。 */
export const personRef = (site: URL | undefined) => ({
  '@type': 'Person',
  '@id': personId(site),
  name: PERSON_NAME,
  url: aboutUrl(site),
});
