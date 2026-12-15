#!/usr/bin/env node
/**
 * 改舊文 SEO 黃金標題 + excerpt。
 * 透過 Firestore REST API PATCH，updateMask 只動 title / excerpt（不碰 content / tags / faqItems）。
 *
 * 用法：
 *   node scripts/update-blog-seo.mjs              # dry-run（只列出要改什麼）
 *   node scripts/update-blog-seo.mjs --apply      # 真的寫入
 *   node scripts/update-blog-seo.mjs <slug> --apply  # 只寫指定 slug
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'

const PROJECT_ID = 'forbidden-beauty'
const API_KEY = 'AIzaSyDrAsh4pLbCebHSogupG8daABhRYdI2prk'
const COLLECTION = 'bob_blog_posts'

// 2026-05-27 起 firestore.rules 收緊：bob_blog_posts 寫入只認 service account / owner。
// 裸 API key PATCH 會 403。改走 firebase CLI 的 owner OAuth token（同 publish-blog.mjs）。
// client_id / secret 是 firebase-tools 公開內建常數（Google 官方文件已公開，非機密）。
const FIREBASE_CLI_CLIENT_ID =
  '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com'
const FIREBASE_CLI_CLIENT_SECRET = 'j9iVZfS8kkCEFUPaAeJV0sAi'

async function getOwnerAccessToken() {
  const cfgPath = `${homedir()}/.config/configstore/firebase-tools.json`
  let refreshToken
  try {
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'))
    refreshToken = cfg?.tokens?.refresh_token
  } catch {
    throw new Error(
      `讀不到 firebase CLI 設定 (${cfgPath})。先跑 \`firebase login\` 登入 Firebase 專案擁有者帳號。`,
    )
  }
  if (!refreshToken)
    throw new Error('firebase CLI 設定缺 refresh_token，請重新 `firebase login`。')

  const body = new URLSearchParams({
    client_id: FIREBASE_CLI_CLIENT_ID,
    client_secret: FIREBASE_CLI_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })
  const res = await fetch('https://www.googleapis.com/oauth2/v4/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const data = await res.json()
  if (!res.ok || !data.access_token)
    throw new Error(`換 access token 失敗: ${JSON.stringify(data)}`)
  return data.access_token
}

// 要改的文章。slug + 新 title + 新 excerpt。
// 改的原則：把「使用者會打進搜尋框的詞」放標題前面。
const updates = [
  {
    // 2026-07-07 CTR 優化：GSC 28 天 69 曝光 0 點擊（query「hermes agent proxy」pos 28）。
    // 舊題「Mac 裝 Hermes Agent 接內網 LLM：踩了 4 個洞才接通」— 關鍵字沒前置。
    slug: 'hermes-agent-mac-install',
    newTitle:
      'Hermes Agent Mac 安裝教學：接內網 LLM proxy 踩了 4 個洞才接通',
    newExcerpt:
      'Hermes Agent 在 Mac 的完整安裝與內網 LLM proxy 接法。hermes -z 跑完 exit 0、stdout 完全空白？根因是 OpenAI-compatible wrapper 缺 4 件事：/v1/models、usage 欄位、SSE streaming 格式、system_fingerprint。本文從 0 安裝 Hermes 到真正接通，每個坑附症狀與修法，最後附完整 wrapper 檢查清單。',
  },
  {
    // 2026-12-04 CTR 優化：GSC 2026-09-03～12-01 共 25 曝光 0 點擊，平均排名 6.7。
    slug: 'ohwx-companion',
    newTitle:
      'musubi-tuner 教學：Windows + RTX 4070 訓練 Wan 2.2 LoRA 的 8 個錯誤與修法',
    newExcerpt:
      'musubi-tuner 在 Windows 訓練 Wan 2.2 i2v LoRA 卡在 step 0、cp950 編碼錯誤、KeyError latents_image？8 個錯誤附根因與修法，加上可直接抄的 .bat——RTX 4070 12GB 實測 960 step、1 小時 28 分跑完。',
  },
  {
    // 2026-12-03 CTR 優化：GSC 2026-09-01～11-30 共 27 曝光 0 點擊，平均排名 4.6（query 匿名化）。
    slug: 'pollinations-free-image-api-no-signup',
    newTitle:
      'Pollinations API 教學：免註冊、免 key 的免費生圖 API，一行 URL 出圖',
    newExcerpt:
      'Pollinations 是開源（MIT）的免費生圖 API：不用註冊、不用 API key，把 prompt 塞進網址、curl 一下就回一張圖。實測同 seed 兩次 md5 相同、傳不存在的 model 不報錯而是靜默 fallback——附 curl 與 Node.js 範例，以及 2025 年起的浮水印政策。',
  },
  {
    // 2026-12-10 CTR 優化：GSC 2026-11-10～12-07 共 2 曝光 0 點擊，平均排名 3.5；歷史 query「ai purple problem」。
    slug: 'ai-frontend-purple-problem-explained',
    newTitle:
      'AI Purple Problem 是什麼？AI 寫的前端為什麼都是紫色漸層（附反 AI 味 prompt）',
    newExcerpt:
      'AI purple problem 指 LLM 寫的前端幾乎都是紫色漸層、Inter 字體加三欄卡片：Tailwind UI 預設的 indigo-500 大量進入訓練資料，模型再往中位數收斂。文內照 Anthropic 的字體、色彩、動畫、空間四個維度拆解，附可直接貼進 CLAUDE.md、.cursorrules、GPT 自訂指令的 system prompt 範本與自我檢查清單。',
  },
  {
    // 2026-12-13 CTR 優化：GSC 2026-11-13～12-10 共 2 曝光 0 點擊，平均排名 5。
    slug: 'ai-caught-cloudflare-dns-lying',
    newTitle:
      'Cloudflare 換 NS 後 1.1.1.1 還查到舊的？用 4 家 DNS resolver 對驗切換有沒有生效',
    newExcerpt:
      '網域 NS 從 Porkbun 切到 Cloudflare 後，dig @1.1.1.1 連續 30 分鐘回舊 NS，同一時間 8.8.8.8、9.9.9.9、208.67.222.222 三家都已回新 NS——切換其實早就生效，是 1.1.1.1 的快取還沒過期。文內附一次打 4 家 resolver 的 dig 迴圈與判讀規則，以及用 dig +trace、直接問權威 NS 確認的做法。',
  },
  {
    // 2026-12-14 CTR 優化：GSC 2026-09-13～12-11 共 30 曝光 0 點擊，平均排名 5。
    slug: 'pyjianyingdraft-python-jianying-automation',
    newTitle:
      'pyJianYingDraft 教學：用 Python 批量生成剪映草稿，先看 4 個版本限制',
    newExcerpt:
      'pyJianYingDraft 是 3.7k star、Apache-2.0 的開源 Python 庫，pip install 後用程式碼排好剪映時間軸、批量產出草稿。模板模式只吃剪映 5.9 以下、批量導出只在 Windows 的剪映 6 以下能跑、Mac 與 Linux 只能生草稿、Python 3.13 會踩依賴雷——動手前先對好版本。',
  },
  {
    slug: 'ollama-cloud-hermes-langchain',
    newTitle:
      'Ollama Cloud 教學：免費跑 Gemma4 31B、接 hermes-agent 與 LangChain，不用 GPU',
    newExcerpt:
      'Ollama Cloud 是 Ollama 官方的雲端推理服務：同一支 ollama CLI 與 API，模型在雲端跑、本機不需要 GPU，Free 方案 0 元，有 5 小時 session 額度與每週上限。我實測 gemma4:31b-cloud，hermes-agent 去掉 .env 註解填 key 就切過去，LangChain 既有專案用 ChatOpenAI 只改 base_url 與 api_key 兩欄。',
  },
]

// 同 slug 可能有多筆 doc（歷史 addDoc 殘留）。build dedup 只留
// 「published=true 且 docId 字典序最小」那筆，patch 別筆會「Firestore 對、線上不變」。
// 所以這裡撈全部同 slug doc → 濾 published → 按 docId asc 取 [0]。
async function queryBySlug(slug) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery?key=${API_KEY}`
  const body = {
    structuredQuery: {
      from: [{ collectionId: COLLECTION }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'slug' },
          op: 'EQUAL',
          value: { stringValue: slug },
        },
      },
    },
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) {
    throw new Error(`Query failed for ${slug}: ${JSON.stringify(data)}`)
  }
  const hits = data
    .filter((d) => d.document)
    .map((d) => d.document)
    .filter((doc) => doc.fields?.published?.booleanValue === true)
    .sort((a, b) => (a.name < b.name ? -1 : 1))
  if (hits.length === 0) return null
  if (hits.length > 1) {
    console.log(
      `  ⚠️  ${slug} 有 ${hits.length} 筆 published doc，patch build winner: ${hits[0].name.split('/').pop()}`,
    )
  }
  return hits[0]
}

async function patchDoc(docName, fields, accessToken) {
  const updateMask = Object.keys(fields)
    .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&')
  const url = `https://firestore.googleapis.com/v1/${docName}?${updateMask}`
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ fields }),
  })
  const data = await res.json()
  if (!res.ok) {
    throw new Error(`PATCH failed: ${JSON.stringify(data)}`)
  }
  return data
}

const apply = process.argv.includes('--apply')

const accessToken = apply ? await getOwnerAccessToken() : null

const onlySlugs = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const targets = onlySlugs.length
  ? updates.filter((u) => onlySlugs.includes(u.slug))
  : updates
if (onlySlugs.length && targets.length !== onlySlugs.length) {
  console.error('No matching slug in updates:', onlySlugs)
  process.exit(1)
}

let anyFail = false
for (const u of targets) {
  console.log(`\n[${u.slug}]`)
  const doc = await queryBySlug(u.slug)
  if (!doc) {
    console.error(`  ⚠️  not found in Firestore`)
    anyFail = true
    continue
  }
  const oldTitle = doc.fields?.title?.stringValue ?? ''
  const oldExcerpt = doc.fields?.excerpt?.stringValue ?? ''
  console.log(`  OLD title:   ${oldTitle}`)
  console.log(`  NEW title:   ${u.newTitle}`)
  console.log(
    `  excerpt: ${oldExcerpt.length} → ${u.newExcerpt.length} chars`,
  )

  if (!apply) {
    console.log(`  (dry-run, 加 --apply 才會真的寫入)`)
    continue
  }

  const fields = {
    title: { stringValue: u.newTitle },
    excerpt: { stringValue: u.newExcerpt },
    updateDate: {
      stringValue: new Date().toISOString().slice(0, 10),
    },
  }
  try {
    await patchDoc(doc.name, fields, accessToken)
    console.log(`  ✅ patched`)
  } catch (err) {
    console.error(`  ❌ ${err.message}`)
    anyFail = true
  }
}

if (!apply) {
  console.log(`\nDry-run 完成。確認 OK 後跑：node scripts/update-blog-seo.mjs --apply`)
}

process.exit(anyFail ? 1 : 0)
