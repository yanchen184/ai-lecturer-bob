/**
 * FAQPage schema 的題目要出現在頁面上（Google 結構化資料政策）。
 * 正文沒寫到的題目，在文末補成一段可見的「常見問題」。
 */

export interface FaqItem {
  q: string;
  a: string;
}

export interface FaqSection {
  html: string;
  tocItem: { id: string; text: string };
}

const SECTION_ID = 'faq-questions';

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 比對用：去掉空白、markdown 符號與標點，只留文字與數字。 */
const normalize = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function renderMissingFaq(items: readonly FaqItem[], content: string): FaqSection | null {
  const body = normalize(content);
  const missing = items.filter((item) => !body.includes(normalize(item.q)));
  if (missing.length === 0) return null;

  const hasFaqHeading = /^#{2,3}\s*常見問題/m.test(content);
  const title = hasFaqHeading ? '更多常見問題' : '常見問題';
  const id = hasFaqHeading ? `${SECTION_ID}-more` : SECTION_ID;
  const entries = missing
    .map((item) => `<h3>${escapeHtml(item.q)}</h3><p>${escapeHtml(item.a)}</p>`)
    .join('');

  return {
    html: `<section data-faq-section><h2 id="${id}">${title}</h2>${entries}</section>`,
    tocItem: { id, text: title },
  };
}
