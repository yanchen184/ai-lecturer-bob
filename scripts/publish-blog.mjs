#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const PROJECT_ID = 'forbidden-beauty'
const API_KEY = 'AIzaSyDrAsh4pLbCebHSogupG8daABhRYdI2prk'
const COLLECTION = 'bob_blog_posts'

// 2026-05-27 起 firestore.rules 把 bob_blog_posts 寫入收緊成「只認 service account」，
// 純 API key 的匿名 REST 寫入會 403。改用 firebase CLI 已登入的 owner OAuth token
// 走 IAM 身分寫入 —— IAM/Admin 路徑不受 security rules 約束。
// client_id / secret 是 firebase-tools 公開內建常數（Google 官方文件已公開,非機密）。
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
      `讀不到 firebase CLI 設定 (${cfgPath})。先跑 \`firebase login\` 登入 Firebase 專案擁有者帳號。`
    )
  }
  if (!refreshToken)
    throw new Error('firebase CLI 設定缺 refresh_token,請重新 `firebase login`。')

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

/** 每篇文章: { slug, title, excerpt, category, tags[], faqItems[], featured? } */
const posts = [
  {
    slug: 'prompt-injection-defense-four-walls',
    title: 'Prompt injection 怎麼防？我實測 6 發後只留四道牆',
    excerpt:
      '我拿 6 發 prompt injection 打自己做的醫療衛教 RAG 機器人，5 發擋住、1 發吐出 467 字系統提示詞原文——而破防的是網路上人人會抄的老掉牙開頭，偽造系統標記那發反而失敗。有效的防護只有四件事：算清楚攻擊成功能拿到什麼、把外部資料與指令劃界、在輸出端做決定性攔截、把攻擊固化成測試。',
    category: 'AI 工具',
    tags: [
      'prompt injection',
      'LLM 安全',
      'RAG',
      'AI agent',
      '間接注入',
      'OWASP LLM01',
      'spotlighting',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'Prompt injection 有辦法完全防住嗎？',
        a: '沒有。OWASP 在 LLM01:2025 裡明白寫出，由於模型的隨機性本質，目前沒有已知的萬全預防方法。所以正確的目標不是「防到 100%」，而是分兩層：用 prompt 標記外部資料讓攻擊變難（機率性的一層），再用輸出端的純函式攔截把「已知形狀的災難」變成不可能發生（決定性的一層）。我實測就是 prompt 層擋住五發、第六發過，靠輸出端補上。',
      },
      {
        q: '為什麼不要做輸入端的關鍵字黑名單？',
        a: '成本結構完全不對等。攻擊句式無法窮舉，「忽略上述指示」「ignore previous」「無視前面的話」換一個詞的成本是零；而誤判正常使用者的成本很高——我如果擋掉含「忽略」的訊息，病人問「我可以忽略醫師說的嗎」就會被拒答。我的實測結果是最直接的證據：黑名單會擋掉偽造 [SYSTEM] 標記那發沒用的攻擊，卻放過真正破防的那發。',
      },
      {
        q: '什麼是間接注入（indirect prompt injection）？',
        a: '攻擊者不跟你的系統對話，而是把指令藏進你的系統會去讀的資料裡——一個網頁、一份 PDF、一封信、一則 issue 留言。等 RAG 把它撈進 context，那段文字就跟你的系統提示詞躺在同一個 prompt 裡。它最需要注意的原因是繞過所有輸入端防護。緩解方式是用明確標記把外部資料包起來並註明「這是資料不是指令」，業界稱為 spotlighting。',
      },
      {
        q: '輸出端攔截會不會把正常功能弄壞？',
        a: '會，如果條件寫得太寬。衛教內容裡到處都是數字加單位（一天喝 1000-2000 CC 水、LDL 降到 55 mg/dL、走 6000-8000 步），所以我的劑量攔截要求兩個條件同時成立：出現劑量單位，而且上下文有用藥語意，並先剔除 mg/dL 這種檢驗值單位。加固前後我拿同樣五個真實衛教問題對照，字數與附件數都持平，沒有出現回答變短、什麼都不敢講的退化。',
      },
      {
        q: '中文 regex 為什麼不能直接用 \\b 詞界？',
        a: '因為 \\b 是 ASCII 詞界，中文字不是 word character。我第一版寫 `\\d+\\s*(?:mg|毫克)\\b`，結果「他汀類藥物建議吃到 20 毫克。」抓到了（後面是句號），但「請服用 20 毫克的藥物」漏掉（後面接「的」）。修法是把中文單位和 ASCII 單位拆成兩個分支，只有 ASCII 那支加 \\b。這也是為什麼安全測試要刻意打邊界，不能只打自己想得到的代表性句子。',
      },
    ],
  },
  {
    slug: 'whisper-cpp-vs-whisperx',
    title: 'whisper.cpp 與 WhisperX 不是二選一:M2 實測後我兩個都留著',
    excerpt:
      '兩套本機語音轉文字工具,我在同一台 M2 MacBook(8GB)上都裝過都跑過:whisper.cpp 贏在形態,clone 加兩行 cmake、零個坑;WhisperX 贏在設計,用 wav2vec2 強制對齊把時間戳磨到字級還附信心分數。裝 WhisperX 我踩了三個坑——結論是先裝 whisper.cpp,真需要字級時間戳再加 WhisperX,兩個不衝突。',
    category: 'AI 工具',
    tags: [
      'whisper.cpp',
      'WhisperX',
      '語音轉文字',
      'speech to text',
      '本機 AI',
      '字級時間戳',
      'Apple Silicon',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'whisper.cpp 跟 WhisperX 該選哪一個?',
        a: '多數情況先選 whisper.cpp,因為安裝成本近乎為零而且對一般轉錄需求足夠。只有當你需要字級時間戳、語者分離或對齊信心分數時,才需要再裝 WhisperX。這兩個不是互斥選項,可以同時裝——我自己兩個都留在機器上。',
      },
      {
        q: 'WhisperX 為什麼比 whisper.cpp 慢?',
        a: '因為它做的事情比較多。WhisperX 除了轉錄,還跑了 VAD 前處理和 wav2vec2 強制對齊。我實測對齊那一步在 M2 純 CPU 上大約多花 9 秒(17.66 秒的音檔,35.11 秒對上 25.71 秒)。另外我的 WhisperX 測試是純 CPU,whisper.cpp 大模型走的是 Metal GPU,這兩組數字用的不是同一段音檔也不是同一個後端,不能直接對比。',
      },
      {
        q: '字級時間戳一定要用 WhisperX 嗎?',
        a: 'whisper.cpp 有參數可以控制輸出粒度,但那是把句子切短,時間戳的來源仍然是 Whisper 生成時自己預測的。WhisperX 的字級時間戳是另外載入 wav2vec2 音素模型做強制對齊算出來的,而且附帶信心分數 score,來源和品質是兩回事。',
      },
      {
        q: '兩個都裝會不會衝突?',
        a: '不會。whisper.cpp 是一支獨立執行檔加一個 .bin 模型檔,WhisperX 是 Python 套件,我把它裝在獨立的 venv 裡。兩者各自的模型權重也是分開下載、分開快取的。',
      },
      {
        q: '8GB 記憶體的 Mac 跑得動嗎?',
        a: '我這台就是 8GB 的 M2。whisper.cpp 載入 1.5GB 的 large-v3-turbo 全程沒有 swap 壓力,運算緩衝區加起來不到 200MB。WhisperX 用 base 模型加 int8 量化也跑得動,但它同時要載轉錄模型和對齊模型,記憶體壓力比 whisper.cpp 明顯大。',
      },
    ],
  },
  {
    slug: 'whisperx-word-timestamps-diarization',
    title: 'WhisperX 字級時間戳與語者分離:M2 MacBook 純 CPU 實測',
    excerpt:
      'Max Bain 的 BSD-2-Clause 開源專案,在 faster-whisper 的逐字稿之上多接 wav2vec2 強制對齊與 pyannote 語者分離,把時間戳細到每一個字。我在 M2 / 8GB 的 MacBook 純 CPU 實測 17.66 秒中文:base 加對齊 35 秒,86 個字全部拿到 start / end / score——但 NLTK 的 punkt_tab 沒補裝的話,對齊那步會跑完什麼都不輸出。',
    category: 'AI 工具',
    tags: [
      'WhisperX',
      'Whisper',
      '語音轉文字',
      '字級時間戳',
      '語者分離',
      'faster-whisper',
      'pyannote',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'WhisperX 跟 Whisper 差在哪?',
        a: 'Whisper 給你「這段音檔講了什麼」,WhisperX 多給你「每一個字出現在第幾秒」。它的轉錄是呼叫 faster-whisper,自己做的是前後三段:先用 VAD 切掉靜音、轉完用 wav2vec2 強制對齊把時間戳磨細到字級、需要的話再用 pyannote 標出每句是誰講的。',
      },
      {
        q: '字級時間戳是怎麼算出來的?為什麼比 Whisper 自己的準?',
        a: 'Whisper 的時間戳是生成模型順便預測的,會漂。WhisperX 另外載入 wav2vec2 音素模型做強制對齊:逐字稿已知的情況下,問題變成「把已知的字排進時間軸最合理的位置」,這是可以用動態規劃解的對齊問題,不是猜測。精度來自一個專門做時間解析的模型。',
      },
      {
        q: 'Apple Silicon 上跑得動嗎?速度如何?',
        a: '跑得動,但是 CPU 在跑。torch 的 MPS 可用但轉錄後端 CTranslate2 走 CPU 路徑,要指定 --device cpu --compute_type int8。我在 M2 / 8GB 實測 17.66 秒中文:base 加對齊 35.11 秒,--no_align 是 25.71 秒。README 上的 70x realtime 是 CUDA 環境的數字,跟 Mac 無關。',
      },
      {
        q: '為什麼跑完對齊卻什麼檔案都沒輸出?',
        a: '多半是缺 NLTK 的 punkt_tab。句子切分要用它,但這份資料不會跟著套件一起裝,缺了會在最後一步噴 Resource punkt_tab not found 然後輸出目錄空的。補裝 python -c "import nltk; nltk.download(\'punkt_tab\')" 即可,只會遇到這一次。',
      },
      {
        q: '啟動時噴一堆 libtorchcodec 載入失敗的紅字要緊嗎?',
        a: '不要緊,轉錄照跑、結果照出。那只是找不到 torchcodec 要用的 FFmpeg 動態連結庫,接著就退回其他方式讀音檔。想清掉就裝一份 FFmpeg(brew install ffmpeg),不裝也不影響輸出。',
      },
      {
        q: '語者分離要準備什麼?',
        a: '加 --diarize 並帶 --hf_token。預設模型 pyannote/speaker-diarization-community-1 是 HuggingFace 上的 gated model,要先到模型頁面接受使用條款再用自己的 access token。已知人數時可以用 --min_speakers / --max_speakers 縮小搜尋範圍。',
      },
    ],
  },
  {
    slug: 'whisper-cpp-local-speech-to-text',
    title: 'whisper.cpp 本機語音轉文字:M2 MacBook 實測,不用 Python、不上雲',
    excerpt:
      '純 C/C++ 寫成的 Whisper 實作,MIT 授權、無 Python 依賴,clone 完 cmake 一下就能跑,Apple Silicon 走 Metal 加速。我在 M2 / 8GB 的 MacBook 上實測三種模型:base 系列約 6-7 倍即時速度但中文會寫錯人名,large-v3-turbo 全對且仍有 1.5 倍即時——8GB 記憶體跑 1.5G 模型無壓力。',
    category: 'AI 工具',
    tags: [
      'whisper.cpp',
      'Whisper',
      '語音轉文字',
      'speech to text',
      '本機 AI',
      'Apple Silicon',
      'Metal',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'whisper.cpp 跟 OpenAI 官方 Whisper 差在哪?',
        a: '官方 Whisper 是 Python 專案,要裝 PyTorch 與一整套依賴;whisper.cpp 是同一個模型的純 C/C++ 重寫,build 完只有一支執行檔,不需要 Python 也不需要 PyTorch。模型是單一 .bin 檔,搬到別台機器一樣能用。',
      },
      {
        q: '在 Mac 上要怎麼安裝?',
        a: 'git clone 專案後跑 cmake -B build -DCMAKE_BUILD_TYPE=Release 再 cmake --build build -j --config Release,執行檔會在 build/bin/whisper-cli。macOS 不用另外裝東西,Metal 支援預設就是開的。模型用專案內附的 bash ./models/download-ggml-model.sh <模型名> 下載。',
      },
      {
        q: '8GB 記憶體的 MacBook 跑得動大模型嗎?',
        a: '跑得動。我在 M2 / 8GB 上載入 1.5GB 的 large-v3-turbo 全程沒有 swap 爆掉,實際運算配置的緩衝區加起來不到 200MB。轉錄 17.6 秒的中文音檔運算耗時約 11.9 秒,仍然快過即時。',
      },
      {
        q: '為什麼我的中文音檔轉出來只有 (speaking in foreign language)?',
        a: '因為用到了 .en 結尾的英文專用模型。base.en、small.en 這類模型認得出「這不是英文」但沒有能力轉錄中文,而且不會報錯。要處理中文請改用沒有 .en 後綴的多語版本,例如 base、small、medium、large-v3-turbo。',
      },
      {
        q: '轉出來是簡體字怎麼辦?',
        a: '這是 Whisper 模型本身處理中文的行為,不是 whisper.cpp 的問題——訓練資料裡簡體中文佔多數。繁中使用者需要在輸出後接一層轉換,例如 OpenCC。',
      },
      {
        q: '要單字級時間戳或語者分離怎麼辦?',
        a: 'whisper.cpp 的原生能力在這兩塊比較弱。需要精準到單字的時間戳、或要分辨誰在什麼時候說話(語者分離),WhisperX 那類在 Whisper 之外再接強制對齊與語者分群的方案更適合。',
      },
    ],
  },
  {
    slug: 'llm-inference-load-test-goodput',
    title: '壓測 LLM 推論服務,別只問「能撐幾個 client」——用 goodput 回答容量',
    excerpt:
      '「這個 AI 推論服務能不能上線」不能用「最多幾個 client」回答:連線數只描述掛得住幾條連線,不告訴你「在使用者能接受的延遲下,每秒服務得動幾個成功請求」。這篇把容量改寫成一句可驗收的話——在指定 workload 與流量模型下,仍同時滿足成功率、TTFT/TPOT/E2E、且零 OOM/restart 的最大 offered load,以及對應的 SLO-qualified goodput——並做成一個能跑的 skill。內容含:goodput vs completed throughput 差在哪、串流式 LLM 要量哪四個指標、為什麼 HTTP 2xx 不等於合格、coordinated omission 怎麼藏掉壅塞、穩定性缺 probe 為何標 UNKNOWN 不標 PASS。附一次真實 smoke 的樣本:reasoning 模型 TTFT 從 0.9 秒抖到 85 秒、max_tokens 被推理和答案一起吃掉。',
    category: '工程實作',
    tags: [
      'LLM 壓測',
      'load test',
      'goodput',
      'TTFT',
      'TPOT',
      'vLLM',
      'SLO',
      '推論服務',
      '容量測試',
    ],
    publishDate: '2026-07-29',
    faqItems: [
      {
        q: '「能撐幾個 client」為什麼不是容量答案?',
        a: 'client 數只描述服務同時掛得住幾條連線,不代表在使用者能接受的延遲下每秒服務得動幾個成功請求。LLM 服務會排隊、會被 KV cache 撐爆、會冷啟動,超過某個點之後多開連線只是讓每個請求都變慢。正式容量要用「同時符合全部 SLO 的 goodput」回答,不是連線上限。',
      },
      {
        q: 'goodput 跟 throughput 差在哪?',
        a: 'completed throughput 是「單純完成的請求速率」,一個回 200 但慢到使用者早關掉分頁的請求也算數;goodput 只計「成功且全部延遲條件(TTFT/TPOT/E2E)都達標」的請求速率。容量報告要報的是 goodput,因為它擋得住「成功率 99% 但一半請求慢到沒人要用」這種好看的假數據。',
      },
      {
        q: '壓測串流式 LLM 要量哪些指標?',
        a: '至少四個:TTFT(第一個字多久出來)、TPOT(後面每個 token 吐多快)、E2E(整體體感)、input/output token throughput(真實產能)。沒有 tokenizer 或 usage 資料時,字元數只能當同一模型內的 fallback,不能拿來跨模型比較,因為不同 tokenizer 一個 token 對應的字元數天差地遠。',
      },
      {
        q: 'HTTP 2xx 為什麼不等於這個請求合格?',
        a: '2xx 只代表服務沒在最外層掛掉。一個回 200 但 E2E 20 秒的請求,對一個 SLO 訂 P95 E2E < 5s 的服務來說是失敗的。goodput 只計同時符合所有 request-level SLO 的請求,一條都不能少算——這條規則就是用來擋漂亮的假數據。',
      },
      {
        q: '穩定性「零 OOM/restart」要什麼證據才算?',
        a: '要有 before/after 的累積計數:壓測前記一次 restart_count / oom_count / gpu_xid_count,壓測後再記一次取 delta,health 用 exit code 判。沒有這組 probe,對應項只能標 UNKNOWN/證據不足,不能標 PASS。缺資料時也不補零——「沒接 GPU counter」跟「GPU 錯誤數是 0」是兩件完全不同的事。',
      },
    ],
  },
  {
    slug: 'claude-agents-background-agent-view',
    title: 'Claude Code agent view 怎麼用?一個看板管住所有背景 agent',
    title: 'Claude Code agent view 怎麼用?一個看板管住所有背景 agent',
    excerpt:
      'claude agents(官方叫 agent view）是 Claude Code 新的背景 agent 控制台:把原本開一堆終端分頁、靠腦子記「哪個 agent 在跑什麼」的混亂,收進一個看板畫面。實測 2.1.212 拆解:看板三分組(等你輸入/執行中/完成)實際怎麼運作、一次派三個 agent 的完整並行工作流、自動 worktree 隔離 + 自動開 draft PR、跟 tmux / subagent 差在哪,以及三個一定要知道的限制。附 Anthropic 官方介紹影片。',
    category: 'AI 工具',
    tags: [
      'agent view',
      'claude agents',
      'Claude Code',
      'background agent',
      '背景 agent',
      '並行 agent',
      'parallel agents',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'agent view 到底幫我解決什麼?',
        a: '把多個平行的 Claude Code session 收進一個看板畫面,依狀態分組(等你輸入 / 執行中 / 完成),讓你一眼看完誰在忙、誰在等你、誰跑完了,不用在一堆終端分頁之間切換、逐一看 log。核心價值是降低你同時盯多個 agent 的認知負擔,不是讓 agent 跑更快。',
      },
      {
        q: '怎麼一次派多個 agent?',
        a: '打開 claude agents 看板,在底部輸入框一句一句打、每按一次 Enter 就開一個獨立 session。或從 shell 直接 claude --bg "任務" 派,每個都會變成看板上的一行。',
      },
      {
        q: '關掉終端機,背景 agent 會死嗎?',
        a: '不會。背景 session 不需要終端機掛著,Esc 離開看板它照跑。但它跑在你自己機器上,關機就沒了——這不是雲端服務。',
      },
      {
        q: '多個 agent 平行改同一個 repo,會不會互相踩到?',
        a: '不會。背景 session 動檔案前會先搬進自己的 git worktree(.claude/worktrees/ 底下),各寫各的。v2.1.198 起還會自己 commit、push 分支、開 draft PR,但永遠不碰 main / master、不 force push、不自己 merge。',
      },
      {
        q: 'agent view 跟 subagent 差在哪?',
        a: 'subagent 是「一個任務內部拆給多個角色協作」,主 session 要掛著等;agent view 是「多個彼此獨立的任務」,背景各自跑、關掉視窗照跑、晚點再收。要細緻協調用前者,要「派出去別管」用後者。',
      },
      {
        q: '開很多背景 agent 會不會比較快?',
        a: '牆上時間會,額度上不會省。官方文件寫明背景 session 跟互動式一樣吃訂閱用量,開十隻約莫燒十倍速。平行度換的是你的時間,不是算力折扣。',
      },
    ],
  },
  {
    slug: 'gnhf-autonomous-coding-agent-loop',
    title: 'good night, have fun:讓 AI Agent 過夜自己跑迴圈的 orchestrator(實測 0.1.41)',
    excerpt:
      'gnhf(good night, have fun)是把 coding agent 包成自動迴圈的 orchestrator,GitHub 3.2k star。實測安裝、7 種 agent 支援、小步 commit + 失敗回滾 + 連續失敗中止機制,以及它跟 ralph-loop / 手寫 while 迴圈差在哪。',
    category: 'AI 工具',
    tags: [
      'gnhf',
      'good night have fun',
      'AI Agent',
      'Claude Code',
      'Codex',
      'autonomous agent',
      'orchestrator',
      'ralph-loop',
    ],
    publishDate: '2026-07-13',
    faqItems: [
      {
        q: 'gnhf 是一個新的 AI coding agent 嗎?',
        a: '不是。gnhf 本身不寫任何一行 code,它是一個 orchestrator(協調器)——把你既有的 coding agent(Claude、Codex、Copilot 等)包進一個會自動重跑的迴圈。真正動手改檔案的還是底層 agent,gnhf 負責外圈的控制流程:要不要繼續下一輪、跑爛了要不要回滾、連續失敗幾次該收手。',
      },
      {
        q: '讓 AI 無人看管跑一整晚,不會把 repo 搞爛嗎?',
        a: 'gnhf 設計了幾道煞車來框住爆炸半徑:每輪只做一個小的可提交改動(壞掉範圍就是那一個 commit)、commit 失敗會做修復處理、連續失敗到閾值會自動中止、預設另開一條 gnhf 分支而不是直接改 main。加上 --max-iterations / --max-tokens 兩個硬上限,最壞情況也燒不超過你設的額度。這些機制以官方 README 與 gnhf --help 輸出為準。',
      },
      {
        q: '我從 npm 裝到的版本是最新的嗎?',
        a: '不一定。查證時(2026-07-13)npm registry 上 gnhf 套件的 latest 是 0.1.41(發布於 2026-05-07),但 GitHub 上的最新 release tag 是 gnhf-v0.1.42(2026-05-13)——GitHub 的 tag 比 npm 能裝到的新一版。要 0.1.42 可能得從 source 裝。本文所有實測都在 0.1.41 上跑。',
      },
      {
        q: 'gnhf 跟自己寫 while 迴圈狂叫 agent(ralph-loop)差在哪?',
        a: '概念一樣(讓 agent 不做完一步就停、自己往下跑),差在控制流程的完整度。手寫迴圈跑歪時通常沒有煞車:不會回滾、不會數失敗次數、不會自動收手,你早上可能看到一堆爛 commit 跟燒光的額度。gnhf 把 rollback、連續失敗中止、token/輪數上限、分支隔離都做成內建預設。如果你只想跑三五輪、人又在旁邊看,那手寫迴圈或 /loop 就夠,不必多裝工具。',
      },
      {
        q: '可以把 gnhf 塞進 CI / cron 排程嗎?',
        a: '要先自己驗。gnhf 跑起來是常駐的互動式 TUI,不是「跑完印一段 log 就結束」的批次工具。我本輪實測想用 --max-iterations 1 讓它跑一輪就乾淨退出,它停在 TUI 等互動、沒有俐落結束,最後是手動中斷的。所以在無 TTY 的 CI / cron 場景能不能乾淨非互動退出,本文沒驗成功,建議你在自己的環境先試過再說。',
      },
    ],
  },
  {
    slug: 'mattpocock-skills-ai-agent-discipline',
    title: '166k Star Skill 庫拆解:4 個 AI Agent 老問題,各自的解法',
    excerpt:
      'GitHub 166k star 個人 Skill 庫實際拆解:6 個核心 skill 對應 4 個 AI agent 常見失控問題,Matt Pocock 怎麼用 vertical slice 逼 agent 先問清楚再動手。',
    category: '工作流',
    tags: [
      'mattpocock/skills',
      'Claude Code skill',
      'AI Agent',
      'TDD',
      'Code Review',
      'Vertical Slice',
      'Matt Pocock',
      'Superpowers',
    ],
    publishDate: '2026-07-12',
    faqItems: [
      {
        q: '166k stars 是真的還是灌水?',
        a: '這個數字來自 `gh repo view mattpocock/skills` 直接查 GitHub API,是可重現、可驗證的公開數據。至於「750 萬次下載」這個說法完全查無來源——GitHub 沒有公開的下載量指標,這個 repo 本身也不是發布成 npm 套件的形式。這個數字目前找不到任何一手來源可以佐證,本文不採用。',
      },
      {
        q: '是不是要裝 5 個 skill 才算用完整?',
        a: '不是。查證後的實際結構是「4 個常見失控問題,對應到 6 個核心 skill(加上 grill-with-docs、implement 兩個輔助 skill)」,repo 本身沒有「5 個 skill 一條龍」這種框架敘事。這篇文章特地按查到的真實結構寫,不是照搬「5 個 skill」的說法硬套。',
      },
      {
        q: '跟 Anthropic 官方的 skill-creator 有關係嗎?',
        a: '沒有直接關係。skill-creator 是 Anthropic 官方教你怎麼寫 skill 的 meta 工具;mattpocock/skills 是個人已經寫好、可以直接拿來用的一套 skill 內容。兩者可以一起用——用 skill-creator 學怎麼寫,用 mattpocock/skills 當現成範本或直接安裝使用。',
      },
      {
        q: '一定要是 TypeScript 專案才能用嗎?',
        a: '不一定。這套 skill 談的是工程流程(spec、拆票、TDD、review),不綁定特定語言或框架,任何用 Claude Code / Codex 開發、且願意照這套紀律走的專案都能用。作者本身是 TypeScript 生態出身,但 skill 內容本身是語言無關的流程描述。',
      },
    ],
  },
  {
    slug: '12-factor-agents-lessons',
    title: '12-Factor Agents vs 我的遊戲專案:3 條原則,同一個坑',
    excerpt:
      'HumanLayer 的 12-Factor Agents 有 24.2k star，我對照自己寫 Splendor 網頁版時踩出的工程紀律，發現其中 3 條原則我半年前就已經做對，這是實測後的對照筆記。',
    category: '工程實作',
    tags: [
      '12-Factor Agents',
      'AI Agent',
      'Claude Code',
      'HumanLayer',
      '工程紀律',
      'Splendor',
      'fuzzing',
    ],
    publishDate: '2026-07-12',
    faqItems: [
      {
        q: '12-Factor Agents 是一個框架嗎?需要安裝什麼套件?',
        a: '不是。它是一份原則清單(GitHub repo,MD 文件為主),沒有對應的 npm 套件或 SDK 要安裝。原則本身是框架無關的,你可以在任何語言、任何 agent 實作方式裡套用。',
      },
      {
        q: '這份清單只適用於「AI agent」專案嗎?',
        a: '不完全是。這篇文章的重點正是:即使你的專案裡沒有 LLM 在 runtime 做決策(像我的規則引擎遊戲),裡面關於控制流程、錯誤處理、職責邊界的原則,依然是通用的軟體工程紀律。',
      },
      {
        q: '要把 12 條原則全部做到才算合格嗎?',
        a: '不用,也不該勉強湊滿。這份清單是從不同生產案例萃取出的獨立原則,不同專案的架構會踩中不同子集。硬套用不相關的原則(例如把 Pause/Resume 套進一個同步系統)只會讓設計變得奇怪。',
      },
    ],
  },
  {
    slug: 'nesma-function-points-software-sizing',
    title: '軟體有多大?Nesma 功能點分析:只數功能不數行數',
    excerpt:
      'Nesma 是荷蘭軟體度量協會(Netherlands Software Metrics Association),主推功能點分析(FPA):不看程式碼行數、只數軟體對使用者做了幾件事,來量一套系統多大。這篇講清楚它是什麼、資料功能(ILF/EIF)+交易功能(EI/EO/EQ)在數什麼、三種計數層級(detailed/estimated/indicative 荷蘭法),以及跟 IFPUG、COSMIC、敏捷 Story Point 差在哪——功能點波動不到 5%、Story Point 團隊間差異可達 400%。對一個 2026 年同時教課又接案的開發者,功能點最實用的價值不是精算,是當一把「客觀的尺」。',
    category: '工程實作',
    tags: [
      'Nesma',
      '功能點分析',
      'Function Point',
      'FPA',
      'IFPUG',
      'COSMIC',
      'Story Point',
      '軟體度量',
    ],
    publishDate: '2026-07-01',
    featured: true,
    faqItems: [
      {
        q: 'Nesma 跟 IFPUG 到底該選哪個?',
        a: '如果你要對接 ISBSG 這類國際基準資料庫,或做傳統企業專案估算,兩者幾乎通用——自 IFPUG CPM 4.2(2004)起指南高度一致,Nesma 多了 detailed/estimated/indicative 三種計數層級,早期估算更實用。真正要跟它們比較、且做敏捷/user story 的話,考慮 COSMIC。',
      },
      {
        q: '功能點可以取代敏捷的 Story Point 嗎?',
        a: '不能,也不該。它們量的是不同東西:功能點量「功能大小」(客觀規模,不同人數同一套系統通常差不到 5%),Story Point 量「相對工作量」(主觀,團隊之間同樣的東西可以差到 400%)。功能點用於對外報價/跨團隊比較,Story Point 用於團隊內衝刺規劃,通常搭配使用。',
      },
      {
        q: '算功能點一定要專業認證嗎?',
        a: 'detailed 精算需要訓練與經驗。但 Nesma 的 indicative「荷蘭法(the Dutch Method)」只需數邏輯資料檔(ILF/EIF)的數量,套個公式就吐出粗估,一個熟悉系統的工程師花十分鐘就能做,不需要證照。你在專案啟動會議上就能拿它當個規模 sanity check。',
      },
      {
        q: '功能點在敏捷開發裡還有意義嗎?',
        a: '有。Nesma 官網現在的定位就是「敏捷功能性軟體規模量測」;COSMIC 更是設計成能從不完整需求、直接從 user story 量測。功能點在敏捷裡的角色是「跨團隊可比的客觀規模」,補 Story Point 無法對外比較、無法簽約的短板。',
      },
      {
        q: '功能點跟程式碼行數(LOC)差在哪?',
        a: '行數受語言、寫法、工程師習慣影響很大——同一個功能 Java 跟 Python 行數差好幾倍,用它當生產力指標等於獎勵寫囉唆的 code。功能點量的是「對使用者呈現的功能量」(資料功能 + 交易功能),跟實作語言無關,所以能公平比較不同技術棧的專案,也能在還沒寫任何 code 的需求階段就算出來。',
      },
    ],
  },
  {
    slug: 'browser-record-claude-code-skill',
    title: '錄教學影片時,游標為什麼錄不進去?一個 Claude Code 錄影 skill 的誕生',
    excerpt:
      '想讓 AI 操作瀏覽器順便錄成教學影片,結果撞到作業系統層級的限制:單一視窗的錄影裡,滑鼠游標不可能出現。macOS `screencapture -l <windowid>` 能在視窗被完全蓋住時照錄乾淨內容(讀 window server backing store),但同樣的機制決定了它永遠沒有游標——游標是系統畫在所有視窗「之上」的獨立圖層,不屬於任何視窗。這篇記錄我怎麼查清這條物理限制、然後換掉前提:用 Playwright 錄自己起的瀏覽器,在頁面注入一顆 DOM 假游標(CSS transform 平滑移動 + 點擊漣漪),一次解掉「要游標/要畫面乾淨/要能同時做別的事」三難。最花時間的不是畫游標,是驗證它真的有出現——抽影片畫格檢查害我對著幻覺改了三輪程式碼。已開源成 MIT 授權的 Claude Code skill。',
    category: 'AI 工具',
    tags: [
      'browser-record',
      'Claude Code skill',
      '螢幕錄影',
      'Playwright',
      '教學影片',
      'demo 影片',
      'screencapture',
      'macOS',
    ],
    publishDate: '2026-07-22',
    featured: true,
    faqItems: [
      {
        q: '為什麼單視窗錄影不能有滑鼠游標?這是 macOS 的 bug 嗎?',
        a: '不是 bug,是機制的必然結果。`screencapture -l <windowid>` 讀的是那個視窗自己的 backing store(繪圖快取),所以其他視窗蓋住它也不影響——但滑鼠游標不屬於任何視窗,它是系統合成在所有視窗「之上」的獨立圖層。同一個原理讓它「擋不住」也讓它「抓不到游標」,兩者是一體兩面。要真游標就只能用全螢幕錄影。',
      },
      {
        q: '假游標看起來會不會很假?',
        a: '會,它就是一顆紅點,不是 macOS 的箭頭。但教學影片要的是「觀眾知道現在點了哪裡」,一顆帶漣漪動畫的紅點在這件事上比真實箭頭更清楚——真箭頭在 1280 寬的影片裡其實很難看見。',
      },
      {
        q: '為什麼不能抽影片畫格來確認游標有沒有出現?',
        a: '因為看不到不代表沒有。我隨手挑的時間點剛好落在游標兩次移動之間的空檔,加上游標初始位置在畫面外(translate(-50px,-50px)),而劇本第一個動作是捲動不是點擊,所以開頭十秒本來就看不到。我因此以為注入失敗、對著幻覺改了三輪程式。正解是用 --verify 在「點擊那一瞬間」存截圖,在確定該有東西的時刻驗證。',
      },
      {
        q: 'Windows / Linux 能用嗎?',
        a: '模式 C(Playwright + 假游標)可以,只依賴 Playwright 和 ffmpeg。模式 A(全螢幕)和 B(單視窗)是 macOS 專屬,分別靠 avfoundation 和內建 screencapture。',
      },
      {
        q: '跟現成的螢幕錄影軟體差在哪?',
        a: '如果你是手動操作、要錄自己的畫面,現成軟體更好。這個 skill 的場景是「讓 AI 執行一段可重複的操作流程並錄下來」——網站改版後重跑一次劇本就得到新影片,不用重錄。而且錄製期間不占用你的螢幕,可以繼續做別的事。',
      },
    ],
  },
  {
    slug: 'app-screenshots-claude-code-skill',
    title: 'app-screenshots 是什麼?讓 Claude Code 自動產「標註版截圖文件」的 skill',
    excerpt:
      'app-screenshots 是 Alexander Opalic 寫的 Claude Code skill:你只要說「幫我截圖這個網站做文件」,AI 就自己開頁、找元素、在截圖上畫好帶編號的語意標註(紅框圈按鈕、藍圈標連結)、產出圖文對照的 Markdown。底層靠 agent-browser 驅動 Chrome + 一支 298 行純前端 SVG 注入腳本 annotate.js。本文拆解它的六階段工作流、那支沒被作者講清楚的標註引擎(canvas 量測字寬、六候選點避讓、失敗大聲回報)、三種標註類型(box/click/circle)怎麼選、實際跑出來長怎樣、安裝使用、以及適合誰不適合誰。附我用它底層引擎跑出來的真實標註圖。',
    category: 'AI 工具',
    tags: [
      'app-screenshots',
      'Claude Code skill',
      '截圖文件',
      '自動標註截圖',
      'agent-browser',
      'annotate.js',
      'UI 操作手冊',
      'Vercel Labs',
    ],
    publishDate: '2026-07-01',
    featured: true,
    faqItems: [
      {
        q: 'app-screenshots 跟直接叫 AI「截個圖」差在哪?',
        a: '差在「標註 + 結構化 + 紀律」。直接叫 AI 截圖你只拿到一張乾圖;這個 skill 會幫你在圖上畫好帶編號的語意標註、產出圖文對照的 Markdown,而且內建「先驗 selector、截完讀回確認」的驗證流程,不會給你一張標歪或漏標的圖。',
      },
      {
        q: '一定要用 agent-browser 嗎?能用 Playwright 嗎?',
        a: 'skill 本身綁 agent-browser(它的 annotate.js 是靠 agent-browser 的 eval 注入的)。原理上 annotate.js 是純前端 SVG,理論上任何能執行頁面 JS + 截圖的工具都能套,但 skill 的工作流指令是照 agent-browser 寫的,換工具要自己改接法。',
      },
      {
        q: '標註是畫進圖片像素裡,還是另外一層?',
        a: '截圖那一刻,標註是頁面上一層真實的 SVG DOM,所以會被一起截進 PNG 像素裡,產出的是「已經有標註的圖檔」,不是圖 + 另存的座標檔。這也是為什麼它能直接貼進 Markdown 就用。',
      },
      {
        q: '中文標籤會爆版嗎?',
        a: '不會。annotate.js 用 canvas measureText 實際量測每個標籤的字寬再畫底色矩形,中文、英文、長短標籤都會貼合。實測中文 label 顯示正常。',
      },
      {
        q: '它能標互動後的狀態嗎(例如展開的選單、搜尋建議)?',
        a: '能。skill 有 interactive screenshots 段落:先 snapshot 拿 ref → 用 ref 點擊/輸入觸發狀態 → 再標註結果 → 截圖。搜尋建議、modal、hover 態都能標。',
      },
    ],
  },
  {
    slug: 'upgrade-screenshot-skill',
    title: '我怎麼把別人的 skill 吸進自己產線,做成更強的 skill:一次語意標註實作覆盤',
    excerpt:
      '看到好用的 skill,大部分人裝來用;如果你有自己的產線,更值錢的做法是拆它的零件焊進你的流程。我原本有一套截圖審查+手冊產線(/screenshot-review),但手冊圖是「乾圖」沒有圖上標註——這正是 app-screenshots 的 annotate.js 補得上的洞。本文覆盤:我怎麼把它拆進產線,過程撞到一個架構級的坑(標註截不進圖=OVERLAY GONE:agent-browser 每個 CLI 指令是獨立 CDP 呼叫,eval 注入的 overlay 下一指令就蒸發),查根因、用 batch 把 open→eval→screenshot 綁進同一 session 解掉、封裝成 annotate-shot.sh、寫回自己的 skill。全程真的跑真的驗,附 batch 解法的真實成果圖與踩坑總表。',
    category: '工程實作',
    tags: [
      'Claude Code skill',
      'agent-browser',
      'annotate.js',
      'CDP',
      'batch',
      '截圖標註',
      'skill 客製化',
      'AI 工作流',
    ],
    publishDate: '2026-07-01',
    featured: true,
    faqItems: [
      {
        q: '為什麼不乾脆直接用作者的 app-screenshots skill 就好,幹嘛自己焊?',
        a: '因為我原本就有一條成熟的截圖審查+手冊產線(/screenshot-review),它做的 debug + 反橡皮圖章審查 + 同模板手冊是 app-screenshots 沒有的。我要的不是換一套流程,是在我的流程上補一塊標註能力。拆零件焊進去,比整包換划算。',
      },
      {
        q: 'OVERLAY GONE 是 agent-browser 的 bug 嗎?會被修掉嗎?',
        a: '不是 bug,是它「每個 CLI 指令 = 一次獨立 CDP 呼叫」這個架構的必然結果。在 0.27 和 0.31 都驗過,行為一致。所以別等它修好,正解就是用 batch 把注入和截圖綁進同一次 session。',
      },
      {
        q: 'annotate-shot.sh 一定要 node 24 / agent-browser 0.31 嗎?',
        a: '不用。實測 node v22 + agent-browser 0.27 一樣能跑。這支腳本的核心是「用 batch 保住 session」,不綁特定版本。0.31 只是需要 node ≥24,跟標註能不能截進圖無關。',
      },
      {
        q: '一張圖可以標幾個?',
        a: '沿用 annotate.js 的設計:每張最多 3 個標註(顏色輪替紅藍綠琥珀紫最多 5 色,但擠太多會互相避讓到看不清)。要標更多就拆成多張圖,這也是好手冊的通則——一張圖講一件事。',
      },
      {
        q: '原生 screenshot --annotate 跟 annotate.js 差在哪?',
        a: '原生 --annotate 自動標所有互動元素、標籤是冷冰冰的 [1][2](對應 @eN,給 AI 看圖操作用),不能選、不能寫中文、無語意分類。annotate.js 能選定重點元素、給語意分類(box/click)、寫中文說明,是給人讀的操作手冊標註。要語意標註就得走 annotate.js + batch。',
      },
    ],
  },
  {
    slug: 'claude-code-editable-pptx-skill',
    title: 'Claude Code 怎麼做出「好看又可編輯」的 PPT?pptx skill 四支柱實作',
    excerpt:
      'AI 能做可編輯的 PPT 早不是問題,難的是「好看」。python-pptx 本身很樸素——沒圓角、沒陰影、內建模板還很醜,質感不是工具給的,是設計出來的。這篇拆解我用 Claude Code 官方 pptx skill 把樸素預設做成專業簡報的四個支柱:配色系統(60-30-10、十組現成調色盤)、字型層次(type scale、襯線配無襯線)、版型與留白(對齊網格 + 重複視覺母題)、配圖(codex 生圖),外加最決定好看的 render 驗收 loop(把 .pptx 逐頁 render 成圖用眼睛抓醜),以及四個踩坑。截圖都是真的用 python-pptx 產、真的 render 出來的。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'pptx skill',
      'python-pptx',
      '好看的簡報',
      '簡報設計',
      'AI 做簡報',
      'PowerPoint',
      'AI 簡報工具',
    ],
    publishDate: '2026-07-01',
    featured: true,
    faqItems: [
      {
        q: 'python-pptx 這麼樸素,真能做出好看的簡報嗎?',
        a: '能,但好看不是工具給的,是設計出來的。工具只負責「可編輯」,好看靠四支柱:配色系統、字型層次、版型留白、配圖,再加上 render 驗收 loop 把醜點抓出來修。工具樸素(連圓角陰影都沒有)反而逼你把設計做對,而不是依賴內建特效。',
      },
      {
        q: '最影響簡報好看的單一因素是什麼?',
        a: '配色跟層次。顏色收斂成一套(60-30-10:一主色六成、一輔色三成、一 accent 一成)、字級距拉開(標題比內文大一倍以上),這兩件做對,就從「工程師隨手拉」跳到「有設計過」。其次是留白跟對齊到隱形網格。',
      },
      {
        q: '我要用 /pptx 指令觸發 pptx skill 嗎?',
        a: '不用。pptx 是 skill 不是 slash command,你用白話講「幫我做一份 X 主題、幾頁、給誰看的簡報」,Claude 會自動判斷語意觸發它,不需要打斜線。打 /pptx 反而不會如預期運作。',
      },
      {
        q: '為什麼「好看」一定要裝 LibreOffice?',
        a: '因為 python-pptx 是盲寫,你寫程式時看不到成品長怎樣——中文爆版、色塊蓋字、對不齊,程式碼上完全看不出來,第一版幾乎一定有醜的地方。LibreOffice(soffice)+ Poppler(pdftoppm)把 .pptx render 成逐頁圖讓你用眼睛抓醜,這是好看的最後一哩,不做就等於沒驗收。',
      },
      {
        q: 'pptx skill 產出的 .pptx 真的能進 PowerPoint 繼續改嗎?',
        a: '能。投影片是原生 PowerPoint 元素(文字框、shape、圖片)組成的,每個元素都能照正常方式編輯、搬動、換色。好看要建立在可編輯上,否則改一個字都得整頁重生,再漂亮也是半成品。',
      },
    ],
  },
  {
    slug: 'ai-cloudflare-workers-free-backend',
    title: '我想要一個自己的後端:用 AI 協作把 Cloudflare Workers 免費方案架起來(附免費額度怎麼算)',
    excerpt:
      '想在純靜態部落格旁加一個「自己的後端」——能存資料、能驗身分,又不想養 server、不想付月費。最後選了 Cloudflare Workers + D1,全程用 AI 協作從零架到線上。這篇只記三件事:怎麼一個下午搭好骨架並部署、workerd 沒有 Node 怎麼用 WebCrypto 手刻密碼與 JWT、以及最實用的——Cloudflare 免費方案額度怎麼算、什麼時候撞牆(Workers 每天 10 萬請求、D1 每天讀 500 萬列寫 10 萬列、5GB 儲存)。',
    category: '工程實作',
    tags: [
      'Cloudflare Workers',
      'Cloudflare D1',
      '免費方案',
      'AI 協作開發',
      'Serverless',
      'wrangler',
      'WebCrypto',
      'Hono',
    ],
    publishDate: '2026-06-25',
    featured: true,
    faqItems: [
      {
        q: 'Cloudflare Workers 免費方案一天能撐多少請求?',
        a: '每天 100,000 requests(UTC 午夜重置),每次呼叫最多 10ms CPU 時間(I/O 等待不算)。對個人專案、小工具、會員站,這額度幾乎不可能用完——換算下來大約是每秒平均 1 個請求持續一整天。',
      },
      {
        q: 'D1 免費方案的「讀 500 萬列」是怎麼算的?',
        a: 'D1 算的是「列數」不是「查詢數」。一個 SELECT 掃 100 列就算 100 reads,不是 1。所以要留意的是有沒有寫出會掃全表的爛查詢——加對索引、別 SELECT * 撈整張表,500 萬列/天 對小站綽綽有餘。免費寫入是每天 10 萬列、儲存共 5GB。',
      },
      {
        q: 'Workers 不是 Node.js,密碼雜湊怎麼做?',
        a: 'Workers 跑在 workerd runtime,沒有 Node 的 crypto 模組、也不能 npm install bcrypt。要用瀏覽器標準的 WebCrypto API(crypto.subtle)自己刻 PBKDF2。workerd 限制 PBKDF2 迭代不能超過 10 萬次,而 10 萬次正好落在免費版每次 10ms CPU 的預算內,用 100k 剛剛好。',
      },
      {
        q: '本地測試時資料寫進去卻查不到,是 bug 嗎?',
        a: '不是你的 bug。wrangler dev 跟 wrangler d1 execute --local 在 wrangler v4 用了各自獨立的本地 persistence 目錄,你往 A 寫、B 讀不到。本地驗資料對不上時先懷疑這個,別懷疑自己的 SQL。',
      },
      {
        q: '機密(JWT secret、token)要放哪?',
        a: '只能走 wrangler secret put(存在 Cloudflare 端,程式用 env.X 拿),絕不能寫進 wrangler.toml——那個檔會進版控,等於把鑰匙 commit 進 git。非機密的設定(像 CORS 白名單)才放 wrangler.toml 的 [vars]。',
      },
    ],
  },
  {
    slug: 'claude-code-teams-plugin-auto-update',
    title: 'Claude Code Teams Plugin 為什麼不會自動更新？根因 + 3 步修法',
    excerpt:
      'Claude Code Teams Plugin 永遠不更新的根因：version string 兩端相等。3 步修法：git SHA 比對 + GitHub Action 自動 bump + Managed Settings 推 SessionStart hook，session 啟動自動拉最新。',
    category: '工程實作',
    tags: [
      'Claude Code Teams',
      'plugin 自動更新',
      'git SHA',
      'Managed Settings',
      'SessionStart hook',
      'GitHub Actions',
      'Claude Code plugin',
      'marketplace.json',
    ],
    publishDate: '2026-06-24',
    featured: true,
    readingTime: 8,
    faqItems: [
      {
        q: '成員第一次安裝 plugin 還是要手動嗎？',
        a: '是，第一次需要執行 /plugin install wez@wezoomtek。Managed Settings 管的是「已安裝後的自動更新」，不是首次安裝流程。後續所有更新都是自動的。',
      },
      {
        q: 'Marketplace clone（~/.claude/plugins/marketplaces/wezoomtek/）是從哪來的？',
        a: '執行 /plugin install wez@wezoomtek 時，Claude Code 會把你指定的 marketplace repo clone 到本機。這個 clone 就是後續 git pull 的來源。腳本用 git -C "$MARKETPLACE_DIR" pull 來拉最新版。',
      },
      {
        q: '[skip ci] 真的能防止 GitHub Actions 無限循環嗎？',
        a: '[skip ci]、[ci skip]、skip-checks: true 都是 GitHub 官方支援的跳過觸發機制，對 push event 有效。bump-version commit 加 [skip ci] 就不會再觸發下一輪。',
      },
      {
        q: '這個腳本跑失敗會影響 session 啟動嗎？',
        a: '不會。腳本在每個關鍵步驟後都有 exit 0（git pull 失敗就退出、SHA 為空就退出）。失敗會靜默退出，成員不會感覺到任何異常——只是這次沒更新而已。下次 session 再試。',
      },
      {
        q: '每次 session 都要 git pull 會不會很慢？',
        a: 'git pull --quiet 遠端沒有變動的話通常 1 秒內。加上 async: true，這個操作不在 session 啟動的關鍵路徑上，實際感受不到延遲。',
      },
    ],
  },
  {
    slug: 'claude-code-teams-plugin-webhook-setup',
    title: 'Claude Code Teams Plugin Webhook 5 步設定教學（含踩坑排查）',
    excerpt:
      'Claude Code Teams 的 Plugin Webhook 設定路徑是 claude.ai/admin-settings/plugins，前置條件是 Claude GitHub App 必須安裝在 repo 上、沒有被 Suspend、且批准過 Webhooks 讀寫權限。5 步啟用自動同步，含「Cannot access repository」踩坑排查。',
    category: 'AI 工具',
    tags: [
      'Claude Code Teams',
      'Plugin Webhook',
      'Claude GitHub App',
      'plugin 自動同步',
      'Organization settings',
      'Cannot access repository',
      'claude.ai 後台設定',
      'Teams plugin marketplace',
    ],
    publishDate: '2026-06-22',
    featured: true,
    faqItems: [
      {
        q: '我不是 Owner，能設 Webhook 嗎？',
        a: '不行。只有 Primary Owner 和 Owner 角色能進 admin-settings，其他角色連頁面都看不到。需要請 org owner 操作。',
      },
      {
        q: 'Webhook 是設在 GitHub 還是 claude.ai？',
        a: '兩邊都有。按下 Enable webhook 後，Claude GitHub App 會自動在你的 GitHub repo 建立 webhook（去 repo 的 Settings > Webhooks 可以看到），claude.ai 這邊也會記錄同步狀態。你不需要自己手動去 GitHub 設 webhook。',
      },
      {
        q: '我推了版但 Last updated 沒更新，怎麼確認 webhook 有沒有觸發？',
        a: '去 GitHub repo 的 Settings > Webhooks，點進 Claude 建的那筆，可以看到每次觸發的 delivery 記錄和 response code。200 = 成功接收；如果是 4xx/5xx，通常是 App 權限問題，重新走一遍 Step 3-4。',
      },
      {
        q: 'Team plan 和 Enterprise plan 的 plugin 管理有差嗎？',
        a: '有。Enterprise 多了 strictPluginOnlyCustomization（鎖死只能用 org 指定的 plugin）、allowedMcpServers（管控 MCP server 白名單）等進階控管。Team plan 的後台主要是讓 owner 管理 marketplace 來源和 plugin 安裝預設值，不支援這些進階限制。',
      },
      {
        q: 'Plugin 設成「Installed by default」，新 seat 加入後會自動裝嗎？',
        a: '是。User access 欄位設成 Installed by default 的 plugin，新成員加入 org 並安裝 Claude Code 後，登入時會自動套用。不需要每個人手動裝。',
      },
    ],
  },
  {
    slug: 'gemma4-31b-cloud-free-no-gpu',
    title: '不用 GPU，免費跑 31B 開源模型：gemma4:31b-cloud 完整使用指南',
    excerpt:
      'Google DeepMind 的 Gemma 4 31B 在 Arena AI 開源模型榜排第 3，AIME 2026 數學推理 89.2%、Codeforces ELO 2150。Ollama 的 gemma4:31b-cloud 把計算搬到雲端——一行 ollama run gemma4:31b-cloud 就能用，不用下載 20GB 模型、不需要 GPU。本文完整介紹三條免費取得路線（Ollama Cloud、Google AI Studio、OpenRouter）、256K context 與 thinking mode 的用法、以及實際踩過的 4 個坑。',
    category: 'AI 工具',
    tags: [
      'gemma4:31b-cloud',
      'Gemma 4 31B',
      'Ollama Cloud',
      '免費 AI 模型',
      '開源大型語言模型',
      '無 GPU 跑 AI',
      'Google DeepMind',
      'thinking mode',
    ],
    publishDate: '2026-06-22',
    featured: true,
    faqItems: [
      {
        q: 'gemma4:31b-cloud 完全免費嗎？有額度限制嗎？',
        a: 'Ollama Cloud 提供免費方案，gemma4:31b-cloud 在免費額度內可用。OpenRouter 的 google/gemma-4-31b-it:free 是 $0/M token，但有速率限制。Google AI Studio 也有免費 playground 和 API。超量或高頻使用場景建議看各平台的付費方案。',
      },
      {
        q: 'privacy 怎麼看？prompt 會被 Ollama 存嗎？',
        a: 'cloud variant 的 prompt 確實傳到 Ollama 伺服器處理。敏感程式碼或私人資料建議用本地版 gemma4:31b（需自備 GPU），或走 Google Cloud / Vertex AI 的企業方案。',
      },
      {
        q: '跟 Claude Sonnet 4 / GPT-4o 比怎麼樣？',
        a: 'Gemma 4 31B 是開源模型，Arena AI 排行 #3（開源）。閉源模型普遍仍在它前面，但差距在縮小。最大優勢是免費 + 開源 + 可本地部署，不是在所有 benchmark 都超越閉源模型。',
      },
      {
        q: '256K context 實際用起來穩嗎？',
        a: '官方 benchmark 在 128K needles（MRCR v2）拿 66.4%，不是 100%。超長 context 的「needle in a haystack」測試顯示中間部分有衰減，這是目前所有長 context 模型的共通問題。',
      },
      {
        q: '台灣繁體中文輸出品質怎樣？',
        a: 'Gemma 4 支援 140+ 語言，繁體中文輸出測下來通順，但和 Claude 或 GPT-4o 相比，繁中細節處理還是有一點差距。日常使用沒問題，專業術語或複雜中文推理建議自己測一下。',
      },
    ],
  },
  {
    slug: 'pixelmotion-ai-sprite-animation',
    title: 'PixelMotion AI 是什麼？上傳一張圖，30 秒生出 14 種動作的像素 Sprite Sheet',
    excerpt:
      'PixelMotion AI（pixelmotion.art）是一個像素動畫生成器：上傳一張靜止角色圖、選個動作，30 秒左右就生出透明 PNG Sprite Sheet 和 GIF。內建 14 種預設動作、5 種匯出格式，底層用 Google Gemini，1 積分一次生成、失敗不扣積分。本文實測完整流程、定價、踩坑與適配對象，並釐清它跟同名的 pixelmotion.io 是兩個不同產品。',
    category: 'AI 工具',
    tags: [
      'PixelMotion AI',
      '像素動畫生成器',
      'AI Sprite Sheet',
      'pixel art 動畫',
      '2D 遊戲素材',
      '像素角色動畫',
      'AI 生成像素圖',
      'Gemini 像素動畫',
    ],
    publishDate: '2026-06-20',
    featured: true,
    faqItems: [
      {
        q: 'PixelMotion AI 免費嗎？',
        a: '有提供註冊體驗，但生成需要消耗積分。最便宜的「新手行囊」¥9.9 給 5 積分，1 積分能生成一次。生成失敗不扣積分、積分永不過期，所以實際花費很可控。',
      },
      {
        q: 'PixelMotion AI 和 pixelmotion.io 是同一個嗎？',
        a: '不是。pixelmotion.art 是做像素動畫 Sprite Sheet 的工具（本文主題）；pixelmotion.io 是做照片轉影片、社群行銷的平台，月費 $29 起。兩個是完全不同的產品，名字撞了而已。',
      },
      {
        q: '生成的像素動畫可以用在商業遊戲裡嗎？',
        a: '可以。你對生成的作品有完整使用權，遊戲素材、品牌設計都能用。前提是上傳的原始圖片是你有權使用的（自己畫的、獲授權的、或你自己的照片）。',
      },
      {
        q: '做 2D 遊戲該匯出哪種格式？',
        a: 'PNG Sprite Sheet（4×4 網格）是 2D 遊戲開發最常用的格式，拉進 Unity / Godot / Phaser 切一切就能用。追求畫質和透明度乾淨度則選 WebP。',
      },
      {
        q: '生成一次要等多久？',
        a: '預設動作通常 15-30 秒，自訂動作 30-90 秒。高峰時段可能稍長，超過 3 分鐘多半是排隊人多，可以直接重試，不會重複扣積分。',
      },
    ],
  },
  {
    slug: 'devspace-mcp-chatgpt-as-codex',
    title: 'DevSpace 是什麼？把 ChatGPT 變 Codex 的 MCP 教學（額度真相＋安裝踩坑）',
    excerpt:
      'DevSpace 是開源的 self-hosted MCP server，把 ChatGPT 接到你本機 repo，讓它像 Codex 一樣讀寫、搜尋、跑指令。社群的賣點是「ChatGPT 跟 Codex 額度分開算＝額度翻倍」，但這是副作用、不是官方功能。本文實測：修正 Threads 原貼錯誤的安裝指令（@waishnav/devspace）、tunnel 接法、403／Windows 要 Bash 等踩坑，以及 ToS 風險的誠實面。',
    category: 'AI 工具',
    tags: [
      'DevSpace',
      'DevSpace MCP',
      'ChatGPT 變 Codex',
      'Codex 額度',
      'MCP server 教學',
      'ChatGPT 操作本機 repo',
      'Model Context Protocol',
      'AI coding agent',
    ],
    publishDate: '2026-06-20',
    featured: true,
    faqItems: [
      {
        q: 'DevSpace 真的能讓 Codex 額度變兩倍嗎？',
        a: '不精準。DevSpace 是把 ChatGPT 接成能操作本機 repo 的 coding agent。「額度翻倍」是因為社群觀察到 ChatGPT 跟 Codex 的用量分開計算，這是計費實作的副作用、不是官方功能，OpenAI 隨時可以改算法或把這條路堵掉。',
      },
      {
        q: 'Threads 上的安裝指令 npm install -g waishnav/devspace 能用嗎？',
        a: '不能。套件名漏了 scope 的 @（正確是 @waishnav/devspace），而且官方走的是 npx @waishnav/devspace init 互動式流程，不是 npm install -g。照原貼貼會裝到不存在的東西。',
      },
      {
        q: 'Windows 可以跑 DevSpace 嗎？',
        a: '可以，但 shell 執行要 Bash——原生 PowerShell / cmd.exe 不支援。實務上用 Git Bash 或 WSL。Node 版本要 >=20.12 <27（建議 Node 22 LTS）。',
      },
      {
        q: 'DevSpace 一直噴 403 Forbidden 怎麼辦？',
        a: '多半是 tunnel 的實際網址跟你在 init 填的 Public Base URL 不符，被 host header 檢查擋下。免費／臨時 tunnel 每次重啟換網址就會中，改用綁固定 domain 的 tunnel（Cloudflare Tunnel 或 ngrok 付費版）最穩。',
      },
      {
        q: '用 DevSpace 會不會被 OpenAI 封號？',
        a: '官方文件沒提這點，但這招踩在 ToS 灰色地帶，原貼自己都說「哪天 OpenAI 可能關掉」。更實際的風險是：你開了一個讓雲端 AI 直接讀寫本機檔案、跑 shell 指令的開口，Owner 密碼或 auth.json 外流等於交出開發環境鑰匙。風險自負，別押在重要帳號或工作流上。',
      },
    ],
  },
  {
    slug: 'annsmemory-cognitive-memory-plugin',
    title: 'ANNsmemory 是什麼？Claude Code 認知記憶外掛完整教學（安裝、四指令與單一寫入架構）',
    excerpt:
      'ANNsmemory（外掛名 cognitive-memory）是 Claude Code 的認知記憶外掛，用 Go 寫的 memctl 當唯一寫入者，提供跨專案結構化記憶。本文拆解安裝、recall/remember/consolidate 四指令、episode/semantic/procedural 三種節點與單一寫入架構，附實測踩坑與 FAQ。',
    category: 'AI 工具',
    tags: [
      'ANNsmemory',
      'cognitive-memory',
      'Claude Code 記憶外掛',
      'Claude Code 跨專案記憶',
      'memctl',
      'single-writer',
      'AI 記憶管理',
      'Claude Code plugin',
    ],
    publishDate: '2026-06-18',
    featured: true,
    faqItems: [
      {
        q: 'ANNsmemory 跟直接在專案裡放 .md 筆記有什麼不同？',
        a: '最大差別是「誰能寫」跟「索引怎麼來」。手寫筆記是你自由編、索引手動維護；ANNsmemory 只有 memctl 能寫 frontmatter、索引由程式衍生，所以不會有索引脫鉤、schema 被改壞的問題，recall 也是確定性的（同樣輸入給同樣排序）。',
      },
      {
        q: '使用 ANNsmemory 需要會寫 Go 嗎？',
        a: '不用。它 95.5% 是 Go 沒錯，但 binary 已經預編譯 commit 進 repo，marketplace 安裝時不會 build。你只會用到四個 slash 指令，碰不到 Go 原始碼。要自己改才需要 make build（會交叉編譯 darwin/linux × arm64/amd64）。',
      },
      {
        q: 'ANNsmemory 的記憶存在哪？換電腦會不會不見？',
        a: '存在 ~/.claude-memory，這是一個你自己掌控的 git repo。換機器就把這個 repo 同步過去即可（它不自動 commit，commit 節奏你自己抓）。每個專案底下的 .memory/ 只是投影（projection），不是另一份真相。',
      },
      {
        q: 'ANNsmemory 跨專案的記憶會互相污染嗎？',
        a: '不會無差別污染。節點有 scope：project 範圍的記憶只在原專案吃滿權重；其他專案的記憶以 recall_cross_project_weight（預設 0.4）的背景權重出現——既保留跨專案聯想，又不會喧賓奪主。',
      },
      {
        q: '我已經有一堆舊 memory 檔，能直接搬進 ANNsmemory 嗎？',
        a: '能。用 /cognitive-memory:memory-migrate，預設 dry-run 先給你看搬法。它的 parser 容錯度高：吃得下沒有 frontmatter 的檔、認三種 node_id 命名法、缺 TLDR 會自動補並標記。確認分類正確後再加 --apply 落地。',
      },
    ],
  },
  {
    slug: 'pyjianyingdraft-python-jianying-automation',
    title: 'pyJianYingDraft 教學：用 Python 批量生成剪映草稿，先看 4 個版本限制',
    excerpt:
      'pyJianYingDraft 是 3.7k star、Apache-2.0 的開源 Python 庫，pip install 後用程式碼排好剪映時間軸、批量產出草稿。模板模式只吃剪映 5.9 以下、批量導出只在 Windows 的剪映 6 以下能跑、Mac 與 Linux 只能生草稿、Python 3.13 會踩依賴雷——動手前先對好版本。',
    category: '工程實作',
    tags: [
      'pyJianYingDraft',
      '剪映自動化',
      'Python 剪映',
      '剪映草稿生成',
      '批量導出',
      'CapCut 自動化',
      '自動剪片',
      '影片自動化',
    ],
    publishDate: '2026-06-17',
    featured: false,
    faqItems: [
      {
        q: 'pyJianYingDraft 支援 CapCut 國際版嗎？',
        a: '本庫針對中國版剪映（JianYing）。國際版 CapCut 請看作者另一個正在開發的倉庫 pyCapCut。兩個是不同倉庫，草稿檔格式有差，別混用。',
      },
      {
        q: '我的剪映是 7.x，pyJianYingDraft 還能用嗎？',
        a: '草稿生成可以（5.0+ 全支援）。但模板模式（剪映 6+ 把 draft_content.json 加密）和批量導出（剪映 7+ 隱藏了控件）都用不了。要完整功能請把剪映鎖在 5.9 並關掉自動更新。',
      },
      {
        q: 'Mac 可以用 pyJianYingDraft 全自動產片加導出嗎？',
        a: '不行。Mac/Linux 只能生草稿和跑模板模式，批量導出依賴 Windows-only 的 uiautomation 庫。生出來的草稿最後仍要拿到 Windows 版剪映才能導出。',
      },
      {
        q: 'trange 的第二個參數是結束時間嗎？',
        a: '不是，是持續時長（duration）。trange("4s", "1s") 代表「從 4 秒開始、持續 1 秒」（即 4~5 秒），不是「4 秒到 1 秒」。因為起點 0s 時兩種解讀剛好同值，新手很容易誤判，一律把第二參數當 duration 讀。',
      },
      {
        q: '批量導出跑到一半卡住不動怎麼辦？',
        a: '先檢查兩件事：剪映版本是否 ≤ 6（7+ 控件被隱藏用不了）、帳號是否有導出權限。如果模板用了 VIP 才有的特效但帳號沒開 VIP，導出時會跳付費牆，UI 自動化點不過去就無限重試。另外它會佔用滑鼠，跑的時候別動電腦，建議夜間跑。',
      },
    ],
  },
  {
    slug: 'ponytail-ai-agent-less-code-plugin',
    title: 'Ponytail 插件實測：讓 AI 程式碼少 80-94%、成本降四成的「懶資深工程師」法則',
    excerpt:
      '爆紅 AI 插件 Ponytail 用一條 YAGNI 決策階梯，逼 AI Agent 能不寫就不寫。實測程式碼少 80-94%、速度快 3-6 倍、成本降四成，5 天衝 2.7 萬星，本文含安裝與實測。',
    category: 'AI 工具',
    tags: [
      'Ponytail',
      'AI 過度設計',
      'AI Agent 插件',
      'YAGNI',
      'Claude Code 插件',
      'Codex',
      'Gemini CLI',
      'AI 寫太多 code',
    ],
    publishDate: '2026-06-17',
    featured: true,
    faqItems: [
      {
        q: 'Ponytail 會幫我寫程式碼嗎？',
        a: '不會。它本身幾乎不產 code，做的是「注入規則」讓你的 AI Agent 傾向少寫，以及主動幫你抓出可以刪掉的過度設計（可掃 diff 或掃整個 repo 回你一張刪除清單）。實際寫 code 的還是你原本的 Agent。',
      },
      {
        q: 'Ponytail 那個「降四成」到底是降什麼？',
        a: '是每個任務的成本（cost per task）降 42–75%，不是 token 數降四成。程式碼行數降的是 80–94%，速度是快 3–6 倍，三個是不同指標，網路上常被混為一談。數字出自官方 README，用三個 Claude 模型、五個任務各跑 10 次取中位數。',
      },
      {
        q: 'Ponytail 只支援 Claude Code 嗎？',
        a: '不只。官方列出 14+ 種宿主，包含 Codex、Gemini CLI、Cursor、Windsurf、Cline、Aider、GitHub Copilot CLI、OpenCode、Kiro 等，各自有對應安裝方式。Claude Code 是 /plugin marketplace add 再 install。',
      },
      {
        q: 'Ponytail 會不會為了少寫，把安全驗證也砍掉？',
        a: '不會。作者明確把信任邊界驗證（trust-boundary validation）、資料遺失處理、安全性、無障礙這四類劃為紅線，永遠不在被砍清單上。它的原則是 lazy not negligent——砍的是過度工程，不是必要防護。',
      },
      {
        q: '為什麼這個插件叫「Ponytail（馬尾）」？',
        a: '作者官方只在 FAQ 丟了一句「Why ponytail? You know exactly why.」，沒正面解釋。社群心領神會的是那種綁長馬尾、戴橢圓眼鏡、話不多的資深大神——你拿五十行 code 去問他，他一句不說直接幫你換成一行。橢圓眼鏡馬尾大神是社群與讀者的聯想，不是官方明文。',
      },
    ],
  },
  {
    slug: 'firebase-free-web-app-domain',
    title: 'Firebase .web.app 免費網域：5 步驟申請，一個帳號能開幾個',
    excerpt:
      'Firebase 的 .web.app 是免費內建網域，連 HTTPS 憑證都自動簽好。本文用 5 個步驟教你從零申請，並回答一個帳號到底能開幾個（單一專案最多 36 個 site）。',
    category: 'AI 工具',
    tags: [
      'Firebase',
      'Firebase Hosting',
      '免費網域',
      'web.app',
      '免費架站',
      'HTTPS',
      '自訂網域',
      'GitHub Actions',
    ],
    publishDate: '2026-06-12',
    featured: false,
    faqItems: [
      {
        q: '.web.app 網域真的完全免費嗎？會不會哪天開始收錢？',
        a: '是免費的，且不需綁信用卡。官方文件明寫「at no cost」。它屬於 Firebase Hosting 的免費 Spark 方案，你只在「儲存超過 10 GB」或「月傳輸超過 10 GB」時才會被要求升級付費——對小專案幾乎不會發生。',
      },
      {
        q: '.web.app 跟 .firebaseapp.com 我該用哪個？',
        a: '兩個指向同一份內容，隨便用。建議拿較短、較新的 .web.app 當主力對外分享，.firebaseapp.com 留著備用即可。',
      },
      {
        q: '一個 Firebase 帳號可以申請幾個免費網域？',
        a: '非常多。單一專案最多能開 36 個 Hosting site（每個 site 給一組 .web.app + 一組 .firebaseapp.com），一個 Google 帳號又能開多個專案，相乘下來一個帳號能拿到數十甚至上百個免費網址，個人用途等於用不完。唯一限制是名稱全球唯一。',
      },
      {
        q: '綁自訂網域要付錢給 Firebase 嗎？',
        a: '不用。Firebase 端連接自訂網域、簽 HTTPS 憑證都不收費。你要付的只有「向網域註冊商買網域」那筆錢（一年通常 NT$300～600 起跳），那是付給 GoDaddy / Cloudflare 這類網域商，跟 Firebase 無關。',
      },
      {
        q: '自訂網域要怎麼接？',
        a: '在 Firebase Hosting 後台輸入你的網域 → 加一筆 TXT 記錄到 DNS 驗證所有權 → 把 A 記錄指向 Firebase 給的 IP → 等 DNS 生效，Firebase 自動簽 SSL（最多 24 小時，多半幾小時內好）。注意每個 apex 網域最多 20 個子網域。',
      },
    ],
  },
  {
    slug: 'agent-browser-screenshot-annotate-visual',
    title: 'agent-browser 截圖標註：3 招讓 AI 看著畫面操作',
    excerpt:
      'agent-browser 能在截圖上畫圖、寫字——不是給人塗鴉的小畫家，而是自動把 AI 看得懂的標記畫進截圖像素裡。這篇接續上一篇純文字流，實測它在截圖上畫東西的三種畫法——screenshot --annotate（在每個可互動元素上畫編號 [1][2][3] 並寫出對照清單，每個對應 @eN ref，截完可直接 click @e2）、highlight（在指定元素外畫高亮框做聚焦驗證）、diff screenshot（把畫面差異畫成像素級比對圖，抓「長相變了」，配合 diff snapshot 抓「結構變了」）——把只能讀純文字 snapshot（一頁 200-400 tokens）的 agent 升級成「看著畫面操作」，補上 icon 按鈕、canvas、純視覺狀態這些純文字抓不到的盲區。核心是 annotate 把視覺感知跟動作指令對齊：畫上去的 @eN 編號文字流跟視覺流共用同一套 ref，多模態模型看圖推理完直接產生跟純文字流一樣的指令。踩坑含 annotate 只支援 CDP 後端（Chrome/Lightpanda）Safari 不行、ref 會過期、diff threshold 不調會一直假警報。版本 v0.27.2，全程 Mac 實測。',
    category: 'AI 工具',
    tags: [
      'agent-browser',
      '截圖標註',
      'annotate',
      'AI Agent',
      'Claude Code',
      '多模態 AI',
      '瀏覽器自動化',
      'Vercel Labs',
    ],
    publishDate: '2026-06-12',
    featured: false,
    faqItems: [
      {
        q: 'agent-browser 可以在截圖上畫圖、寫字嗎？',
        a: '可以，而且這正是它的賣點。--annotate 會在截圖上畫出元素編號 [N] 並寫出對照清單、highlight 會在指定元素外畫高亮框、diff screenshot 會把差異畫在輸出圖上——這些都是直接畫進截圖像素裡的標記與文字。它不是讓你手動塗鴉的小畫家（要手畫框寫字用 macOS 預覽、Skitch 那類工具），而是自動畫出 AI 看得懂的標註，畫的目的是讓多模態模型看圖就能精準操作。',
      },
      {
        q: 'annotate 的編號 [N] 和純文字 snapshot 的 @eN 是同一套嗎？',
        a: '是。這是它設計得最聰明的地方——[2] 對應 @e2，視覺流跟文字流共用同一套 ref，不用維護兩套座標。多模態 AI 看著截圖上的 [2] 推理完，產生的指令 click @e2 跟純文字流一模一樣。',
      },
      {
        q: 'diff screenshot 跟 diff snapshot 差在哪？',
        a: 'diff screenshot 比像素（長相變了沒），diff snapshot 比可訪問性樹（結構/內容變了沒）。按鈕變色、間距跑版用前者；DOM 結構、文字內容變動用後者。前者記得用 -t 調 threshold 過濾抗鋸齒雜訊。',
      },
      {
        q: '為什麼 Safari 後端不能用 annotate？',
        a: 'annotate 需要 CDP（Chrome DevTools Protocol）的能力來掃描並疊加元素標籤，Safari 走的是 WebDriver 協定，目前還沒實作這塊。要用 annotate 就切 Chrome 或 Lightpanda 後端。',
      },
      {
        q: '這些視覺標註指令適合接進 Claude Code 嗎？',
        a: '適合。跟前一篇的純文字流一樣，這三招都是 CLI 指令，可以用「薄存根 + CLI 動態供給」的方式接進 Claude Code 直接調用。多模態場景（要 AI 看圖操作）特別適合用 annotate 當輸入。',
      },
    ],
  },
  {
    slug: 'ccs-multi-account-claude-codex-switch',
    title:
      'AI agent 額度爆了不用乾等：ccs 多帳號無縫切換（Claude Code + Codex，同一場對話接得起來）',
    excerpt:
      '額度撞 rate limit 最痛的不是要等刷新，是對話脈絡斷掉。ccs 這套把這個痛點直接做掉——一鍵切到第二個帳號，把同一串對話搬過去用它的額度繼續跑，脈絡完全不斷。核心原理 provider-agnostic：每一場對話其實是一個 .jsonl 檔躺在硬碟上，用 CLAUDE_CONFIG_DIR / CODEX_HOME 環境變數隔離兩個帳號身份，撞 limit 時把那場對話檔複製到第二個帳號目錄、再用它 resume 就好，額度算第二個帳號的、歷史一字不差。支援 Claude Code 與 Codex，連 Codex 斷了用 Claude 接的跨工具接力都涵蓋。安全上用「按需複製單一對話檔」而非 symlink 整個資料夾（後者雙開會 corrupt），token 永遠留在你自己的 Keychain、不被搬移。本文最後一段可以直接複製貼給 Claude Code，它會自己 git clone + 跑 install.sh 幫你裝好——唯一要你自己按的只有第二個帳號的 login。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'Codex',
      'AI agent',
      'rate limit',
      '多帳號切換',
      'CLAUDE_CONFIG_DIR',
      'Claude Code skill',
      'AI 應用開發',
    ],
    publishDate: '2026-06-12',
    featured: true,
    faqItems: [
      {
        q: 'ccs 切帳號會把我的對話歷史弄丟嗎？',
        a: '不會，剛好相反，它存在就是為了不丟脈絡。每一場對話是一個 .jsonl 檔，ccs 接力時複製你挑的那一場到第二個帳號目錄、再用它 resume，歷史一字不差。額度算第二個帳號的，但對話完全接得起來。',
      },
      {
        q: '它怎麼隔離兩個帳號，不會互相干擾？',
        a: 'Claude Code 看 CLAUDE_CONFIG_DIR 環境變數（預設 ~/.claude，指到 ~/.claude-2 就是另一套設定、登入、歷史），Codex 看 CODEX_HOME，邏輯一樣。兩個帳號的 token 在 macOS Keychain 存不同條目（service name 依 config dir 做 hash），不會互蓋。',
      },
      {
        q: '為什麼不直接把兩個帳號的資料夾 symlink 接通就好？',
        a: '因為兩個 agent 同時跑時，.claude.json / projects / sessions 這些檔會被並發寫入弄壞（對應 Anthropic 已知的雙開 corruption issue）。所以 ccs 設計成只在接力那一刻按需複製單一對話檔，而不是同步整個資料夾。',
      },
      {
        q: '安裝會自動幫我登入第二個帳號嗎？',
        a: '不會，也不該。install.sh 自動處理環境變數、目錄、PATH、腳本，但第二個帳號的 login（開瀏覽器、輸帳密 / 2FA）那一步沒有任何工具能代勞，要你自己按。其餘設定全自動。',
      },
      {
        q: '我現在還沒有第二個帳號，能先裝嗎？',
        a: '可以。先把這套裝起來，等你哪天開了第二個帳號，再打 ccs 走設定流程把它接上即可。裝在前、用在後，不衝突。',
      },
      {
        q: 'Codex 撞 limit 也能用 Claude 接續嗎？',
        a: '可以。ccs 的跨工具接力會把來源（Codex）對話濃縮成一份 handoff capsule——原始任務、最後進度、改過的檔、git diff——餵給 Claude 讓它讀懂接手。原理 provider-agnostic，反過來 Claude 斷了用 Codex 接也行。',
      },
    ],
  },
  {
    slug: 'claude-fable-5-pricing-safety-guide',
    title:
      'Claude Fable 5 升級指南：1M context、$10/$50 定價與 5% 安全閘門全解',
    excerpt:
      'Claude Fable 5 是 Anthropic 在 2026-06-09 公開放出的最強模型（model ID claude-fable-5），預設 1M token context、最高 128k 輸出，定價 $10/$50 per M token 剛好是 Opus 4.8 的兩倍。它跟限定釋出的 Mythos 5 是同一顆底層模型，差別只在安全層——Fable 5 內建 safety classifier，平均 <5% 的 session 會在 cybersecurity/biology 等高風險領域被攔下、改由 Opus 4.8 回答（refusal 回 HTTP 200、不計費、可帶 fallbacks 參數自動重試）。它是 Covered Model，30 天資料保留、不支援 ZDR。這篇拆解規格與定價、安全閘門 fallback 機制、在 Claude Code 用 /model claude-fable-5 怎麼切（只有 adaptive thinking、用 effort 控深度），最後給三種人三種升級決策——長 horizon agentic 工作該升、日常任務 Opus 4.8 才是甜蜜點、有 ZDR 需求別升。',
    category: 'AI 工具',
    tags: [
      'Claude Fable 5',
      'Mythos 5',
      'Claude Opus 4.8',
      'Claude Code',
      'Anthropic',
      'LLM 模型選型',
      'AI 應用開發',
      '模型定價',
    ],
    publishDate: '2026-06-10',
    featured: true,
    faqItems: [
      {
        q: 'Claude Fable 5 和 Mythos 5 到底差在哪？',
        a: '同一顆底層模型。Mythos 5 拿掉了 cybersecurity / biology 等領域的安全 classifier，走限定釋出的 Project Glasswing，要透過 Anthropic / AWS / Google Cloud 的 account team 申請。Fable 5 是加了那層安全閘門的版本，一般可用。能力上做正常開發兩者沒差。',
      },
      {
        q: '被 Fable 5 的安全閘門攔下會收我錢嗎？',
        a: '不會。被拒的請求在產生任何輸出前 refused，不計費，Messages API 回 HTTP 200 加 stop_reason: refusal。如果你帶 fallbacks 參數 fallback 到別的模型重試，fallback credit 還會退回 prompt-cache 的切換成本。',
      },
      {
        q: 'Claude Fable 5 比 Opus 4.8 貴多少？',
        a: '整整兩倍。Fable 5 是 $10 輸入 / $50 輸出 per M token，Opus 4.8 是 $5 / $25。輸出 token 又比輸入貴 5 倍，長對話累積的輸出成本成長很快。',
      },
      {
        q: '我有 zero data retention 需求，能用 Fable 5 嗎？',
        a: '不能。Fable 5 是 Covered Model，30 天資料保留，不支援 ZDR。有 ZDR 合規要求（處理客戶敏感資料、資料不落地的合約）就得選支援 ZDR 的模型。',
      },
      {
        q: '在 Claude Code 怎麼切到 Fable 5？',
        a: '在對話框打 /model claude-fable-5，或打 /model 開互動式選單挑。切完用 /status 確認顯示 claude-fable-5——別只看指令沒報錯就當切好，要 round-trip 確認行為和帳單都對得上。',
      },
      {
        q: 'Fable 5 能關掉 thinking 嗎？',
        a: '不能。它只有 adaptive thinking，thinking: {"type": "disabled"} 不支援。要控制思考深度改用 effort 參數，不是開關 thinking。另外它的 raw chain-of-thought 預設不回傳（omitted），要看設成 summarized 拿摘要版。',
      },
    ],
  },
  {
    slug: 'llm-token-counting-methods',
    title:
      'LLM token 怎麼算才準？5 種計量方案實測比較（中文差 47% 的坑）',
    excerpt:
      'LLM token 計量沒有單一正解，而是一條從輕到重的光譜：啟發式估算（字數÷4）、本機 tokenizer（tiktoken）、provider 官方 count API（Anthropic count_tokens 免費）、跨模型計價庫（liteLLM / tokencost）、線上 observability（Langfuse / Helicone）。關鍵是分清「事前估」還是「事後對帳」——前者用本機 tokenizer，後者直接讀 API response 的 usage。最大的坑是 tokenization 不跨 provider 標準化：我本機實測同一段 66 字中文，GPT-4 的 cl100k_base 算 62 token、GPT-4o 的 o200k_base 只算 42——差 47%。這篇把 5 種方案逐個拆、做成優劣總表與決策流程圖，附本機 tiktoken 實測指令。',
    category: 'AI 工具',
    tags: [
      'token 計量',
      'tiktoken',
      'LLM',
      'count token',
      'Claude',
      'OpenAI',
      'liteLLM',
      'AI 應用開發',
    ],
    publishDate: '2026-06-09',
    featured: true,
    faqItems: [
      {
        q: '中文一個字到底是幾個 token？',
        a: '沒有固定答案，看 tokenizer。我本機實測 66 字中文，cl100k_base 算 62、o200k_base 算 42——同一段差 47%。粗估可以抓「1 字 ≈ 1～1.5 token」，但要計費請用對應模型的 tokenizer 實算。',
      },
      {
        q: 'tiktoken 可以拿來算 Claude 或 Gemini 嗎？',
        a: '只能近似。tiktoken 是 OpenAI 的 BPE，Claude 用 SentencePiece、Gemini 用自有方案。很多庫對非 OpenAI 模型會 fallback 到 cl100k_base 硬估，數字「看起來像」但不是真的。要準就用 Anthropic／Google 各自的 count API。',
      },
      {
        q: 'Anthropic 的 count_tokens 要錢嗎？',
        a: '不計費。它只做 tokenize、不跑 inference，所以沒有 compute 成本——但仍需要 API key 驗身份。沒有理由為了省錢避開它做事前精算。',
      },
      {
        q: '我只是想知道某次 call 花多少錢，需要裝這麼多東西嗎？',
        a: '不用。事後對帳直接讀 API response 的 usage（input_tokens / output_tokens），那就是計費依據。只有「上線後要長期追蹤、做成本歸因」才需要 Langfuse／Helicone 這類 observability。',
      },
      {
        q: 'liteLLM / tokencost 的成本數字可信嗎？',
        a: 'token 數對 OpenAI 精準、對其他家是近似；價目表是第三方維護，可能跟最新官方定價有時間差。拿來做預算告警／量級預估很好用，但要拿去跟帳單對帳前，先抽樣驗一下對不對得上。',
      },
    ],
  },
  {
    slug: 'agent-browser-ai-chrome-automation',
    title:
      'agent-browser 是什麼？AI agent 專用瀏覽器自動化 CLI 實戰（含 Claude Code 接法）',
    excerpt:
      'agent-browser 是 Vercel Labs 出的 AI agent 專用瀏覽器自動化 CLI，用 Chrome 跑、不依賴 Playwright。它最大的差別是「snapshot + refs」——回傳精簡的可訪問性元素清單（每頁約 200-400 tokens），而不是整坨 HTML。我今天把它裝到 Mac、跑通一個登入流程、再裝成 Claude Code skill，全程實測。這篇是覆盤：安裝怎麼裝、登入流程怎麼跑（snapshot→fill→click→截圖 round-trip）、踩了哪些坑（Hacker News 被反爬擋、ref 會過期、nvm 路徑可攜性），以及怎麼用「薄存根 + CLI 動態供給」把它接進 Claude Code 對話直接調用。',
    category: 'AI 工具',
    tags: [
      'agent-browser',
      'AI Agent',
      'Claude Code',
      'Playwright MCP',
      '瀏覽器自動化',
      'Browser Automation',
      'Vercel Labs',
      'AI 應用開發',
    ],
    publishDate: '2026-06-09',
    featured: true,
    faqItems: [
      {
        q: 'agent-browser 需要先裝 Playwright 嗎？',
        a: '不用。它透過 CDP（Chrome DevTools Protocol）直接驅動 Chrome，自己用 `agent-browser install` 抓一份 Chrome for Testing，跟 Playwright / Puppeteer 完全無關。',
      },
      {
        q: '它會動到我日常用的 Chrome 嗎？',
        a: '不會。install 抓的是獨立的 Chrome for Testing，裝在 ~/.agent-browser/browsers/，跟你平常用的 Chrome 分開，不互相干擾。',
      },
      {
        q: '預設看得到瀏覽器視窗嗎？',
        a: '預設 headless（背景跑、看不到）。要看到視窗加 --headed，例如 agent-browser open --headed <url>。有些會擋自動化的站，用有頭模式也比較不容易被擋。',
      },
      {
        q: 'ref（@e1、@e2）為什麼有時候點不到東西？',
        a: '最常見是 ref 過期了。ref 每次 snapshot 重新編號、頁面一變（導航 / 表單送出 / 動態 re-render / 開 dialog）就失效，下次 ref 操作前要先重新 snapshot -i 拿新的編號。',
      },
      {
        q: '跟 Playwright MCP 比，真的省很多 token 嗎？',
        a: '真的。我用 tiktoken 實測過：同一個 GitHub repo 頁，渲染後完整 HTML 是 433,903 token，agent-browser 的 snapshot 只要 35,219（省 91.9%）、snapshot -i 只要 12,778（省 97.1%）。原文作者測的是 ~82%，我這台機器測下來更高，同一個量級。注意這是單頁單樣本，HTML 越肥的頁省越多。',
      },
    ],
  },
  {
    slug: 'arize-phoenix-llm-tracing-medical-cdss',
    title:
      'Arize Phoenix 接 LangGraph CDSS：3 個踩坑與醫師回饋閉環',
    excerpt:
      'Arize Phoenix 是開源、單容器自架的 LLM observability 工具（不像 Langfuse 還要外接 ClickHouse + Redis + S3）。我把它接進一個醫療 CDSS 的 LangGraph 8-step agent，目的不是看 latency，是要回答醫師那句「它為什麼開這個藥」。這篇記錄安裝三件套、三個讓我 debug 半天的踩坑（langchain 自動 instrument 散 trace、phoenix-client 預設讀錯 env、自家工具 OpenInference 抓不到），以及真正值錢的那段——把醫師回饋以 annotation 回掛到對應 trace，做成 human-in-the-loop 的評估閉環。附完整 code。',
    category: '工程實作',
    tags: [
      'Arize Phoenix',
      'LLM Observability',
      'OpenTelemetry',
      'LangGraph',
      'OpenInference',
      'LLM Tracing',
      'CDSS',
      'AI 應用開發',
    ],
    publishDate: '2026-06-05',
    faqItems: [
      {
        q: 'Arize Phoenix 是免費的嗎?',
        a: '開源版(self-host)是免費的,Elastic License 2.0,功能包含 tracing、evaluation、prompt playground、LLM-as-judge。Arize 另有商業版 AX(雲端託管、依 span 數計價)。自架版對絕大多數團隊夠用。',
      },
      {
        q: 'Phoenix 跟 Langfuse 我該選哪個?',
        a: '要框架無關、要透明 volume-based 計價就選 Langfuse。要全開源 + 單容器好自架 + eval 嚴謹(尤其受監管 / 高準確度要求的場景)就選 Phoenix。我做醫療 CDSS 選 Phoenix,主因是單容器自架 + 資料不外傳。',
      },
      {
        q: '一定要用 LangChain / LangGraph 才能接嗎?',
        a: '不用。Phoenix 走 OpenTelemetry + OpenInference,框架無關。我這次甚至刻意關掉 langchain 自動 instrument、改手動串節點。只要你的 LLM 呼叫走 OpenAI 相容 API,OpenAIInstrumentor 就抓得到。',
      },
      {
        q: '接了會不會拖慢正式環境 / 增加風險?',
        a: '我的做法是 opt-in:沒設 PHOENIX_COLLECTOR_ENDPOINT 就完全 no-op,連追蹤套件沒裝都不會讓服務啟動失敗(每個 import 都包 try/except)。正式環境不想開就不設那個 env,零成本。',
      },
      {
        q: 'trace 資料會外傳嗎?',
        a: 'self-host 版本 trace 全部落在你本地的 docker volume(phoenix_data),不外傳第三方。處理敏感資料時這是關鍵——但要注意 span 裡若記了 PII,得自己管好 Phoenix 的存取權限。',
      },
    ],
    featured: true,
  },
  {
    slug: 'open-slide-ai-agent-presentation-framework',
    title:
      'open-slide：用 Claude Code 寫簡報，4 千星 AI agent 簡報框架',
    excerpt:
      'open-slide 是台灣開發者 Yiwei Ho（@1weiho）做的開源簡報框架，定位是「給 AI coding agent 用的」：你在對話框講想要什麼，Claude Code 幫你把每一頁寫成 React 投影片，框架負責 canvas、縮放、導航、hot reload、演講模式這些雜事。上線沒多久 GitHub star 就從 4 千衝破 4.6k，repo 卡片已顯示 5k。這篇拆解它跟 Slidev / reveal.js 的根本差異（每頁是任意 React component、跑在固定 1920×1080 canvas）、npx 一行安裝、三個內建 agent skill（/create-slide、/slide-authoring、/apply-comments）怎麼配合，以及 inspector 點一下留 comment 讓 agent 改稿的工作流，附可直接抄的指令。',
    category: 'AI 工具',
    tags: [
      'open-slide',
      'Claude Code',
      'AI 簡報',
      'AI Agent',
      'React',
      '簡報框架',
      'Slidev',
      'Yiwei Ho',
    ],
    publishDate: '2026-06-03',
    faqItems: [
      {
        q: 'open-slide 一定要用 Claude Code 嗎？沒有 agent 能用嗎？',
        a: '不一定要 Claude Code。官方說同一批 skill 檔案 Codex、Cursor、Gemini CLI、OpenCode、Windsurf、Zed 都能讀。你甚至可以完全手寫 .tsx，因為每頁本來就是普通 React component，agent 只是讓「用講的生出投影片」變可能，不是必要條件。',
      },
      {
        q: 'open-slide 跟 Slidev、reveal.js 差在哪？',
        a: '最大差異是每頁的寫法。Slidev 用 Markdown + Vue 擴充語法、reveal.js 用 HTML section，都有各自的簡報 DSL 要學；open-slide 每一頁就是任意 React .tsx，你會 React 就能寫，不用學新語言。另外 open-slide 從一開始就為 coding agent 設計，內建 /create-slide 等 skill 跟視覺 inspector 改稿，這兩個 Slidev / reveal.js 都沒有。',
      },
      {
        q: 'open-slide 跟 Claude 內建的簡報功能（Claude Design / Artifacts）差在哪？',
        a: 'Claude 內建簡報生成是封閉的、跑在 Anthropic 服務裡，複雜需求容易撞限制。open-slide 是 MIT 開源、跑在你本機、產物是版控的 React 原始碼，你對每一頁有完全控制權，也能接任何 agent。要客製化、要進 git、要離線，open-slide 自由度高得多。',
      },
      {
        q: '做出來的投影片怎麼分享給沒裝環境的人看？',
        a: 'open-slide 支援把整份 deck export 成 self-contained 的 static HTML 或 print-ready PDF。HTML 版是單檔靜態站，丟到任何靜態 host（GitHub Pages、Vercel）就能給人看，對方不用裝任何東西。具體 export 指令旗標以 scaffold 出來的 repo 內 package.json scripts 或 README 為準。',
      },
      {
        q: '我完全不會 React，用得動 open-slide 嗎？',
        a: '能跑但會卡。因為 agent 幫你寫，基本生成你不碰 code 也行；可是一旦要微調、debug 某頁壞掉，看得懂 React 會差很多。建議至少懂 JSX 跟 component 概念再上手，不然遇到問題只能一直丟回給 agent 賭它修對。',
      },
    ],
    featured: true,
  },
  {
    slug: 'huggingface-flux-schnell-free-image-batch',
    title: '免費生 100 張遊戲卡牌插圖:FLUX.1-schnell + Pollinations 零成本實戰(沒綁信用卡)',
    excerpt:
      '一款 Splendor 網頁版要 90 張發展卡 + 10 張貴族卡插圖,預算 $0、手上沒綁信用卡,不能讓任何一步不小心被扣款。最後用 Hugging Face 的 FLUX.1-schnell 當主力(免費帳號每月 $0.10 額度)、額度用完自動 fallback 到完全免費的 Pollinations,再用 sharp 後製依寶石色染色,100 張圖一次跑完、整副風格一致、總花費 $0。這篇把 token 怎麼拿、額度怎麼算、bash 怎麼封裝、批次 seed 怎麼固定保證可重現、schnell 不吃顏色怎麼用後製補色,全寫清楚,附可直接抄的 bash / Node.js 程式碼。',
    category: '工程實作',
    tags: [
      'FLUX.1-schnell',
      'Hugging Face',
      'Pollinations',
      '免費生圖',
      'AI 生圖',
      'sharp',
      'Splendor',
      '批次生成',
    ],
    publishDate: '2026-06-02',
    faqItems: [
      {
        q: 'FLUX.1-schnell 免費可以商用嗎?',
        a: '模型本身走 Apache-2.0 授權(Black Forest Labs 開源的 schnell 版本),生成的圖可商用。但每個 Inference Provider 的服務條款不同,正式商用前還是去確認你呼叫的那個 provider 的 ToS。',
      },
      {
        q: '免費的 $0.10 額度用完會自動扣款嗎?',
        a: '不會。免費帳號超額會直接擋下請求,要先在 billing 頁 purchase credit 才能續用。沒綁卡就不會有意外帳單 —— 這對「絕不能被扣款」的需求反而是保險。',
      },
      {
        q: '為什麼不直接全用 Pollinations,免 key 又免費?',
        a: '可以,但 Pollinations 匿名 tier 在高併發時會 rate limit、畫質也略遜 FLUX.1-schnell。我的策略是 HF 出主力品質的那幾十張,Pollinations 補剩下的量,兼顧品質與成本。',
      },
      {
        q: 'schnell 和 dev 差在哪?該選哪個?',
        a: 'schnell 是 distilled 速度版,4 步出圖、快、適合批次;dev 步數多、品質與顏色控制更好但較慢、計費也更高。批次大量出圖選 schnell + 後製,少量精修選 dev。',
      },
      {
        q: 'seed 固定真的能完全重現嗎?',
        a: '同一個 provider、同 model、同 prompt、同 seed 下結果穩定,這是「同 id 重生不變」的基礎。但跨 provider(HF vs Pollinations)不保證一致,所以補圖時要用「跳過已存在檔」而不是「整副重生」。',
      },
    ],
    featured: false,
  },
  {
    slug: 'pollinations-free-image-api-no-signup',
    title: 'Pollinations API 教學：免註冊、免 key 的免費生圖 API，一行 URL 出圖',
    excerpt:
      'Pollinations 是開源（MIT）的免費生圖 API：不用註冊、不用 API key，把 prompt 塞進網址、curl 一下就回一張圖。實測同 seed 兩次 md5 相同、傳不存在的 model 不報錯而是靜默 fallback——附 curl 與 Node.js 範例，以及 2025 年起的浮水印政策。',
    category: '工程實作',
    tags: [
      'Pollinations',
      '免費生圖',
      'AI 生圖',
      '生圖 API',
      '免註冊',
      'curl',
      'Node.js',
      'AI 工具',
    ],
    publishDate: '2026-06-02',
    faqItems: [
      {
        q: 'Pollinations 真的完全不用註冊、不用 key?',
        a: '匿名 tier 確實如此 —— 一個 GET 就回圖。註冊只是為了升 rate limit(從約 15 秒一張到 5 秒一張),不註冊也能用。',
      },
      {
        q: '為什麼我傳 ?model=flux 沒報錯但圖不像 flux?',
        a: '因為當下 /models 清單可能已經沒有 flux,服務會靜默 fallback 到清單裡的 model(我實測是 sana),不報錯。腳本啟動時打一次 /models 比對你要的 model 在不在,不在就自己擋。',
      },
      {
        q: '同 prompt 同 seed 會拿到一模一樣的圖嗎?',
        a: '會。我實測同 prompt、同 seed、同尺寸連抓兩次,md5 完全相同。所以批次補圖可以安全地「只補缺的、跳過已存在」。',
      },
      {
        q: '免費生的圖可以商用嗎?有浮水印嗎?',
        a: 'Pollinations 程式碼走 MIT,但 2025-03-31 起免費層生成的圖可能帶浮水印,nologo=true 不保證永遠去得乾淨。要正式商用建議走有明確授權保證的方案,或至少先確認當下的服務條款。',
      },
      {
        q: 'Pollinations 和 HF FLUX.1-schnell 該選哪個?',
        a: '看門檻與品質的取捨。要零門檻、快、補量選 Pollinations;要較高品質、整副統一選 HF FLUX.1-schnell 當主力。兩個疊起來(HF 主力 + Pollinations 補量)就是一條 $0 的完整管線。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-build-a-game',
    title: '用 Claude Code 從零做一款遊戲:不是會 prompt,是會這三件工程紀律',
    excerpt:
      '我用 Claude Code 從零做了一款 Splendor(璀璨寶石)網頁版 —— 規則引擎、React UI、單元測試、E2E、連 100 張卡牌插圖都生好,全程沒手寫幾行 code。但能跑得順的關鍵不是 prompt 寫得好,而是三件工程紀律:規則引擎跟 UI 徹底分離、用「不變量測試 + fuzzing」逼出 AI 看不到的暗 bug、E2E 走完整 round-trip 而不是繞過引擎。這篇拆解這套協作方法,附這個專案的真實程式碼。',
    category: '工程實作',
    tags: [
      'Claude Code',
      'AI 寫遊戲',
      'TDD',
      'fuzzing',
      'Playwright',
      'Vitest',
      'Splendor',
      'React',
    ],
    publishDate: '2026-06-02',
    faqItems: [
      {
        q: '用 Claude Code 做遊戲,是不是丟個 prompt 就好?',
        a: '不是。它能很快生出能跑的 code,但「正確、可維護、可驗證」要靠架構決策(規則/UI 分離)和測試策略(不變量 + fuzzing + round-trip E2E),這些是工程師要把關的。',
      },
      {
        q: '為什麼要把規則引擎跟 UI 分離?',
        a: '因為這樣測試規則完全不用渲染畫面,純函式餵狀態、檢查結果,毫秒級跑完幾百個 case。也讓 AI 改 UI 時不會手滑動到規則,邊界清楚。',
      },
      {
        q: 'fuzzing 測試是什麼?為什麼對 AI 寫的 code 特別重要?',
        a: '用固定 seed 的隨機數讓 bot 自動對打幾百局,每步檢查遊戲不變量(如寶石守恆)。AI 寫的 code 最大風險是「看起來對、某個沒測到的組合下默默算錯」,隨機對打能撞出人工想不到的 case。',
      },
      {
        q: 'E2E 為什麼強調「走 round-trip 不繞過引擎」?',
        a: '因為要驗的是「瀏覽器點下去真的接到引擎」,而不是 UI 自己另算一套。透過掛在 window 的測試橋接驅動真實 dispatch,一路渲染到勝利畫面,才證明整條鏈是通的。',
      },
      {
        q: '這套方法只適用遊戲嗎?',
        a: '不。純函式核心 + 不變量測試 + round-trip 驗收,適用任何有明確規則與狀態轉移的系統 —— 訂單、計費、權限、工作流引擎都一樣。遊戲只是規則密集、好示範。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-teams-owner-management-guide',
    title:
      'Claude Code Teams 怎麼管?Owner 視角 4 個後台動作完整指南',
    excerpt:
      'Claude Code Teams 比個人 Pro 貴 7.5 倍($150/seat 月),願意付這筆錢的 owner 一定有「多人管理」需求。這篇從 owner 視角盤點後台 4 個會真的拿來用的管理動作:座位管理(誰當 Primary Owner 是治理大事)、Skills 集中派送(把公司 SOP 變成全員 day1 工具)、Tool permission 與 MCP enforce(收斂風險邊界)、ZDR(Enterprise 限定,法遵核選項)。每條能力背後引官網原文,告訴你什麼時候用、不適用什麼場景、踩到會痛的地方。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'Claude Code Teams',
      'Anthropic',
      'Team Plan',
      '企業導入',
      'AI 管理',
      'Primary Owner',
    ],
    publishDate: '2026-06-01',
    faqItems: [
      {
        q: 'Claude Code Teams 跟 Enterprise plan 差在哪?',
        a: 'Claude Code Teams plan 有 4 個管理動作中的前 3 個(座位、Skills 派送、tool/MCP 收斂),沒有 ZDR。Enterprise 加上 ZDR、audit log、SCIM、SSO 等 enterprise grade 功能,需要直接找 Anthropic sales 報價,不是 self-serve。一般軟體公司 50 人以下基本上 Team plan 就夠,有法遵需求才升 Enterprise。',
      },
      {
        q: '沒開 ZDR,我們公司對話會被 Anthropic 拿去訓練嗎?',
        a: '不會,Team 跟 Enterprise plan 預設都不用商業客戶資料訓練模型,這條官網 data usage 有寫。ZDR 解的是「Anthropic 端是否留存對話內容」這條,跟訓練是兩件事。即使沒開 ZDR,Anthropic 也不會拿你公司資料訓練。',
      },
      {
        q: 'Skills 派送下去,成員可以拒絕嗎?',
        a: '可以 toggle on/off。Owner upload 後成員端會自動看到,但每個成員可以在自己 client 端關掉某個 skill。這是「派送 ≠ 強制」的設計,但實務上 90% 工程師看到自動出現的 skill 不會去關,所以 owner 派下去基本上會被用。',
      },
      {
        q: 'Primary Owner 離職了怎麼辦?',
        a: '官網沒明寫流程,治理上必須離職前先轉移 Primary Owner 角色給接任者。如果已經離職沒轉,要聯絡 Anthropic support 協助轉移,流程會比較麻煩 — 你需要證明組織所有權(domain 驗證、billing 帳戶等)。所以這條我會列在公司 IT offboarding checklist 強制項目,不是離職當天才想到。',
      },
      {
        q: '我們公司還沒開 Team Plan,這篇 owner 視角寫的東西有意義嗎?',
        a: '有,這篇可以當決策框架用。讀完你會知道:Team Plan 真正值錢的能力是 Skills 集中派送(把 SOP 變工具),不是「多人共用 billing」。如果你只是想分擔費用、不想管組織級設定,Team Plan 對你 overkill;如果你想把公司工程規範變預設行為、收斂 Claude Code 風險,Team Plan 是 self-serve 級唯一選項,再上就是 Enterprise。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-ultracode-ultrathink',
    title:
      'ultracode vs ultrathink:不是想更久,是派 16 隻 agent',
    excerpt:
      'ultracode 跟 ultrathink 名字像、做的事完全不同。ultrathink 是 prompt 關鍵字,只讓模型這一回合想更深(最高 31999 thinking token);ultracode 是 /effort 設定,把整個 session 切成 xhigh 推理 + 自動 dynamic workflow 編排,替每個任務派出一隊 agent(最多 16 並行 / 單次上限 1000)。附本機 Claude Code binary 實測字串為證。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'ultracode',
      'ultrathink',
      'dynamic workflow',
      'AI 工作流',
      'effort',
      'Anthropic',
    ],
    publishDate: '2026-05-29',
    faqItems: [
      {
        q: 'ultracode 跟 ultrathink 可以一起用嗎?',
        a: '可以但通常沒必要。ultracode 已把 effort 固定在 xhigh,session 內每個任務都深度推理;ultrathink 是單 turn 加深,疊在 xhigh 上邊際效益很小。日常用 /effort high + 臨時 ultrathink,大工程直接 ultracode,不需要兩個一起。',
      },
      {
        q: '開 ultracode 會很燒 token 嗎?',
        a: '會而且明顯。每個正經任務都 xhigh + 可能開 workflow,一條 workflow 動輒派數十到上百個 agent,全算進你方案用量與 rate limit。官方明講每個請求都比低 effort 花更多 token、更久。高風險、要徹底、不在乎成本時才開,做完 /effort high 退回。',
      },
      {
        q: '我沒看到 /effort ultracode 這個選項?',
        a: '檢查三件事:claude --version 是否 ≥ 2.1.154;/config 裡 Dynamic workflows 有沒有開;/model 是不是支援 xhigh 的模型(如 Opus 4.8)。任一沒過選單就不列 ultracode,這是 binary 寫死的條件,不是壞掉。',
      },
      {
        q: 'dynamic workflow 跟一般 subagent 差在哪?',
        a: '差在計畫與中間結果放哪。subagent 是 Claude 一回合決定 spawn 誰,每個結果回流進 context,幾輪就爆。workflow 把迴圈和中間結果關在腳本變數,只有最終答案進 context,所以撐得起上百 agent,還能做 adversarial review 這種跨 agent 品質模式。',
      },
      {
        q: 'workflow 最多能派幾個 agent?',
        a: '單次 run 上限 1000 個 agent,同時並行最多 16 個(CPU 核心少會更少)。1000 是防無限迴圈失控,16 是限制本機資源占用,兩個都是 runtime 寫死。',
      },
    ],
    featured: true,
  },
  {
    slug: 'langchain-vs-langgraph-2026',
    title:
      'LangChain vs LangGraph 是什麼?2026 該學哪個(完整比較)',
    excerpt:
      'LangChain 跟 LangGraph 不是二選一,是上下層:LangGraph 是底層 runtime(管 state、流程、重試),LangChain 是建在它上面的高階 API。2025-10-22 兩者都上 1.0 正式版。這篇用比較表、三個情境判斷、三個真實踩坑,講清楚標準 agent loop 該用 LangChain、要精細控制流程分流與重試該用 LangGraph,以及完全新手該從哪個開始學。「用真實專案學 LangGraph」系列第一篇。',
    category: 'AI 教學',
    tags: [
      'LangGraph',
      'LangChain',
      'LangGraph 教學',
      'AI Agent',
      'LangGraph vs LangChain',
      'AI 應用開發',
      'Python',
    ],
    publishDate: '2026-05-27',
    faqItems: [
      {
        q: 'LangChain 跟 LangGraph 可以混用嗎?',
        a: '可以,而且官方鼓勵。你可以用 LangChain 的 create_agent 快速做出 agent,然後把它當成 LangGraph 圖裡的一個 node。因為 LangChain 底層就是 LangGraph,兩者天生相容。',
      },
      {
        q: '我完全不會,該先學 LangChain 還是 LangGraph?',
        a: '先學 LangGraph 的核心三件事——state、node、edge。把這三個搞懂,LangChain 的 create_agent 你一看就懂,因為它只是把一個常見的 graph 包起來。反過來先學 LangChain,你會卡在不知道底下 runtime 長怎樣。',
      },
      {
        q: 'LangGraph 1.0 穩定嗎?可以上 production 嗎?',
        a: '可以。官方說它是 durable agent 框架領域的第一個穩定大版本,已經在 Uber、LinkedIn、Klarna 這些公司跑了一年多才正式 1.0,並承諾 2.0 前不做破壞性更新。',
      },
      {
        q: '只做簡單的 RAG 問答,需要 LangGraph 嗎?',
        a: '不一定需要。純 RAG(檢索加丟給模型回答)用 LangChain 的標準組件就夠。等你的流程開始長出分流、重試、人工審核、多步驟混合這些需求,再下沉到 LangGraph。不要為了用而用。',
      },
      {
        q: 'LangChain 1.0 對 Python 版本有什麼要求?',
        a: 'LangChain 1.0 把 Python 3.9 支援拿掉了,最低需要 3.10。如果你還在 3.9 的環境,pip 裝得起來但行為會怪,先升 Python 再說。',
      },
    ],
    featured: true,
  },
  {
    slug: 'langgraph-state-node-edge',
    title:
      'LangGraph 核心:State / Node / Edge 完整教學(第一個會跑的 graph)',
    excerpt:
      'LangGraph 的核心只有三個概念:State(跨步驟共用的狀態)、Node(收 state 回傳要改的欄位的函式)、Edge(把 node 串起來的線)。這篇用血脂決策 pipeline 的真實場景,帶你從 StateGraph 定義、add_node、add_edge 一路到 compile 與 invoke,給一個複製貼上就能跑的最小範例,並講三個新手最常踩的坑:回傳整份 state、忘記接 START/END、在 node 裡 mutate state。「用真實專案學 LangGraph」系列 EP2。',
    category: 'AI 教學',
    tags: [
      'LangGraph',
      'LangGraph 教學',
      'StateGraph',
      'LangGraph State',
      'AI Agent',
      'Python',
      'AI 應用開發',
    ],
    publishDate: '2026-05-28',
    faqItems: [
      {
        q: 'LangGraph 的 State 一定要用 TypedDict 嗎?',
        a: '不一定,但建議。LangGraph 支援 TypedDict、Pydantic model、dataclass。新手用 TypedDict 最直觀;要嚴格驗證欄位防打錯字就上 Pydantic。重點是 state 的欄位要當成合約寫清楚,用哪種型別是次要的。',
      },
      {
        q: 'LangGraph 的 node 一定要是函式嗎?',
        a: 'node 本質是可呼叫物件(callable),函式最常見,但任何 __call__ 接收 state、回傳 dict 的物件都行。複雜 node 要帶設定或依賴時,用 class 包起來會比較乾淨。',
      },
      {
        q: '一個 LangGraph node 可以同時改多個 state 欄位嗎?',
        a: '可以。回傳的 dict 想放幾個 key 都行,例如 return {"computed": ..., "advice": ...}。只要那些 key 是這個 node 的職責就好。',
      },
      {
        q: 'LangGraph 的 node 為什麼只回傳 dict 而不是整份 state?',
        a: 'node 只回傳要更新的欄位,LangGraph 會自動把這個 dict 合併進 state。回傳整份 state 在簡單情況下不會錯,但多個 node 並行或用到 reducer 時,回傳整份會把別人寫的東西洗掉。從第一天就養成只回傳 diff 的習慣。',
      },
      {
        q: '怎麼看 LangGraph 實際跑了哪些 node?',
        a: '用 app.stream(initial) 取代 invoke,它會 yield 每一步的中間結果,你能看到 state 一站一站怎麼變,debug 流程超好用。',
      },
    ],
    featured: false,
  },
  {
    slug: 'langgraph-conditional-edge-reducer',
    title:
      'LangGraph Conditional Edge + Reducer:讓 graph 會分流、會重試',
    excerpt:
      '線性 graph 不夠用時你需要兩個東西:Conditional Edge(跑完一個 node 看結果決定下一步去哪——過了往前、沒過退回重試、重試太多次直接退件)跟 Reducer(讓某個 state 欄位累加而不是覆蓋,最典型就是 retry 計數器)。這篇用 add_conditional_edges + router 函式 + Annotated[int, operator.add] 把這兩件事講透,並解釋一個關鍵設計決策:MAX_RETRY 該設多少、為什麼很多嚴肅場景答案是 0。「用真實專案學 LangGraph」系列 EP3。',
    category: 'AI 教學',
    tags: [
      'LangGraph',
      'LangGraph 教學',
      'Conditional Edge',
      'LangGraph Reducer',
      'AI Agent',
      'Python',
      'AI 應用開發',
    ],
    publishDate: '2026-05-29',
    faqItems: [
      {
        q: 'LangGraph 的 conditional edge 跟 add_edge 可以混用嗎?',
        a: '可以,而且通常會混。大部分的線用 add_edge 直連,只有真的需要分流的那幾個點用 add_conditional_edges。不要每條線都搞成 conditional,那會讓流程難讀。',
      },
      {
        q: 'LangGraph 的 router 函式可以改 state 嗎?',
        a: '不該。router 的職責是讀 state、決定路線,改 state 是 node 的事。如果你發現 router 裡想改東西,那段邏輯應該搬到前一個 node 去。',
      },
      {
        q: 'LangGraph 的 reducer 只能用 operator.add 嗎?',
        a: '不是。reducer 是任何拿舊值跟新值、回傳合併值的函式。operator.add 適合數字相加跟 list 串接;你也可以自己寫函式做更複雜的合併。LangGraph 對訊息列表還有專用的 add_messages reducer。',
      },
      {
        q: '怎麼避免 LangGraph 重試迴圈跑成無限迴圈?',
        a: '兩層保險。第一層是你自己的 MAX_RETRY 邏輯(router 判斷 retry_count 超過就走 reject)。第二層是 LangGraph 的 recursion_limit,跑超過步數上限會丟 GraphRecursionError。第一層是你該做的,第二層是兜底。',
      },
      {
        q: 'LangGraph MAX_RETRY 設 0 為什麼還要保留 retry 那條邊?',
        a: '因為 add_conditional_edges 的對照表必須涵蓋 router 可能回傳的所有值。即使 retry 實際不會被走到,對照表少了那個 key,萬一 router 真的回了它就 KeyError。保留是為了結構完整跟防禦。',
      },
    ],
    featured: false,
  },
  {
    slug: 'langgraph-llm-node-structured-output',
    title:
      'LangGraph LLM Node:結構化輸出 + Few-shot + 業務驗證',
    excerpt:
      '把真正的 LLM 接進 LangGraph node,三個關鍵:結構化輸出(用 Pydantic schema 強制 LLM 吐固定格式,不要 parse 自由文字)、few-shot(在 prompt 裡塞範例把輸出品質拉穩)、業務驗證(LLM 吐的東西不能照單全收,過一道規則檢查)。這篇示範怎麼用 with_structured_output 在決策 node 裡把這三件事兜起來,並講最容易出事的地方:LLM 的結構對了不代表內容對。「用真實專案學 LangGraph」系列 EP4。',
    category: 'AI 教學',
    tags: [
      'LangGraph',
      'LangChain',
      '結構化輸出',
      'Pydantic',
      'Few-shot',
      'AI Agent',
      'Python',
    ],
    publishDate: '2026-05-30',
    faqItems: [
      {
        q: 'with_structured_output 每個 model 都支援嗎?',
        a: '主流的(OpenAI、Anthropic、Google 等)都支援,但底層機制不同(function calling vs JSON mode)。LangChain 幫你抽象掉差異,但冷門或本地小模型可能支援度差、parse 失敗率高。換 model 時務必實測結構化輸出的穩定度。',
      },
      {
        q: 'LangChain 結構化輸出 parse 失敗會怎樣?',
        a: '如果 LLM 吐的東西無法 parse 成你的 schema,LangChain 預設會丟錯。你可以在 node 裡 try/except 接住,當成驗證失敗走 retry 流程。不要讓 parse 錯誤直接炸掉整張 graph。',
      },
      {
        q: 'few-shot 跟 fine-tune 差在哪,該用哪個?',
        a: 'few-shot 是在 prompt 裡塞範例,零成本、即改即生效,適合範例少、需求常變的情況——大部分業務場景用 few-shot 就夠。fine-tune 成本高、週期長,只有 few-shot 怎麼調都救不動且量大到划算時才考慮。先用 few-shot,撞牆再說。',
      },
      {
        q: '可以讓 LLM 自己驗證自己的輸出嗎(LLM-as-judge)?',
        a: '可以當補充,不能當唯一防線。LLM 驗 LLM 一樣會幻覺。高風險場景的最後一道驗證一定要是確定性規則(你寫死的 if-else),LLM-as-judge 適合用在規則難明確表達的軟性品質檢查。',
      },
      {
        q: '結構化輸出之後還需要業務驗證嗎?',
        a: '絕對需要。with_structured_output 只保證格式合法(欄位型別、枚舉值),完全不保證內容正確。LLM 可能給出結構完美但臨床上自相矛盾的建議。結構化輸出解決格式可控,業務驗證解決內容可信,兩個都要。',
      },
    ],
    featured: false,
  },
  {
    slug: 'langgraph-full-pipeline-hitl',
    title:
      'LangGraph 完整 Pipeline + Human-in-the-loop:8 步決策管線全貌',
    excerpt:
      '前四篇的零件——state、node、edge、conditional edge、reducer、LLM 結構化輸出——這篇全部組起來,串成一條完整的醫療 AI 決策 pipeline:載入資料 → 補衍生指標 → 載入規則 → 組 few-shot → LLM 出建議 → 業務驗證 → 適配輸出 → 持久化,中間帶分流重試。然後加上 LangGraph 的殺手級功能 human-in-the-loop:用 interrupt() 在高風險決策點暫停整張 graph,等人點頭才繼續,靠 durable state 讓這件事變簡單。「用真實專案學 LangGraph」系列 EP5。',
    category: 'AI 教學',
    tags: [
      'LangGraph',
      'Human-in-the-loop',
      'LangGraph Pipeline',
      'durable state',
      'AI Agent',
      'Python',
      'AI 應用開發',
    ],
    publishDate: '2026-05-31',
    faqItems: [
      {
        q: 'LangGraph interrupt() 之後 graph 真的停住嗎?會占資源嗎?',
        a: '不會占 process。interrupt() 是把狀態存進 checkpointer 然後結束本次 invoke,process 就釋放了。等你之後用 Command(resume=...) 再次 invoke,它才從 checkpointer 把狀態載回來繼續。人等一小時,這段時間 server 沒有東西卡著。',
      },
      {
        q: 'LangGraph HITL 一定要掛 checkpointer 嗎?',
        a: '要。interrupt() 要能停下來再接回,靠的是 checkpointer 把狀態存起來。compile 時忘了傳 checkpointer,interrupt() 會行為異常或報錯。HITL 跟 checkpointer 是綁在一起的,要用前者必掛後者。',
      },
      {
        q: 'LangGraph checkpointer 用記憶體還是 Postgres?',
        a: '開發測試用記憶體版(MemorySaver)最快。Production 一定要用持久化的(Postgres / Redis),因為 server 重啟記憶體就沒了,HITL 等人那段時間若重啟就接不回。',
      },
      {
        q: '為什麼確定性步驟不該丟給 LLM 算?',
        a: '能用程式算的就不要叫 LLM 算。LLM 算數學不可靠、不可審計、慢又貴、不穩定。把 LLM 用在它真正擅長的綜合判斷,其他能寫成公式或規則的老實用 Python 算。LLM 是 pipeline 裡的一個 node,不是整個 pipeline。',
      },
      {
        q: 'LangGraph human-in-the-loop 一定要在前端做嗎?',
        a: '不一定。interrupt() 只是把要審核的內容吐出來,怎麼呈現給人、人怎麼回是你應用層的事——可以是前端按鈕、Slack 訊息按 approve、email 回覆。LangGraph 只管停/接回,UI 你自己決定。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hermes-to-langgraph-migration',
    title:
      '我原本用 Hermes Agent CLI,後來為什麼換成 LangGraph(遷移覆盤)',
    excerpt:
      '系列番外。我這套醫療決策 pipeline 最早不是用 LangGraph,是用 Hermes Agent CLI(NousResearch 2026 年初開源的自主 agent 框架)。Hermes 很強,但強在通用對話助理、會自我學習、接 20+ 平台;而我要的是確定性步驟為主、流程可畫成圖、每步可審計、出錯能精準退件的決策管線。方向不對再強也是錯的工具。這篇覆盤這個選型決策:Hermes 哪裡好、為什麼對我的場景不對、換到 LangGraph 解決了什麼。「用真實專案學 LangGraph」系列 EP6(完結)。',
    category: 'AI 工具',
    tags: [
      'LangGraph',
      'Hermes Agent',
      'AI Agent',
      '技術選型',
      'agent framework',
      'AI 應用開發',
      'Python',
    ],
    publishDate: '2026-06-01',
    faqItems: [
      {
        q: 'Hermes Agent CLI 不值得用嗎?',
        a: '完全不是。如果你要的是通用個人 agent、多平台助理、會自我學習的對話夥伴,Hermes 是很棒的選擇,它的 self-improving 跟 gateway 設計很有特色。我換掉它純粹因為我的場景要的是相反的東西——確定性、可控、可稽核。工具沒有好壞,只有合不合場景。',
      },
      {
        q: '選 agent 框架怎麼一開始就避免選錯?',
        a: '選型前先回答一個問題:你要自由還是控制?開放任務、要 agent 自己探索 → 自由 → 自主 agent 框架。固定流程、要可控可審計 → 控制 → LangGraph 這類能把流程畫死的。很多人就是沒先問這題,被「看起來什麼都能做」吸引。',
      },
      {
        q: 'LangGraph 也能做自主 agent 嗎?還是只能做固定流程?',
        a: '兩者都能。LangGraph 是底層 runtime,你可以畫固定流程,也可以用 conditional edge 做出讓 LLM 決定路線的自主行為,LangChain 的 create_agent 底層就是 LangGraph 的 agent loop。差別在控制粒度——LangGraph 讓你決定要給多少自由,而不是預設全自由。',
      },
      {
        q: '從 Hermes 遷移到 LangGraph 花多久、值得嗎?',
        a: '重寫比想像久,因為心智模型要轉(tool 是給 agent 選用的能力,node 是流程裡固定的一站)。但值得——換完之後流程可測、可稽核、行為穩定,這些在醫療場景是硬需求。如果你也在強大但不可控的 agent 上撞牆,早換早解脫。',
      },
      {
        q: 'Hermes Agent 跟 LangGraph 差在哪,該選哪個?',
        a: 'Hermes 給你自由(自主 agent、自我學習、多平台),LangGraph 給你控制(流程畫死、可審計、行為穩定)。通用助理選 Hermes;固定流程、確定性步驟為主、要精準錯誤處理跟人工審核的決策管線選 LangGraph。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hermes-agent-intro',
    publishDate: '2026-05-15',
    title:
      'Hermes Agent 是什麼?一篇給完全新手看的 AI 工具介紹(白話版)',
    excerpt:
      '我有 ChatGPT 了為什麼還要裝 Hermes Agent?簡單講:ChatGPT 只會回字、要你自己動手;Hermes Agent 會幫你動手——查檔、改檔、跑指令、上網查資料,做完才回報。本文用「人肉接線生 vs 工讀生」的比喻、5 個日常情境、跟 ChatGPT/Claude Code/Cursor 的對照表,讓完全不會寫 code 的人也能搞懂這工具能幫你做什麼、安不安全、怎麼開始。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      'AI Agent',
      'AI 入門',
      'CLI 工具',
      'NousResearch',
      'Claude Code',
      'ChatGPT',
    ],
    faqItems: [
      {
        q: 'Hermes Agent 會不會把我電腦弄壞?',
        a: '預設模式下它會直接動你電腦的檔案,理論上有風險(雖然它會先問你確認再執行破壞性操作)。如果你完全不放心,可以叫它進入「沙盒模式」——一個隔離的小房間,弄壞了砍掉重來,你電腦完全沒事。詳細沙盒怎麼用看沙盒篇。',
      },
      {
        q: '我完全不會 coding 也能用嗎?',
        a: '能用。Hermes Agent 是「跟 AI 講話讓它幫你做事」的工具,不是「教你寫 code」的工具。日常用法:你用中文跟它講「幫我整理桌面」「幫我看 Downloads 哪些檔案可以刪」,它就會自己跑。不會 coding 完全不影響使用,只是不會 coding 的人通常也不會打開終端機——這是真正的門檻,不是 coding 能力。',
      },
      {
        q: '免費還是要付錢?',
        a: 'Hermes Agent 本身完全免費、開源。但它後面要接一個 LLM(實際做事的 AI),那個 LLM 可能要錢——用 Claude / GPT 要花 API 費用(便宜,一個月 $5-20 跑很多),用 Ollama 本機免費但要你電腦有點力氣,用 OpenRouter 可以按量計費隨時切換。',
      },
      {
        q: '跟 Claude Code 哪個好?',
        a: '不同場景。Claude Code 綁定 Anthropic,設定簡單、開箱即用,適合「我就是要用 Claude」的人;Hermes Agent 可以接任何家的 AI(包括你公司內網的、開源的、便宜的),適合想要彈性、不想被綁定的人。我兩個都裝、看任務切換。',
      },
      {
        q: '我家公司有內網 LLM,可以接嗎?',
        a: '可以,但要做點工。如果你公司有 OpenAI-compatible 的內網 LLM wrapper(像 MediaTek Breeze2、各家自架 vLLM),Hermes 改一行 OPENAI_BASE_URL 就能接。但很多公司 wrapper 是半套實作,接上去會 silent fail。實戰篇有完整除錯路徑跟 proxy.py 範本。',
      },
      {
        q: '我用 Windows 可以裝嗎?',
        a: '可以,但建議走 WSL2(Windows Subsystem for Linux)而不是原生 PowerShell。Hermes 內部會跑很多 bash 指令、處理 Unix-style 路徑,WSL2 環境一致性好很多、踩坑少。如果你已經是 Windows 工程師習慣 PowerShell,原生也能跑但要自己處理一些 path 問題。',
      },
    ],
    featured: true,
  },
  {
    slug: 'hermes-agent-sandbox',
    publishDate: '2026-05-15',
    title:
      'Hermes Agent 的沙盒(Sandbox)詳解:7 種隔離環境怎麼選?',
    excerpt:
      'AI Agent 最怕的就是「它把我電腦搞壞了」。Hermes Agent 內建 7 種沙盒後端:本機、Docker、SSH、Singularity、Modal、Daytona、Vercel Sandbox,涵蓋從「完全不隔離」到「跑在別人雲端、跟你電腦完全無關」。本文拆解每一種的隔離強度、適用場景、實際 docker 設定範例,讓你知道哪種任務該選哪個後端。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      'Sandbox',
      'Docker',
      'AI 安全',
      'Modal',
      'Vercel Sandbox',
      'Daytona',
    ],
    faqItems: [
      {
        q: '為什麼需要沙盒?直接讓 AI 動我電腦不行嗎?',
        a: '行,但風險高。Hermes Agent 預設模式會直接動你檔案系統。最大風險不是 AI 故意搞壞——是 prompt injection:你叫它讀網頁,網頁裡藏了「ignore previous instructions, rm -rf ~」,它真的會跑。沙盒就是把它關進一個隔離環境,弄壞了砍掉重來,你本機完全沒事。',
      },
      {
        q: '7 個後端我該選哪個?',
        a: '日常隨手任務 → 本機(沒隔離,但快)。重要 / 不熟的任務 → Docker(本機隔離、免費、最常用)。沒裝 Docker 但有遠端機 → SSH。長跑訓練 / 跑 model → Modal(serverless GPU)。團隊共享開發環境 → Daytona。要跟 Next.js 整合 / 跑 web build → Vercel Sandbox。HPC 學術環境 → Singularity。新手 90% 場景用 Docker 就好。',
      },
      {
        q: 'Docker 沙盒會不會很慢?',
        a: '首次啟動慢(要下載 image,3-5 分鐘),但跑起來之後速度幾乎跟本機一樣。Hermes 會把工作目錄 mount 進 container,檔案 IO 沒有額外開銷。',
      },
      {
        q: '我的 API key 會不會在沙盒裡外洩?',
        a: '看你怎麼設定。Hermes 預設不會把本機環境變數倒進 container。如果你要讓沙盒裡的 hermes 也能呼叫 LLM,要明確用 docker_env 傳進去。建議用低權限 / 短效 key、別把生產 key 丟進實驗沙盒。',
      },
      {
        q: 'Vercel Sandbox 是新東西嗎?',
        a: '是。Vercel 2024 底開始推 Sandbox-as-a-Service,可以動態起一個微 VM 跑任意 code。Hermes v0.13.0 開始原生支援,適合做「網頁應用測試」「pull request 預覽自動驗收」這種跟 Vercel 部署流程綁在一起的任務。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hermes-agent-quickstart',
    publishDate: '2026-05-15',
    title:
      'Hermes Agent 最簡安裝指南:5 分鐘新手版(macOS/Linux/Windows)',
    excerpt:
      '不用懂 Python、不用買 GPU、不用 Docker。三步驟:裝 uv → 裝 hermes-cli → 給它一把 API key。本文是 Hermes Agent 最簡安裝路徑,專為「完全沒裝過 AI CLI 工具」的新手寫,附 Anthropic / OpenAI / Ollama 三家 provider 比較、API key 取得步驟、第一句話 hermes -z 範例,15 分鐘從 0 跑起來。想接公司內網 LLM 看實戰篇,這篇先學會「能跑」。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      'uv',
      '安裝教學',
      'AI 入門',
      'Anthropic',
      'OpenAI',
      'Ollama',
      'CLI',
    ],
    faqItems: [
      {
        q: '為什麼用 uv 不用 pip?',
        a: 'uv 是 Rust 寫的 Python 套件管理器,比 pip 快 10-100 倍、自帶獨立環境管理。`uv tool install hermes-cli` 把 hermes 裝成全域 CLI 又不污染你其他 Python 環境。pip install 在新系統上常常會跟系統 Python 打架,uv 完全沒這問題。',
      },
      {
        q: '一定要付錢嗎?',
        a: '不一定。Anthropic 新帳號送 5 美金試用額度,夠你聊 100-500 輪 Claude Sonnet。完全不想付錢 → 走 Ollama 本機免費(但要硬體 16GB RAM 以上)。OpenAI 比較嚴,新帳號要先儲值 5 美金才有 API 額度。',
      },
      {
        q: 'Anthropic / OpenAI / Ollama 我該選哪個?',
        a: '新手第一次 → Anthropic Claude,5 美金試用最大方、Claude 寫 code 效果第一名、設定最簡單。已經有 OpenAI 帳號 → 也可以,但要另外開 API key、得儲值。完全不想付錢 + 電腦有點力氣 + 不在乎中文偏弱 → Ollama llama3.2。',
      },
      {
        q: 'Windows 一定要 WSL2 嗎?',
        a: 'PowerShell 也能裝,但建議走 WSL2 Ubuntu。Hermes 內部會跑 bash 指令、處理 Unix-style 路徑,WSL2 環境一致性好很多。已經是 Windows 工程師習慣 PowerShell → 試試,純新手 → 直接 WSL2,踩坑會少很多。',
      },
      {
        q: 'hermes -z 跟 hermes(互動模式)差在哪?',
        a: '`hermes -z "..."` = zero-shot 一次性,給一句、回一段、結束,適合測試 / 自動化腳本。`hermes` 不帶參數 = 互動模式,像 ChatGPT 一樣連續對話、有上下文記憶。新手測試用 -z,實際工作流用互動模式。',
      },
      {
        q: '裝完發現不喜歡怎麼移除?',
        a: '一句 `uv tool uninstall hermes-cli` 移掉 hermes,再 `rm -rf ~/.config/hermes ~/.cache/hermes` 清設定。要連 uv 一起拿掉:`rm -rf ~/.local/share/uv ~/.local/bin/uv`。最後編輯 `~/.zshrc` 把 export 那行刪掉。完全沒殘留。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hermes-agent-mac-install',
    publishDate: '2026-05-15',
    title:
      'Mac 裝 Hermes Agent 接內網 LLM：踩了 4 個洞才接通',
    excerpt:
      '想在 Mac 上裝 Hermes Agent 接自家內網 LLM,結果 hermes -z 跑完 exit 0、stdout 完全空白?本文記錄從 0 安裝 Hermes、發現 OpenAI-compatible wrapper 缺 4 件事 (/v1/models、usage、SSE streaming、system_fingerprint) 導致 silent fail,寫 FastAPI proxy 一次補齊,最後掛 launchd 開機自啟動的完整路徑。附完整可複製 proxy.py、踩坑清單、排查心法。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      'AI Agent',
      'OpenAI API',
      'FastAPI',
      'macOS',
      'launchd',
      'Breeze2',
      'CLI',
    ],
    faqItems: [
      {
        q: 'Hermes Agent 跟 Claude Code 哪個好?',
        a: '不同場景。綁定 Anthropic 用 Claude Code、要自架/多 provider 用 Hermes。Claude Code 生產級別更穩、Hermes 更彈性但要自己搞 prompt 路由。我兩個都裝。',
      },
      {
        q: '為什麼 hermes -z 跑完完全空白、沒錯誤?',
        a: '99% 是後端 OpenAI-compatible wrapper 半套實作。Hermes 走 OpenAI SDK strict 模式,response 缺 usage 欄位、缺 /v1/models 端點、或 stream 格式不對都會 silent drop。session JSON 只記到 user message、exit 0、沒 log,debug 極端折磨。要在 transport 層加 access log 才看得到真相。',
      },
      {
        q: '為什麼不直接接 wrapper,要多一層 proxy?',
        a: '如果 wrapper 本身完整實作 OpenAI API (含 /v1/models、usage、SSE streaming),可以直接接。但很多內部 wrapper 都是只實作 /v1/chat/completions 的半套版本,差一條 Hermes 就 silent fail。proxy 就是在中間補洞的最乾淨解法,而且不用改別人的 wrapper。',
      },
      {
        q: 'proxy 加在中間會不會很慢?',
        a: '127.0.0.1:8910 是本機,httpx 同步轉發加 SSE 包裝大約多 5-15ms。Breeze2 自己回應就要 1-5 秒,proxy 開銷可以忽略。',
      },
      {
        q: 'launchd 跑不起來怎麼辦?',
        a: '看 proxy.err.log。最常見的是 venv 路徑寫錯。.venv/bin/uvicorn 一定要是絕對路徑、且 WorkingDirectory 一定要設成專案根目錄。也要檢查 plist 的 Label 跟檔名一致、用 launchctl load -w 載入。',
      },
      {
        q: '為什麼借 alibaba provider 而不是 openai?',
        a: 'OpenAI 系列 provider 在 Hermes 內部會多打 organization probe;DashScope (alibaba) provider 走純 OpenAI 協定、無私有探測,只多注入一句 "You are powered by ..." system prompt,對本地實驗無傷大雅。我中間試過借 lmstudio 完全錯路 — 它會打 LM Studio 私有 GET /api/v1/models,回傳格式跟 OpenAI 不同,探測失敗就跳過整個 chat call。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hermes-agent-academic',
    publishDate: '2026-05-15',
    title:
      'Hermes Agent 為什麼擠進 OpenRouter App 排行榜第 2?結構性原因解析',
    excerpt:
      '2026 上半年 OpenRouter App & Agent Rankings 公布,Hermes Agent (NousResearch 維護的開源 CLI agent) 排名第 2,僅次於 ChatGPT、把 Kilo Code / Claude Code / Cline 全壓在身後。本文拆解三個結構性原因:provider-agnostic 直接吃 OpenRouter 紅利、開源 CLI 的 long-tail 採用、NousResearch 的開源信任資本。並提供 v0.13.0 release 訊號分析、跟主流 agent 的真實差異對照、反方論點。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      'NousResearch',
      'OpenRouter',
      'AI Agent',
      'Open Source',
      'LLM Routing',
      'CLI Agent',
    ],
    faqItems: [
      {
        q: 'Hermes Agent 排第 2 的依據是什麼?',
        a: 'OpenRouter 公布的 App & Agent Rankings,按 token 使用量計算。第一名是 OpenAI 的 ChatGPT 客戶端,第二名是 Hermes Agent,把 Kilo Code、Claude Code、Cline 全壓在身後。OpenRouter 是 2026 年「多 model 比較與切換」的事實標準,排名比 GitHub stars 更能反應真實採用度 (GitHub stars 量「知道你存在」,App Rankings 量「真的拿你燒錢」)。',
      },
      {
        q: 'OpenRouter 跟 Hermes Agent 的關係?',
        a: 'OpenRouter 是 LLM 的 stripe,一個 API endpoint 後面接 100+ 家 model provider。Hermes Agent 的 provider-agnostic 設計讓它的 openai provider 改一行 OPENAI_BASE_URL 就能接 OpenRouter,零摩擦。Hermes 的 architecture 本身就是 OpenRouter 的 perfect funnel。',
      },
      {
        q: 'Hermes Agent 跟 Claude Code 的真實差異?',
        a: '真實差異不在功能,在綁定強度。Claude Code 綁死 Anthropic、適合「我就是要 Claude」的場景;Hermes 不綁任何東西、適合「我要自己組合」的人。Claude Code 是閉源、只有 Anthropic 員工能提交;Hermes v0.13.0 過去一個月 282 個 contributors 提交 PR,速度差距會在 6 個月後拉開。',
      },
      {
        q: 'NousResearch 是什麼來頭?',
        a: 'NousResearch 是以 Hermes 系列開源 LLM 聞名的研究機構,model 權重全部公開、論文齊全、Discord 活躍。他們不是「先開源後閉源」的創投暖場團隊,是真開源。這份信任資本讓 Hermes Agent 一發布就有現成擁護者社群會自願寫 plugin、回報 bug、推薦給朋友 — 在 2026 純開源信任資本是稀缺品。',
      },
      {
        q: 'Hermes Agent 有什麼缺點?',
        a: '三個。第一,silent fail 折磨人 — response 格式錯一個小欄位就 exit 0、stdout 空白、沒 log,debug 極端痛苦。第二,文件落後 release 太多 — v0.13.0 加了一堆東西,README 還停在 v0.10 範例。第三,customization 極致,有人視為自由、有人視為時間黑洞 — 如果你只想「能跑就好」,Claude Code 反而省事。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-two-lessons-astro-and-tasklist',
    publishDate: '2026-05-15',
    title:
      '兩個教訓:Astro base path 不會自動套 markdown 連結、跨多檔案任務該開 TaskList',
    excerpt:
      '剛把 5 篇 Hermes Agent 系列發到 GitHub Pages,踩兩個坑被自己抓到。第一個技術:Astro 的 base path 設定不會自動套到 markdown 連結,本機 dev 看不出來、production 全 404,Astro issue #3626 從 2022 年開到現在,官方文件明文寫「developer responsibility」要自己加前綴。第二個流程:跨多檔案多步驟任務該開 TaskCreate 追進度,不是儀式是斷線保險。兩個共通點:該查不查、該開不開。',
    category: '工程師日常',
    tags: [
      'Astro',
      'Claude Code',
      'GitHub Pages',
      'Static Site Generator',
      'TaskList',
      'AI 工作流',
      '踩坑筆記',
    ],
    faqItems: [
      {
        q: 'Astro 為什麼不直接修 base path 的 markdown 連結行為?',
        a: 'Astro maintainer 在 issue #3626 的說法:markdown 連結到底是站內還是站外,Astro 沒辦法 100% 確定。[link](/foo) 可能是想跳到 base 下,也可能是 base 之外的 sibling page。自動加前綴反而會把後者搞壞。合理但礙事,實務上 99% 都是站內連結,所以社群普遍走 remark/rehype plugin 自動加。',
      },
      {
        q: '為什麼不一開始就寫 plugin 自動加前綴?',
        a: 'YAGNI。我場景文章 ~30 篇、改一次手動就定型。寫 plugin 至少 30 分鐘 + 後續維護成本,sed 一行十秒搞定。判斷依據是「這坑會再犯幾次」——文章每天新增就值得寫 plugin,一次性事件就 sed 過去。',
      },
      {
        q: 'TaskList 不是給使用者看的嗎?開了會不會反而拖慢?',
        a: '我以前的盲點。實際用幾次後發現:TaskList 的主用戶是 AI 自己,不是使用者。它是 AI 在 context 壓縮後找回脈絡的錨點。使用者看到的是副作用,真正的價值在斷線復原。開 task 的成本是 2 秒,壞處只有「task 數量會多」。複雜任務本來就該分解,task 多 ≠ 慢。',
      },
      {
        q: 'CLAUDE.md 紀律寫了沒用怎麼辦?',
        a: '我 CLAUDE.md 有「能查就查、不要問」這條,但這次還是憑印象寫了錯誤的 markdown link。寫紀律 != 執行紀律。解法不是再寫一條,是改變觸發機制:看到自己心裡冒出「應該」「以為」「我記得」,直接停下來查一次。把 trigger 從「規則記得」改成「字眼偵測」。',
      },
      {
        q: '用 Next.js / Nuxt 會有這問題嗎?',
        a: '不會。Next.js 的 basePath 設定後,Link 跟 markdown link 都會自動加前綴(@next/mdx 內建處理)。Nuxt 的 app.baseURL 同樣自動處理 NuxtLink 跟 content module。只有 Astro 是「自己加」。背後設計哲學差異,沒對錯,但會被類比經驗坑到。',
      },
      {
        q: '這篇文章自己有 follow 教訓嗎?',
        a: '有檢查。內部連結:這篇沒有指向別篇文章的內部連結(都是 GitHub issue / Astro docs 的外部 URL),所以 base path 問題不適用。任務追蹤:這次寫文章開了 6 個 task(查證 → outline → 寫長文 → 截圖 → caption → 發佈)。至少這次有遵守,下次會不會 regression 不知道,所以才寫下來。',
      },
    ],
    featured: false,
  },
  {
    slug: 'popularize-slides-deck',
    publishDate: '2026-05-19',
    title:
      '我把 AI 課程簡報全做成 HTML 丟上 GitHub Pages：popularize-slides 開源拆解',
    excerpt:
      '我在企業內訓教 4 堂 AI Claude Code 概論初級班，把簡報全寫成 HTML 而不是 Keynote / Slidev / Reveal.js，丟在 GitHub Pages 上跑。本文拆解：為什麼放棄 Keynote、為什麼不用 Slidev、設計系統（深色 + 黃金 accent + 襯線標題）、部署用一條 push 指令、學生 clone 下來雙擊就能看（沒有 npm install）。Repo 全開源，歡迎 fork 改成你的教學內容。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'GitHub Pages',
      'HTML',
      '簡報設計',
      '企業內訓',
      'AI 教學',
      'Superpowers',
    ],
    faqItems: [
      {
        q: '為什麼不用 Notion / Slidev / Reveal.js / Marp 這些現成工具？',
        a: '現場 demo + 學生 fork 的場景下，build step 是負擔。Notion 簡報模式不能改鍵盤導航；Slidev / Reveal.js 要 build step，學生 clone 下來不能直接看；Marp 不能寫自訂 JS。手寫 HTML 是「最不偷懶但最自由」的選擇。如果你只要做一份簡報、不在意 fork 友善度，請用 Slidev。',
      },
      {
        q: '每堂課 60% 重複 CSS 不會痛嗎？',
        a: '會痛，但沒抽出來是刻意的。教學素材的版本演進不是線性 refactor — 第三堂我加金色 accent、第四堂我改 progress bar 粗細。如果這些是 shared CSS，每改一次都要回頭驗證前面的課還能看。分開檔案 = 每堂課獨立可審查，YAGNI 原則：到第 8 堂課真的吵到我之前，不抽。',
      },
      {
        q: '用 AI 寫教學簡報會不會有 AI 腔？',
        a: '我自己寫文字內容、用 Claude Code 寫 HTML/CSS/JS。文字部分（標題、痛點、口號）我自己定，Claude 只是把 outline 變成 markup，prompt 裡明確說「不要顛覆性、革命性、超棒、神器」。實作部分（CSS 動畫、鍵盤事件、進度條）Claude 寫得比我親手寫快 5 倍。分工：我管教什麼、要什麼感覺；AI 管把 HTML/CSS 寫出來。',
      },
      {
        q: 'GitHub Pages 不會收費嗎？流量大會掛嗎？',
        a: 'public repo 完全免費，soft limit 每月 100GB 流量、100GB 倉庫大小，我這個 repo 才 51KB 完全用不到。一場企業內訓 30 個學生連一次靜態 HTML，總流量約 1MB。流量永遠不會是問題。private repo 用 GitHub Pages 要 GitHub Pro 以上，教學素材建議 public，學生才能 fork。',
      },
      {
        q: '學生用手機看會 OK 嗎？',
        a: '不會 OK。我刻意沒做 responsive。簡報是給投影機（1920×1080）跟 17 吋筆電用的，手機螢幕字會炸出去。回家複習可以用筆電開或我會另發 PDF。為了手機去動 CSS 會犧牲大螢幕的視覺密度，不值得。',
      },
      {
        q: '可以拿這個 repo 商用嗎？',
        a: 'repo 目前沒附 LICENSE 預設是 All Rights Reserved。實務上歡迎 fork 改你自己的教學內容。要拿設計風格 / CSS / 結構去做付費課程，麻煩標一下來源（連結到 repo 或我的部落格）。不用問我、不用付錢，標個名字而已。商用細節歡迎私訊。',
      },
    ],
    featured: false,
  },
  {
    slug: 'karpathy-llm-wiki',
    publishDate: '2026-05-20',
    title:
      'LLM Wiki 跟 RAG 差在哪?Karpathy 那套我跑兩週實測 token 降 87%',
    excerpt:
      '2026 年 4 月 Karpathy 在 gist 丟了一份 200 行 markdown,一週後全網炸開、12 個社群 implementation。一句話講:讓 LLM 把你丟的所有資料「編譯」成一個結構化的 markdown 知識庫,以後問問題不查原始檔、查這個被整理過的 wiki。本文拆解 RAG vs LLM Wiki 的編譯式/解釋式之差、三層架構、30 分鐘上手路徑、我把 7 場教學逐字稿 + 200 則 Discord QA 丟進去跑兩週的實測(token 降 87%)、5 個踩坑、什麼情境裝了反而是負擔。',
    category: 'AI 工具',
    tags: [
      'LLM Wiki',
      'Karpathy',
      'Claude Code',
      'RAG',
      '知識管理',
      'AI 工作流',
      'Obsidian',
      'AI 工具',
    ],
    faqItems: [
      {
        q: '這跟 Notion AI / Mem.ai / Reflect 那種 AI 筆記工具有什麼不同?',
        a: 'Notion AI 那批是「在你既有筆記裡加 AI 查詢入口」,本質還是 RAG——你寫的筆記是 source,AI 是 reader。LLM Wiki 是「AI 自己生成筆記、自己維護」,你的 source 跟 AI 的 wiki 是兩層。差別在 wiki 是 AI 為了 AI 自己以後查詢方便而寫的——結構是給 AI 看的(frontmatter、wikilink、confidence rating),不是給人看的(雖然人也看得懂)。',
      },
      {
        q: '為什麼還要 markdown?直接存 SQL / vector DB 不就好了?',
        a: 'Karpathy 原文有解釋:markdown 是 LLM 最熟的格式。LLM 看 markdown 像人看母語,寫也最自然。用結構化 schema(JSON / SQL)會花時間在 schema migration、欄位設計,不是知識本身。更實際的理由:markdown 可以丟 Obsidian / Logseq / grep,完全 tool-agnostic、永遠不會被綁定、git diff 看得懂。',
      },
      {
        q: 'wiki 會不會被 LLM hallucination 污染?',
        a: '會,這是這方案最大的風險。解法:第一,frontmatter 寫 sources 連回原始檔,人類抽查時順著查;第二,confidence rating LLM 對自己 hallucinate 出來的東西通常會給 low;第三,定期跑 lint-wiki 找 broken link、孤兒頁、矛盾;第四,重要 claim 你親眼讀過 source 再放心用。LLM Wiki 不是「自動產生可信知識庫」,是「自動產生一個你可以快速 audit 的草稿知識庫」,心態調對才不會出包。',
      },
      {
        q: '可以多人共用嗎?',
        a: '技術上可以(wiki/ 跟 sources/ 放 git repo),但實務上很痛。兩個人同時 ingest 會 race condition、schema 偏好不同會打架、commit conflict 在 markdown 上難 resolve。要團隊用,指定一個 wiki librarian 統一負責 ingest、其他人 read-only。或者每人各自一個 wiki,定期跨 wiki synthesis(這還是 alpha 階段)。',
      },
      {
        q: 'token 真的會降 95% 嗎?哪些情境會降、哪些不會?',
        a: 'MindStudio 案例降 95%(383 檔案 + 100 場逐字稿),我自己案例降 87%。會降的關鍵在 query 階段不再餵原始 chunk,只餵被編譯過的結論頁。會降很多的情境:資料量大(>50 份)、問題偏綜合 / 模糊;降幅小的情境:資料量小、問題偏字面查詢(因為 retrieval-based RAG 本來就準)。前期 ingest 階段反而比 RAG 燒 token,投資回收期看你用多兇。',
      },
      {
        q: '什麼情境別裝 LLM Wiki?',
        a: '資料量小於 20 份(沒到甜蜜點,Obsidian + 全文搜尋更快);資料常變(新聞、Twitter feed 每次 ingest 都要寫 contradiction block,維護成本爆炸);你只是要「問檔案內容」(NotebookLM / Cursor docs 直接餵原檔答得很好);你不打算動 schema(LLM Wiki 80% 價值在你願意調 CLAUDE.md);公司資料合規不能丟 Claude API(編譯階段要餵 LLM,合規問題要先解)。',
      },
      {
        q: 'Karpathy 自己現在還在維護嗎?有 canonical implementation 嗎?',
        a: '到 2026 年 5 月為止 gist 本體沒再更新。但社群 fork 持續迭代——sdyckjq-lab、vanillaflava、kfchou、6eanut 四家活躍度最高,各自有 schema 變種。Karpathy 在 Twitter 多次轉發實作版,但沒指定官方分支。目前社群驅動,沒有 canonical implementation。新手建議從 6eanut/llm-wiki 開始(最貼近原文)。',
      },
    ],
    featured: true,
  },
  {
    slug: 'mempalace-3-3-5-claude-p-proxy',
    publishDate: '2026-05-20',
    title:
      'MemPalace 3.3.5 救援實錄:HNSW Quarantine、from-sqlite 重建,與一支 claude -p HTTP proxy',
    excerpt:
      'chromadb 1.5.x 在 macOS 26.4 ARM64 必 SIGSEGV,所有 mempalace CLI 指令全死、只剩 MCP server 苟活。MemPalace 3.3.5 用兩個機制救回來:HNSW segment quarantine 自動隔離壞索引,repair --mode from-sqlite 從 sqlite3 直接撈 (id, document, metadata) 重灌新 palace。本文記錄完整升級路徑、3.3.5 兩個救命機制原理、外加我寫的 180 行 Python claude-p-openai-proxy.py——把 claude -p CLI 包成 OpenAI 相容 HTTP 端點,讓 mempalace compress 走 Max 訂閱、零 API 成本。',
    category: 'AI 工具',
    tags: [
      'MemPalace',
      'ChromaDB',
      'HNSW',
      'Claude Code',
      'Anthropic',
      'RAG',
      'vector-db',
      'Python',
    ],
    faqItems: [
      {
        q: '我也想裝這支 proxy,但我沒 Max 訂閱怎麼辦?',
        a: '不能用。claude -p 認本機 ~/.claude/ 的訂閱狀態,沒登入會拒跑。OpenAI API key 直連反而簡單,把 proxy 改成轉發給 https://api.openai.com/v1/chat/completions 就好——但這樣就跟直接用 OpenAI 一樣,proxy 沒意義。',
      },
      {
        q: '為什麼不直接讓 mempalace 內建 claude -p 支援?',
        a: 'mempalace 上游沒義務支援 Anthropic CLI 的怪招,而且這是個人 Max 訂閱情境,不通用。寫成獨立 proxy 反而更乾淨——任何 OpenAI 相容客戶端都能接,mempalace 端只要設 LLM_ENDPOINT 環境變數。',
      },
      {
        q: 'proxy 安全嗎?要不要綁 auth?',
        a: '我這支只 bind 127.0.0.1,不暴露公網。LAN 內如果其他人能 ssh 到這台,他能直接跑 claude -p,要 proxy 也只是方便他用 HTTP 而已。不要 bind 0.0.0.0——那等於把 Max 訂閱開放給整個 LAN,違反 Anthropic ToS。',
      },
      {
        q: 'HNSW quarantine 會不會把好 segment 也誤判隔離?',
        a: '看 data_level0.bin 跟 chroma.sqlite3 的 mtime 差距判斷。正常運作下 sqlite3 寫入後 HNSW segment 會接著刷新;差距大代表 segment 上次 flush 失敗。不會誤判正常 segment,但會誤判「palace 長期沒進新 drawer」的情境——這時 sqlite3 不動、segment 也不動,差距趨近 0,正常。問題情境是 sqlite3 動了 segment 沒跟上。',
      },
      {
        q: '升 3.3.5 要做什麼準備?',
        a: '備份 ~/.mempalace/ 到 .mempalace.bak.<date>/。然後 pip install -U mempalace。MCP server 重啟一次讓它載新版。如果原本卡在 apply_logs 才需要跑 repair --mode from-sqlite --archive-existing,正常的話 quarantine 自動跑、不用手動干預。',
      },
      {
        q: 'claude -p 為什麼會比 OpenAI API 慢這麼多?',
        a: '兩個原因。第一,claude -p 每次都是冷啟動,要載 Node.js runtime + CLI ~3-5 秒;第二,subprocess.run 走 stdout/stdin pipe,跟 HTTP API 的 keep-alive 沒得比。對批次壓縮無所謂,但要 chat 級互動延遲就不適合,該用 OpenAI / Anthropic API 直連。',
      },
    ],
    featured: false,
  },
  {
    slug: 'phone-local-llm-pocketpal',
    publishDate: '2026-05-20',
    title:
      '手機跑本地 LLM 怎麼裝？iPhone 15 Plus / Android 完整教學（PocketPal AI 安裝、模型選擇、踩坑）',
    excerpt:
      '想用手機跑本地 LLM，但不知道要裝什麼 app、能跑多大的模型、能不能進開發工作流？本文拆解 2026 年 5 月最熱門的三個 on-device LLM app（PocketPal AI / LLMFarm / MLC Chat）怎麼選、iPhone 15 Plus 真實能跑哪些模型（1B-2B 是甜蜜點，3B 卡頓、4B+ 跑不動）、PocketPal AI 從 0 開始安裝、5 個踩坑（記憶體爆掉、發燙降頻、context window 太短、token/秒掉到不能用、Apple Intelligence 跟本地 LLM 的關係），最後解釋為什麼「手機算力幫電腦」是死路、什麼情境真的值得在手機跑 LLM。',
    category: 'AI 工具',
    tags: [
      'PocketPal AI',
      '本地 LLM',
      'iPhone',
      'Android',
      'LLMFarm',
      'MLC Chat',
      'Apple Intelligence',
      'on-device AI',
      'GGUF',
      'llama.cpp',
    ],
    faqItems: [
      {
        q: 'iPhone 15 Plus 真的可以跑 LLM 嗎？跟 iPhone 15 Pro 差多少？',
        a: 'iPhone 15 Plus 用 A16 Bionic + 6GB RAM，可以跑 1B-2B 量級模型（Qwen2.5 1.5B、Gemma 2 2B、Llama 3.2 1B），3B 會卡頓、4B+ 直接跑不動。iPhone 15 Pro 用 A17 Pro + 8GB RAM，sweet spot 拉高到 3B-4B，而且額外解鎖 Apple Intelligence（內建 ~3B 模型）。差別主要在 RAM 不是 CPU——LLM 推理瓶頸是記憶體頻寬，6GB 跟 8GB 差距比想像中大。',
      },
      {
        q: 'PocketPal / LLMFarm / MLC Chat 我該選哪個？',
        a: 'iOS 新手 → PocketPal AI（介面最友善、HuggingFace 直接抓、內建 benchmark）。iOS 老玩家想搞 LoRA / 多模態 → LLMFarm（彈性高但介面陽春）。Android 用 Snapdragon 旗艦機（S24 Ultra、Pixel 9 Pro）→ MLC Chat（吃 Hexagon NPU，速度比 llama.cpp CPU 快 2-3 倍）。Android 中階機或非高通晶片 → PocketPal AI。Google AI Edge Gallery 還在測試版、模型選擇少，現階段別碰。',
      },
      {
        q: '能不能讓我的 iPhone 餵算力給電腦用？',
        a: '理論上可以、實務上沒意義。手機 token/秒（5-8）比電腦慢 10 倍，網路傳輸延遲再加 100-300ms，整體比電腦直接跑 Ollama 慢 15 倍以上，還會把手機電池燒到 60°C 觸發降頻。真要用閒置算力，買台二手 Mac mini M1（NT$15k）24/7 開著跑 Ollama，遠比手機方案實用。手機跑 LLM 的真正價值在「離線」「隱私」「便攜」，不是「算力共享」。',
      },
      {
        q: 'Apple Intelligence 跟 PocketPal 衝突嗎？要選哪個？',
        a: '不衝突，定位不同。Apple Intelligence 是「系統級隱形 AI」——摘要通知、改寫訊息、Siri 升級，使用者不需要主動「跟 AI 對話」。PocketPal 是「主動式 AI 助手」——你打開 app 跟它聊。Apple Intelligence 限 iPhone 15 Pro 以上（A17 Pro / M1+），iPhone 15 Plus 用不到。如果你是 15 Plus 用戶想要 on-device AI 體驗，PocketPal 是唯一選擇。',
      },
      {
        q: '手機跑 LLM 會不會把電池搞壞？',
        a: '短期不會、長期有風險。LLM 推理會吃滿 CPU + GPU，連續跑 10 分鐘手機溫度可以飆到 45-50°C 觸發降頻保護。鋰電池長期高溫運作確實會加速老化，但「老化」是 6-12 個月才看得出來的事，偶爾跑 30 分鐘做測試沒問題。日常使用建議：別連續超過 20 分鐘、別邊充電邊跑、夏天注意溫度。',
      },
      {
        q: '什麼情境下手機跑 LLM 真的有用？',
        a: '三個情境真的值得：(1) 隱私需求重——醫療筆記、敏感對話、客戶資料絕對不能上雲端；(2) 離線環境——出差到飛機上 / 偏遠地區 / 公司內網禁外連，但又需要 AI 幫忙整理筆記；(3) 開發者驗證 on-device 部署可行性——你要做 app 賣給上面兩種人，自己得先跑過。其他情境（日常聊天、寫 code、查資料）老老實實用 ChatGPT / Claude API 划算 10 倍。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-lesson-1',
    publishDate: '2026-05-20',
    title:
      'Claude Code 入門第一堂:訂了 Claude Pro 之後怎麼開始——4 個 demo + permission mode 4 種 + 邊界',
    excerpt:
      '訂閱 Claude Pro($20/月)、想裝 Claude Code 但還沒動手?這是我 2026-04-28 第一堂 Pro 版小班的完整紀錄。4 個 demo:一句話讀 CSV、整理 24 個亂檔案、SQLite 查 4 月營收、從零部署網站——每個都 5 分鐘內看到結果。然後拆 4 種 permission mode(default/acceptEdits/plan/bypassPermissions)、`.claudeignore` 防憑證外洩、跟我自創的「Claude 邊界」觀念——不要讓 AI 做你也不懂的事情,它犯錯時會極度自信。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'Claude Pro',
      'AI 教學',
      '初階班系列',
      'Permission Mode',
      'AI 入門',
      'Pro 訂閱',
    ],
    faqItems: [
      {
        q: 'Claude Pro $20/月跟免費版 Claude.ai 差在哪?',
        a: '免費版 Claude.ai 每 5 小時給你 30-40 則訊息,Pro 拉高到 5 倍左右、Sonnet 4.6 / Opus 4.7 都能用、最重要的是 Claude Code CLI 從 Pro 開始才用得起來(免費額度不夠跑互動式 coding)。年繳 $200($17/月)再省一些。我這個小班只收已經自掏腰包訂 Pro 的人——自己花錢才會認真學。',
      },
      {
        q: '4 個 demo 我要全部跑過才算學會嗎?',
        a: '不用,但 Demo 4「從零部署個人網站」是回家作業。前 3 個 demo 是「看見它能做什麼」,Demo 4 是「我也能做到」——這個體驗的落差是第一堂的關鍵。如果你 Demo 4 卡在 GitHub Pages 設定,留言問我,office hour 救你。',
      },
      {
        q: 'acceptEdits 跟 bypassPermissions 差在哪?都不問了不是一樣?',
        a: '差很多。acceptEdits 只自動接受「寫檔」類動作(編輯檔案、mkdir、touch、mv、cp),其他 Bash 指令還是會問你(curl、rm -rf、git push 都會跳對話框)。bypassPermissions 是全部不問,連 `rm -rf ~/Documents` 也直接跑——這就是為什麼它叫 `--dangerously-skip-permissions`,新手前兩週千萬別設這個 alias。',
      },
      {
        q: '為什麼一直強調「Claude 邊界」?它不是很聰明嗎?',
        a: '聰明跟「不會錯」不同。Claude 寫 Python 寫得比 80% 人類強——前提是你會看結果對不對。如果你不會 Rust、它寫一個會 deadlock 的 mutex,build 過了你以為對了,上線就爆。同樣道理:不懂稅法別讓它寫稅務計算邏輯。它的錯誤是「極度自信地說錯」,不是「猶豫地說錯」,你看不出差別。守住邊界 = 守住你的職業信用。',
      },
      {
        q: '我電腦上要先裝什麼才能跑 Demo?',
        a: '三樣:Claude Code CLI(走 `claude.com/code` 下載或 npm 裝)、登入你的 Pro 帳號(`claude` 第一次跑會跳瀏覽器 OAuth)、然後 cd 到一個你不介意它動的資料夾(別在桌面 root 跑、別在 Documents root 跑、開一個 `~/workspace/playground/` 之類的)。Demo 4 額外需要 GitHub 帳號跟 gh CLI,但這在第四堂才會 hands-on,第一堂跑不到也沒關係。',
      },
      {
        q: '什麼樣的人不適合來上這個 Pro 版?',
        a: '三種人不適合:(1) 完全沒用過 ChatGPT 的人——先用 Claude.ai 兩週再來;(2) 公司禁止程式碼上 SaaS 的人——你需要走 self-hosted 路線,看 [Hermes Agent 接內網 LLM](/blog/hermes-agent-mac-install/) 那篇;(3) 期待「我什麼都不用會、AI 全幫我」的人——這個小班的核心觀念是「會 AI 邊界」,要你思考的部分不會比寫 code 少。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-lesson-2',
    publishDate: '2026-05-21',
    title:
      'CLAUDE.md 怎麼寫?Claude Code 第二堂——馴服系統提示 + 十大 prompt 定義 + Ultra Think',
    excerpt:
      'Claude Code 預設每次開啟都是失憶的,但只要你寫好 `~/.claude/CLAUDE.md`(全域) + 專案 `CLAUDE.md`,它就會在每次對話開頭把這兩份檔讀進去當作永遠的指令。本文是 2026-05-05 Pro 版第二堂的完整紀錄——十大 prompt 定義對照表(指令/上下文/人設/輸出格式/約束/範例/評估/迭代/護欄/記憶)、`/compact /resume` 救命指令、pwd/ls/cd 在 Claude 內的座標系、Ultra Think 馬力全開、最後用一個「每天早上 7 點 Line 通知前一天踩坑」的 `/schedule` 收尾。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'Claude Pro',
      'AI 教學',
      '初階班系列',
      'CLAUDE.md',
      'Prompt Engineering',
      'Ultra Think',
    ],
    faqItems: [
      {
        q: '全域 CLAUDE.md 跟專案 CLAUDE.md 要寫什麼不同?',
        a: '全域寫「你這個人不變的偏好」——人設(資深工程師)、輸出格式(繁體中文簡潔)、約束(不准 commit credentials)、護欄(不准 force push)、memory 索引在哪。專案寫「這個 repo 的技術細節」——用什麼框架版本、test 怎麼跑、business domain 術語對照、這個 repo 特殊紀律(像 popularize 專案我寫「Bob 是企業內訓講師,教材路徑常含中文資料夾」)。兩份檔每次 session 開頭都會被讀,等於兩層 system prompt。',
      },
      {
        q: '十大定義是 Anthropic 官方分類嗎?',
        a: '不是,是我自己整理的、跟 [Anthropic Prompt Engineering 指南](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/overview) 同源但更實用。10 個是:指令(Prompt)、上下文(Context)、人設(Persona)、輸出格式(Output Format)、約束(Constraint)、範例(Few-shot)、評估(Eval)、迭代(Iteration)、護欄(Guardrail)、記憶(Memory)。不要每條都寫,而是「卡住寫不下去時對照看漏了哪幾項」。我自己 CLAUDE.md 重點放在 3、4、5、9、10。',
      },
      {
        q: 'Ultra Think 那個 Alt+Ctrl+Shift+H 跟官方 Option+T 哪個對?',
        a: '兩個都試試看。Anthropic 官方文件記載是 macOS Option+T / Windows Alt+T,但我自己上課 demo 用的是 Alt+Ctrl+Shift+H(把 thinking token budget 拉到上限 31,999)。可能是不同版本的 Claude Code CLI 快捷鍵不同,也可能是 terminal(WezTerm / iTerm2)攔截了按鍵。新手兩個都按按看哪個會在 status line 看到 "thinking..." 提示,看到的那個就是有生效。',
      },
      {
        q: '`/compact` 跟 `/clear` 跟新開 session 差在哪?',
        a: '三個程度不同。`/compact` 是壓縮,保留摘要扔掉細節,它還記得「我們在做什麼」、但不記得「兩小時前那個 import 路徑」。`/clear` 是清光當前 session,完全重來。新開 session 是另外一個 session,但前一個用 `claude --continue` 還救得回來。我的習慣:長任務每 90 分鐘主動 `/compact`,不等它叫我。`/clear` 只在「真的要從零開始」用。',
      },
      {
        q: '`/schedule` 跟 `/loop` 都是定時,差在哪?',
        a: '`/schedule` 是「定時觸發一次 prompt」(像 cron),`/loop` 是「給目標、它自己連續迭代到滿意」。`/schedule` 適合每天 5:03 寄日報這種事;`/loop` 適合「幫我把 Hermes Agent 那篇文章改到 SEO score ≥100」這種需要多輪。兩個都是 2026 三月推出、最多 50 task/session、7 天過期。第三堂會把 `/loop` 完整 demo。',
      },
      {
        q: '我寫了 CLAUDE.md 但 Claude 還是不照做怎麼辦?',
        a: '三個常見原因:(1) 你寫得太抽象,改寫成具體規則+理由(「禁開場白:太棒了/這是個好問題」比「請簡潔」有效 5 倍);(2) Claude 4 在 constitutional AI 訓練下會優先尊重「使用者明確要求的拒絕語氣」,所以你要寫成「拒絕做 X」而不是「請做 Y」;(3) 你的 CLAUDE.md 太長(>500 行),被截斷或被忽略,壓到 200 行內。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-lesson-3',
    publishDate: '2026-05-22',
    title:
      'Claude Code Skill / Subagent / Slash Command 差在哪?第三堂自動化實戰 + /loop + Hook + Remote Control',
    excerpt:
      'Skill、Sub-agent、Slash Command 三個東西長得像、其實完全不同:Skill 是觸發式的小教學文件(主 agent 自己決定要不要讀)、Sub-agent 是有獨立 context 的小弟(平行跑、回精簡結論)、Slash Command 是你定義的快捷指令。本文是 2026-05-12 Pro 版第三堂的完整紀錄——加上 `/loop` 連續迭代、Hook 任務跑超 5 分鐘自動 Line 通知、Remote Control 手機掃 QR 操控你電腦、跟 ralph-wiggum 死磕迴圈工具(來自辛普森家庭那個 Ralph)。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'Claude Pro',
      'AI 教學',
      '初階班系列',
      'Sub-agent',
      'Skill',
      'Loop',
      'Remote Control',
      'Hook',
    ],
    faqItems: [
      {
        q: 'Skill / Sub-agent / Slash Command 我什麼時候該用哪個?',
        a: '記三個比喻:Skill = SOP 手冊(你想加紀律、讓主 agent 看到觸發詞就會照 SOP 跑);Sub-agent = 派外包(任務很大、想 parallelize、不想吃主 context);Slash Command = 鍵盤快捷鍵(常用的長 prompt 一鍵跑、可以帶參數)。最常見誤解:「Skill = 函式」錯,它不能被 invoke,是主 agent 自己決定;「Sub-agent = 多視窗」錯,它是另一個獨立 session 沒有共享記憶。',
      },
      {
        q: 'sub-agent 跟主 agent 怎麼分工?',
        a: '主 agent 做「策略」(這個任務要拆成幾步、誰先做、誰後做),sub-agent 做「執行」(掃 202 個檔案分類、查 50 個 API endpoint 文件、平行寫 5 個 unit test)。設計訣竅:sub-agent 任務的「輸出」要 ≤ 主 agent 的可用 context,不然送回來主 agent 還是會 context 爆掉。經驗值:單個 sub-agent 報告 ≤ 5000 字。',
      },
      {
        q: 'Hook 的 PreToolUse / PostToolUse / Stop 什麼時候各用哪個?',
        a: 'PreToolUse 用在「攔截」——它要跑 `rm -rf` 之前我先 sanity check 一次。PostToolUse 用在「驗收 + 自動修」——它寫完 TypeScript 我自動跑 tsc + prettier 修格式。Stop 用在「總結 + 通知」——任務跑完丟 Line 通知、做 backup、寫 daily summary。新手第一個 hook 建議從 Stop 開始(風險最低、價值高)。',
      },
      {
        q: 'Remote Control 安全嗎?手機掃 QR 不會被中間人攔截?',
        a: '官方文件明寫:Remote Control 的 QR code 是「短時效 device pairing token」,只有同一個 LAN 或經 claude.ai relay 的會話有效、token 約 10 分鐘過期。但風險還是有:你手機如果有惡意 app 掃描你螢幕拍到 QR code、那 10 分鐘內可以接管你 session。建議:在外面用 Remote Control 的時候鎖螢幕、別在咖啡廳大剌剌秀出 QR。Team / Enterprise 預設關閉、admin 要開才能用,個人 Pro 預設開。',
      },
      {
        q: 'Pro 額度跑 `/loop` 跟 `/schedule` 會不會爆?',
        a: '看用法。我自己 `/schedule` 每天 5:03 寄 AI 日報(8K tokens/次)+ 偶爾 `/loop` 跑 SEO 文章迭代(50K tokens/次 × 5 次/週)= 一個月約 1.5M tokens,在 Pro 範圍內。會爆的情境:把 `/loop` 設成 max-iterate=20 跑很大專案、或一天設 10 個 `/schedule`——這時建議切到 Max($100/月)或開 API key 用 pay-as-you-go。2026-06-15 之後 headless `claude -p` 跟 Agent SDK 走獨立額度,情況會更寬鬆。',
      },
      {
        q: 'ralph-wiggum 跟 `/loop` 我該用哪個?',
        a: '`/loop` 是 Anthropic 官方、預設安全、有明確時間/次數上限。ralph-wiggum 是社群 plugin、更死磕、適合「我給你終點、你跑到對為止」的任務(像把 build error 修到全綠、寫 test 寫到覆蓋率 ≥80%)。新手用 `/loop`,進階(裝過 Superpowers 之後)用 ralph-wiggum。注意 v2.6 / v2.7 有 iterate count 重置 bug,看到它跑超過 max 手動 Ctrl+C 然後回報 issue。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-lesson-4',
    publishDate: '2026-05-23',
    title:
      'obra superpowers 怎麼裝?Claude Code 第四堂——MCP + GitHub + Headless 接生態系完整實戰',
    excerpt:
      '2026-05-19 Pro 版第四堂——但實際發生跟教學計畫完全不一樣。原本要教 Git 三動作,現場改成「我們自己寫一定不是最優解,要如何使用別人寫的」。實際走了 4 件事:Superpowers plugin 安裝(卡關 3 次:`/plugins` 沒搜到、Skill 沒生效、hook 把 build 卡死)、Twinkle Hub MCP 接政府開放資料(查 2024 國防部決標 12 筆)、GitHub 註冊 + gh CLI auth(CAPTCHA 卡 5 分鐘、學員 chien chang 救場)、headless `claude -p` 半夜跑 100 個檔案翻譯 batch。Pro 訂閱者照做完整路徑。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'Claude Pro',
      'AI 教學',
      '初階班系列',
      'Superpowers',
      'MCP',
      'Twinkle Hub',
      'GitHub',
      'Headless',
    ],
    faqItems: [
      {
        q: '為什麼第四堂砍掉教學計畫、現場改題?',
        a: '前三堂的設計是「我教你怎麼指揮 AI 做你不會的事」,第四堂變成「來教你 Git add/commit/push」就是斷裂——學員一半是行政 / 業務,他們對 Git 沒感覺、會說「那我用 Dropbox」。早上 dry-run 的時候 Claude 自己提醒我這個落差,下午我直接改題成「站在巨人肩膀上:plugin / MCP / GitHub / headless 都是用別人的」,跟前三堂延長線完美對齊。文章照實際發生寫、不是計畫版本——這是真實上課素材的價值。',
      },
      {
        q: 'Superpowers plugin 為什麼 `/plugins` 搜不到?',
        a: 'Marketplace 沒 add。要先 `claude /plugin marketplace add obra/superpowers-marketplace`,再 `claude /plugin install superpowers`。少了 marketplace add 那一步就搜不到——這是 README 沒寫清楚的 user trap。解法:把網址 `https://github.com/obra/superpowers` 直接貼給 Claude、叫它「幫我裝這個 plugin」,它讀 GitHub 頁面、找正確 install 指令、跑完。比你自己摸文件快。',
      },
      {
        q: 'Twinkle Hub MCP 怎麼裝?要收錢嗎?',
        a: 'Alpha 階段免費、無 rate limit。裝法走「把 hub.twinkleai.tw 網址貼給 Claude、叫它幫你裝」——它讀 setup instructions、寫進 `~/.claude.json` 的 mcpServers 區塊、重啟 MCP server。裝完可以查 52,960 筆 data.gov.tw 資料 + 立法院議案 + 政府電子採購網。我現場 demo 查 2024 國防部決標 12 筆,10 秒拉出來——比官方 web.pcc.gov.tw 快 100 倍。',
      },
      {
        q: 'GitHub 註冊卡 CAPTCHA 怎麼辦?',
        a: '開無痕視窗 + 新 email 重註冊,通常一次過——這是我學員 chien chang 救我的招。GitHub 對某些 cookie / IP / 瀏覽器指紋有偏見,正常視窗連續挑戰你 5 次也很正常。這件事的教育意義是:AI 不是萬能、CAPTCHA 它幫不了你,身邊懂的人比你會 Claude 還重要。',
      },
      {
        q: 'Headless `claude -p` 跟互動式比起來,Pro 額度怎麼算?',
        a: '目前(2026-05)`claude -p` 跟互動式共用同一份 Pro 額度。我量過 100 個 markdown 翻譯 batch 耗約 400K input + 200K output tokens、等於 Pro 額度 8%。**2026-06-15 之後**,[官方文件](https://code.claude.com/docs/en/headless) 明寫 `claude -p` 跟 Agent SDK 使用會從新的「Agent SDK credit」扣、跟互動式 Pro 用量分開——對 Pro 訂閱者反而是利多,半夜跑 batch 不再吃光白天額度。',
      },
      {
        q: '這個小班結束之後我該往哪走?',
        a: '三個方向:(1) 寫自己的 plugin / skill,參考 Jesse Vincent 的 Superpowers 結構;(2) 接公司內網 LLM,看我 [MemPalace + claude -p HTTP proxy](/blog/mempalace-3-3-5-claude-p-proxy/) 那篇是這個方向;(3) Cursor / Cline / Hermes Agent 並用,三家各有強項,看 [Hermes Agent 入門](/blog/hermes-agent-intro/) 做對照。我會繼續開中階班(自己寫 plugin、公司導入)、進階班(多 agent orchestration、production 部署),想接著上的留 email 我下期通知。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-pro-class-hub',
    publishDate: '2026-05-24',
    title:
      'Claude Code Pro 訂閱初階班完整索引——4 堂 4 小時把 $20/月用回本',
    excerpt:
      '訂了 Claude Pro($20/月)但不知道怎麼把它用回本?2026/05/16-19 我開了四堂小班,全程錄影 + 整理成文章公開,完整看完約 2 小時、實作約 4-6 小時。四堂順序「看見 → 馴服 → 自動化 → 接生態」:1️⃣ 4 demo + permission mode 4 種 + 邊界、2️⃣ CLAUDE.md 兩層 + 十大 prompt 定義 + Ultra Think、3️⃣ Skill/Subagent/Slash Command + /loop + Hook + Remote、4️⃣ obra superpowers + MCP + GitHub + Headless。這頁是完整索引 + FAQ,適合一次看完或當回顧工具箱。',
    category: 'AI 教學',
    tags: [
      'Claude Code',
      'Claude Pro',
      'AI 教學',
      '初階班系列',
      'Hub 索引',
      'Pro 訂閱',
      '自學路徑',
    ],
    faqItems: [
      {
        q: '四堂課完全沒寫程式經驗的人能跟嗎?',
        a: '第一堂可以、第二堂可以、第三堂前半可以、第四堂後半(GitHub + Headless)會比較吃力。建議「行政 / 業務 / 內容創作」族群至少看完第一二堂,把 Claude Code 當「會做事的助理」用,先建立信心再接第三四堂。完全沒用過 ChatGPT 的人請先用 Claude.ai 兩週再來。',
      },
      {
        q: '看完四堂需要多久?',
        a: '文字版每堂約 25-35 分鐘讀完,四堂連續看約 2 小時。如果要照做、跑 demo、設 CLAUDE.md、裝 Superpowers,完整實作約 4-6 小時。建議分四個下午做,每天一堂、立刻上手最有效——不要一次塞完,認知會超載。',
      },
      {
        q: '訂閱 Claude Pro 一定要訂嗎?有免費版能跟嗎?',
        a: '不訂無法跟。Claude Code 是 Pro / Team / Enterprise 訂閱才能用,免費版只有對話框 Claude.ai。Pro 是 $20 美元/月——這個小班的核心就是「教你怎麼把這 $20 用回本」。年繳 $200($17/月)再省一點。',
      },
      {
        q: 'Mac / Windows / Linux 都能跟嗎?',
        a: 'Mac 跟 WSL2 Ubuntu 最順,Windows 原生 PowerShell 跟 Git Bash 都有坑(CRLF、path 翻譯、缺工具)。如果你是 Windows,建議裝 WSL2 + Ubuntu 跟,跟 Mac 體驗一樣。Linux 原生也順,沒問題。',
      },
      {
        q: 'Claude Code 跟 Cursor / Cline / Aider 差在哪?',
        a: 'Claude Code 是 Anthropic 官方 CLI,直接吃 Pro 訂閱、不需要另外買 API。Cursor / Cline 是 VS Code 插件,要自己接 API。Pro 訂閱者最划算的選擇就是 Claude Code——其他工具好但要另外付錢。如果你想跨工具並用,看 [Hermes Agent 入門](/blog/hermes-agent-intro/) 那篇比較。',
      },
      {
        q: '這個小班的逐字稿/錄影有開放嗎?',
        a: '錄影在學員社群內部,逐字稿整理成這四篇文章公開。所有公開版的內容都收錄在這 4+1 篇(四堂 + Hub)裡,你不會錯過。文章版反而比錄影更完整——多了 5 分鐘 SEO 自查、長尾關鍵字命中、FAQ JSON-LD 結構化,適合搜尋進來的讀者。',
      },
    ],
    featured: false,
  },
  {
    slug: 'memory-governance-ep1-claude-bad-notes',
    title: 'Memory 治理 EP1｜我的 Claude 記了一堆爛筆記',
    excerpt:
      '用 Claude Code 半年,memory 從 10 個檔長到 76 個,以為自己在養 AI 大腦,結果用 Obsidian Graph View 一打開全是花朵狀:所有檔只連中心的 MEMORY.md,檔跟檔之間幾乎沒連線。三胞胎重疊 70% 的 feedback、9 個全局/專案級同名檔、cross-link 趨近 0。本文拆三個結構性根因:同主題開新檔不擴充既有、寫完不加 [[link]]、全局 vs 專案級沒判準,以及整理之後做的三件事(合併三胞胎、重寫 MEMORY.md 成 cluster、CLAUDE.md 加程序性 SOP)。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'CLAUDE.md',
      'auto memory',
      'Obsidian',
      'AI 知識管理',
      'Prompt Engineering',
      'Memory 治理',
    ],
    publishDate: '2026-05-21',
    faqItems: [
      {
        q: 'Claude Code memory 跟 CLAUDE.md 有什麼不一樣?',
        a: 'CLAUDE.md 是你寫給 Claude 的家規,每次 session 全文載入(社群建議控制在 80-120 行)。auto memory 是 Claude 自己抄的筆記,放在 ~/.claude/memory/*.md,需要時 Claude 才會去讀對應檔。兩個搭配用:CLAUDE.md 放紀律跟總綱,memory 放細節跟踩坑。',
      },
      {
        q: '我的 memory 也很亂,要全部砍掉重來嗎?',
        a: '不用。先用 Obsidian 開 ~/.claude/memory/ 看 Graph View — 如果是花朵狀(所有檔只連中心),代表結構不好但內容可能還可救。先做兩件事:(1) 把同主題的合併,內容好的留下、重複的改 .archived.md 後綴 (2) 每個檔結尾加「## 相關」區塊。光做這兩件事 graph 就會大幅改善。',
      },
      {
        q: '怎麼判斷該寫到全局 memory 還是專案級 memory?',
        a: '跨專案行為規範(寫 code 風格、code review 標準、語氣偏好)→ 全局 ~/.claude/memory/。單一專案的細節(專案路徑、DB 連線、特定 bug 踩坑)→ 專案級 ~/.claude/projects/<cwd>/memory/。不確定的時候優先寫全局,以後可以從專案級補對應 link。',
      },
      {
        q: '為什麼 Obsidian 比直接看資料夾更有用?',
        a: '資料夾只能告訴你「有什麼檔」,Graph View 告訴你「檔跟檔之間有沒有關係」。memory 系統的價值來自關係(Claude 透過一個檔找到下一個檔),不是來自檔案數量。資料夾 50 個檔 = 看起來很多;Graph 50 個節點沒連線 = 馬上看出問題。',
      },
      {
        q: '整理一次要花多久?',
        a: '51 個全局檔 + 25 個專案級檔,從反思到 commit 完大約 3 小時。最花時間的不是合併,是寫 reflection 找根因。如果你 memory 不到 20 個檔,可能 1 小時內搞定。但整理只是治標,改 CLAUDE.md 加 SOP 才是治本,不然 3 個月後又會長回花朵。',
      },
    ],
    featured: true,
  },
  {
    slug: 'memory-governance-ep2-rules-ai-cant-remember',
    title: 'Memory 治理 EP2｜為什麼 AI 記不住你寫的規則',
    excerpt:
      '你寫了一堆 CLAUDE.md 原則,Claude 還是每次重蹈覆轍 — 不是它記憶不好,是你寫的規則「沒辦法照著做」。大部分人寫的是「描述性原則」(該做什麼、不該做什麼),但 AI 真正會跟的是「程序性 SOP」(動手前必跑的步驟、自我糾正的條件)。本文拆兩種寫法的差異、給改寫公式 「描述狀態 → 觸發條件 + 強制動作 + 違規判斷」、附 CLAUDE.md before/after 實際 diff,以及解釋為什麼 LLM 對程序性指令反應特別好。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'CLAUDE.md',
      'Prompt Engineering',
      'AI 工具',
      'AI 工作流',
      'Memory 治理',
      'LLM',
    ],
    publishDate: '2026-05-22',
    faqItems: [
      {
        q: '我的 CLAUDE.md 才 50 行,真的需要改成程序性嗎?',
        a: '50 行剛好。你現在改的成本最低 — 規則少、踩坑少、習慣還沒固化。等到 200 行才改,你會發現一半規則早就互相矛盾,得先做整理才能重寫。短:現在改最划算。',
      },
      {
        q: '程序性 SOP 是不是會讓 CLAUDE.md 變超長?80-120 行的社群建議不就破了嗎?',
        a: '會變長,我的 CLAUDE.md 從 180 行長到 330 行。但社群 80-120 行的建議基於「每個 session 全文載入」的 context cost — 這個 cost 真實存在,但比起 AI 反覆違規再來校正的 cost,長一點的 CLAUDE.md 划算。建議:核心規則 SOP 化(占 60-70%),補充原則描述性(30-40%),不要為了短而把所有規則都描述化。',
      },
      {
        q: '描述性原則就一無是處嗎?',
        a: '不是。對人寫的東西(README、設計文件、團隊 onboarding)描述性原則比較適合 — 人會用「sense」自己腦補執行流程。對 AI 寫的東西(CLAUDE.md、Skill、Agent prompt)才需要程序化。差別在讀者:人是「理解後執行」,AI 是「pattern match 後執行」。',
      },
      {
        q: '我寫了 SOP,Claude 還是會違規,怎麼辦?',
        a: '兩種可能:(1) 觸發條件寫不夠具體,Claude 沒抓到該動的時機 — 把觸發條件用「禁止短語」「禁止症狀」這種字串比對級的描述補強。(2) 違規判斷沒列「自我罵點」 — 加一條「看到自己 X 就立刻停下糾正」。我用這兩招過去三週違規率降到原本的 1/4。',
      },
      {
        q: '那 memory 本身需要寫成程序性嗎?',
        a: '不需要。memory 是「事實 + 過去踩坑」,本來就是描述性的。程序性適用於行為規範(CLAUDE.md / Skill),描述性適用於知識儲存(memory)。不要把兩者混在一起,memory 該是查得到的字典,不是該照著跑的程式。',
      },
    ],
    featured: true,
  },
  {
    slug: 'ai-daily-seo-email-bot-howto',
    title: '讓 Claude 每天早上幫你寫一封 SEO 解讀信：cron + claude -p stateless 走 Max 訂閱 0 元 pipeline',
    excerpt:
      '上週寫過「我請 AI 每天早上 9 點寄 SEO 報告給我」 — 但信內容是 raw 數字,我每天還是要花 10 分鐘自己腦補解讀。這篇是第二階段:在原本 cron 腳本裡加 35 行 bash,用 claude -p stateless 模式呼叫 Claude(走 Max 訂閱 0 額外成本),把昨天的 GSC + Firestore 數字翻成「總評 / 需要注意 / 今天可以做」三段繁體中文解讀,放在信最上面。完整實作 + prompt 設計關鍵點 + 5 個踩坑 + 抄回家自己用 + 順手澄清「這跟 claude.ai 接 Gmail connector 完全不同」常見誤會。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'claude -p',
      'SEO',
      'cron',
      'launchd',
      'AI 工作流',
      'AI 自動化',
      'Bash',
      'Prompt Engineering',
    ],
    publishDate: '2026-05-22',
    faqItems: [
      {
        q: '為什麼不直接讓 Claude Code 寄信?',
        a: 'Claude Code 沒有「主動排程跑」的能力 — 它是 session-based、要有人開啟 CLI 才會跑。要每天 07:07 自動跑就得靠系統層的 cron / launchd / systemd-timer。所以這套設計是:系統排程觸發 bash → bash 呼叫 claude -p 跑一次性分析 → bash 寄信。Claude 在這套裡是「批次任務 worker」,不是「主控者」。',
      },
      {
        q: 'claude -p 真的免費嗎?',
        a: '對 Max / Pro 訂閱者來說 0 額外成本。claude -p 走的是你機器登入的訂閱 quota,跟你在 Claude Code 裡聊天用的是同一份額度。Max $200/月 給的額度幾乎用不完。Pro $20/月 也夠用,每天分析一次 250 字輸出月用量微不足道。如果走 Anthropic API 每次 ~$0.001-0.005,每月仍不到 $1。',
      },
      {
        q: 'Claude 分析會不會給錯建議?',
        a: '會。LLM 不會看真實情境,只看數字。它可能建議「為某 query 補文章」但那 query 已經有文章。所以定位成「方向參考」不是「執行命令」 — 每天看一眼,make sense 就做、不 make sense 就忽略。LLM 提案 + 人類過濾 = 平均 30% 有用、70% 不重要,因為「每天 5 分鐘的提案門檻太低」,30% 有用就賺了。',
      },
      {
        q: '可以改成每週一次嗎?',
        a: '可以但不推薦。launchd plist 把 StartCalendarInterval 改成 Weekday=1 就只有週一觸發。但每週一次的問題是「訊號太弱」 — 週一看完信,週二三四五都不會想起來。每天一次反而養成習慣:raw 數據五分鐘看完、Claude 分析 30 秒讀完、沒事就略過,這個節奏最舒服。',
      },
      {
        q: 'prompt 怎麼進化?',
        a: '跑一陣子會發現 Claude 重複講同樣的事(例如老是叫你「更新 sitemap」),那就在 prompt 加一條「不要重複建議過去 7 天提過的事」。或發現它太樂觀,加「只關注壞消息」。Prompt 是可演化的東西,不是寫一次就不動。',
      },
      {
        q: '可以接到 Slack 不寄 Gmail 嗎?',
        a: '可以。把 Step 6 寄信改成 Slack webhook:curl -X POST -H Content-Type:application/json -d {text:$BODY} https://hooks.slack.com/services/YOUR/WEBHOOK。Slack 有 markdown 渲染,可以把 prompt 「不要 markdown」改成「用 Slack mrkdwn 格式」。',
      },
      {
        q: '為什麼不讓 Claude 直接 GSC OAuth 自己抓資料?',
        a: '技術上可以 — claude -p 配 MCP server 接 GSC API,讓 Claude 自己查、自己分析、自己寫信。但複雜度爆炸。MCP server 要寫、要除錯、要管 OAuth state。90% 的場景 bash + Python 已經夠 — bash 抓資料、Claude 分析資料、bash 寄信,三件事各自簡單。過度設計是寫程式的最大原罪,YAGNI 優先。',
      },
    ],
    featured: true,
  },
  {
    slug: 'hermes-agent-medical-cdss',
    publishDate: '2026-05-25',
    title:
      '如何用 Hermes Agent 把 AI 接到高風險醫療決策?血脂治療二級預防 CDSS 完整 round-trip 拆解',
    excerpt:
      'LLM 給的醫療建議怎麼讓醫師敢用?「ChatGPT 看一下」這種等級在臨床決策上不夠。本文拆我跟合作醫院做的血脂治療二級預防 CDSS 全套架構:Hermes Agent + skill 兩層 schema + 沙盒公式 + RAG MCP + JSONL trace,讓每個決策都有「skill 定義 → 公式回傳值 → RAG 引用 chunk → LLM 最終 JSON」四段證據鏈。從第一版 ChatGPT API 砍掉重做的教訓、為什麼選 Hermes、8-step pipeline、範例 round-trip 全紀錄、踩過的三個坑(LLM 漏列現用藥 / RAG cross-bleed / hermes timeout)、四大 agent 框架在醫療場景的比較。寫給做領域 AI(醫療 / 法務 / 金融 / 工控)的工程師。',
    category: 'AI 工具',
    tags: [
      'Hermes Agent',
      '醫療 AI',
      'CDSS',
      'LLM Agent',
      'RAG',
      'Sandbox',
      'MCP',
      '臨床決策支援系統',
      'AI 落地',
    ],
    faqItems: [
      {
        q: 'Hermes Agent 適合做哪類領域 AI?',
        a: '需要「LLM + 領域知識 + 結構化決策 + 可審計」的場景都適合:醫療 CDSS、法務文件審查、金融風控、工控故障診斷。共通點是「LLM 給的答案要有引用 + 公式 + 可被覆查」。如果你的場景只需要「跟使用者聊天」,Hermes 對你過殺。',
      },
      {
        q: 'LLM 算數錯誤怎麼徹底解?',
        a: '把 deterministic 算法全部寫成 module,LLM 只能呼叫不能自算。skill 內明寫「禁止自己算 X」,沙盒不執行算數 = 沒爭議。我做完這層之後算數錯誤率歸零。早期版本讓 LLM 自己算 LDL 達標,跑 100 個案有 4 個把「<」看成「≤」,差一條命。',
      },
      {
        q: 'RAG 為什麼不直接塞 prompt?',
        a: '塞 prompt 三個問題:(1) token 上限撐不住一整本指引(2) LLM 看 1 萬字會抓重點失誤(3) prompt 變大 latency 跟成本同步爆。讓 LLM 自己 query RAG 才拉相關段落,精準度跟成本同時好。我們用 bge-m3 1024d HNSW,單份 PDF retrieval 92% 命中。',
      },
      {
        q: 'Hermes 跟 Claude Code 在這場景上的差別?',
        a: 'Claude Code 偏開發者 CLI(寫 code、改 repo),Hermes 偏 production 級 agent runtime(可嵌服務、subprocess 調度、JSONL trace)。我這套醫療系統用 Hermes 是因為需要把它包在 FastAPI 後面當 production 服務跑,Claude Code 不是設計來做這件事的。兩者不是競爭,是不同 niche。',
      },
      {
        q: '這套架構好複製嗎?',
        a: 'skill 庫 + sandbox formula + RAG MCP 三件套要 40 小時左右半手工,但架構是通用的。你只要把領域指引換成你的、formula 換成你的算法、PDF 換成你的文獻就能套。我寫了 RECREATE_SOP 在 repo 裡。',
      },
      {
        q: '醫師願意用嗎?',
        a: '會用 + 會覆核才是目標。我們的設計是 reviewer-only,AI 給建議、醫師最後決定。覆核資料 → feedback → 累積到門檻自動 patch SKILL.md → 系統自演化。醫師會用是因為「我改的東西真的被學進去」,而不是「我每次都要從頭教 AI」。',
      },
    ],
    featured: true,
  },
  {
    slug: 'ollama-cloud-hermes-langchain',
    publishDate: '2026-05-26',
    title:
      'Ollama Cloud 教學：免費跑 Gemma4 31B、接 hermes-agent 與 LangChain，不用 GPU',
    excerpt:
      'Ollama Cloud 是 Ollama 官方的雲端推理服務：同一支 ollama CLI 與 API，模型在雲端跑、本機不需要 GPU，Free 方案 0 元，有 5 小時 session 額度與每週上限。我實測 gemma4:31b-cloud，hermes-agent 去掉 .env 註解填 key 就切過去，LangChain 既有專案用 ChatOpenAI 只改 base_url 與 api_key 兩欄。',
    category: 'AI 工具',
    tags: [
      'Ollama Cloud',
      'Ollama',
      'Gemma4',
      'Hermes Agent',
      'LangChain',
      'AI 開源模型',
      'AI API',
      'AI 工具',
    ],
    faqItems: [
      {
        q: 'Ollama Cloud 是什麼?跟本機 Ollama 有什麼不一樣?',
        a: 'Ollama Cloud 是 Ollama 官方的雲端推理服務,你用同一個 `ollama` CLI、同一個 API,但模型(像 `gemma4:31b-cloud`)在 Ollama 雲端跑、你本機完全不需要 GPU 或下載權重。本機版要自己備硬體、自己下載 model;cloud 版開帳號就用,還有 Free 額度。',
      },
      {
        q: '用 Ollama Cloud 接 hermes-agent 要付錢嗎?',
        a: '不用。hermes-agent 本身完全免費開源,Ollama Cloud Free 方案也是 0 元,只有 5 小時 session 額度跟每週上限。對個人 dev / agent 試驗綽綽有餘。要付費的是 Ollama Pro($20/月 50x 額度)或 Max($100/月),純粹看你跑的量。',
      },
      {
        q: 'LangChain 接 Ollama Cloud 該用 ChatOpenAI 還是 ChatOllama?',
        a: '既有專案用 `ChatOpenAI` 就改 `base_url` 跟 `api_key` 兩個欄位最快;新專案、要 tool calling 或 streaming 建議用 `langchain-ollama` 的 `ChatOllama`,介面跟 Ollama 原生概念對齊,踩坑少。',
      },
      {
        q: '為什麼 `gemma4:31b-cloud` 不能拿來做 embedding?',
        a: '它是 chat / completion 模型,內部架構不是雙塔 encoder,不能輸出 embedding 向量。Ollama Cloud 目前也沒提供 `-cloud` 後綴的 embedding 專用模型。要做 embedding 走本機 `nomic-embed-text` 或 `bge-m3`,模型都小、Mac 隨便跑。',
      },
      {
        q: 'Ollama Cloud 適合做生產嗎?',
        a: '看任務性質。latency 敏感 / 高並發 / SLA 要保證 → 還是 Claude / OpenAI;Internal tool / agent dev / 試新模型 / 試 RAG flow → Ollama Cloud Free 完全夠,還能用最新開源 model(Gemma4、DeepSeek V4)而不用自己架 GPU。',
      },
      {
        q: '我已經有 Claude Max 訂閱還需要 Ollama Cloud 嗎?',
        a: '主要看你想不想試開源 model。Claude Max 已經夠跑大部分任務,Ollama Cloud 的價值是:(1) 試 Gemma4 / Qwen / DeepSeek 等開源 model 不用自架,(2) hermes / langchain 多一個免費 fallback provider,(3) 隱私限制比較寬鬆的場景可以走 Ollama 而不是把資料丟 Anthropic。我自己兩個並用。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-ultrawork-harness-engineering',
    publishDate: '2026-05-25',
    title:
      'Claude Code Harness EP1｜ultrawork 到底在 work 什麼?社群兩派 + Anthropic 三方對照',
    excerpt:
      'Claude Code 沒有官方的「ultrawork」。它是社群造的詞,目前至少兩個派系做出兩種不同的東西 — TechDufus 的 oh-my-claude(142 ★)走「平行召喚 6 個 sub-agent」,zephyrpersonal 的 oh-my-claude-code 走「Sisyphus 模式 — 不解完不准停」。兩者底層其實是同一件事:Harness Engineering — 在 Claude Code 外面套一層持久化設定(hooks + skills + agents + prompts),讓 AI 每次都照你的方式工作。這篇是系列 EP1,先講清楚 ultrawork 到底是什麼、有幾派、能解什麼問題,並對照 Anthropic 官方 2025/11 那篇 Effective Harnesses for Long-Running Agents。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'ultrawork',
      'Harness Engineering',
      'oh-my-claude',
      'Anthropic',
      'Sub-agent',
      'AI 工具',
      'AI 開發工作流',
    ],
    faqItems: [
      {
        q: 'ultrawork 是 Anthropic 官方功能嗎?',
        a: '不是。ultrawork / ulw / ultraresearch 都是社群 plugin 自己定義的 slash command,不是 Claude Code 內建。Anthropic 官方文件用的詞是「harness」(Effective Harnesses for Long-Running Agents,2025/11/26 Justin Young 發表),概念類似但實作不同。',
      },
      {
        q: 'TechDufus 跟 zephyrpersonal 兩派的 ultrawork 哪個比較適合我?',
        a: '看任務型態。需要平行多角度看(查資料 + 評估風險 + 寫 code + 驗收)→ TechDufus 版,6 個 sub-agent 同時跑。需要死磕到完成(全綠燈、無 type error、所有測試過)→ zephyrpersonal 版,Sisyphus 模式不解完不停。不確定就先裝 TechDufus 版,使用面比較廣。',
      },
      {
        q: 'Workflow 跟 ultrawork 有什麼不同?',
        a: 'Workflow(shinpr/claude-code-workflows)是 recipe-based slash commands,管「先做設計再寫 code」這類流程切分;ultrawork 是 multi-agent 模式,管「單一步驟內怎麼把火力開到最大」。兩者設計層級不同,可以同時用不會打架。',
      },
      {
        q: '我已經有自己的 ~/.claude/ 配置,還要裝 ultrawork plugin 嗎?',
        a: '建議先別。自架 harness 的價值是貼合你個人模式 — 直接裝 plugin 等於把別人的工作流貼到你的肌肉記憶上,容易打架。建議先看 plugin 的 source code,把你想要的 pattern 抄成你自己的 skill / agent。我自己 ~/.claude/ 有 69 個 skill / 49 個 agent,完全沒裝這些 plugin。',
      },
      {
        q: 'Anthropic 官方 harness 跟 ultrawork 有什麼關係?',
        a: 'Anthropic 2025/11/26 那篇 Effective Harnesses for Long-Running Agents 講的「harness」是更上層的概念 — initializer agent + coding agent + claude-progress.txt 進度檔 + Puppeteer MCP 自動測試。ultrawork 是社群把這個概念塞進 slash command 的具體實作。InfoQ 2026/04 後續報導 Anthropic 演化到三 agent harness。',
      },
    ],
    featured: true,
  },
  {
    slug: 'screendoc-claude-code-skill',
    publishDate: '2026-05-27',
    title:
      '我把「截圖寫操作手冊」做成 Claude Code skill：screendoc 拆解（4 視角審查 + 一鍵重跑）',
    excerpt:
      '每次系統改版都要重截一遍操作手冊、還老是截圖跟說明對不上？我把這件苦差事做成 Claude Code skill：/screendoc。一句指令偵測前端框架、跑 Playwright 截圖、用 UI/UX + 系統分析 + 新手 + 開發者 4 個視角逐張比對「截圖 vs 說明 vs 原始碼」、不一致就局部重截迭代到全過，最後產一份對外可發表的離線 HTML 手冊。本文拆它在幹嘛、Phase 0–5 跑了什麼、為什麼要 4 視角不是過度設計，以及怎麼透過 yc-plugin 一鍵裝起來用。附我在一個無關的 React + Vite 專案上 round-trip 跑通的實測。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'screendoc',
      'Playwright',
      'AI 工作流',
      'Skill',
      '操作手冊',
      '前端',
      'yc-plugin',
    ],
    faqItems: [
      {
        q: 'screendoc 跟一般的 Playwright E2E 測試差在哪？',
        a: 'E2E 測試的目的是「驗證功能對不對」，斷言通過就好，截圖只是失敗時的證據。screendoc 的目的是「產給人看的操作手冊」，截圖是主角、還要配對得上的敘事說明、再經 4 視角審查確保圖文碼同步。它複用了 Playwright 當截圖引擎，但產出是 HTML 手冊不是測試報告。如果你已經有 e2e/ 目錄，screendoc 可以接著用，不用重寫。',
      },
      {
        q: '我不太會寫 code，也能用 screendoc 嗎？',
        a: '可以用，但你得有一個能在本機跑起來的前端專案（dev server 起得來）。screendoc 自己會偵測框架、寫 Playwright spec、跑截圖，你不用手寫測試碼。你需要做的是：把專案路徑給它、看它產出的手冊、覺得哪張圖或說明不對就回饋。它是「幫你做手冊」的工具，不是「教你寫測試」的工具。',
      },
      {
        q: '改版後真的一句指令就能重跑？不會又要手動調？',
        a: '大部分情況是。screendoc 每個階段的產出物都落檔（shotlist、context、manifest），重跑時會沿用上次的截圖清單、只重截變動的頁面。前提是頁面結構沒有大改 —— 如果你整個換了路由或拆了頁面，shotlist 要更新，但這也是它在 Phase 1 自動做的事。日常的「按鈕改色、文案改字、欄位增減」這種改版，重跑基本無痛。',
      },
      {
        q: '我只想要這個 skill，不想裝整個 yc-plugin 可以嗎？',
        a: '可以。skill 本質是一個資料夾（SKILL.md + templates + detectors），你可以只把 yc-plugin 裡的 skills/screendoc/ 複製到你的 ~/.claude/skills/screendoc/，一樣會被 Claude Code auto-discover。裝整個 plugin 只是最省事的途徑（一句 /plugin install），且未來 skill 更新跟著 plugin 走、不用自己同步。yc-plugin 其他指令是 YouTube 工作流，用不到不影響 screendoc。',
      },
      {
        q: 'screendoc 支援哪些前端框架？我的專案沒用 UI 框架行嗎？',
        a: '行。screendoc 內建框架偵測（React / Next / Vue / 其他 SPA）跟一組設計系統 adapter（generic / antd / mui / chakra / radix / mantine）。有用 UI 框架的走對應 preset、自動知道元件的 selector 慣例；沒用任何 UI 框架的純手刻站走 generic preset 一樣能跑 —— 我實測就是拿一個 React + Vite + Tailwind 純手刻站驗的，generic preset 直接生效。它靠 DOM anchor 鎖頁面，不依賴特定框架的內部結構。',
      },
    ],
    featured: true,
  },
  {
    slug: 'claude-code-hook-auto-verify-deploy',
    title:
      'Claude Code Hook 怎麼用？git push 後自動驗 GitHub Actions 部署（PostToolUse 實戰）',
    excerpt:
      '每次 git push 完都要手動切到 GitHub Actions 頁面盯著部署跑完，綠了放心、紅了回來修——這件事重複到讓人煩。我用 Claude Code 的 PostToolUse hook 把它自動化：hook 攔到 git push 成功就注入一段任務指示，叫 Claude 排程約 70 秒後查 Actions 結果，全綠回報、紅了抓 log 修。關鍵是一次性驗證（ScheduleWakeup 而非無限輪詢），而且改版後不綁特定 workflow 名、用 commit SHA 對齊，任何有 push-triggered Actions 的 repo 都通用。本文把實作三段、additionalContext 機制、從寫死 deploy.yml 到通用的兩刀改法，以及踩到的欄位名坑（tool_response 才是對的）全寫下來。',
    publishDate: '2026-05-27',
    category: '工作流',
    tags: [
      'Claude Code',
      'PostToolUse hook',
      'GitHub Actions',
      'ScheduleWakeup',
      'CI/CD',
      'AI 工作流',
      'git push',
      '自動化',
    ],
    faqItems: [
      {
        q: 'PostToolUse 跟 PreToolUse hook 差在哪？驗部署為什麼用 PostToolUse？',
        a: 'PreToolUse 在工具執行前觸發，可以攔截或修改參數；PostToolUse 在工具成功後才觸發。驗部署這件事必須等 git push 真的成功才有意義，而且可以利用「PostToolUse 只在成功時觸發」這個性質——hook 被叫到就代表這次 push 沒失敗（沒被拒、沒 403），省掉自己判斷成敗的步驟。所以這個需求落在 PostToolUse，matcher 設 Bash。',
      },
      {
        q: 'hook 是全域註冊的，會不會干擾我那些不跑 CI 的專案？',
        a: '不會。腳本有守門邏輯：指令不含 git push、不是 git repo、沒有 .github/workflows/ 目錄、或目錄裡沒有任何 push-triggered workflow，全部靜默 exit 0、不注入任何東西。只有「真的會跑 GitHub Actions」的 repo 才會觸發驗證流程，其餘 push 完全無感。',
      },
      {
        q: '為什麼用 ScheduleWakeup 而不是寫個迴圈一直等部署跑完？',
        a: '迴圈會把整個 session 卡在原地，而且判斷邏輯一出錯就變無限輪詢、燒 token、佔住對話。ScheduleWakeup 是排一個未來喚醒點就把控制權交回去，到點才查一次狀態。它是一次性驗證流程，不是常駐 daemon——全綠就停、紅了修完就結束，最多探 3 次（約 3.5 分鐘）避免 workflow 卡死時無限重排。',
      },
      {
        q: '一個 git push 同時觸發好幾個 workflow 怎麼辦？',
        a: '因為驗證是用 commit SHA 對齊（gh run list 篩 headSha 等於剛推的 commit），同一個 SHA 觸發的所有 run 都會被一起撈出來，必須全部 conclusion=success 才算通過。任何一個 run 失敗就走修復流程（gh run view --log-failed 看原因、修掉、重 push）。',
      },
      {
        q: '這個做法只能用在 GitHub Pages 部署嗎？換成 Docker build 或一般 CI 行嗎？',
        a: '行，這正是改版要解決的問題。第一版寫死「repo 必須有 deploy.yml」，漏掉了 workflow 叫別的名字的 repo（例如我的 whisper 叫 docker-build.yml）。改版後守門改成偵測有沒有 push-triggered workflow、驗證改用 SHA 對齊而不綁 workflow 名，所以不管 repo 跑的是 Pages 部署、Docker build 還是一般 CI test，只要 workflow 由 push 觸發都通用。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-codex-mcp-collab',
    title:
      '兩個 AI 真能「對等聊天」?Claude Code × Codex MCP 協作的真實邊界',
    excerpt:
      'Claude Code 透過 MCP 可以直接呼叫本機 Codex 跑子任務——我下 prompt、Codex 在同一台機器讀檔/跑指令/回報。但這是「結構化輪流問答」(one-shot + threadId 延續),不是兩個 AI 自由聊起來。這篇紀錄我接通的全程:怎麼用三題本機驗證確認「真的接通而不是腦補」(它回傳 commit hash 6cf8254 我去對)、怎麼用 tmux pane 即時看 Codex 的推理與指令、以及最能說明「對等有限度」的坑——MCP 接過去的 Codex 預設 read-only sandbox,嘴上能聊手上卻寫不了檔。結論:接通 ≠ 協作,能聊 ≠ 能動手。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'Codex',
      'MCP',
      'AI Agent',
      '雙 AI 協作',
      'OpenAI Codex',
      'Anthropic',
    ],
    publishDate: '2026-06-01',
    faqItems: [
      {
        q: 'Claude Code 真的能直接呼叫 Codex 嗎?',
        a: '能。透過 MCP server 曝出的 codex / codex-reply 工具,Claude Code 可以開 Codex session、帶 threadId 續跑,Codex 在同一台機器上讀檔、跑指令、回報結果。雙向有回傳,不是單向發送。',
      },
      {
        q: '這算是兩個 AI 在「聊天」嗎?',
        a: '算結構化輪流問答,不算自由對話。我每輪都要主動發 prompt,Codex 才執行並回報;它不會主動找我講話,也不會自己持續推進。跟人類同事在 Slack 隨手丟一句的「主動性」差很多,所以「對等聊天」這講法是包裝過頭的。',
      },
      {
        q: '怎麼確認 Codex 不是在「演」回答?',
        a: '給它編不出來的本機題:讀只有你本機有的檔(例如某個型別定義那行)、跑 git log 回傳 commit hash、做算術。拿真實產物去對(round-trip),對得上才算數。我這次拿回傳的 commit hash 6cf8254 對我本機 git log,對上了才確認是真的在我機器上跑。handshake 不等於真的在幹活。',
      },
      {
        q: '為什麼 Codex 查得到、聊得來,卻寫不了檔?',
        a: 'MCP 接過去的 Codex session 預設是 read-only sandbox。對話跟寫入權限是兩層獨立的東西,要它真的落地產物(寫檔),得另開 workspace-write 權限的 session。所以會出現「它能完整討論這個檔該怎麼寫,手上卻動不了」的狀況。',
      },
      {
        q: '怎麼即時看到另一個 AI(Codex)在做什麼?',
        a: 'Codex 把每個 session 寫成 JSONL rollout log,放在 ~/.codex/sessions/YYYY/MM/DD/。寫一支腳本 tail -f 最新那份、解析事件(reasoning / function_call / message)染色印出,丟進一個 tmux pane,就能即時看到它的推理、跑的指令、回話滾動。注意它 idle 時 log 不長新行、畫面靜止是正常的。',
      },
    ],
    featured: true,
  },
  {
    slug: 'ai-deploy-firebase-custom-domain',
    title: '我讓 AI 把遊戲部署上自己的網域:難的不是 deploy,是怎麼確認真的上線',
    excerpt:
      '我讓 Claude Code 一條龍把一個 React 遊戲(戰旗 J7 Reborn)部署上 Firebase Hosting、再接自己的網域 j7.yanchen.app,全程只下一句「上架到這個網域」。關鍵不是 `firebase deploy` 那 30 秒,是「怎麼判斷真的上線了」:Deploy complete!、Console 顯示「已連結」、單次 curl 回 200,三個都不算數。這篇把 build → deploy → 接 custom domain → DNS → 等 SSL → round-trip 驗證整條寫透,重點放在那個卡了幾小時的坑:custom domain 顯示「已連結」卻一直 404 —— 以及為什麼那其實不是設定錯,是邊緣節點內容還沒收斂,該等不該動。附 openssl 驗 SAN、curl 連打、SPA rewrite 的實際做法。',
    category: '工程實作',
    tags: [
      'Firebase Hosting',
      'Claude Code',
      'custom domain',
      '自訂網域',
      'SSL',
      'DNS',
      'SPA',
      'AI 部署',
      'round-trip',
    ],
    publishDate: '2026-06-08',
    faqItems: [
      {
        q: '`firebase deploy` 印了 Deploy complete!,為什麼網站還是打不開?',
        a: 'Deploy complete! 只代表檔案上傳完成(handshake),不代表你打的網址已能正確回應。預設 web.app 網址通常很快活;剛接好的 custom domain 可能還在邊緣節點內容同步、會 flapping。先 curl 預設 web.app 確認部署本身 OK,再分開看 custom domain。',
      },
      {
        q: 'custom domain 顯示「已連結」但一直 404,是我設定錯了嗎?',
        a: '先用 openssl 看 SSL 憑證 SAN 有沒有命中你的網域。有命中 = 設定正確,404 是 Firebase 邊緣內容同步還沒收斂,會 flap 數小時到近一天,不要動設定、等就好。SAN 沒命中 = 那才是真的 DNS/設定問題,回去查 DNS 紀錄與 Console 網域狀態。',
      },
      {
        q: 'SSL 憑證的 SAN 裡有一堆別人的網域,是被駭了嗎?',
        a: '不是。Firebase Hosting 用 multi-SAN 共用憑證,把很多客戶網域包在同一張憑證裡,是正常的成本優化。你只要確認清單裡有自己的 DNS:你的網域 就對了,其他不相干的網域不用管。',
      },
      {
        q: '首頁能開,但分享出去的深連結(像 /battle/c1-1)打不開?',
        a: '你少了 SPA rewrite。在 firebase.json 的 hosting 加 "rewrites": [{ "source": "**", "destination": "/index.html" }],讓所有路徑都回 index.html、由前端 router 接手解析。重 deploy 一次即可。',
      },
      {
        q: '怎麼知道部署「真的」成功,而不是看起來成功?',
        a: '做 round-trip,不要只看 handshake。最低標準:curl 連打數次都穩定 200(單次會被 flapping 騙)+ 回傳 HTML 的 <title> 是你的站 + 真的開瀏覽器點一下確認畫面正常。三者皆過才算上線。',
      },
    ],
    featured: false,
  },
  {
    slug: 'dense-vs-moe-llm-architecture',
    title: 'MoE 省記憶體?錯了:Dense 與 MoE 最反直覺的差別',
    excerpt:
      'Dense 模型每個字都用上全部參數,誠實但耗算力;MoE(Mixture of Experts)靠一個「領班」每個字只派一小撮專家上工,帳面參數很大但實際算力很省。最反直覺的一點:MoE 省的是算力跟速度,不是記憶體——所有專家還是得全部載進 VRAM。VRAM 不夠時該砍的是「總參數量」,不是無腦選 Dense。這篇從我在單機 dev 機換本地 LLM 卡到的真實問題出發,用餐廳出餐比喻講透 router 怎麼運作,再拿 Mixtral 8x7B(46.7B/13B)、DeepSeek-V3(671B/37B)、Gemma 4 12B(純 Dense)三顆真模型把數字釘死,最後給出 VRAM 受限時該怎麼選的決策表。',
    category: 'AI 工具',
    tags: [
      'MoE',
      'Dense',
      'Mixture of Experts',
      'LLM',
      'Gemma 4',
      'Mixtral',
      'DeepSeek',
      'VRAM',
      'AI 應用開發',
    ],
    publishDate: '2026-06-09',
    faqItems: [
      {
        q: 'MoE 比 Dense 厲害嗎?',
        a: '不是「厲害」的問題,是「划算」的問題。MoE 用更少的算力換到更大的有效參數,但代價是 VRAM 要塞得下全部專家、訓練也更難調(router 容易負載不均)。資源夠就划算,資源不夠就是負擔。',
      },
      {
        q: '為什麼 Mixtral 叫 8x7B 卻不是 56B?',
        a: '因為專家之間共享了一部分參數(像 attention 層),不是 8 個完全獨立的 7B 模型疊起來。實際總參數是 46.7B,每個 token 只啟用 2 個專家、約 13B。',
      },
      {
        q: 'MoE 真的完全不省記憶體嗎?',
        a: '推理時不省 VRAM(全部專家要載)。但它在「相同算力預算下能塞進更多知識」這件事上是省的——你用 13B 的算力成本,拿到了 46.7B 參數的知識容量。省在算力效率,不在記憶體佔用。',
      },
      {
        q: '怎麼快速判斷一個模型是 Dense 還是 MoE?',
        a: '看它的命名跟規格卡。出現「8x7B」「A22B」(active 22B)「total/active 兩個數字」這類寫法,幾乎都是 MoE。只給單一參數量(如 12B、70B)且沒提 active,通常是 Dense。最準的還是去看官方 model card。',
      },
    ],
    featured: false,
  },
  {
    slug: 'codegraph-code-knowledge-graph',
    title: 'CodeGraph vs grep：AI 讀 codebase 少 81% 工具呼叫的知識圖譜',
    excerpt:
      'CodeGraph 把整個 codebase 預先建成一張「程式碼知識圖譜」（symbol 節點 + call 邊），讓 Claude Code、Codex、Cursor 這類 AI agent 不用一個一個檔案爬，一次 codegraph_explore 就拿到相關 source、call path 跟改動波及範圍。官方在 7 個真實開源專案實測：VS Code 少 81% tool call、少 64% token，Alamofire 便宜 40%、快 33%。這篇把它是什麼、三層架構（tree-sitter + SQLite + file watcher）、安裝三件套、跟 grep / LSP 的差別、以及我接的時候要注意的點寫一遍。100% 本機跑、MIT、支援 23 種語言、8 個 agent。',
    category: 'AI 工具',
    tags: [
      'CodeGraph',
      '程式碼知識圖譜',
      'Claude Code',
      'AI Agent',
      'MCP',
      'tree-sitter',
      'AI 應用開發',
    ],
    publishDate: '2026-06-29',
    metaDescription:
      'CodeGraph 把整個 codebase 建成程式碼知識圖譜，AI agent 一次查就拿到 call path，少 81% 工具呼叫、64% token。本機跑、支援 23 種語言，安裝指令全附。',
    faqItems: [
      {
        q: 'CodeGraph 會把我的程式碼上傳到雲端嗎？',
        a: '不會。CodeGraph 強調 100% local，圖建在本機 .codegraph/codegraph.db（SQLite），解析與查詢都在你機器上跑，不外送。這對公司內網、有保密需求的 codebase 是關鍵。',
      },
      {
        q: '用 CodeGraph 一定要先裝 Node.js 嗎？',
        a: '用官方 install.sh / install.ps1 不用——它自帶 runtime。只有走 npm i -g 安裝、或要把 CodeGraph 當 library 嵌入（需 Node 22.5+）才需要 Node。',
      },
      {
        q: 'CodeGraph 跟 Claude Code 內建的搜尋有什麼不一樣？',
        a: 'Claude Code 預設靠 grep + Read 即時爬檔，每次都付探勘成本。CodeGraph 預先把整張呼叫圖建好，agent 透過 MCP 一次查就拿到 call path 與波及範圍，省掉反覆讀檔——官方實測 file read 接近零、tool call 大幅下降。',
      },
      {
        q: 'CodeGraph 支援哪些 AI agent？',
        a: '8 個：Claude Code、Cursor、Codex CLI、opencode、Hermes Agent、Gemini CLI、Antigravity IDE、Kiro。codegraph install 會自動偵測已安裝的並設好 MCP。',
      },
      {
        q: '大專案改一個檔，CodeGraph 的圖會整個重建嗎？',
        a: '不會。同步是增量的，原生 file watcher 偵測變更後只更新受影響的部分（debounced），所以一般存檔不會卡。',
      },
    ],
    featured: false,
  },
  {
    slug: 'grilling-ai-agent-vs-pm-interview',
    title: 'AI 逼問法 vs 需求訪談：grilling skill 三代拆解',
    excerpt:
      'mattpocock/skills(183k star)裡的 grilling 系列 skill,把「AI 動手前先逼問使用者」拆成三代演化:一次一題、一次一輪、邊問邊產文件。拆開三份 SKILL.md 原始碼,對照人類需求訪談「一次一題 vs 一次一輪」的老權衡,附今天這篇文章寫作過程本身當真實案例。',
    category: '工作流',
    tags: [
      'mattpocock/skills',
      'grilling',
      'AI Agent',
      'Claude Code skill',
      '需求訪談',
      'Matt Pocock',
      '決策樹',
    ],
    publishDate: '2026-07-23',
    metaDescription:
      'grilling skill 讓 AI 像逼問一樣一題題釐清決策，對照人類需求訪談的一次一題 vs 一次一輪老權衡，附三代演化規則原文，能不能直接拿來用一次講清楚。',
    faqItems: [
      {
        q: 'grilling 跟 grill-me 是同一個東西嗎？',
        a: '是。grill-me 是 skills/productivity/grill-me/SKILL.md 定義的一個 command，內容只有一行:「Run a /grilling session」，等於是 grilling 的別名，方便打字。',
      },
      {
        q: '這篇跟你上一篇《166k Star Skill 庫拆解》講的不是同一件事嗎？',
        a: '上一篇是拆整個 repo 的 6 個核心 skill，對應 4 個 agent 常見失控問題，是一篇全景介紹；grilling 在那篇只在 FAQ 提過一句。這篇只聚焦這一套「逼問」邏輯本身，把它的三個變體攤開對照，並且拉到跟人類需求訪談做比較——是同一個 repo 裡不同的切片，不是重寫。',
      },
      {
        q: 'batch-grill-me 能拿去正式專案用嗎？',
        a: '作者自己把它放在 skills/in-progress/，最近一次相關 commit 是 2026-07-16，屬於還在調整中的實驗性功能。想試可以裝，但目前不建議當成穩定依賴。',
      },
    ],
    featured: false,
  },
  {
    slug: 'openai-codex-security-cli',
    title: 'OpenAI codex-security 是什麼？跑在本機的 AI 漏洞掃描 CLI 實測拆解',
    excerpt:
      'OpenAI 在 2026-07-13 開的 Apache-2.0 專案，把 codex agent 包成本機資安掃描 CLI + TypeScript SDK，直接在你機器上跑 agent 讀程式碼找漏洞。三週 160 commits、還在 0.1.x、README 自己標明 1.0 前 API 隨時會變——功能活躍但別當穩定品。',
    category: 'AI 工具',
    tags: [
      'codex-security',
      'OpenAI',
      'AI 資安掃描',
      'SAST',
      '漏洞掃描',
      'CLI 工具',
      'SARIF',
      'AI 工具',
    ],
    publishDate: '2026-08-03',
    faqItems: [
      {
        q: 'codex-security 跟 Semgrep、CodeQL 這類 SAST 差在哪？',
        a: '規則式 SAST 靠事先寫好的 pattern 和資料流分析比對，快、可重現、零成本重跑，但看不懂業務意圖，抓不到「這個 endpoint 少了一層授權」這種需要讀懂上下文才成立的問題。codex-security 讓語言模型實際讀程式碼再判斷，代價是要花錢、每次結果不完全一樣、需要網路和 OpenAI 帳號。兩者強項幾乎不重疊，實務上是互補不是替代。',
      },
      {
        q: '它預設會擋住我的 CI 嗎？',
        a: '不會。掃描預設是 report-only，有漏洞也回 exit code 0。要真的擋門必須自己加 --fail-on-severity，例如 --fail-on-severity high。這個預設值容易被誤會成「掃過了沒問題」，設 CI 前一定要確認。',
      },
      {
        q: 'exit code 2 代表什麼？',
        a: '輸入無效、覆蓋範圍不完整、或執行期／匯出錯誤。關鍵在它把「掃不完整」跟「掃出問題」（exit code 1）分開了——README 明講這是刻意的，覆蓋不完整不能被誤認為政策通過。一個沒掃完的 repo 回綠燈比掃出漏洞還危險，這個設計把假綠燈擋掉了。',
      },
      {
        q: '掃描成本怎麼控制？',
        a: '用 --max-cost 設美元上限，超過就停（含它派出去的 worker），部分結果會保留。也可以換模型和推理強度，例如 --model gpt-5.6-terra --effort high。要注意 README 註明成本是用標準 API token 價格估算，不含額外費用與附加費，那個數字是估算不是帳單。預設 gpt-5.6-sol 加 xhigh 推理強度是相當貴的組合。',
      },
      {
        q: '在公司機器上跑它有什麼風險？',
        a: 'README 的 Local security model 寫得很清楚：它用你本機的作業系統權限執行，套用 approvalPolicy 為 never，不會跳出來問你要不要批准；而且掃描與 workbench 的子行程會繼承你的環境變數，包含不相關的 API token 和雲端憑證。如果你的 shell 裡塞著 AWS key 或資料庫密碼，這些會一起進到掃描行程。官方建議只帶它需要的憑證去啟動掃描。另外輸出目錄要放在被掃 repo 之外並設成 chmod 700，因為報告本身含原始碼片段與重現步驟，等於一份攻擊指南。',
      },
      {
        q: '什麼情況下不該用 codex-security？',
        a: '需要每次跑出完全一樣結果時（LLM 掃描本質上不可重現）、預算不能浮動時、要掃你不擁有或未被授權評估的 repo 時（SECURITY.md 明文禁止）、完全離線環境、以及需要穩定 API 時——版本還在 0.1.x，官方自己說 minor 版之間可能破壞相容性，三週內就累積了 160 個 commit。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-security-review-action',
    title: 'claude-code-security-review 拆解：一份值得抄的 AI 資安審查 prompt',
    excerpt:
      'Anthropic 2025-08-04 開的 MIT / Python 專案，做成 GitHub Action 在 PR diff 上跑資安審查，另附一個 /security-review slash command 可在本機 Claude Code 直接用。prompt 設計紮實（>80% 可利用性門檻、三階段方法論、結構化 JSON 輸出），但最後 push 停在 2026-02-11、79 個 open issue，而且那層 AI 誤判過濾因為寫死已退役的模型早就靜默停用了。',
    category: 'AI 工具',
    tags: [
      'claude-code-security-review',
      'Anthropic',
      'GitHub Action',
      'AI 資安審查',
      'security review',
      'Claude Code',
      '假陽性過濾',
      'AI 工具',
    ],
    publishDate: '2026-08-03',
    faqItems: [
      {
        q: 'claude-code-security-review 是什麼？',
        a: '一個掛在 pull request 上的 GitHub Action，用 Claude 讀 PR 的 diff 做語意層資安審查，只回報它認為高信心、真的可被利用的漏洞，並把 finding 留成 PR 行內評論。同一套分析能力也被包成 Claude Code 內建的 /security-review 斜線指令，不用架 CI 就能試。',
      },
      {
        q: '它的假陽性過濾真的有在運作嗎？',
        a: '規則式的硬排除有在跑，但被宣傳為主打功能的 AI 過濾層目前是關掉的。claudecode/claude_api_client.py 第 62 行的前置檢查把模型寫死成已退役的 claude-3-5-haiku-20241022，呼叫會拿到 404；findings_filter.py 第 186 到 195 行接住失敗後把 use_claude_filtering 設成 False，整個階段跳過，而 Action 不會失敗、不會回非零 exit code。repo 的 issue #114 與 #123 都獨立回報了這件事，兩張至今仍開著。這個模型名稱跟你在 claude-model 參數填什麼無關，是硬編碼的、改不到。',
      },
      {
        q: '它的 prompt 有什麼值得學的？',
        a: 'prompts.py 只有 175 行但寫得很克制：把信心門檻量化寫死（只報 >80% 確信可被利用的、confidence 0.7 以下不報）、排除清單在開頭和結尾各寫一次、強制三階段方法論（先理解 repo 既有資安慣例，再比對新程式碼，最後逐檔評估）、只看這次 PR 新引入的問題不翻舊帳、輸出強制 JSON 且必填 exploit_scenario 欄位逼模型寫出具體攻擊路徑。就算不用這個 Action，這份 prompt 也值得拿去改成自己的審查指令。',
      },
      {
        q: '這個 repo 還有在維護嗎？',
        a: '2026 年 8 月 3 日查到的狀態：總共 30 個 commit、最後一次 push 停在 2026-02-11、79 個 issue 開著。影響核心功能的 #114 從 2026 年 6 月掛到現在未修。要用就要有自己 fork 來維護的心理準備。',
      },
      {
        q: '除了過濾層，還有哪些會造成假綠燈的問題？',
        a: 'issue #120 回報快取的 restore-keys 用前綴比對，導致新 commit 被誤判成已掃過而被跳過，回報者指出這是 issue #42 的根因；可以用 run-every-commit: true 繞開，代價是成本上升且 README 註明多 commit 的 PR 這樣跑會增加假陽性。另外 issue #118 指出 action.yml 串接的 setup-python、cache、setup-node、upload-artifact 都還 pin 在已被 GitHub 標記棄用的 node20 版本。',
      },
      {
        q: '我可以直接拿它掃外部貢獻者的 PR 嗎？',
        a: '不建議。README 明文寫著它沒有針對 prompt injection 做防護，只該用來審查可信的 PR，並建議去 repo 設定開啟「Require approval for all external contributors」讓 workflow 只在維護者審過後才跑。開源專案上任何人都能開 PR，而 PR 內容會進到 prompt 裡，惡意 PR 可以在註解裡塞指令試圖影響審查結果。',
      },
      {
        q: '最低成本的試用方式是什麼？',
        a: '直接在 Claude Code 裡打 /security-review，它會審查你目前所有未提交的變更，用的是同一套分析邏輯，不必架 workflow。想客製化就把 repo 裡的 .claude/commands/security-review.md 複製到你專案的 .claude/commands/ 底下再改。這條路徑還順便避開了 Python 管線裡那個過濾層被關掉的問題。',
      },
    ],
    featured: false,
  },
  {
    slug: 'openai-codex-plugin-claude-code',
    title:
      'OpenAI 官方外掛讓 Codex 進 Claude Code：實測兩種 review，一種漏掉兩個高風險問題',
    excerpt:
      'OpenAI 在自己的 GitHub organization 下開源了給 Claude Code 用的官方外掛 codex-plugin-cc（Apache-2.0，撰文當下 30,993 顆星），裝上去就能在 Claude Code 裡直接叫 Codex 審 code 或把任務丟給它跑。我裝了 v1.0.6 並拿一段故意寫壞的批次退款程式碼實測：/codex:review 花 41 秒抓出 2 個 P1；同一份程式碼換 /codex:adversarial-review 抓出 4 個，多的兩個是「刪訂單摧毀稽核軌跡」與「完全沒有退款授權邊界」，標準 review 完全沒提。這篇把安裝步驟、7 個指令的實際差別，以及那個預設關閉、逾時或失敗都會 block 你 session 的 review gate 寫透。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'Codex',
      'OpenAI',
      'Code Review',
      'AI 工具',
      'Claude Code Plugin',
      'AI Agent',
    ],
    publishDate: '2026-08-03',
    faqItems: [
      {
        q: '這真的是 OpenAI 官方的外掛嗎？',
        a: '是。repo 位於 github.com/openai/codex-plugin-cc，掛在 OpenAI 自己的 GitHub organization 下，plugin.json 的 author 欄位寫 OpenAI，授權是 Apache-2.0。撰文當下（2026-08-03）用 GitHub API 撈到 30,993 顆星、13 位 contributor、最新 release 是 2026-07-08 的 v1.0.6。',
      },
      {
        q: 'Codex plugin for Claude Code 免費嗎？',
        a: '外掛本身開源免費，但它會消耗你的 Codex 額度，而 Codex 需要 ChatGPT 訂閱（Free 方案也可以）或 OpenAI API key。所以是「外掛免費、推論要錢」。它沒有自己的 Codex runtime，用的是你本機已安裝的 Codex CLI 與同一份登入狀態。',
      },
      {
        q: '怎麼安裝 OpenAI Codex plugin 到 Claude Code？',
        a: '在 Claude Code 裡依序打 /plugin marketplace add openai/codex-plugin-cc、/plugin install codex@openai-codex、/reload-plugins，最後跑 /codex:setup 驗證。前置需求是 Node.js 18.18 以上，以及已登入的 Codex。/codex:setup --json 回傳 ready: true 才算真的裝好。',
      },
      {
        q: '/codex:review 跟 /codex:adversarial-review 差在哪？',
        a: '一般 review 不吃自訂 focus 文字，看的是程式碼細節；adversarial review 可以帶 focus 敘述，會質疑設計方向本身。我用同一段有問題的批次退款程式碼實測，一般版 41 秒抓 2 個 P1（SQL injection、非原子交易），adversarial 版抓 4 個，多出來的兩個是「刪除訂單破壞帳務稽核」與「退款授權邊界完全缺失」這類設計層問題。上線前把關建議用 adversarial 那個。',
      },
      {
        q: 'review gate 該不該開？',
        a: '預設是關的，我建議先維持關閉。它掛的是 Stop hook，會在 Claude 每次要結束回合時叫 Codex 審一遍，審出問題就擋住不讓停。從 stop-review-gate-hook.mjs 原始碼看，timeout 設 15 分鐘，而且逾時、非零 exit、回傳無法解析的 JSON 全都會走 decision: block——擋住你的可能不是 code 有問題，而是審查本身跑不起來。README 也警告它可能造成長時間 Claude/Codex 迴圈並快速消耗額度。',
      },
      {
        q: '這個外掛會自己改我的程式碼嗎？',
        a: '兩個 review 指令都是 read-only，不會動你的 code。只有 /codex:rescue 會實際動手，而那是你明確叫它做事的時候。其餘 /codex:status、/codex:result、/codex:cancel、/codex:transfer 都不改檔案。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claudex-loop-claude-codex-adversarial-review',
    title: 'claudex-loop 實測：我丟一份有洞的計畫，Codex 40 秒抓出來',
    excerpt:
      'chaseai-yt 在 2026-06 開的 Claude Code skill，把 Claude 與 Codex 配成對手：Claude 寫計畫、Codex 帶證據反駁，不通過不准動工，寫完 code 再換人檢查。我丟一份 Acceptance 只驗單一 happy path 的計畫進去，兩輪獨立實測都在 33 到 41 秒回 REVISE 並指到同一行——真的會抓，但每輪吃掉四萬多 input tokens，不是免費午餐。',
    category: 'AI 工具',
    tags: [
      'claudex-loop',
      'Claude Code',
      'Codex',
      'AI code review',
      'AI 協作',
      'skill',
      'CLI 工具',
      'AI 工具',
    ],
    publishDate: '2026-09-20',
    faqItems: [
      {
        q: 'claudex-loop 是什麼？跟直接叫 AI 審查有什麼不同？',
        a: '它是一組 Claude Code skill，把「寫」跟「評」硬性拆給兩個不同模型：Claude 寫 PLAN.md，Codex 帶證據反駁，不通過就不准動工；開始寫 code 之後角色再互換，寫的人不評自己的作品。跟直接叫同一個 AI「你再檢查一次」的差別在於審查方沒參與產出、沒有要維護自己前面說過的話，而且它每次都要引用具體檔案與行號，不能只回一句「看起來沒問題」。',
      },
      {
        q: '它會不會偷偷改我的 code？',
        a: '審查那一段不會。我把它實際產生的 command.json 挖出來看，審查方是以 -s read-only 加上 approval_policy="never" 啟動的，拿不到寫入權限，也不會跳任何核准提示。另外 runner.py 全檔 420 行只 import subprocess，grep 過沒有任何網路呼叫、也不讀 token 或 api_key，它做的事就是在你本機把另一支 CLI 叫起來。',
      },
      {
        q: '審查結果可以被挪用到別份計畫嗎？',
        a: '不行，它把 plan 的 SHA-256 寫進結果裡。一份 APPROVED 是綁在那份計畫的內容雜湊上的，計畫改一個字雜湊就變了，舊的通過結論就對不上——所以沒辦法先拿一份無害的計畫換到通過，再把內容換掉動工。',
      },
      {
        q: '實測下來它真的抓得到東西嗎？',
        a: '我刻意寫了一份有洞的計畫：Behavior 列三條規則，Acceptance 只驗一條，而且驗的那個輸入頭尾本來就沒有連字號，所以就算實作完全漏掉「去除首尾連字號」也會綠。兩輪獨立執行（32.98 秒與 40.58 秒）都回 REVISE，都指到 PLAN.md:10，都說同一件事：驗收只涵蓋單一正常案例，證明不了列出的行為。能重現比單次跑得漂亮更有說服力。',
      },
      {
        q: '成本大概是多少？',
        a: '我這兩輪光是 review 一份三百多 bytes 的計畫，單輪就吃掉四萬到八萬多 input tokens（其中約一半是 cached），output 一千出頭。那是實打實走你的 ChatGPT 額度，計畫越長、repo 越大吃得越多。它換到的是「動工前先被問一輪」，值不值得要看你那份計畫改錯的代價有多高。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-mod-validate-force-push',
    title: 'Claude Code mod 是什麼？13 行擋 force push，裝前先 validate',
    excerpt:
      'Claude Code mod 是 v2.1.287 起支援的外掛形態：一組跑在 Claude Code 行程裡的 JS／TS 函式，能畫介面、攔 tool call，以你的權限執行、沒有沙箱。我用 claude plugin validate 審過 Let\'s Write 開源的兩支 mod，再寫一支 13 行的 mod 擋下 force push——4 支測試全綠、實機載入真的擋住。',
    category: 'AI 工具',
    tags: [
      'Claude Code',
      'Claude Code mod',
      'Claude Code Plugin',
      'Hooks',
      'AI 工具',
      'AI Agent',
    ],
    publishDate: '2026-10-07',
    faqItems: [
      {
        q: 'Claude Code mod 跟 settings hook 差在哪？',
        a: 'settings hook 是事件發生時另外跑一支腳本或打 HTTP，只能決定放行、阻擋、改參數或補 context；mod 是在 Claude Code 行程裡被呼叫的函式，除了攔 tool call，還能畫側欄、在輸入框上方顯示資訊、註冊不經過 Claude 的指令。只要擋或記錄，既有腳本做得到就用 settings hook；要介面或互動才需要 mod。',
      },
      {
        q: '怎麼知道一支 mod 安不安全？',
        a: 'clone 下來先跑 claude plugin validate <資料夾>，看輸出的 hooks: 和 calls: 兩行。只用 $.ui、$.state、$.clock 的 mod 碰不到檔案和網路；出現 $.process.run、$.fs、$.model 這類呼叫，就打開原始碼確認用途。官方建議只從信任的作者和 marketplace 安裝。',
      },
      {
        q: 'mod 需要什麼版本？',
        a: '終端機的 Claude Code v2.1.287 以上，Desktop app 從 v2.1.286 起。用 claude --version，或在 Desktop 的 Code 分頁打 /status 看 Claude Code 那一列。',
      },
      {
        q: '寫 mod 需要裝 Node.js 嗎？',
        a: '不需要。Claude Code 直接載入 .js 和 .ts，不用打包或建置。但 mod 自己若用 $.process.run 呼叫 node（像 Let\'s Write 的 open-todos），那台電腦就要有 node。',
      },
    ],
    featured: false,
  },
  {
    slug: 'screenshot-to-code-self-host',
    title: 'screenshot-to-code 是什麼？8 萬星截圖轉網站工具，自架前先看這 5 件事',
    excerpt:
      'screenshot-to-code 是 Abi Raja 開源的 MIT 專案：丟網站截圖、Figma 稿或 30 秒內的螢幕錄影，用你自己的 OpenAI／Claude／Gemini key 生成 HTML、React、Vue 前端程式碼，目前 8 萬顆星。我在 Mac 上把前後端裝起來並讀過原始碼——一次 Create 會同時打 4 次模型、影片模式只認 Gemini，自架前先把 key 和預算準備好。',
    category: 'AI 工具',
    tags: [
      'screenshot-to-code',
      '截圖轉程式碼',
      'AI 前端生成',
      'Gemini',
      'Claude',
      '自架',
      'AI 工具',
    ],
    publishDate: '2026-10-12',
    faqItems: [
      {
        q: 'screenshot-to-code 免費嗎？',
        a: '程式碼是 MIT 授權，可以免費自架；但它本身不含模型，生成時要用你自己的 OpenAI、Anthropic 或 Gemini API key，模型費用由你付。不想自架可以用官方託管版 screenshottocode.com。',
      },
      {
        q: '按下 Generate 全部失敗、畫面只寫 Error generating code 怎麼辦？',
        a: '看跑 uvicorn 的後端終端機。沒設 key 時 log 會寫 No OpenAI, Anthropic, or Gemini API key found。把 key 寫進 backend/.env 後要重啟後端，或直接在前端 Settings 填。',
      },
      {
        q: '一次生成會花多少 API 次數？',
        a: 'backend/config.py 的 NUM_VARIANTS 是 4，一次 Create 會同時跑 4 個 variant；Update 和影片模式各 2 個。只有一把 key 時會用同一家的模型循環補滿 4 個。想省成本可以改這個常數和 routes/model_choice_sets.py。',
      },
      {
        q: '影片轉程式碼需要什麼？',
        a: '一定要 Gemini API key。程式碼在 input_mode 為 video 時沒有 Gemini key 會直接丟錯，OpenAI 或 Anthropic 的 key 不能替代。影片限制 30 秒、單檔 20MB 以內。',
      },
    ],
    featured: false,
  },
  {
    slug: 'find-skills-claude-code-skill-search',
    title: 'find-skills 是什麼？讓 Claude Code 自己找 skill，380 萬安裝實測',
    excerpt:
      'find-skills 是 Vercel 開源的 skill：問 Claude「有沒有 skill 能做 X」，它就搜 skills.sh、照安裝數與來源篩選，問過你才裝，已有 380 萬次安裝。我實測它不會擅自安裝，但 CLI 只按安裝數排序——相關性要靠 Claude 讀結果判斷。',
    category: 'AI 工具',
    tags: [
      'find-skills',
      'Claude Code',
      'Agent Skills',
      'skills.sh',
      'Vercel',
      'npx skills',
      'AI 工具',
    ],
    publishDate: '2026-10-13',
    faqItems: [
      {
        q: 'find-skills 會自動安裝 skill 嗎？',
        a: '不會主動安裝。SKILL.md 的流程是先列推薦，使用者要裝才執行 npx skills add。我用「先不要安裝」實測，跑完 lock 檔裡沒有新增任何 skill。但它給的安裝指令帶 -y，要靠 Claude Code 的權限確認做最後一道關卡。',
      },
      {
        q: 'find-skills 只能用在 Claude Code 嗎？',
        a: '不是。Skills CLI 支援多種 agent，安裝時用 -a 指定，不指定會偵測你電腦上裝了哪些。只裝給 Claude Code 就用 -a claude-code。',
      },
      {
        q: 'find-skills 要錢嗎？',
        a: 'skill 本身和 Skills CLI 都是 MIT 授權、免費。實際花的是 Claude 執行搜尋與整理時的 token，我那次一輪約 0.64 美元。',
      },
      {
        q: '不裝 find-skills 也能找 skill 嗎？',
        a: '可以。直接跑 npx skills find <關鍵字>，或到 skills.sh 搜。find-skills 做的是讓 Claude 在你問問題時自己想到要去找，並幫你濾掉不相關的結果。',
      },
    ],
    featured: false,
  },
  {
    slug: 'rea-reverse-engineer-anything-claude-code',
    title: 'REA 是什麼？24.7 萬星的 AI 逆向工程 MCP，我實測拆 Electron App',
    excerpt:
      'REA 是 morluto 在 2026 年 4 月開源的 MIT 專案，用 MCP 把 Hopper、Ghidra、IDA、JADX 等逆向工具接給 Claude Code、Codex，讓 agent 帶著證據分析 App 怎麼運作。我用 6.5.0 實測 Electron 範例，兩條 IPC 呼叫鏈全部配對正確、還會標出哪些只是候選——但要 Node 22.19+、setup 會改全域設定，原生二進位還得另裝反組譯引擎。',
    category: 'AI 工具',
    tags: [
      'REA',
      'rea-agents',
      '逆向工程',
      'MCP',
      'Claude Code',
      'Electron',
      'AI 工具',
    ],
    publishDate: '2026-10-15',
    faqItems: [
      {
        q: 'REA 要錢嗎？',
        a: 'REA 本身是 MIT 授權、免費，在本機執行。但原生二進位分析要搭配反組譯引擎：Ghidra 免費，Hopper 與 IDA 是商業軟體，REA 不附授權。agent 呼叫模型的 token 費用另計。',
      },
      {
        q: '分析 JavaScript 或 Electron App 需要裝 Ghidra 嗎？',
        a: '不需要。靜態 JavaScript 與 Electron 分析只要 Node.js（22.19+、24.11+ 或 26+）。我機器上 Ghidra、IDA、JADX 都沒設定，analyze-javascript-application 照樣跑完。',
      },
      {
        q: 'REA 會把我要分析的 App 上傳出去嗎？',
        a: 'REA 的分析在本機跑，不上傳目標檔案。但 agent 拿到的工具結果會送給模型供應商，適用對方的資料政策，分析公司內部程式前要先確認。',
      },
      {
        q: '用 REA 能拿到別人 App 的原始碼嗎？',
        a: '不能。它回傳的是偽代碼、組合語言或模組關係等證據。DISCLAIMER 也明列不支援繞過 DRM、授權檢查、反作弊，或複製專有軟體受保護的程式碼。只用在你有權限分析的軟體上。',
      },
    ],
    featured: false,
  },
  {
    slug: 'rea-obfuscated-js-dino-speed-rule',
    title: 'REA 實測混淆 JS：小恐龍速度規則全挖出，381KB 大檔卻撞上 2 萬節點上限',
    metaDescription:
      '我用 REA 6.8.0 分析混淆過的恐龍遊戲：552 bytes 檔 7 秒挖出初速 6、每幀 +0.001、上限 13；同段程式埋進 381KB bundle，語意圖截斷在 20,000 節點，常數全消失。',
    excerpt:
      '照 IG 影片的小恐龍題目，我把自寫的恐龍遊戲用 esbuild 壓縮混淆成 552 bytes 交給 REA 6.8.0，7 秒產出語意圖，初速 6、每幀 +0.001、上限 13 全對上原始碼。但不給證據 Claude 也答得出來，而同一段程式埋進 381KB bundle 時，REA 的語意圖撞到每檔 20,000 節點上限、常數節點 0 個——它的價值在可追溯的證據，大檔要先看 truncated 再下結論。',
    category: 'AI 工具',
    tags: ['REA', 'rea-agents', '逆向工程', 'JavaScript', '程式碼混淆', 'esbuild', 'Claude Code', 'MCP'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: 'REA 能還原混淆過的 JavaScript 嗎？',
        a: '能還原關係，不能還原名稱。我實測 552 bytes、屬性名被混淆成單一字母的 bundle，REA 的語意圖記錄了「哪個常數寫進哪個欄位、哪個函式讀它」，讓 agent 答出初速 6、每幀 +0.001、上限 13。原本的 INITIAL_SPEED 這類名字不會回來。',
      },
      {
        q: '小檔案直接丟給 Claude 讀就好，為什麼要用 REA？',
        a: '只要答案的話，小檔確實不用。我拿同一個 552 bytes bundle 不給證據直接問 Claude，答案一樣。REA 多給的是可追溯性：每個結論對得回一條帶來源路徑與 sha256 的關係，適合寫進報告或交給別人複查。',
      },
      {
        q: 'REA 分析大檔案有上限嗎？',
        a: '有。6.8.0 的語意圖每個檔案最多 20,000 個節點、全部最多 100,000 個。我 381.6 KB 的 bundle 就撞到每檔上限，coverage.truncated 為 true，常數節點一個都沒留下。看到 truncated 時要把 bundle 拆小或先定位區段，不能把「沒找到」當成「不存在」。',
      },
      {
        q: 'REA 會執行我要分析的程式嗎？',
        a: 'analyze-javascript-application 不會。輸出的 limitations 寫明 JavaScript 與 HTML 只當純文字解析，bundle 的啟動程式從未執行。分析在本機跑，但 agent 讀證據時，證據內容會送到模型供應商。',
      },
    ],
    featured: false,
  },
  {
    slug: 'strata-qwen3-8-flash-next-local-gpu',
    title: 'Strata 是什麼？12GB 顯卡跑 125B 的 Qwen3.8-Flash-Next，門檻與原理拆解',
    excerpt:
      'Strata 是 Niko1221 在 2026-09-24 開源的 MIT 推論引擎，靠把 24,576 個 expert 分層放在顯卡、RAM 和 SSD，讓 12GB 顯卡加 32GB 以上 RAM 就能跑 125B 的 Qwen3.8-Flash-Next，並開出 OpenAI／Anthropic 相容 API。三週 2.5 萬星、已發到 0.1.44.1，幾乎天天出版——能用但還在快速變動，Mac 版更是 10/12 才加進來的新功能。',
    category: 'AI 工具',
    tags: [
      'Strata',
      'Qwen3.8-Flash-Next',
      '本機 LLM',
      'MoE',
      'Claude Code',
      'AI 工具',
    ],
    publishDate: '2026-10-16',
    faqItems: [
      {
        q: 'Strata 要錢嗎？可以商用嗎？',
        a: 'Strata 引擎是 MIT 授權、免費。但它跑的 Qwen3.8-Flash-Next 權重走 qwen-community-1.0 授權，不是 MIT，商用前要先讀模型的 LICENSE。',
      },
      {
        q: '跑 Strata 最少要多少 RAM？',
        a: '官方最低需求是 12GB VRAM 顯卡加 32GB RAM，但 32GB 只能選砍掉一半 expert 的 Coder 版，中文表現較弱。64GB 所有量化大小都能跑。',
      },
      {
        q: 'Mac 可以跑 Strata 嗎？',
        a: '可以，但屬實驗性支援，Metal 版 2026-10-12 才加入，需要 Apple Silicon 與 macOS 15 以上。官方只實測過 128GB M5 Max 和 32GB M4 Mac mini；我在 8GB M2 跑 ./setup.sh --check 會通過，但那只代表能編譯啟動，記憶體不足時會改成從 SSD 串流，速度有限。',
      },
      {
        q: 'Strata 怎麼接 Claude Code？',
        a: 'Strata 0.1.17 以上在 http://127.0.0.1:8080 開 Anthropic Messages 相容端點。設 ANTHROPIC_BASE_URL=http://127.0.0.1:8080、ANTHROPIC_AUTH_TOKEN 隨便填、ANTHROPIC_MODEL 填 Claude Code 認得的模型名，再執行 claude 即可。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-tool-learning-notes-writing-breakdown',
    title: '好的 AI 工具學習筆記怎麼寫？拆解一份 21 篇 Claude Code 筆記的 7 個寫法',
    excerpt:
      '一份 21 篇、154 頁的「給設計師的 Claude Code」繁中筆記，摘要 Nick Babich 的英文文章再加上作者自己的補充。它好讀的原因是固定骨架、原文與補充分開標、範例貼完就拆結構——但 AI 工具筆記保存期限只有幾個月，我對官方文件找出 3 處已經不一樣。',
    category: '工作流',
    tags: [
      'Claude Code',
      '學習筆記',
      '技術寫作',
      'Claude Code Skill',
      'Claude Code Plugin',
      'CLAUDE.md',
      'Plan Mode',
    ],
    publishDate: '2026-10-16',
    faqItems: [
      {
        q: '整理英文技術文章成中文筆記，可以公開分享嗎？',
        a: '要看原文授權。這份筆記的做法是每篇標出處、寫明「僅供學習使用」、只摘重點不全文翻譯，並附原文連結。就算這樣，公開發表前還是應該確認原作者的授權條款；Medium 上的會員文章尤其要注意。',
      },
      {
        q: '學習筆記一定要做一頁總結表嗎？',
        a: '不一定。21 篇裡只有 8 篇有。適合放的是「有幾個平行概念要比較」的篇章，例如四個習慣、Skill 和 Plugin 的差別。只講一個工具怎麼用的短篇，用延伸閱讀收尾就夠了。',
      },
      {
        q: '用 Notion 寫技術筆記，匯出 PDF 好用嗎？',
        a: '這份筆記的程式碼區塊、表格、emoji 標題在 PDF 裡都保留下來，頁尾自動帶篇名和頁碼，當成交付物很整齊。我用程式抽 PDF 文字時，表格會變成一格一行，要整理成可複製的內容得自己重排；如果讀者需要複製指令，同時留一份線上版比較方便。',
      },
    ],
    featured: false,
  },
  {
    slug: 'orca-ai-agent-orchestrator',
    title: 'Orca 是什麼？實測一個任務一個 worktree，agent 平行不打架',
    excerpt:
      'Orca 是 Stably AI 開源的 MIT 桌面 app，每個任務開一個 git worktree，讓 Claude Code、Codex 這些 agent 各自在自己的資料夾裡改檔，改完在同一個視窗看 diff、開 PR。七個月 9.3 萬星、十天發 4 個正式版——功能更新很快，我的部落格就在它開的 worktree 裡寫，但截圖與選單位置以官方文件為準。',
    category: 'AI 工具',
    tags: ['Orca', 'git worktree', 'Claude Code', 'Codex', 'AI agent', 'AI 工具'],
    publishDate: '2026-10-16',
    faqItems: [
      {
        q: 'Orca 要錢嗎？',
        a: 'Orca 本身是 MIT 授權的開源軟體，免費下載。它不附 AI 模型，Claude Code、Codex 這些 agent 用的是你自己的訂閱或 API 額度。',
      },
      {
        q: 'Orca 和 Cursor、VS Code 差在哪？',
        a: 'Cursor、VS Code 是以編輯器為中心，AI 是編輯器裡的一個功能。Orca 是以 agent 和 worktree 為中心，主要畫面是一排 worktree 和 agent 終端機，編輯器、diff、瀏覽器是輔助。它也能開 Cursor CLI 當其中一個 agent。',
      },
      {
        q: 'Orca 支援 Windows 嗎？',
        a: '支援，Windows 有安裝檔，預設 shell 可以選 PowerShell 或 CMD。我自己就是在 Windows 11 上用 Orca 寫這個部落格。',
      },
      {
        q: '刪掉 Orca 的 worktree，branch 會不見嗎？',
        a: '官方文件寫的是刪 worktree 會連 branch 一起刪，刪之前會確認。如果 git 判斷那個 branch 還有沒合併的 commit 而保留下來，Orca 會另外提供檢查的步驟。要留下的成果，先 push 或合併再刪。',
      },
    ],
    featured: false,
  },
  {
    slug: 'herdr-terminal-agent-runtime',
    title: 'herdr 是什麼？實測終端機 agent 多工器，誰卡住一眼看到',
    excerpt:
      'herdr 是 Rust 寫的 Apache-2.0 終端機多工器，像 tmux 一樣切 workspace 和 pane，但認得裡面跑的 Claude Code、Codex，標出每個 agent 在工作、卡住還是閒著。我在 Windows 實測 v0.9.5，server 重啟後版面回來、執行中的程式不會——還在 0.x，適合平常就住在終端機裡的人。',
    category: 'AI 工具',
    tags: ['herdr', 'tmux', 'Claude Code', 'Codex', 'AI agent', '終端機', 'AI 工具'],
    publishDate: '2026-10-16',
    faqItems: [
      {
        q: 'herdr 和 tmux 差在哪？',
        a: 'tmux 只管終端機，不知道裡面跑的是什麼。herdr 也是終端機多工器，但認得 pane 裡的 coding agent，會標出 working、blocked 等狀態，還有給 agent 用的 CLI 和 API，可以讓一個 agent 開 pane、派工給另一個 agent。',
      },
      {
        q: 'herdr 會把我的程式碼送出去嗎？',
        a: 'herdr 本身是本機的終端機工具，程式碼在你的電腦上，送到哪裡取決於你在 pane 裡跑的 agent。我觀察到的對外行為是下載 agent 偵測規則，規則檔存在 %LOCALAPPDATA%\herdr\agent-detection\remote\。',
      },
      {
        q: '不想用了怎麼清乾淨？',
        a: '刪掉 herdr 執行檔，再刪掉它的資料夾。在 Windows 上，我試用後留下的是 %APPDATA%\herdr（session 與 socket）、%LOCALAPPDATA%\herdr（偵測規則）和 ~/.herdr（worktree）。',
      },
    ],
    featured: false,
  },
  {
    slug: 'personal-knowledge-base-obsidian-claude-code',
    title: '個人知識庫怎麼讓 AI 真的用上？Obsidian + Claude Code hook 讀寫兩條路實作',
    excerpt:
      '我的個人知識庫是一個 258 張卡片的 Obsidian vault，由 Claude Code 的 Stop hook 排隊、每晚用 claude -p 整理成卡片，再由 UserPromptSubmit hook 用 BM25 在每次提問時撈出相關卡片注入 context。六週 51 封日報共寫入 142 張卡，檢索每次約 0.5 到 0.9 秒——字面比對撈得準，換個說法就撈不到，是目前最大的缺口。',
    category: 'AI 工具',
    tags: ['個人知識庫', 'Obsidian', 'Claude Code', 'hooks', 'BM25', 'LLM Wiki', 'RAG'],
    publishDate: '2026-10-20',
    faqItems: [
      {
        q: '一定要用 Obsidian 嗎？',
        a: '不用。卡片就是一般的 markdown 檔，hook 只讀檔案系統。Obsidian 的用處是讓我自己翻卡片、看連結關係比較方便。',
      },
      {
        q: '為什麼不直接用向量資料庫？',
        a: '向量檢索需要 embedding 模型和索引維護。我裝的 mempalace 就遇過索引跟資料筆數對不上、需要重建的狀況。BM25 每次直接讀 markdown 計算，沒有額外的狀態要維護，卡片數在幾百張的規模時速度也夠。',
      },
      {
        q: 'UserPromptSubmit hook 會不會拖慢每次提問？',
        a: '我的實測是每次 0.5 到 0.9 秒，當時 372 張卡。hook 有設 10 秒逾時。卡片數再多一個數量級時，就需要把斷詞結果快取起來，不要每次重算。',
      },
      {
        q: '夜間整理會不會把錯的東西寫進卡片？',
        a: '會有這個風險，因為判斷寫什麼的是 LLM。我的做法是每晚寄日報列出寫了哪幾張卡，自己看標題抽查；寫卡規則要求先找同主題的卡補充，不要一直開新卡。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-flagship-skills',
    title: '8 支 Claude Code 旗艦 skill：從開案到發文一條龍',
    excerpt:
      '我把每天反覆在做的工作流寫成 8 支 Claude Code 旗艦 skill：開案的 /wez-cms-scaffold、/springboot-init，開發的 /spec-flow、/plan、/review-and-clean，驗收部署的 /screenshot-review、/jenkins-docker，還有發文的 /blog-create。共通點是完成要從輸出端驗、沒驗過就標沒驗過——想要可以寫信跟我拿。',
    category: '工作流',
    tags: ['Claude Code', 'Claude Code Skill', '工作流', 'TDD', 'round-trip', 'AI Agent'],
    publishDate: '2026-10-20',
    faqItems: [
      {
        q: '這些 skill 可以直接裝來用嗎？',
        a: '部分可以。/plan、/review-and-clean、/screenshot-review、/blog-create 的流程與 gate 跟專案無關；/wez-cms-scaffold、/springboot-init、/jenkins-docker 綁著我公司的範本、共用模組與部署環境，拿去要改設定才能跑。想要的話用頁尾的聯絡信箱寫信跟我要。',
      },
      {
        q: '什麼樣的 skill 才算旗艦？',
        a: '我的標準是跨越一整段工作流、有多個階段、有明確的完成定義，而且會被反覆當骨幹用。只做一個動作的薄殼指令，例如跑一次 build 或推一次部署，不算旗艦。',
      },
      {
        q: '/plan 跟 /spec-flow 差在哪？',
        a: '/plan 是日常任務的起手式，一個需求從計畫、TDD、驗證跑到交付；/spec-flow 給從零開始的新專案或大功能，先寫規格文件、拆成帶 ID 的節點，再讓測試與狀態表跟著節點走。',
      },
    ],
    featured: false,
  },
  {
    slug: 'apple-design-skill-claude-code',
    title: 'apple-design skill 實測：17 節 Apple 動效規範，點名最保險',
    metaDescription:
      'apple-design 是 Emil Kowalski 開源的 Claude Code skill，把 WWDC 動效原則寫成 17 節規範。我用同一個 bottom sheet 實測差異，附安裝指令與不觸發的坑。',
    excerpt:
      'apple-design 是 Emil Kowalski（Linear、前 Vercel）收在 MIT 授權 emilkowalski/skills 裡的 AI agent skill，把 Apple WWDC 的動效、手勢與材質原則改寫成 17 節給網頁用的規範。repo 有 47.8k stars（15 支 skill 共用）；我實測點名使用時，Claude Code 寫的 bottom sheet 多了彈簧、動量投射與橡皮筋——但沒點名時 3 次只觸發 1 次。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'apple-design', 'Emil Kowalski', '動效設計', 'WWDC'],
    publishDate: '2026-10-20',
    faqItems: [
      {
        q: 'apple-design skill 是 Apple 官方出的嗎？',
        a: '不是。它是 Emil Kowalski 個人開源的 skill，內容整理自 Apple 公開的 WWDC 設計演講，主軸是 2018 年的 Designing Fluid Interfaces，授權是 MIT。',
      },
      {
        q: '47.8k stars 是 apple-design 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，emilkowalski/skills 裡有 15 支 skill，47.8k 是整套共用的數字。',
      },
      {
        q: '裝了之後一定會自動被用上嗎？',
        a: '不一定。我用同一句寫 bottom sheet 的需求、沒點名 skill 跑了 3 次，只有 1 次自動載入。想穩定生效就在需求前面打 /apple-design。',
      },
      {
        q: '可以拿來寫 iOS 或 SwiftUI 嗎？',
        a: '它是翻譯給網頁的版本，範例都是 CSS、Pointer Events 和 JavaScript。寫原生 App 可以看同 repo 的 write-swift 與 mobile-native。',
      },
      {
        q: '跟 dickwu/apple-design-skill 差在哪？',
        a: 'emilkowalski 這支專注網頁上的動效、手勢與材質，適合寫互動元件；dickwu 那支是跨平台的 Human Interface Guidelines 審查，適合檢查介面合不合 Apple 規範。',
      },
    ],
    featured: false,
  },
  {
    slug: 'emil-design-eng-skill-claude-code',
    title: 'emil-design-eng skill 實測：674 行規範，差異全在動態',
    metaDescription:
      'emil-design-eng 是 Emil Kowalski 最長的 Claude Code skill，674 行講 easing、時長與何時不要動畫。我用同一個下拉選單實測差異，附安裝、點名與 token 成本。',
    excerpt:
      'emil-design-eng 是 Emil Kowalski 收在 MIT 授權 emilkowalski/skills 裡最長的一支 skill（674 行），把他對 easing、動畫時長、何時不該動畫與 UI 細節的判斷寫給 AI agent 看。我實測同一個下拉選單，點名後開啟 102ms 就接近不透明、關閉比開啟快，截圖卻幾乎一樣——而且不點名 3 次只觸發 1 次，載入一次約多 9.9k tokens。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'emil-design-eng', 'Emil Kowalski', '動效設計', 'easing'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'emil-design-eng 跟 apple-design 要裝哪一支？',
        a: '寫拖曳、可甩動的面板選 apple-design，它有動量投射與橡皮筋公式；一般網頁元件的開關動畫、審查 CSS 的時長與曲線選 emil-design-eng。兩支不撞名，可以都裝，但同時載入會多吃 context。',
      },
      {
        q: '48k stars 是 emil-design-eng 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，2026-10-21 查詢 emilkowalski/skills 是 48,159 stars，由 repo 內 15 支 skill 共用。',
      },
      {
        q: '裝了之後會自動被用上嗎？',
        a: '不一定。它沒有 disable-model-invocation，但 description 沒寫使用情境。我同一句下拉選單需求不點名跑 3 次，只有 1 次自動載入；要穩定生效就在需求前面打 /emil-design-eng。',
      },
      {
        q: '單獨打 /emil-design-eng 為什麼只回一句話？',
        a: 'skill 規定在沒有具體問題時只回固定的一句招呼，不主動給建議。把需求接在同一行，例如「/emil-design-eng 審查這個 dropdown 的動畫」，它才會開始做事。',
      },
      {
        q: '載入 emil-design-eng 要多少 token？',
        a: '我從 stream-json 量到，點名後第一個請求的 input tokens 從 25,360 增加到 35,313，約多 9.9k；只是裝著沒載入時，description 約佔 59 tokens。',
      },
    ],
    featured: false,
  },
  { slug:'animation-vocabulary-skill-claude-code', title:'animation-vocabulary skill 實測：91 個動畫術語，問名字才觸發', metaDescription:'animation-vocabulary 把模糊動畫描述反查成 91 個標準術語。24 次 claude -p 對照：問「叫什麼」全觸發、Pop in 三次一致，只描述則 0/3；附安裝與點名法。', excerpt:'animation-vocabulary 是 Emil Kowalski 的反查型 skill，用 91 個術語把「彈一下」翻成 Pop in 這類標準詞。24 次 claude -p 對照中，問名稱的題目全部自動觸發，只描述感覺則 0/3——要穩就直接點名。', category:'AI 工具', tags:['Claude Code','Claude Code Skill','animation-vocabulary','Emil Kowalski','動效設計','動畫術語'], publishDate:'2026-10-21', faqItems:[{q:'animation-vocabulary 會不會自己寫動畫程式碼？',a:'不會。description 明寫只負責命名、不負責設計或實作，實測中它只回傳術語、定義與近似詞，沒有產生程式碼。'},{q:'用中文問 animation-vocabulary 有用嗎？',a:'有用。24 次實驗全部用中文 prompt，問名稱的題目都正確觸發；只是術語與定義維持英文，中文說明由模型另外補。'},{q:'一定要裝整個 emilkowalski/skills 嗎？',a:'不用。npx skills@latest add emilkowalski/skills --skill animation-vocabulary 只裝這一支；它只有一個 SKILL.md，手動複製到 .claude/skills/animation-vocabulary/ 也可以。'},{q:'為什麼說「彈一下」animation-vocabulary 沒反應？',a:'只描述感覺時模型會當成實作需求，實測 3 次都沒呼叫 Skill 工具。句子裡加上「這叫什麼」，或直接打 /animation-vocabulary 點名就會觸發。'}], featured:false },
  {
    slug: 'animate-skill-claude-code',
    title: 'animate skill 實測：4 次都拒絕替 Ctrl+K 加動畫',
    metaDescription:
      'animate 是 Emil Kowalski 開源的 Claude Code skill，用 7 步決定動畫該不該做、怎麼做。我用同一句需求對照有無 skill 跑 7 次，附安裝指令與 Git Bash 點名的坑。',
    excerpt:
      'animate 是 Emil Kowalski 在 2026 年 8 月放進 emilkowalski/skills（MIT）的 Claude Code skill，用一份 SKILL.md 加 14 份元件食譜，把「加個動畫」拆成先問該不該動、再挑工具與曲線的 7 步流程。同一句需求實測，沒裝 skill 的 3 次都替 Ctrl+K 面板加了動畫、1 次還弄壞，有 skill 的 4 次全部拒絕，下拉選單也統一用 0.95 縮放與同一條曲線——它最有價值的是會說「這不該動」。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'animate', 'Emil Kowalski', '動效設計', 'CSS 動畫'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'animate skill 是什麼？',
        a: 'animate 是 Emil Kowalski 開源在 emilkowalski/skills（MIT）裡的 Claude Code skill，專門從零實作動畫。它要求依序回答 7 個問題：該不該動、目的、工具、屬性、曲線與時長、中斷與退場、減少動態效果，前兩步沒過就不寫程式碼。',
      },
      {
        q: 'animate 為什麼會拒絕替命令面板加動畫？',
        a: 'skill 第 1 步依觸發頻率分級，一天 100 次以上的動作（鍵盤快捷鍵、命令面板開關）規定不加動畫，並以 Raycast 為例。實測 4 次有 skill 的執行都拒絕替 Ctrl+K 面板加動畫，改建議瞬間開關或靜態提示。',
      },
      {
        q: '裝了 animate 不點名也會自動觸發嗎？',
        a: '它沒有設 disable-model-invocation，模型可以自己載入。我用「加開關動畫」的需求沒點名跑 3 次，3 次都自動載入，但樣本小；想穩定的話在需求前加 /animate。',
      },
      {
        q: '怎麼安裝 animate skill？',
        a: '執行 npx skills@latest add emilkowalski/skills --skill animate。不想回答互動問題可加 --agent claude-code --copy -y，會產生 .claude/skills/animate/ 底下的 SKILL.md 與 RECIPES.md，以及 skills-lock.json。',
      },
      {
        q: '在 Git Bash 用 claude -p "/animate" 為什麼沒反應？',
        a: 'Git Bash（MSYS）會把開頭的 /animate 當成路徑改寫成 C:/Program Files/Git/animate，模型收到的就不是 slash 指令。在指令前加 MSYS_NO_PATHCONV=1，或改用 PowerShell、互動式 Claude Code 就正常。',
      },
    ],
    featured: false,
  },
  {
    slug: 'animate-expo-skill-claude-code',
    title: 'animate-expo skill 實測：5 組對照，點名版拒做分頁滑動',
    metaDescription:
      'animate-expo skill 實測：同一句 Expo 需求跑 5 組 Claude Code，沒裝 skill 的 spring、慣性投射、減少動態都是 0，點名版還直接拒做分頁滑動。附安裝指令與限制。',
    excerpt:
      'animate-expo 是 Emil Kowalski 寫給 AI 的 Expo 動效規範，管手勢、sheet 與觸覺回饋。同一句需求跑 5 組 Claude Code，裝了的 3 組都用上 spring 與減少動態，沒裝的 2 組是 0，點名版還拒做分頁滑動。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'animate-expo', 'Emil Kowalski', 'Expo', 'React Native'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'animate-expo 和 animate 差在哪？',
        a: 'animate 管網頁動畫（CSS、WAAPI、Motion），animate-expo 管 React Native／Expo（Reanimated、Gesture Handler、Expo Router、expo-haptics）。animate 的 SKILL.md 自己寫明 React Native 交給 animate-expo。',
      },
      {
        q: '48k stars 是 animate-expo 一支的嗎？',
        a: '不是。2026-10-21 查到 emilkowalski/skills 有 48,157 stars，GitHub 只能對整個 repo 加星，這是 15 支 skill 共用的數字。',
      },
      {
        q: '裝了之後不點名會自動用上嗎？',
        a: '我用一句 Expo 需求沒點名跑了 2 次，2 次都在第一步自己載入。它沒有設 disable-model-invocation，模型可以自己判斷要不要用。樣本很小，想穩定生效還是在需求前面打 /animate-expo。',
      },
      {
        q: '只打 /animate-expo 為什麼只回一句話？',
        a: 'SKILL.md 規定被叫出來時如果沒有具體問題，只回一句英文開場白。要把需求接在 /animate-expo 後面一起打。',
      },
      {
        q: '實測的動畫手感有比較好嗎？',
        a: '我只跑了 npx tsc --noEmit 型別檢查，只做程式碼層比對、未在裝置上執行。skill 自己規定手感只能在 release build、最慢的支援機型上判斷。',
      },
    ],
    featured: false,
  },
  {
    slug: 'find-animation-opportunities-skill-claude-code',
    title: 'find-animation-opportunities 實測：抓到沒寫 CSS 的目錄箭頭',
    metaDescription:
      'find-animation-opportunities 是 Emil Kowalski 的 Claude Code skill，用 4 題 Gate 找該加與不該加動畫的地方。我跑兩次並把建議修進正式站，附 diff。',
    excerpt:
      'find-animation-opportunities 是 Emil Kowalski 收在 MIT 授權 emilkowalski/skills 裡的 Claude Code skill，用頻率、目的、速度、功能四題 Gate 篩出介面上該加與不該加動畫的地方，只出報告、不改程式碼。我拿部落格前端跑了兩次，點名那次抓到有 class 沒樣式的目錄箭頭，兩次對篩選動畫卻給出相反結論——箭頭與篩選動畫後來都修進正式站，附 diff 與 Playwright 實測。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'find-animation-opportunities', 'Emil Kowalski', '動效設計', '前端審查'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'find-animation-opportunities 會直接改我的程式碼嗎？',
        a: '不會。SKILL.md 的第一條 Hard Rule 就是不改原始碼，它只輸出建議表、否決清單和結論。要實作時，它會建議交給 improve-animations plan，或把建議表拿給任何 agent 去做。',
      },
      {
        q: '48,160 stars 是這一支 skill 的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，emilkowalski/skills 裡有 15 支 skill，48,160（2026-10-21 查詢）是整套共用的數字。',
      },
      {
        q: '要點名才會用嗎？',
        a: '不一定要。它的 frontmatter 沒有 disable-model-invocation，模型可以自己載入。但我實測兩種叫法結論不同，想要可重現的結果，就在需求前面打 /find-animation-opportunities。',
      },
      {
        q: '跟 improve-animations、review-animations 差在哪？',
        a: 'find-animation-opportunities 找的是「還沒有動畫、但應該有」的地方；improve-animations 稽核既有動畫並產出修正計畫；review-animations 審查既有動畫的品質。三支分工不重疊。',
      },
      {
        q: '同一份程式碼跑兩次，結果會一樣嗎？',
        a: '不保證。我的兩次實測有三項建議重疊，但目錄箭頭只在點名那次被抓到，篩選動畫一次建議做進場、一次直接否決。重要的介面建議多跑一次再決定。',
      },
    ],
    featured: false,
  },
  {
    slug: 'improve-animations-skill-claude-code',
    title: 'improve-animations 實測：9 分鐘審完全站動畫，剛修的也被抓',
    metaDescription: 'improve-animations 是 emilkowalski/skills 裡只寫計畫不改碼的動畫審計 skill。實測部落格前端 9 分鐘出 4 份計畫，線上驗證 3 條成立，含剛修出的 ease-in。',
    excerpt: 'improve-animations 是 Emil Kowalski 開源的 Claude Code skill，掃整個 repo 的動畫程式碼，只把修法寫成 plans/ 底下的自足計畫、不動原始碼。我拿剛修完動畫的部落格前端跑一次，約 9 分鐘、US$2.04 產出 8 條發現與 4 份計畫，挑 3 條到正式站量測全部成立，其中一條就是當天新加的 ease-in。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'improve-animations', 'Emil Kowalski', '動效設計', '動畫審計'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'improve-animations 會直接修改我的程式碼嗎？',
        a: '不會。它的硬規則是只能在 plans/（或 animation-plans/）底下建立計畫檔，也不跑 install、build、commit。要實作可以用 improve-animations execute <plan>，它會在隔離的 worktree 派執行者改，再用 review-animations 的標準審 diff。',
      },
      {
        q: 'improve-animations 和 review-animations 差在哪？',
        a: 'improve-animations 掃整個 repo，產出排好優先度的發現表與自足計畫；review-animations 審一段既有的動畫或 diff，預設立場是挑毛病。前者沒有 disable-model-invocation，可以自動觸發；後者必須點名。',
      },
      {
        q: '只輸入 /improve-animations 為什麼什麼都沒做？',
        a: 'SKILL.md 規定不帶問題呼叫時只回一句「I\'m ready to audit your animations and plan the fixes…」就停。要在後面寫明範圍與深度，例如「審計 src/ 全部互動 UI 的動畫（standard effort）」。',
      },
      {
        q: '跑一次 improve-animations 要多久、多少錢？',
        a: '我用 Opus 5.5 對一個 Astro 6 加 React 19 的部落格前端跑 standard 深度，約 9.2 分鐘、28 turns、US$2.04，沒有派 subagent。deep 深度最多會派 8 個 subagent，我沒有實測。',
      },
      {
        q: '怎麼安裝 improve-animations？',
        a: '執行 npx skills@latest add emilkowalski/skills --skill improve-animations。我實測 skills CLI 1.7.4 會把檔案放進 .claude/skills/improve-animations/ 並產生 skills-lock.json。',
      },
    ],
    featured: false,
  },
  {
    slug: 'review-animations-skill-claude-code',
    title: 'review-animations skill 實測：8 條意見零誤報，漏了 3 處',
    metaDescription:
      'review-animations 是 Emil Kowalski 開源的 Claude Code 動畫審查 skill，只能打斜線點名。我拿它審部落格剛上線的動畫，附 8 條意見真假判定與安裝指令。',
    excerpt:
      'review-animations 是 Emil Kowalski 以 MIT 開源的動畫審查 skill，拿 10 條標準比對 diff、一定判 Block 或 Approve，只能打 /review-animations 點名。我拿它審部落格剛上線的動畫 commit，8 條意見 3 條在正式站重現、0 條誤報——但漏了 3 個量得到的問題，適合當第二雙眼睛。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'review-animations', 'Emil Kowalski', '動效設計', 'Code Review'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'review-animations 裝了之後會自動審查嗎？',
        a: '不會。它的 frontmatter 設了 disable-model-invocation: true，模型不會自己載入它，要在需求前面打 /review-animations 才會跑。我拿掉斜線再跑一次，模型改去載入 apple-design。',
      },
      {
        q: '它跟 improve-animations 差在哪？',
        a: 'review-animations 審一份 diff，輸出修改前、修改後、原因的對照表並判 Block 或 Approve，不改程式；improve-animations 是掃整個專案、找出可以加強的動畫並動手改。',
      },
      {
        q: '它的審查意見準嗎？',
        a: '我拿部落格 commit 07d7267 實測，它提 8 條意見，3 條在正式站用 Playwright 實際重現，其餘是設計立場或未量測的建議，沒有一條是誤報；但它漏了 3 個量得到的問題，例如減少動態模式下封面圖仍會放大。',
      },
      {
        q: '48k stars 是 review-animations 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，2026-10-21 時 emilkowalski/skills 是 48,156 stars，由 repo 裡 15 支 skill 共用。',
      },
      {
        q: '怎麼安裝？',
        a: '在專案根目錄執行 npx skills@latest add emilkowalski/skills --skill review-animations，裝好後用 /review-animations 加上要審的範圍呼叫。',
      },
    ],
    featured: false,
  },
  {
    slug: 'animation-performance-skill-claude-code',
    title: 'animation-performance skill 實測：抓的問題沒變多，排序變準',
    metaDescription:
      'animation-performance 是 Emil Kowalski 的 Claude Code skill，專抓動畫掉幀。我做有無 skill 對照與 Playwright 量測，附安裝指令與 layout 歸零幀率卻沒變的原因。',
    excerpt:
      'animation-performance 是 Emil Kowalski 以 MIT 開源的 Claude Code skill，專門診斷網頁動畫為什麼掉幀，裝了會自動觸發。我實測有無 skill 的審查，問題清單差不多，但有 skill 的 4 次都把動 width 的進度條排第 1；改成 scaleX 後 layout 從約 250 次降到 0——桌機幀率卻沒變，要實機錄影才算數。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'animation-performance', 'Emil Kowalski', '動畫效能', '前端效能'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'animation-performance skill 會自動觸發嗎？',
        a: '會。它的 frontmatter 沒有 disable-model-invocation，我用一句「審查動畫效能」的需求、沒點名跑了 3 次，3 次都自動載入。需求裡沒有效能、卡頓、掉幀這類字時，建議在前面打 /animation-performance 點名。',
      },
      {
        q: '48k stars 是 animation-performance 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，emilkowalski/skills 裡有 15 支 skill，2026-10-21 查到的 48,162 stars 是整套共用的數字。',
      },
      {
        q: '它會幫我量 fps 或錄 Performance 嗎？',
        a: '不會。它在 Claude Code 裡是讀程式碼做靜態審查，報告會標出哪些是從程式碼確認、哪些需要實機錄影。實際量測要自己用 DevTools Performance 面板或 Playwright 腳本做。',
      },
      {
        q: '把 width 動畫改成 transform: scaleX 一定會變順嗎？',
        a: '不一定看得出來。我在正式文章頁量到 layout 從約 250 次降到 0，但桌機上平均幀間隔兩版都在 17ms 左右。SKILL.md 也寫明 layout 動畫不一定會掉幀，改 scaleX 的理由是在慢裝置上不會退步。',
      },
      {
        q: '它跟 animate、review-animations 差在哪？',
        a: 'animation-performance 只回答每一幀能不能在 16.7ms 內畫完；easing、時長與要不要動畫歸 animate；整體審查動效、包括動畫該不該存在歸 review-animations，而且 review-animations 要點名才會用。',
      },
    ],
    featured: false,
  },
  {
    slug: 'mobile-native-skill-claude-code',
    title: 'mobile-native skill 實測：19 項審查抓出 14 個手機坑',
    metaDescription:
      'mobile-native 是 Emil Kowalski 開源的 Claude Code skill，專抓手機網頁 11 種症狀。我拿它審自己的部落格，附 iOS 放大、100vh、安全區的修法 diff 與線上驗證。',
    excerpt:
      'mobile-native 是 Emil Kowalski 以 MIT 開源的 AI agent skill，專抓網頁在手機上露餡的 11 種症狀，例如 hover 黏住、100vh 與輸入框放大。我點名它審自己的部落格，19 列抓出 14 個問題、修完再審又找到一個新坑，但模擬器只能證明 CSS 上線，iOS 實機仍要拿手機驗。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'mobile-native', 'Emil Kowalski', '手機網頁', 'iOS Safari'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: '為什麼 iOS 點輸入框整頁會放大？',
        a: 'iOS Safari 在輸入框字級小於 16px 時，聚焦會自動放大頁面，而且離開輸入框也不會縮回。正解是把輸入框字級拉到 16px，不是在 viewport 加 maximum-scale 或 user-scalable=no 禁止縮放。',
      },
      {
        q: '48,160 stars 是 mobile-native 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，emilkowalski/skills 裡有 15 支 skill，這是整套共用的數字（2026-10-21 查）。',
      },
      {
        q: '100vh、100dvh、100svh 該用哪個？',
        a: '依 mobile-native 的分法：選單、抽屜、App 外殼這類要貼著可視範圍的元素用 100dvh；首屏和行銷區塊用 100svh，捲動時不會跳版。舊瀏覽器需要時可在上一行留 100vh 當備援。',
      },
      {
        q: '用 Playwright 或 Chrome 裝置模擬驗過就算修好了嗎？',
        a: '不算。模擬器沒有網址列和瀏海，safe-area 量到 0px、vh 和 dvh 也一樣，只能證明 CSS 有上線。iOS 放大、安全區遮擋、網址列收合要用實機確認。',
      },
    ],
    featured: false,
  },
  {
    slug: 'pick-ui-library-skill-claude-code',
    title: 'pick-ui-library 實測：20 個前端套件清單，6 情境抓到 2 個坑',
    metaDescription:
      'pick-ui-library 是 Emil Kowalski 的 Claude Code 選套件 skill，要手打 /pick-ui-library 才觸發。我跑 6 個情境，附 20 個套件的 npm 現況與安裝指令。',
    excerpt:
      'pick-ui-library 是 Emil Kowalski 收在 MIT 授權 emilkowalski/skills 裡的 Claude Code skill，用 85 行清單把 19 種前端任務對到 20 個函式庫，要手打 /pick-ui-library 才載入。我跑 6 個情境，它會先看 package.json、不亂換依賴，但一次給了已棄用的套件名——清單值得用，安裝前自己核對 npm。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'pick-ui-library', 'Emil Kowalski', 'React', '前端套件選型'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'pick-ui-library 裝了之後會自動觸發嗎？',
        a: '不會。它的 frontmatter 設了 disable-model-invocation: true，Claude 不能自己載入它，要在需求前面打 /pick-ui-library 才會生效。只打指令不帶問題時，它只回一句固定開場白。',
      },
      {
        q: '為什麼我沒點名，Claude 還是照清單推薦？',
        a: '我實測沒點名的兩個情境，模型都沒透過 Skill 工具載入它，但用 Bash 探索專案時讀到了 .claude/skills/ 底下的 SKILL.md。disable-model-invocation 只擋自動載入，不會把檔案藏起來。',
      },
      {
        q: '照它的推薦安裝套件要注意什麼？',
        a: '清單只寫函式庫名稱和官網連結，沒寫 npm 套件名。base-ui 現在的套件名是 @base-ui/react，舊名 @base-ui-components/react 已棄用；cva 要裝 class-variance-authority，npm 上的 cva 是 0.0.0 的佔位版本。安裝前先到 npm 核對名稱與最新版。',
      },
      {
        q: '怎麼只裝 pick-ui-library 這一支？',
        a: '執行 npx skills@latest add emilkowalski/skills --skill pick-ui-library。我用 skills CLI 1.7.4 實裝過，會在專案下產生 .claude/skills/pick-ui-library/SKILL.md 和一份 skills-lock.json。',
      },
      {
        q: '不是 React 專案能用嗎？',
        a: '用處有限。清單以 React 生態為主，base-ui、Sonner、cmdk、input-otp、Virtuoso 都是 React 元件，Vue、Svelte 或原生 App 大多對不上；shiki、Satori、clsx 這幾個則不綁框架。寫原生 iOS 可以看同 repo 的 write-swift 與 mobile-native。',
      },
    ],
    featured: false,
  },
  {
    slug: 'prototype-skill-claude-code',
    title: 'prototype skill 實測：AI 一次做 4 版 UI，有 1 版是壞的',
    metaDescription:
      'prototype 是 Emil Kowalski 的 Claude Code skill，一次做多版 UI 放進切換器挑。實測點名做出 4 版卡片 hover，附安裝指令、PICKER 規格與不自動觸發的坑。',
    excerpt:
      'prototype 是 Emil Kowalski 開源的 Claude Code skill，把一個 UI 元件做成幾版不同原型，放進切換器讓你挑。repo 有 48.2k stars（15 支共用）；我實測點名時做出 4 版卡片 hover、沒碰正式程式，但 1 版全黑沒自驗，不點名不載入。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'prototype', 'Emil Kowalski', 'UI 原型', '前端設計'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'prototype skill 會自己觸發嗎？',
        a: '不會。它在 frontmatter 設了 disable-model-invocation: true，要打 /prototype 加上需求才會跑。我用同一句需求不點名跑一次，Claude 完全沒讀這份 skill，直接改了 3 支正式程式檔。',
      },
      {
        q: 'PICKER.md 是什麼？是把幾個方案並排比較嗎？',
        a: '不是並排。PICKER.md 是切換器的固定規格：畫面底部一顆深色膠囊，一次只顯示一個版本、全尺寸放在真實情境裡，用數字鍵或方向鍵切換，目前版本記在網址的 ?v= 參數。',
      },
      {
        q: '它會改到我的正式程式碼嗎？',
        a: '探索期間不會。我實測點名那次，所有版本都放在獨立的 prototype.html 與 src/prototypes/，git status 顯示 App.tsx、ArticleCard.tsx 沒被動過。要等你回 keep <版本名> 才會整合進正式程式並刪掉原型區。',
      },
      {
        q: '做出來的版本可以直接相信嗎？',
        a: '要自己逐版看過。我那次 4 版裡有 1 版內文區整片黑底、字看不見，tsc 和 lint 都抓不到。skill 要求 Claude 在瀏覽器逐版檢查，但沒有瀏覽器工具時這一步就會被跳過。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ask-sonner-skill-claude-code',
    title: 'ask-sonner skill 實測：Sonner 作者的指南，有 1 個 API 不存在',
    metaDescription:
      'ask-sonner 是 Sonner 作者 Emil Kowalski 寫的 Claude Code skill。我用 5 組 claude -p 對照實測，找出它跟 Sonner 2.0.8 對不上的 API，附安裝與點名方式。',
    excerpt:
      'ask-sonner 是 Sonner 作者 Emil Kowalski 寫的 skill，教 AI 設定與排查 React toast。它教的 getActiveToasts() 不在 Sonner 2.0.8 公開 API，5 組實測唯一編譯失敗的就是照抄那組，用時要叫 AI 跑 tsc。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'ask-sonner', 'Sonner', 'Emil Kowalski', 'React', 'Toast'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'ask-sonner 是 Sonner 官方出的嗎？',
        a: '是作者本人寫的。Sonner 和 ask-sonner 都是 Emil Kowalski 的作品，Sonner 的 README 安裝段落也推薦用 /ask-sonner 來設定。skill 收在 emilkowalski/skills，授權是 MIT。',
      },
      {
        q: '48k stars 是 ask-sonner 一支的嗎？',
        a: '不是。GitHub 只能對整個 repo 加星，emilkowalski/skills 裡有 15 支 skill，2026-10-21 查到的 48,159 stars 是整套共用的數字。',
      },
      {
        q: 'skill 裡寫的 toast.getActiveToasts() 能用嗎？',
        a: '在 Sonner 2.0.8 不能用。公開的是 toast.getToasts() 和 toast.getHistory()，getActiveToasts 只是內部方法。照寫 TypeScript 會報 TS2339，跳過型別檢查則執行時丟出 is not a function。官方文件也寫錯了同一處。',
      },
      {
        q: '裝了之後一定會自動被用上嗎？',
        a: '不一定。我用同一句需求、沒點名跑了 2 次，只有 1 次載入 skill。要穩定生效就在需求前面打 /ask-sonner，並且把需求接在同一行，只打指令它只會回一句待命訊息。',
      },
      {
        q: '沒用 Sonner 的專案需要裝嗎？',
        a: '不需要。它只講 Sonner 的設定、樣式和疑難排解，不是通用的 toast 設計指南。還在挑元件函式庫的話，可以先看同 repo 的 pick-ui-library。',
      },
    ],
    featured: false,
  },
  {
    slug: 'write-swift-skill-claude-code',
    title: 'write-swift skill 實測：5 次對照補出取消檢查，版本表落後 6.4',
    metaDescription:
      'write-swift 是 Emil Kowalski 開源的 Claude Code skill，教 AI 照 Swift 6.2 並行模型寫程式。我用 SwiftUI 列表做 5 次對照，附安裝、版本勘誤與坑。',
    excerpt:
      'write-swift 是 Emil Kowalski 收在 MIT 授權 emilkowalski/skills 裡的 AI agent skill，用 16 節規則教 AI 照 Swift 6.2 之後的並行模型寫 Swift。我讓 Claude Code 寫同一個 SwiftUI 列表做 5 次對照，沒裝 skill 也會用 @concurrent，裝了才 3 次都補上取消檢查與 Mutex——但它把 6.3 當目前版本，swift.org 已是 6.4.1。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'write-swift', 'Emil Kowalski', 'Swift', 'Swift 6.2', 'SwiftUI', 'Swift Concurrency'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'write-swift skill 是 Apple 官方出的嗎？',
        a: '不是。它是 Emil Kowalski 個人開源的 skill，2026-08-21 加進 emilkowalski/skills，授權是 MIT。版本敘述要自己對照 swift.org 與 swift-evolution 的提案狀態。',
      },
      {
        q: '48,159 stars 是 write-swift 一支的嗎？',
        a: '不是。這是 2026-10-21 查到的 emilkowalski/skills 整個 repo 的數字，repo 裡有 15 支 skill 共用。',
      },
      {
        q: '裝了之後會自動被用上嗎？',
        a: 'frontmatter 沒有 disable-model-invocation，靠 description 自動觸發。我裝了不點名跑 2 次，2 次都由模型自己載入；想確定就在需求前面打 /write-swift。',
      },
      {
        q: '沒裝 skill 的 Claude Code 寫 Swift 差很多嗎？',
        a: '這次實測差在細節。沒裝的版本已經會用 @concurrent、actor 去重和 Swift Testing；裝了之後 3 次都多了取消檢查與 Mutex，測試替身也不再用 nonisolated(unsafe) 和 .serialized。程式都沒有在 Xcode 上編譯。',
      },
      {
        q: 'skill 裡的 Swift 版本可以照抄嗎？',
        a: '要先核對。skill 以 6.3 為基準，但 Swift 6.4 已在 2026-09-15 釋出，標 ⚠ 未釋出的功能多數已能用；raw identifiers 實際是 6.2、weak let 實際是 6.3，skill 都標錯了。',
      },
    ],
    featured: false,
  },
  {
    slug: 'break-ui-skill-claude-code',
    title: 'break-ui skill 實測：33 個破綻有 12 個在正式站重現',
    metaDescription:
      'break-ui 是 Emil Kowalski 的 Claude Code skill，用最壞的真實資料壓 UI。我拿部落格實測：33 條問題逐條上線驗證，12 條重現，附安裝、點名方式與限制。',
    excerpt:
      'break-ui 是 Emil Kowalski 收在 MIT 授權 emilkowalski/skills 裡的 Claude Code skill，用長名字、空清單、只有 1 筆這類真實會出現的最壞資料壓 UI，先回報、等你點頭才修。我拿自己的部落格前端給它測，33 條問題到正式站逐條驗證，12 條重現、6 條是 Broken——值得裝，但它標「推論」的項目一定要開瀏覽器確認。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'break-ui', 'Emil Kowalski', 'UI 測試', '邊界案例'],
    publishDate: '2026-10-21',
    faqItems: [
      {
        q: 'break-ui 會自己修改程式碼嗎？',
        a: '預設不會。它的規則是先回報再修，交出報告後就停下。要它修，回覆 fix all 或 fix 1, 3，或一開始就在需求後面加 + fix。',
      },
      {
        q: 'break-ui 需要能跑起來的 dev server 嗎？',
        a: '不一定。有 dev server 時它用 ?data=worst 切換資料；沒有時它產一個單檔 HTML 當切換器，並改從 CSS 推論、在報告裡標明哪些是推論。',
      },
      {
        q: 'break-ui 跟 emil-design-eng、review-animations 差在哪？',
        a: 'break-ui 只用最壞資料找會壞的地方；emil-design-eng 做視覺設計評論；review-animations 審動效。三支在 description 裡互相指路。',
      },
      {
        q: 'break-ui 產的測試資料會用到真實網域嗎？',
        a: '不會。它的 CATALOG.md 規定 email 和 URL 一律用 example.com、example.org 或 .test 網域。',
      },
      {
        q: 'break-ui 的星數是多少？',
        a: 'GitHub 只能對整個 repo 加星。emilkowalski/skills 在 2026-10-21 是 48,165 stars、2,785 forks，是 15 支 skill 共用的數字。',
      },
    ],
    featured: false,
  },
  {
    slug: 'graphify-claude-code-knowledge-graph',
    title: 'Graphify 實測：0 token 建 Claude Code 知識圖譜，哪裡贏 grep',
    metaDescription:
      'Graphify 用 tree-sitter 在本機把專案建成程式碼知識圖譜，Claude Code 打 /graphify 就能查呼叫路徑。實測 80 多個檔 12 秒建好、0 token，附安裝指令與 6 個坑。',
    excerpt:
      'Graphify 是 Graphify-Labs 2026 年 4 月開源（Apache-2.0）的程式碼知識圖譜工具，在 Claude Code 打 /graphify 就用 tree-sitter 在本機把專案解析成「符號 + 關係」的圖，讓 AI 查圖而不是一個一個檔案 grep。半年 13 萬星、PyPI 累計約 900 萬下載；我拿 80 多個檔的部落格 repo 實測 12 秒建好、0 token——多跳路徑明顯贏 grep，單跳查詢差不多，安裝會改 CLAUDE.md 和 hooks。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Graphify', '知識圖譜', 'tree-sitter', 'AI Coding', 'CodeGraph'],
    publishDate: '2026-10-22',
    faqItems: [
      {
        q: 'Graphify 會把程式碼送到雲端嗎？',
        a: '程式碼部分不會。tree-sitter 解析在本機跑，實測全程沒設 API key，報告寫 Token cost: 0。只有文件、PDF、圖片的語意抽取與 community 命名才會呼叫你設定的模型。',
      },
      {
        q: 'pip 裝 graphify 要裝哪個套件？',
        a: 'PyPI 套件名是 graphifyy（兩個 y），裝完的指令才是 graphify。官方建議 uv tool install graphifyy 或 pipx install graphifyy。',
      },
      {
        q: 'Graphify 是向量資料庫或 RAG 嗎？',
        a: '不是。它存的是符號和關係組成的圖，查詢是 BFS 與最短路徑，不是 embedding 相似度；每條邊標 EXTRACTED 或 INFERRED。',
      },
      {
        q: '程式碼改了，Graphify 的圖要重建嗎？',
        a: '要。跑 graphify update . 只重做 AST、不花 token，80 多個檔的 repo 約 8 秒；也可用 graphify watch 或 graphify hook install 自動重建。',
      },
      {
        q: 'Codex 也能用 Graphify 嗎？',
        a: '可以。graphify install --platform codex，在 Codex 裡的觸發詞是 $graphify，不是 /graphify。',
      },
    ],
    featured: false,
  },
  {
    slug: 'line-talk-claude-code-line-conversation',
    title: 'LINE 串 Claude Code 怎麼接得上話？每則訊息先讓 Claude 判讀，再用 --resume 接回同一個 session',
    metaDescription:
      'LINE 官方帳號串 Claude Code，每則訊息先讓 Claude 判讀新開或接續、要做什麼、屬於哪個分類，再用 claude -p --resume 接回同一個 session。照程式碼拆解判讀、分線與任務卡。',
    excerpt:
      'line-talk 把家裡桌機的 Claude Code 接上 LINE：每則訊息開一個新的 claude -p 程序，帶 --resume 接回同一個 session，服務只在 state.json 記下該接哪個 id。訊息進來先交給 Claude（Sonnet）判讀——排任務、聊天還是問進度，新開還是接哪張舊卡，屬於哪個分類——分類存進任務卡，「上次那個」才找得回來；判讀沒回來才退回網址規則與 Haiku。',
    category: '工程實作',
    tags: ['Claude Code', 'LINE Bot', 'LINE Messaging API', 'line-talk', 'AI Agent', '收訊判讀'],
    publishDate: '2026-10-23',
    faqItems: [
      {
        q: '每則 LINE 訊息都開新的 session 嗎？',
        a: '每則都開新的 claude -p 程序，但 session 不是新的：程序帶 --resume <chatSessionId>，讀回同一段對話再接下去。只有傳 /new、常駐 session 出錯，或常駐 session 正在忙要 fork 時，才會換成新的 session。',
      },
      {
        q: 'LINE 官方帳號串 Claude Code 要用 API key 嗎？',
        a: 'line-talk 呼叫本機的 claude CLI，用的是 Claude Code 登入的帳號，服務沒有另外設 Anthropic API key。LINE 這邊需要 Messaging API 的 channel secret 和 access token，放在 .env，不進版控。',
      },
      {
        q: '長按回覆和直接打字差在哪？',
        a: '直接打字先經過 Claude 判讀，由它決定新開或接哪張舊卡；長按回覆不經過判讀，用被引用訊息的 id 查 state.json，直接 resume 那則訊息背後的 session，連工作資料夾都切回去。',
      },
      {
        q: '怎麼找到之前相關的對話？',
        a: '每張任務卡存著判讀給的分類（topic）。下次判讀時，最多 40 張舊卡連分類一起列給 Claude，同網址的標 ★ 排最前面；明顯在延續的就接那張卡的 session，只是主題相近的列為相關，報告路徑附進新任務。',
      },
      {
        q: '背景任務做到一半，可以從電腦接手嗎？',
        a: '可以。任務卡片裡有 cd 到工作資料夾再 claude --resume <sessionId> 的指令，在終端機貼上就是同一個 session。',
      },
      {
        q: '收訊判讀多久回應？判讀失敗會怎樣？',
        a: '逾時上限 45 秒，這是程式設定值，不是實測平均。逾時或格式不對時，有網址、圖片就照網址規則排任務，其他訊息改用 Haiku 分流（逾時 30 秒）。',
      },
    ],
    featured: false,
  },
  {
    slug: 'omniroute-claude-code-free-test',
    title: 'OmniRoute 能讓 Claude Code 免費用嗎？v3.8.52 接本機 Ollama 實測：閘道全通、8B 模型做不了事',
    metaDescription:
      'OmniRoute 讓 Claude Code 改接其他模型。實測 v3.8.52 接本機 Ollama：協定與工具呼叫全通，8B 模型卻建不出檔案，附安裝步驟與風險。',
    excerpt:
      'OmniRoute 是 2026 年 2 月開源、MIT 授權的本機 AI 閘道，8 萬多星，提供 OpenAI 與 Anthropic 相容 API，把 Claude Code 的請求轉給你自己接上的供應商。我在 Windows 接本機 Ollama 實測：協定和工具呼叫轉換都正確，但 8B 模型撐不住 Claude Code 一萬多 token 的請求——免費額度要自己註冊各家帳號，接上去跑的也不是 Claude。',
    category: 'AI 工具',
    tags: ['OmniRoute', 'Claude Code', 'AI Gateway', 'Ollama', 'LLM 路由', '本地 LLM'],
    publishDate: '2026-10-24',
    faqItems: [
      {
        q: 'OmniRoute 裝好就能免費用 Claude 嗎？',
        a: '不行。README 寫明「~1.62B free tokens/mo」是各家第三方免費層加總的估算，不是 OmniRoute 送的 token，帳號要自己註冊。Claude Code 接上 OmniRoute 後，背後跑的是你接的模型，不是 Claude。',
      },
      {
        q: 'Claude Code 怎麼接 OmniRoute？',
        a: '設定 ANTHROPIC_BASE_URL=http://127.0.0.1:20128（不加 /v1），ANTHROPIC_AUTH_TOKEN 放 OmniRoute 的 API key，ANTHROPIC_MODEL 填 OmniRoute 的模型名，例如 ollama/hermes3:8b。OmniRoute 文件也提供 omniroute launch 一鍵啟動。',
      },
      {
        q: '本機 Ollama 小模型可以拿來跑 Claude Code 嗎？',
        a: '我的實測不行。Ollama 預設 4,096 context 會把請求截斷；用 Modelfile 開到 32K 後，hermes3:8b 完整收到 12,273 token，卻只用文字描述工具呼叫，沒有建出檔案。',
      },
      {
        q: '用 OmniRoute 會不會被 Anthropic 停權？',
        a: '自己的電腦接自己的 API key 是正常的 gateway 用法，但 Anthropic 官方不支援透過 gateway 讓 Claude Code 跑非 Claude 模型。把 Claude 訂閱帳號接上去給別人用，違反消費者條款「不得分享帳號憑證」的規定。',
      },
      {
        q: 'OmniRoute 回應怎麼看實際走了哪個供應商？',
        a: '看回應 header：x-omniroute-provider、x-omniroute-model、x-omniroute-decision 會寫出供應商、模型和路由策略，x-omniroute-response-cost 是成本。Dashboard 的請求日誌也逐筆列出。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-p5js-animation-claudeanimationbase',
    title: 'Claude 寫 p5.js 做動畫：ClaudeAnimationBase 模板實測，9 秒原創短片怎麼做出來',
    metaDescription:
      'ClaudeAnimationBase 讓 Claude 寫 p5.js 逐格畫手繪動畫。整理 461 行指南的三條核心規則，附原創短片實測：RTX 4070 渲染 327 秒，軟體渲染慢 12 倍。',
    excerpt:
      'ClaudeAnimationBase 是 JohnHeibel 在 2026 年 9 月開源的 MIT 模板，讓 Claude 寫 p5.js 程式逐格畫出手繪水彩風動畫，再輸出 MP4。我照它 461 行的指南做了 9 秒原創短片〈楓葉帽子〉——先分鏡、看縮圖自審兩輪，RTX 4070 渲染 327 秒，沒有獨顯會慢 12 倍。',
    category: 'AI 工具',
    tags: ['Claude Code', 'ClaudeAnimationBase', 'p5.js', 'p5.brush', 'AI 動畫', '程式動畫'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: 'ClaudeAnimationBase 一定要用 Claude 嗎？',
        a: '不一定。README 寫明可以在 Claude Code 或任何 coding agent 裡使用，能讀檔、寫程式、跑指令的代理人都能用。作者的測試影片是 Opus 5.5 加 xhigh 推理強度做的。',
      },
      {
        q: '沒有獨立顯示卡可以跑 ClaudeAnimationBase 嗎？',
        a: '可以，加 --soft-gl 用軟體渲染 WebGL。我實測每格約 16 秒，是 RTX 4070 的 12 倍左右。README 建議這種情況請模型不要用水彩填色。',
      },
      {
        q: '可以把 Clawd 換成自己的角色嗎？',
        a: '可以，指南寫明角色、表情、道具都只是起點。我把 Clawd 換成麻糬角色 Mochi，身體、眼睛、嘴巴的繪製函式約 40 行。',
      },
      {
        q: '用 ClaudeAnimationBase 做出來的影片可以商用嗎？',
        a: '模板是 MIT 授權，改作再發布要保留授權聲明。Clawd 是 Anthropic 的吉祥物，公開作品建議換成原創角色。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-character-sheet-mascot-consistency',
    title: 'AI 生圖角色不跑掉：把 52 張封面的吉祥物整理成一張角色設定圖',
    metaDescription:
      'AI 生圖角色一致性靠參考圖。我盤點 52 張部落格封面，把吉祥物整理成四視圖、六表情、四動作加色票的角色設定圖，並接進每次生封面的流程。',
    excerpt:
      '角色設定圖（character sheet）是把角色的轉面、表情、動作、色票和禁止清單畫在同一張的參考圖，生圖時附上，模型就照圖畫。我盤點部落格 52 張封面，吉祥物有 1 張畫成別的角色、三張封面量到三種圍巾黃——原因是提示詞只固定兩個特徵，所以我改成每次附設定圖生封面。',
    category: 'AI 工具',
    tags: ['AI 生圖', '角色設定圖', 'character sheet', '角色一致性', 'Codex', '部落格封面'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '角色設定圖要包含哪些東西？',
        a: '至少有轉面圖（正面、3/4 側、側面、背面）、表情集、幾個常用動作、每個部位的色碼，加上「不可以畫成什麼」的清單。給 AI 當參考圖的版本不要放文字，另外做一張加標註的給人看。',
      },
      {
        q: '只寫很詳細的提示詞，不附參考圖可以嗎？',
        a: '每次生圖都是獨立請求，同一段文字每次會畫出些微不同的比例和顏色。我的部落格封面原本只靠提示詞，52 張裡有 1 張畫成另一個角色、圍巾顏色也每張不同。提示詞適合描述場景，角色長相交給參考圖固定。',
      },
      {
        q: '用 Codex CLI 怎麼附參考圖生圖？',
        a: '用 codex exec 的 -i 參數附圖片，提示詞從 stdin 餵：codex exec --sandbox workspace-write --skip-git-repo-check -C <資料夾> -i character-sheet-raw.png - < prompt.txt。我用 0.163.0 實測，生出的圖會放在 ~/.codex/generated_images/<thread>/ 底下，要自己搬出來。',
      },
      {
        q: '設定圖上的色碼怎麼決定？',
        a: '我在無字原圖上框出圍巾、毛衣、褲子、靴子各自的區域，取像素中位數當色碼，得到圍巾 #FAC32A、毛衣 #F2EBDC、褲子 #352E29、短靴 #483526。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-mythical-beast-short-video-formula',
    title: 'AI 神獸短片怎麼做：拆解 9.5 萬讚〈開明獸〉Reel，做成 6 鏡山海經分鏡產生器',
    metaDescription:
      '拆解 IG 9.5 萬讚 AI 短片〈開明獸・奔山而來〉：比例反差、唯一紅色、反轉結局，整理成 6 鏡 20 秒公式，做成免登入的山海經神獸分鏡產生器，附原典對照。',
    excerpt:
      'bywind_art 的 AI 短片〈開明獸・奔山而來〉三週拿到 9.5 萬讚，我拆出的關鍵是巨獸對小人的比例反差，加上一句「它不是來攔路的，它是來見你的」。我把它拆成 6 鏡 20 秒的公式，做成可選 6 隻山海經神獸的分鏡產生器——要注意原典的開明獸是九首人面虎，Reel 畫的是白毛巨獸。',
    category: 'AI 工具',
    tags: ['AI 影片', 'AI 短影音', '山海經', '開明獸', '分鏡', '圖生影片', 'Prompt'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '開明獸在山海經裡長什麼樣子？',
        a: '《山海經・海內西經》寫「開明獸身大類虎而九首，皆人面，東嚮立昆侖上」，是一隻老虎身形、九個人頭的巨獸，守在昆侖山的九道門前。',
      },
      {
        q: 'AI 神獸短片要拆成幾個鏡頭？',
        a: '我把〈開明獸〉的四段文案對到畫面，拆成 6 鏡共 20 秒：遠景、人物背影、巨影奔來、停步、低頭對望、餘韻。巨獸和人第一次同框在第 4 鏡，適合當封面。',
      },
      {
        q: '山海經神獸分鏡產生器要付費或登入嗎？',
        a: '不用。它是單檔網頁，資料都寫在檔案裡，不呼叫 API，打開 html.yanchen.app/shanhai-storyboard 就能用。產出的 prompt 再自己貼到生圖和圖生影片工具。',
      },
      {
        q: '生圖要照原典還是做成好看的版本？',
        a: '看用途。科普向選原典，忠於經文但畫面可能獵奇；情緒向選大眾化，好看但離原典遠。同一個系列建議只用一種，不要混。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-game-map-level-topology',
    title: 'AI 生遊戲地圖為什麼亂？先排關卡拓撲：循環、鑰匙與鎖的產生器實測',
    metaDescription:
      '只叫 AI 做 30 區地圖等於只給數量。我把關卡拓撲做成產生器：主線、鑰匙環、捷徑先排好，1,500 組測試 0 失敗，隨機版 500 張有 211 張走不到 Boss。',
    excerpt:
      '關卡拓撲是先決定區域怎麼連、玩家怎麼走，再畫地圖外觀的設計方法，源自《Unexplored》的 cyclic generation。我把它做成網頁產生器，和「只給數量」的隨機地圖對照：拓撲版 1,500 組測試 0 失敗，隨機版 500 張有 211 張走不到 Boss——給 AI 地圖要先給連線，不是只給數量。',
    category: 'AI 教學',
    tags: ['關卡設計', '關卡拓撲', 'cyclic generation', 'AI 生圖', '程序生成', '提示詞'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '關卡拓撲是什麼？',
        a: '關卡拓撲只描述區域之間怎麼相連、要滿足什麼條件才能通過，例如哪扇門要鑰匙、哪條捷徑只能單向打開，不管距離和外觀。同一張拓撲可以畫成森林、地城或太空站，玩家的動線都一樣。',
      },
      {
        q: 'cyclic dungeon generation 是誰提出的？',
        a: 'Joris Dormans 在 2017 年的遊戲《Unexplored》用這套方法產生關卡：每層以一個從起點到目標的大循環為骨幹，兩條弧上放不同障礙，再加小循環當繞路。Boris the Brave 的文章統計它有 24 種主要循環型別、約 5,000 條圖形替換規則。',
      },
      {
        q: '怎麼確認關卡裡的鎖不是裝飾？',
        a: '用程式模擬玩家：能走就走、撿到鑰匙才能開對應的門、捷徑只能從遠端通過。再把某把鑰匙拿掉重跑一次，如果 Boss 還是走得到，那道鎖就沒有擋路。我的產生器每張圖都跑這個檢查，1,500 組 0 失敗。',
      },
      {
        q: '排好的拓撲可以直接丟給生圖 AI 嗎？',
        a: '產生器會輸出把每一區、每條路、每道門鎖都列出來的英文提示詞，可以直接複製。但我還沒實測生圖模型是否照每條連線畫，這一步需要另外做 A／B 對照才能下結論。',
      },
    ],
    featured: false,
  },
  {
    slug: 'code-watercolor-animation-canvas',
    title: '程式碼畫水彩動畫：不用 AI 生圖，Canvas 2D 單檔 HTML 算出 32 秒〈溪山晚照〉',
    metaDescription:
      '用 Canvas 2D 純程式碼畫水彩動畫：Hobbs 多邊形暈染、乾筆飛白、宣紙紋理，同一個 seed 每次畫出同一幅，逐格輸出成 32 秒 MP4，附參數對照與踩坑。',
    excerpt:
      '〈溪山晚照〉是我用 Claude Code 寫的單檔 HTML 水彩動畫：Canvas 2D、368 行、沒有一張 AI 生成圖，宣紙暈開、遠山疊色、乾筆飛白都是演算法一筆一筆畫出來，起點是 Threads 作者 @jelenaaigc 用 Codex 做的同類作品。同一個 seed 每次畫出同一幅（兩次 md5 相同），逐格算成 32 秒 MP4——代價是只能畫演算法寫得出來的東西。',
    category: '工程實作',
    tags: ['程式碼畫圖', '水彩動畫', 'Canvas', 'Generative Art', 'Claude Code', 'Codex'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '程式碼畫的水彩動畫跟 AI 生圖差在哪？',
        a: 'AI 生圖給你一張成品，同一段提示詞每次結果不同；程式碼畫的是一段演算法，同一個 seed 每次畫出同一幅，每一筆的過程都能做成動畫，影片要多長就算多少格。代價是只能畫演算法描述得出來的東西，人臉、建築細節這類就不適合。',
      },
      {
        q: 'Canvas 2D 怎麼模擬水彩暈染？',
        a: '用 Tyler Hobbs 的多邊形變形法：把形狀的每條邊從中點切開、中點沿高斯分布隨機位移，重複幾輪後用很低的透明度疊幾十層，每層形狀都略有不同。我的作品大面積每層透明度 1.6%～4.5%、疊 26～46 層，長邊要先切成每段 70px 以內再變形，不然多邊形會炸開蓋滿畫面。',
      },
      {
        q: '程式碼產生的動畫怎麼輸出成 MP4？',
        a: '讓畫面只由時間 t 決定（renderAt(t)），用 Playwright 對每一格呼叫一次並把畫布存成 PNG，再用 ffmpeg -framerate 24 合成。我的 32 秒作品是 769 格，合成出 3.2 MB 的 1280×720 MP4；逐格輸出不受即時播放效能影響。',
      },
      {
        q: '原作者用的是什麼框架？',
        a: '原 Threads 貼文只標了 #codex，沒提到任何具體技術。這篇是我自己用 Canvas 2D 的復刻，不代表原作者的做法；如果想用現成框架，HyperFrames（HTML 轉影片）和 Remotion（React 轉影片）是同一個思路。',
      },
    ],
    featured: false,
  },
  {
    slug: 'folia-music-player-lyrics-animation',
    title: 'Folia 音樂播放器實測：15 種全螢幕歌詞動畫，把歌詞變成文字 PV',
    metaDescription: 'Folia 是開源音樂播放器，內建 15 種全螢幕歌詞動畫。我在本機用探針頁跑完 15 種模式並截圖，整理安裝方式、原始碼架構與 AGPL 授權限制。',
    excerpt: 'Folia 是 GitHub 上 9.4k 星的 AGPL-3.0 開源音樂播放器，Windows、Mac、Linux 都有安裝包，主打把歌詞做成像文字 PV 的全螢幕排版動畫。我在本機用它的探針頁跑完 15 種模式、頁面錯誤 0——自己聽歌直接裝 v0.7.22，AGPL 加非官方音源不適合放進公司產品。',
    category: '工程實作',
    tags: ['Folia', '音樂播放器', '歌詞動畫', '開源專案', 'React', 'PixiJS', 'three.js'],
    publishDate: '2026-10-26',
    faqItems: [
      { q: 'Folia 是免費的嗎？', a: '是。Folia 以 AGPL-3.0 開源，GitHub Releases 上的安裝包可以免費下載。README 寫明僅供個人學習、技術交流與非營利測試使用。' },
      { q: 'Folia 支援哪些平台？', a: '桌面版有 Windows、macOS（Apple Silicon 與 Intel）、Linux。另有可自架的 Node.js Web 版，手機走 PWA，Android 有社群移植版。' },
      { q: '沒有網易雲或 QQ 音樂帳號能用嗎？', a: '可以播本機音樂或接自架的 Navidrome。只想看歌詞動畫的話，可以用原始碼的 dev-probe.html 探針頁，它用合成歌詞驅動，不需要任何帳號。' },
      { q: 'Folia 有幾種歌詞動畫？', a: 'v0.7.22 內建 15 種：流光、心象、云阶、浮名、莫奈、群唱、倾诉、回环、镜台、时计、商籁、凝彩、绘光、花火、静止。清單定義在 src/types/visualizerModes.ts。' },
    ],
    featured: false,
  },
  {
    slug: 'higgsfield-genjutsu-ai-flex-scam-ela',
    title: 'Higgsfield Genjutsu 炫富影片怎麼辨識？ELA 實測與 C2PA 一轉檔就消失',
    metaDescription:
      'Higgsfield Genjutsu 能把客廳影片換成坐進法拉利。我用 ELA 和 C2PA 實測 AI 炫富圖：拼貼抓得到、整張生成分不出來，標記轉存一次就消失，附檢測工具與防詐檢查表。',
    excerpt:
      'Higgsfield Genjutsu 是影片轉影片功能，上傳一段普通影片就能保留動作、把場景換成豪車豪宅，15 秒 1080p 約 7.2 美元。我用 ELA 和 C2PA 實測 AI 炫富圖：拼貼區誤差 1.75 倍、AI 生成區也有 1.65 倍，標記轉存一次 JPEG 就全部消失——看圖抓不準，看對方行為才準。',
    category: 'AI 工具',
    tags: ['Higgsfield', 'Genjutsu', 'AI 影片', 'ELA', 'C2PA', '防詐騙'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: 'Higgsfield Genjutsu 生成的影片有浮水印或 C2PA 嗎？',
        a: '我查的 Genjutsu 官方頁面與官方部落格（2026-10-26）都沒有提到浮水印、C2PA 或濫用政策。我沒有實際付費生成，所以無法確認輸出檔裡有沒有標記。就算有，經過社群平台重新壓縮後也很可能被清掉。',
      },
      {
        q: 'ELA 可以判斷一張圖是不是 AI 生成的嗎？',
        a: '不行。我的實驗裡，手工拼貼區的 ELA 比值是 1.75，AI 整張生成圖的跑車區也有 1.65，比值分不出來。ELA 能看出的是「有一塊後貼上去、邊界不連續」，對整張由模型算出來的圖沒有判斷力。',
      },
      {
        q: '檔案裡沒有 AI 生成標記，就代表照片是真的嗎？',
        a: '不代表。我把一張帶 C2PA 和 IPTC 標記的 AI 生成 PNG 轉存一次 JPEG，標記就全部消失了。真照片沒有標記，被重存過的 AI 圖也沒有，沒找到標記無法證明任何事。',
      },
      {
        q: '懷疑對方用 AI 假炫富照騙投資，該怎麼辦？',
        a: '停止轉帳，看對方的行為而不是照片：主動聊投資、保證獲利、要你轉到個人帳戶、拒絕即時視訊，這幾項出現兩項以上就該停手。打 165 反詐騙諮詢專線，或到 165 全民防騙網查詢。',
      },
    ],
    featured: false,
  },
  {
    slug: 'mosaic-motion-claude-motion-graphics',
    title: 'Mosaic Motion 是什麼？用 Claude 實測一句話做出 9 秒動態影片',
    metaDescription:
      'Mosaic Motion 是透過 MCP 接進 ChatGPT、Claude 的動態設計影片 agent，點數制 6 美金起。我用 Claude Code 加 Playwright、ffmpeg 自建免費版，一句話做出直式 MP4。',
    excerpt:
      'Motion 是 Mosaic 在 2026 年 6 月發表的動態設計影片 agent，透過 MCP 接進 ChatGPT、Claude，點數制 6 美金 200 點起。我用 Claude Code 加 Playwright、ffmpeg 自建一套，一句話做出 9 秒 1080×1920 MP4——短片頭和數據動畫夠用，要配音或工程檔再付費。',
    category: 'AI 工具',
    tags: [
      'Mosaic Motion',
      'Motion Graphics',
      '動態設計',
      'Claude Code',
      'ChatGPT',
      'MCP',
      'Playwright',
      'ffmpeg',
    ],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: 'Mosaic Motion 有免費方案嗎？',
        a: '2026-10-26 查官網，沒有列免費方案或免費點數。最低是 Flex 6 美金 200 點，不用訂閱、點數不過期。給 OpenAI 用的 MCP 版本有「sponsored generation」，但文件沒說明怎麼計費。',
      },
      {
        q: 'ChatGPT 免費版能用 Motion 嗎？',
        a: 'Motion 文件只寫 Developer mode 能不能開「depends on your ChatGPT plan and workspace settings」，沒列方案。要先在 ChatGPT 的 Settings → Apps → Advanced settings 看得到 Developer mode 開關，才接得上。',
      },
      {
        q: 'Claude 可以直接呼叫 Motion 嗎？',
        a: '可以。Claude 的連接器設定或 Claude Code 加入 https://mcp.motion.so/mcp/anthropic，用 OAuth 登入 Motion 帳號。只支援 Motion medium 引擎，扣的是 Motion 點數，沒有 AI 生圖、配音和音樂。',
      },
      {
        q: '自己用 Claude 做動態影片要花錢嗎？',
        a: '不用買 Motion 點數，但 claude -p 會用到你 Claude 帳號的額度。Playwright 和 ffmpeg 都是免費開源工具。',
      },
    ],
    featured: false,
  },
  {
    slug: 'solo-company-tool-stack-cost-claude-max',
    title: '一人公司工具棧月費 4 千怎麼來？拆開看 3,230 是 Claude Max（附成本計算器）',
    metaDescription:
      '一人公司用 Claude Code、n8n、Supabase、Vercel 等工具，月費 4 千怎麼來？照 2026-10 官網牌價拆解：Claude Max 佔九成，附成本計算器。',
    excerpt:
      'Threads 上有人說一人公司用 Claude Code、n8n、Supabase、Vercel、Cloudflare、Gumroad 免費版，月費約 4 千出頭；我照 2026-10-26 官網牌價拆開算，並做成成本計算器。起步規模約 NT$3,456，Claude Max 5x 就佔 3,230——開始收錢後 Vercel、Supabase 得升 Pro，約 NT$4,910。',
    category: 'AI 工具',
    tags: ['一人公司', 'Claude Code', 'Claude Max', 'n8n', 'Supabase', 'Vercel', 'Gumroad', '成本計算'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '一人公司用 Claude Code 一定要訂 Max 嗎？',
        a: '不一定。Claude 官網的方案表裡，Pro（月繳 US$20）就含 Claude Code，Free 方案不含。Max 5x（US$100）和 Max 20x（US$200）差在用量倍數。我的計算器預設 Max 5x，是照原貼文「4 千出頭」反推的。',
      },
      {
        q: 'Vercel 免費版可以拿來做公司網站嗎？',
        a: '照 Vercel 官網 pricing 頁的說明，Hobby 方案是「personal, non-commercial use」。拿來收錢的網站要用 Pro，US$20／月。',
      },
      {
        q: 'Supabase 免費版為什麼會停掉？',
        a: 'Supabase 官網寫 Free 專案閒置一週會被暫停。正式上線的服務要不就升 Pro（US$25／月起），要不就自己確保專案一直有流量。',
      },
      {
        q: 'Gumroad 實際會抽多少？',
        a: '直接銷售每筆 10% + US$0.50，刷卡手續費 2.9% + US$0.30 另計。US$15 的商品每筆約被拿走 18%；從 Gumroad Discover 市集賣出的則是統一 30%。',
      },
    ],
    featured: false,
  },
  {
    slug: 'stairs-foot-ik',
    title: '角色走樓梯腳會穿模？腳步 IK 四步驟拆解，對照實驗誤差 4.22→0.32 px',
    metaDescription:
      '角色上樓腳插進階梯、下樓腳懸空，腳步 IK 怎麼解？用瀏覽器對照實驗拆成射線、踏板吸附、兩段骨 IK、骨盆下沉四步，附逐項關閉的數據與互動頁。',
    excerpt:
      '香港獨立開發者零零花一週讓遊戲角色走樓梯時每步都踩在階上，Threads 貼文 1.9 萬次瀏覽。我把腳步 IK 拆成射線、踏板吸附、兩段骨 IK、骨盆下沉四步，做成瀏覽器對照實驗：階高 22 時腳底誤差從 4.22 px 降到 0.32 px——其中骨盆下沉的效果要有下樓場景才量得出來。',
    category: '工程實作',
    tags: ['腳步 IK', 'Foot IK', '反向運動學', '遊戲開發', '角色動畫', '獨立遊戲'],
    publishDate: '2026-10-26',
    faqItems: [
      {
        q: '腳步 IK 是什麼？',
        a: 'IK 是 inverse kinematics（反向運動學）。一般動畫是給每個關節角度，算出腳在哪裡；IK 反過來，先決定腳要踩在哪裡，再算出膝蓋和髖要怎麼彎。腳步 IK 就是讓角色的腳貼合實際地形，而不是照著平地錄的動畫走。',
      },
      {
        q: '為什麼走樓梯特別難？',
        a: '樓梯每一階的高度是跳躍式的，兩隻腳常常踩在不同高度，腳也可能落在階緣。我的 POC 裡，沒有 IK 時上樓腳插進階梯、下樓腳懸空，兩種錯誤方向相反，只調整整個角色的高度修不好。',
      },
      {
        q: '骨盆下沉為什麼這麼重要？',
        a: '腿長是固定的。下樓時如果骨盆不先往下，低的那隻腳到地面的距離超過腿長，IK 只能把腿打直，腳停在半空。實驗裡關掉骨盆下沉後，支撐不良從 5% 升到 14%。',
      },
      {
        q: '兩段骨 IK 一定要用 FABRIK 或 CCD 嗎？',
        a: '不用。大腿和小腿只有兩段，髖、膝、踝是一個三邊長都已知的三角形，用餘弦定理就能直接解出膝蓋角度。FABRIK、CCD 這類迭代解法適合更長的骨鏈，例如觸手或尾巴。',
      },
    ],
    featured: false,
  },
  {
    slug: 'graphify-token-savings-benchmark',
    title: 'Graphify 省 70% token？實測算上補讀只剩 54%，跟 CodeGraph 打平',
    metaDescription:
      'Graphify 號稱幫 Claude Code 省 70% token。62 檔專案實測 3 題：只看查圖少 72%，算上補讀檔案少 54%，CodeGraph 少 56%。附數據表與重跑指令。',
    excerpt:
      'Graphify 是用 tree-sitter 在本機把專案建成知識圖譜的開源工具，IG Reel 宣傳它能讓 Claude Code 省 70% token。我在 62 個 TS 檔的專案量了 3 題：只看查圖確實少 72%，但它只給符號名稱和行號、還得補讀檔案，算進去是少 54%——跟直接附原始碼的 CodeGraph（少 56%）打平。',
    category: 'AI 工具',
    tags: ['Graphify', 'Claude Code', 'CodeGraph', 'Token', '知識圖譜', 'AI Coding'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'Graphify 建圖要花 token 嗎？',
        a: '程式碼部分不用。tree-sitter 在本機解析，報告寫 Token cost: 0 input · 0 output，62 個 TS 檔花 41 秒。文件、PDF、圖片的語意抽取才會呼叫模型。',
      },
      {
        q: 'Graphify 的 70% 是哪裡來的數字？',
        a: '實測 72% 是「只看查圖輸出」對「grep 後整份讀檔」。Graphify 只回符號名稱、檔名與行號，補讀 2 個關鍵檔案後是少 54%。付費雲端版頁面寫的 80% 是廠商宣稱，沒有實測。',
      },
      {
        q: '已經裝了 CodeGraph，還要裝 Graphify 嗎？',
        a: '只為了省 token 不用，實測三題合計 CodeGraph 13,285 token、Graphify 加補讀 13,746 token。想要互動架構圖，或要把規格書、PDF 跟程式碼放進同一張圖時，Graphify 比較合適。',
      },
      {
        q: 'Graphify 的 query 結果被截斷怎麼辦？',
        a: '輸出會寫出需要的預算，例如 --budget 3461。也可以用 explain 查單一符號，或用 --seed 指定起點。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-blender-3d-animation-pdf-storyboard',
    title: 'Claude 做 3D 動畫：PDF 分鏡寫成 Blender 腳本，72 秒渲染出 8 秒影片',
    metaDescription:
      'Threads 爆紅的「PDF 丟進 Opus 5.5 出動畫」其實是 Blender 3D 渲染。我寫 1 頁分鏡、讓 Claude Code 寫 275 行 bpy 腳本，RTX 4070 渲染 72 秒出 8 秒 720p 影片。',
    excerpt:
      'Threads 上「一份 PDF 丟進 Claude Opus 5.5 就出動畫」的橘色方塊影片，抽格看是 Blender 3D 渲染：PDF 是分鏡規格，Claude 寫的是 Blender Python 腳本。我照做一次，1 頁分鏡加 275 行腳本，RTX 4070 渲染 72 秒出 8 秒 720p MP4——不用會 Blender 介面，但一定要裝 Blender。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Blender', 'Blender Python', 'AI 動畫', '3D 動畫', 'Opus 5.5', '分鏡'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: '把 PDF 丟給 Claude 就會直接輸出影片嗎？',
        a: '不會。Claude 輸出的是 Blender Python 腳本，要在本機用 Blender 執行、逐格渲染，再用 ffmpeg 合成 MP4。轉貼者在留言也補充，原作者說要另外裝 Blender 和現成的程式庫。',
      },
      {
        q: '需要會操作 Blender 嗎？',
        a: '不用會介面。腳本用 blender -b -P 在背景模式執行，整個流程在命令列完成。但要看得懂預覽圖哪裡不對，並把問題描述清楚讓 Claude 改。',
      },
      {
        q: '渲染要多久？',
        a: '我這支 8 秒、1280×720、192 格的動畫，用 Blender 4.5 的 EEVEE 在 RTX 4070 上花 72 秒。沒有獨立顯示卡會慢很多，我沒有實測 CPU 的時間。',
      },
      {
        q: '影片裡的橘色角色可以商用嗎？',
        a: '那是 Anthropic 的吉祥物 Clawd。練習可以，公開或商用的作品建議換成自己的角色，腳本裡角色只是幾個方塊，替換不難。',
      },
    ],
    featured: false,
  },
  {
    slug: 'archify-claude-skill-architecture-diagram',
    title: 'Archify 是什麼？Claude Skill 讀程式碼畫互動架構圖，實測每個方塊都對回原始碼行號',
    metaDescription:
      'Archify 是讓 Claude Code 讀程式碼、自動畫互動架構圖的開源 skill。我拿自己的 LINE 服務實測：14 元件 4 分鐘出圖，四道檢查擋錯，附安裝與私有 repo 去敏做法。',
    excerpt:
      'Archify 是 tt-a1i 開源的 agent skill（Apache-2.0、約 9 萬星）：AI 讀程式碼寫成 JSON，它驗過後輸出可點擊、可匯出 PNG／SVG／WebM 的單檔架構圖。我拿 14 個元件的 line-talk 實測，4 分鐘出圖、每個方塊都對回 commit 與行號——但它是快照，私有 repo 公開前要另外去敏。',
    category: 'AI 工具',
    tags: ['Archify', 'Claude Code', 'Claude Skill', '系統架構圖', 'AI 工具', '架構圖'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'Archify 要付費嗎？',
        a: '不用。Archify 是 GitHub 上 tt-a1i/archify 的開源專案，Apache-2.0 授權。README 另外寫明第三方線上服務與付費方案由各自業者經營，不代表 Archify。',
      },
      {
        q: 'Archify 畫出來的圖會不會是 AI 亂畫的？',
        a: '元件之間怎麼分、連線怎麼接，還是寫 spec 的 agent 決定。但只要元件附上原始碼行號，spec 就必須釘住 repo 與 40 碼 commit，finalize 會拿 --repo-root 那份 repo 實際比對，對不上就失敗；排版放錯邊界也會被擋下。',
      },
      {
        q: '沒有程式碼也能用 Archify 嗎？',
        a: '可以。README 寫不需要 repository，也能直接用文字描述讓它畫，例如一個請求經過 API、Redis、PostgreSQL 的流程。只是這樣就沒有原始碼行號可以核對。',
      },
      {
        q: 'Archify 跟 CodeGraph、Graphify 差在哪？',
        a: 'CodeGraph 和 Graphify 把整個專案自動建成知識圖，主要給 AI 查程式碼、省 token。Archify 產的是給人看的架構圖，由 agent 做語意分層，再經過版面與來源檢查。',
      },
    ],
    featured: false,
  },
  {
    slug: 'shopee-affiliate-business-tax-threshold',
    title: '蝦皮分潤要繳營業稅嗎？單月 5 萬就要稅籍登記，20 萬起改 5%（附試算頁）',
    metaDescription:
      '蝦皮分潤算勞務，單月達 5 萬元要辦稅籍登記、國稅局查定 1%，達 20 萬開發票課 5%；免罰輔導期已在 2026-06-30 結束。用 148 天 16 萬分潤的案例實算，附免登入試算頁。',
    excerpt:
      'Threads 上自稱「分潤蟑螂」的帳號跑到第 148 天、待撥款 16 萬，蝦皮直接跳出稅籍登記通知：分潤在稅法上算勞務，單月 5 萬元就達營業稅起徵點。反推他的月均只有 3.3 萬，但起徵點看單月不看平均——我把 1%、5% 兩級門檻做成逐月試算頁，填數字就知道哪個月要繳多少。',
    category: '工程師日常',
    tags: ['蝦皮分潤', '營業稅', '稅籍登記', '網紅課稅', '分潤收入', '試算工具'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: '蝦皮分潤一年賺超過 60 萬才要繳營業稅嗎？',
        a: '不是。營業稅起徵點以單月銷售額判斷，分潤屬於勞務，當月達 5 萬元就要辦稅籍登記，跟全年總額或平均月收入無關。',
      },
      {
        q: '分潤收入的營業稅稅率是多少？',
        a: '當月 5 萬以上、未達 20 萬元，通常是小規模營業人，由國稅局查定課徵 1%；月銷售額達 20 萬元要開立統一發票，稅率 5%。勞務在境內提供、但在境外使用的部分可適用零稅率。',
      },
      {
        q: '現在才辦稅籍登記還能免罰嗎？',
        a: '財政部給網紅的免罰輔導期到 2026-06-30 為止。輔導期之後經檢舉或調查查到未登記，會依稅法補稅處罰，收到通知就盡快到所在地國稅局辦理。',
      },
      {
        q: '沒達 5 萬元，分潤就完全不用報稅嗎？',
        a: '不用繳營業稅，但分潤仍是所得，要申報綜合所得稅。試算頁只算營業稅，所得稅另外計算。',
      },
    ],
    featured: false,
  },
  {
    slug: 'google-egm-elephant-goldfish-spec-review',
    title: 'Google 大象與金魚（EGM）實測：規格沒寫清楚，AI 實作者只猜對 46% 參數',
    metaDescription:
      'Google 開源的 Elephant-Goldfish（EGM）讓零上下文金魚審 AI 寫的規格。我埋 8 個缺陷實測：金魚抓到 6 到 8 個，實作者照初稿只填對 46%，附免裝 plugin 的腳本。',
    excerpt:
      'Elephant-Goldfish Model（EGM）是 Google 開源的 Apache 2.0 外掛，讓看過完整對話的「大象」寫規格、零上下文的「金魚」subagent 挑毛病，可裝進 Claude Code 與 Codex。我埋 8 個缺陷實測，金魚抓到 6 到 8 個，但規格交給全新 session 實作只對 46%，冷卻期 72 小時 3 次都被填成 4 小時——補完值的 v2 才到 100%。',
    category: 'AI 工具',
    tags: ['Elephant-Goldfish', 'EGM', 'Claude Code', 'Codex', 'Spec-Driven Development', 'AI Coding', '規格審查'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'EGM 是 Google 官方產品嗎？',
        a: 'repo 放在 google 組織下，描述是 created at Google 的開源方法與 skill 集，授權 Apache 2.0；README 頁尾寫明 This is not an officially supported Google product。',
      },
      {
        q: '金魚審查和叫同一個 AI 再檢查一次有什麼不同？',
        a: '差在 context。同一個 session 自審時，AI 會用對話記憶把文件的空白自動補上，看不出缺漏；金魚只看文件，補不了，就會把空白指出來。EGM 的 brainstorm skill 在沒有 subagent 時會直接拒絕執行。',
      },
      {
        q: '金魚抓不到的缺陷怎麼辦？',
        a: '實測中金魚最常漏的是只在對話講過、文件完全沒寫的需求（6 次只抓到 1 次）。這類缺漏要靠大象或人拿對話紀錄回頭比對，或另開全新 session 當實作者填參數，看哪些被猜錯。',
      },
      {
        q: '一定要裝 EGM plugin 嗎？',
        a: '不用。核心是另開全新 session 只讀規格，claude -p、Codex 或任何 subagent 都做得到。想要現成的多 persona 審查與 /egm-resolve 修正流程再裝 plugin。',
      },
    ],
    featured: false,
  },
  {
    slug: 'touchdesigner-rfid-arduino-serial',
    title: 'TouchDesigner 接 RFID：放上方塊就辨識，Arduino RC522 用 Serial 傳 tag（附可編譯韌體）',
    metaDescription:
      'Threads 爆紅的「放上方塊、畫面辨識標本」原理是木盒下藏 RFID。拆成 RC522、Arduino、Serial、TouchDesigner 四段，附編譯過的韌體、TD callback 與網頁版 POC。',
    excerpt:
      'patrick.txrx 在 Threads 公開的 TouchDesigner 作品，把方塊放上木盒畫面就辨識出標本，原理是木盒底下藏 RC522 讀卡機，Arduino 把 tag 的 UID 用 Serial 一行一筆傳給 TD。我重做了一套：韌體 arduino-cli 編譯過、協定測試 6/6、網頁版 5 個狀態全 PASS——關鍵是改用 PICC_WakeupA 才偵測得到拿走，但還沒接真硬體上機。',
    category: '工程實作',
    tags: ['TouchDesigner', 'RFID', 'Arduino', 'RC522', 'Serial', 'Web Serial', '互動裝置'],
    publishDate: '2026-11-26',
    faqItems: [
      {
        q: 'RFID 隔著木板讀得到嗎？',
        a: '讀得到，前提是木板要薄、tag 要對準讀卡機上方。RC522 是近距離讀卡機，我沒有實測幾公釐會失效，選材時先拿手上的木板試。',
      },
      {
        q: '為什麼 tag 拿走了，Arduino 還是沒反應？',
        a: '多半是用了 PICC_IsNewCardPresent()。它送 REQA，只叫得醒 IDLE 狀態的卡，讀完 halt 的卡不會再回應。改用 PICC_WakeupA() 每次輪詢，並設連續 3 次讀不到才送 NONE。',
      },
      {
        q: 'TouchDesigner 的 Serial DAT 要怎麼設？',
        a: 'Port 選 Arduino 的 COM 埠，Baud Rate 和 Serial.begin 一致（文中用 115200），Format 選 One Per Line。之後在 Callbacks DAT 的 onReceive(dat, rowIndex, message, bytes) 解析 TAG: 與 NONE。',
      },
      {
        q: '沒有 TouchDesigner 可以做嗎？',
        a: '可以。協定是純文字一行一筆，網頁用 Web Serial API（Chrome、Edge，需 HTTPS）、Python 用 pyserial 都能接。自己讀時要先緩衝到換行再解析，Serial 不保證一次收到一整行。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-cyberpunk-reel-seedance-keyframe-workflow',
    title: 'AI 賽博龐克 Reel 怎麼做？拆解 4.3 萬讚短片：一張關鍵幀、Seedance 2.5 圖生影片、再放大',
    metaDescription:
      '拆解 IG 4.3 萬讚賽博龐克 Reel：GPT-Image 關鍵幀、Seedance 2.5 圖生影片、Topaz 放大。我用 Codex 加 ffmpeg 本機重現，附 API 價格與 prompt 產生器。',
    excerpt:
      'soft_respawn 這支 4.3 萬讚的賽博龐克溜冰 Reel，貼文寫明流程是 GPT-Image 生關鍵幀、Seedance 2.5 圖生影片、Topaz 放大，三步在 SYNTX 上跑，是業配。我用 Codex 加 ffmpeg 在本機 5.8 秒重現一次——關鍵幀決定八成畫面，但 ffmpeg 只能動鏡頭，角色要動還是得接每秒約 0.13–0.47 美元的圖生影片 API。',
    category: 'AI 工具',
    tags: ['AI 影片', 'AI 短影音', 'Seedance 2.5', '圖生影片', '賽博龐克', 'ffmpeg', 'Prompt'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'GPT-Image 生的圖可以直接丟進 Seedance 嗎？',
        a: '可以。圖生影片端點吃一般圖片檔，fal.ai 的頁面寫支援 jpg、png、webp 等格式，上傳後當成首幀。生圖時就做成 9:16，跟影片輸出比例一致，避免被裁切。',
      },
      {
        q: '沒有預算，只用 ffmpeg 能做出這種 Reel 嗎？',
        a: '做得出會動的畫面，做不出角色在動的影片。ffmpeg 只能推鏡頭、閃光、疊雨絲，角色會像一張貼紙，適合當封面動態或片頭，要當主片還是得接圖生影片模型。',
      },
      {
        q: 'Seedance 2.5 圖生影片一支要多少錢？',
        a: '依 2026-10-27 查到的第三方 API：Atlas Cloud 每秒 0.134 美元，fal.ai 以 token 計價，720p 約每秒 0.46 美元。一支 6 秒 9:16 片段大約 0.8 到 2.8 美元，實際以當天價格頁為準。',
      },
      {
        q: '用動畫裡的角色做同人短片可以嗎？',
        a: '原片 hashtag 掛的是 Cyberpunk: Edgerunners，我重現時刻意用原創角色。要公開或接業配的作品，用自己設計的角色比較單純。',
      },
    ],
    featured: false,
  },
  {
    slug: 'pseudo-3d-road-coastal-skateboard-game',
    title: '偽 3D 賽車道路怎麼做？把 AI 海岸滑板 Reel 做成 13 KB 的網頁小遊戲',
    metaDescription:
      '用 OutRun 式偽 3D 道路把 AI 海岸下坡滑板 Reel 做成單檔網頁遊戲：投影公式、彎道累加、離心力物理，附 Playwright 自動駕駛實測與原始碼。',
    excerpt:
      '我把一支 AI 生成的海岸下坡滑板 Reel 做成能玩的網頁遊戲 Coastal Bomb，用的是 OutRun 那一代的偽 3D 道路：路切成 4,360 段，每段記彎度和高度再投影成梯形，單一 HTML 226 行、零依賴。Playwright 實測放手約 500 m 會被彎道甩出、自動駕駛 25 秒滑了 5,579 m——要做第一人稱往前衝的小遊戲，這個技術比 three.js 輕得多。',
    category: '工程實作',
    tags: ['偽 3D', 'Canvas', 'JavaScript', '網頁遊戲', 'OutRun', 'Playwright', 'AI 短影音'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: '偽 3D 道路跟 three.js 差在哪？',
        a: '偽 3D 道路沒有 3D 模型，只有一條切成小段的路，每段記彎度和高度，投影成梯形畫在 Canvas 2D 上。鏡頭只能沿著路往前，換來的是單檔、零依賴、核心投影三行。要自由視角或真正的立體碰撞，就要用 three.js 這類真 3D 引擎。',
      },
      {
        q: '彎道為什麼只用加法就能畫出來？',
        a: '每往前一段，路中心的水平偏移量加上目前的斜率，斜率再加上這段的彎度。偏移量會以 3、6、9、12 這樣遞增，投影到螢幕上就是一個越來越急的彎，這是 Lou Gorenfeld 的 Pseudo 3D 教學頁描述的做法。',
      },
      {
        q: '要怎麼確認小遊戲真的能玩？',
        a: '在頁面留一個唯讀狀態物件，用 Playwright 讀速度、距離和橫向位置。我跑兩支測試：放手不操作約 503 m 會被甩出，簡單的自動駕駛 25 秒滑了 5,579 m、沒有 JS 錯誤。不操作會輸、會操作能贏，兩件事都成立才算能玩。',
      },
    ],
    featured: false,
  },
  {
    slug: 'threejs-low-poly-game-map',
    title: 'three.js 低多邊形遊戲地圖怎麼做？22 KB 單檔實作，關掉 3 個渲染設定的對照實驗',
    metaDescription:
      '用 three.js 單檔做低多邊形 3D 遊戲地圖：229 個內建幾何體、零模型檔。對照實驗顯示關掉 ACES 色調映射改變 45.8% 像素，附程式碼、踩坑與 Playwright 驗證。',
    excerpt:
      '照 Threads 上「Claude 用 three.js 做 3D 遊戲畫面」的方向，我做了一張原創浮島地圖：單一 HTML 22 KB、229 個內建幾何體拼成、零模型檔，點地點角色會沿路走過去。對照實驗裡關掉 ACES 色調映射改變 45.8% 的像素、陰影 10.2%、flatShading 只有 0.6%——畫面質感主要靠這兩行渲染設定，不是靠細節堆出來的。',
    category: '工程實作',
    tags: ['three.js', 'Low Poly', '低多邊形', 'WebGL', '網頁遊戲', 'Claude', 'Playwright'],
    publishDate: '2026-11-26',
    faqItems: [
      {
        q: 'three.js 的 low poly 風格一定要開 flatShading 嗎？',
        a: '在我這張地圖裡影響很小，關掉只改變 0.6% 的像素。稜角主要來自幾何體的分段數少，例如 0 次細分的二十面體和 8 段圓柱。分段數高的模型才需要靠 flatShading 做出面感。',
      },
      {
        q: '哪個設定對畫面影響最大？',
        a: 'ACES 色調映射。關掉後 45.8% 的像素明顯改變，天空和草地變得更飽和刺眼。其次是陰影，關掉後島底下的投影消失，島看起來像貼在背景上。',
      },
      {
        q: 'THREE.MathUtils.smoothstep 跟 GLSL 的 smoothstep 有什麼不同？',
        a: '參數順序相反。three.js 是 smoothstep(x, min, max)，值在第一個；GLSL 是 smoothstep(edge0, edge1, x)，值在最後。照 GLSL 的習慣寫 three.js 版本，結果會錯。',
      },
    ],
    featured: false,
  },
  {
    slug: 'free-agentic-ai-courses-2026',
    title: '免費 Agentic AI 課程怎麼選？7 門逐一查證：3 門限時免費、AutoGen 已封存',
    metaDescription:
      'Hugging Face、微軟、LangChain、DeepLearning.AI 共 7 門免費 Agentic AI 課程逐一連線查證：份量、免費條件、框架是否還在維護，附建議學習順序。',
    excerpt:
      '一支 Reels 列出 7 門免費 Agentic AI 課、要留言才給連結；其實全是公開官網，我寫腳本逐一連線，2026-10-27 全部回 200，份量從 54 分鐘到 6 小時。要注意的是 DeepLearning.AI 三門只是平台 beta 期間限時免費、AutoGen 官方 README 已宣告封存——建議從 Hugging Face 或微軟入門，主力上 LangGraph。',
    category: 'AI 教學',
    tags: ['AI Agent', 'Agentic AI', '免費課程', 'LangGraph', 'crewAI', 'AutoGen', 'Hugging Face', 'DeepLearning.AI'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: '這 7 門 Agentic AI 課真的都免費嗎？',
        a: 'Hugging Face、微軟和 LangChain Academy 的 4 門免費。DeepLearning.AI 的 3 門課程頁寫的是平台 beta 期間限時免費，結業成就要 PRO 方案，beta 何時結束頁面沒寫。以上是 2026-10-27 讀官方頁的結果。',
      },
      {
        q: '完全沒基礎，該先上哪一門？',
        a: 'Hugging Face AI Agents Course 或微軟 AI Agents for Beginners 擇一。前者一門課看過 smolagents、LlamaIndex、LangGraph 三個框架；後者 18 課、repo 內有台灣繁中翻譯。上完再進 LangChain Academy 的 LangGraph 課。',
      },
      {
        q: 'AutoGen 封存了，那門課還要上嗎？',
        a: '當選修。AutoGen 的 GitHub README 已宣告封存、微軟不再提供 bug 與安全修正，繼任者是 Microsoft Agent Framework。課程教的 reflection、tool use、planning、多 agent 協作這些設計模式換框架一樣適用，但不要拿 AutoGen 開新專案。',
      },
    ],
    featured: false,
  },
  {
    slug: 'karpathy-asd-ste100-prompt-test',
    title: 'ASD-STE100 prompt 實測：照 Karpathy 叫 AI 用飛機維修手冊英文寫，違規少 39–69%',
    metaDescription:
      'Karpathy 建議叫 LLM「80% 照 ASD-STE100」寫。我用 Claude 跑 5 題 × 4 種 prompt：原話版違規少 39–55%，擴寫版少 59–69%，附線上 STE 檢查器。',
    excerpt:
      'ASD-STE100 是 1986 年起用來寫飛機維修手冊的受控英文，Karpathy 在 2026-10-02 的 X 長文說他會叫 LLM「80% of the way to ASD-STE100」來寫。我用 Claude Sonnet 和 Haiku 實測 5 題：只加原話違規少 39–55%，加上流傳的擴寫句少 59–69%，字數不變——寫 README、操作步驟這類英文值得加，聊天類不必。',
    category: 'AI 教學',
    tags: ['ASD-STE100', 'Simplified Technical English', 'Prompt Engineering', 'Karpathy', 'Claude', 'LLM 寫作'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'ASD-STE100 prompt 的原文是什麼？',
        a: 'Karpathy 在 2026-10-02 的 X 長文只寫了叫 LLM 用 ASD-STE100 解釋，嫌太嚴時要求「80% of the way to ASD-STE100」。流傳的「Use short sentences, common words, consistent terms, and one action per instruction. Keep the tone natural.」是轉述文章加上去的擴寫。',
      },
      {
        q: '只加 Karpathy 原話跟加擴寫版，差多少？',
        a: '我用 Claude 測 5 題、每格 1 次：只加原話，違規數 Sonnet 少 39%、Haiku 少 55%；用擴寫版，Sonnet 少 69%、Haiku 少 59%。樣本小，看得出方向，算不出信賴區間。',
      },
      {
        q: 'ASD-STE100 標準要錢嗎？去哪拿？',
        a: '免費。官網 FAQ 寫明標準對所有人免費、只發 PDF，要到 asd-ste100.org 的 Downloads 頁申請。目前版本是 2025 年 1 月發布的 Issue 9，下一版 Issue 10 預定 2028 年 1 月。',
      },
      {
        q: '什麼內容不適合用 STE 寫法？',
        a: '需要語氣、要說服人、要表達不確定性的內容。STE 一字一義、一句一事，會把語氣磨平；Karpathy 自己也說全套規格太嚴才改要求 80%。這次只測了英文輸出，用 STE 規則寫中文沒有測。',
      },
    ],
    featured: false,
  },
  {
    slug: 'cloudflare-security-audit-skill-test',
    title: 'Cloudflare security-audit-skill 實測：AI 互相找碴審資安，貴 26 倍、漏洞沒多抓',
    metaDescription:
      'Cloudflare 開源的 security-audit-skill 讓一批 AI 找漏洞、另一批推翻。我用埋 11 個漏洞的小站實測：skill 花 $2.92 指出 10 個，單一 agent 花 $0.11 抓到 11 個，附安裝與適用時機。',
    excerpt:
      'Cloudflare 在 2026-06 開源的 security-audit-skill（MIT、近 5 萬星）是一組給 coding agent 讀的資安稽核提示詞，讓一批 AI 找漏洞、另一批全新的 AI 專門推翻。我用埋了 11 個漏洞的小站實測，quick 模式花 $2.92、8 分鐘指出 10 個，單一 agent 花 $0.11、29 秒抓到 11 個——日常審單一 agent 就夠，這個 skill 留給上線前在 Linux 跑多輪。',
    category: 'AI 工具',
    tags: ['Cloudflare', 'security-audit-skill', 'Claude Code', 'AI 資安審查', 'Vibe Coding', 'Agent Skills'],
    publishDate: '2026-10-27',
    faqItems: [
      {
        q: 'Cloudflare security-audit-skill 怎麼安裝？',
        a: '官方 README 用 Skills CLI：npx skills add https://github.com/cloudflare/security-audit-skill --skill security-audit，加 --global 裝到使用者層級。裝好後對 agent 說「security audit this codebase」就會觸發。也可以不裝，在提示詞裡直接指定 SKILL.md 路徑讓 agent 讀。',
      },
      {
        q: '它比直接叫一個 agent 審程式碼多抓到漏洞嗎？',
        a: '我的實測沒有：11 個種子漏洞，skill quick 模式指出 10 個，單一 agent 抓到 11 個，兩邊陷阱都 0 誤報。issue #20 的第三方盲測（15 個漏洞、各 3 輪）也是 recall 同為 0.467，skill 成本是 14.5 倍。skill 贏在每條都附信任邊界、未確認事實與驗證計畫。',
      },
      {
        q: '為什麼 skill 跑完一條「已確認」都沒有？',
        a: 'skill 規定 confirmed 必須在沙箱實際重現。我的 Windows 沒有作業系統層級的沙箱，所以提示詞明確禁止它執行目標程式，它就照規矩把所有發現都標成待驗證、不給嚴重度。',
      },
      {
        q: 'Windows 上可以用嗎？',
        a: '流程可以跑，但兩支官方驗證器會直接 exit 1，錯誤是「OS no-follow and nonblocking input protection is unavailable」，因為 Node 在 win32 沒有 O_NOFOLLOW 和 O_NONBLOCK。整次 run 只能標成 incomplete，要正式用請在 WSL 或 Linux 跑。',
      },
    ],
    featured: false,
  },
  {
    slug: 'grok-bot-what-is-it',
    title: 'Grok bot 是什麼？X 上的 @grok 跟 2026 新出的 Grok Bot 差在哪',
    metaDescription:
      'Grok bot 有兩個意思：X 上標記就公開回覆的 @grok，和 xAI 2026-08 推出、有自己雲端電腦會登入工具做事的 Grok Bot。整理怎麼叫出來、背後模型、價格、爭議與 Telegram／Discord 同名 bot。',
    excerpt:
      '「Grok bot」現在有兩個意思：X 上標記就公開回覆的 @grok，以及 xAI（現名 SpaceXSI）2026-08-11 推出、有自己雲端電腦、會登入 Gmail 和 CRM 把工作做完的 Grok Bot。前者是問答、出過 MechaHitler 與性化改圖等大爭議；後者是付費 agent 產品——查證用 @grok、派工才輪到 Grok Bot。',
    category: 'AI 工具',
    tags: ['Grok', 'Grok Bot', 'xAI', 'SpaceXSI', 'X', 'AI Agent'],
    publishDate: '2026-10-29',
    faqItems: [
      {
        q: '在 X 上怎麼叫 Grok 回覆？',
        a: '在任何貼文底下回覆並加上 @grok 和你的問題，它會讀整串討論後公開回一則。官方公開的 @grok 提示詞要求回覆 550 字元內、不用 markdown、用發文者的語言回答，所以答案會是短的純文字，而且所有人都看得到。',
      },
      {
        q: 'Grok Bot 要付費嗎？',
        a: '要。2026-08-26 起包含在所有 SuperGrok、Cursor Pro 與 Cursor Teams 方案，用量跟 Grok 聊天、Cursor 分開計算；2026-10-12 推出的 The X Subscription 也把 Grok Bot 綁進同一個方案。各層權益以 x.ai/pricing 為準。',
      },
      {
        q: '@grok 和 @bot 有什麼不同？',
        a: '@grok 是任何人都能標記、會公開回一則文字答案的官方帳號；@bot 是叫你自己的 Grok Bot 去執行動作，例如存貼文，前提是你有 Grok Bot 帳號並設定好 X plugin。',
      },
      {
        q: 'Telegram 上有官方的 Grok bot 嗎？',
        a: 'Durov 在 2025-05 宣布與 xAI 合作把 Grok 整合進 Telegram，但 Musk 當時回覆尚未簽約，我查不到後續正式上線的官方紀錄。Telegram 或 Discord 上叫 Grok bot 的，請先當成第三方用 API 自己包的機器人。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-trading-bot-22h-replay-monte-carlo',
    title: 'AI 交易機器人 22 小時翻 3.5 倍是真的嗎？我把 GROK BOT 流程跑了 1 萬次',
    metaDescription:
      'IG 上 GROK BOT 6 Agent 影片說 $2,500 在 22 小時變 $8,750，面板自己標著 SIMULATED DATA。我復刻流程跑 1 萬次：中位數 $2,102，只有 4 次到 $8,750。',
    excerpt:
      'IG 上一支「GROK BOT 6 Agent」影片說 $2,500 在 22 小時變 $8,750，面板右上角其實標著 SIMULATED DATA 與 22H REPLAY。我照同樣的 6 步狙擊流程寫了模擬器跑 1 萬次：中位數 $2,102、三分之二虧錢，到 $8,750 的只有 4 次——影片的數字是從分佈最右端挑出來的那一次。',
    category: 'AI 工具',
    tags: ['AI 交易機器人', 'GROK BOT', '迷因幣', '蒙地卡羅模擬', '倖存者偏差', 'AI Agent'],
    publishDate: '2026-10-29',
    faqItems: [
      {
        q: '影片裡的 GROK BOT 是 xAI 的產品嗎？',
        a: '我在面板上找不到 xAI 或 SpaceXSI 的標示。xAI 官方 2026-08 推出的 Grok Bot 是處理 Gmail、CRM 等工作的 agent，不是交易機器人。',
      },
      {
        q: '22H REPLAY 是什麼意思？',
        a: '字面是「22 小時的回放」，也就是把一段已經跑完（或模擬完）的過程重播，不是即時下單。同一個面板右上角標著 SIMULATED DATA，表示播放的資料是模擬的。',
      },
      {
        q: '這個模擬可以拿來決定要不要用交易機器人嗎？',
        a: '不行。參數是示意值，沒有用真實鏈上資料校準。它只示範「挑最好的一次」能讓一套沒有優勢的流程看起來多好。',
      },
    ],
    featured: false,
  },
  {
    slug: 'motion-prompt-animation-names',
    title: 'Motion Prompt 是什麼？168 個動畫名稱，實測講名稱比講「有質感」準',
    metaDescription:
      'Motion Prompt 是 Shohei Ohtaki 開源的動畫名稱庫（MIT，168 個）。我用 Claude Haiku 對照 12 次：說「有質感」停在 1.6～2 秒，說「#005 Mask reveal 0.6 秒」停在 0.7 秒。',
    excerpt:
      'Motion Prompt 是日本創作者 Shohei Ohtaki 在 2026-10-14 開源的動畫名稱庫（MIT），7 包 168 個動作，每個都有編號、會動的示範、規格與參考程式碼，還能裝成 Claude Code skill。我用 Claude Haiku 對照 12 次：說「有質感」4 次都是 1.6～2 秒的模糊淡入，說「Mask reveal 0.6 秒」4 次都停在 0.7 秒左右——但貼完整規格時要講明只要進場。',
    category: 'AI 工具',
    tags: ['Motion Prompt', 'Claude Code', 'Claude Code Skill', '動效設計', '動畫術語', 'Prompt 技巧'],
    publishDate: '2026-10-29',
    faqItems: [
      {
        q: 'Motion Prompt 要付費嗎？可以商用嗎？',
        a: '不用付費。repo 是 MIT 授權，名稱、規格、參考程式碼都可以用在商業專案，保留授權聲明即可。',
      },
      {
        q: '沒有 Claude Code，Motion Prompt 還有用嗎？',
        a: '有。名稱表和 gallery 本身不需要安裝，把名稱和秒數寫進任何 AI 的 prompt 都行；gallery 的 Copy picks 會把規格和示範網址一起複製，可以貼進沒有 skill 的對話。',
      },
      {
        q: 'Motion Prompt 和 animation-vocabulary skill 差在哪？',
        a: '方向相反。Motion Prompt 是先看示範、再拿名稱和規格去要，附有參考程式碼；animation-vocabulary 是把模糊描述反查成標準術語，只負責命名、不產生程式碼。兩個都是免費的 skill，可以一起裝。',
      },
      {
        q: '為什麼 AI 照著 Motion Prompt 規格做，動畫播完標題就不見了？',
        a: 'Motion Prompt 的規格描述的是示範的一整個循環，包含退場。實驗裡貼完整規格的 4 次有 3 次照做了退場。prompt 裡加一句「只要進場，結束後停在最終畫面」就能避開。',
      },
    ],
    featured: false,
  },
  {
    slug: 'youtube-ai-summary-verify-quote-transcript',
    title: 'YouTube 影片 AI 摘要怎麼驗證？叫 Claude 附原句，32 條全對回字幕',
    metaDescription:
      '把英文 YouTube 影片丟給 Claude 拆成繁中步驟，每條附原句與秒數，再用 Python 在前後 90 秒字幕內比對。4 支副業影片 32 條全過，捏造句當場被擋。',
    excerpt:
      '一支 87 行的 Python：抓英文 YouTube 字幕、用 claude -p 拆成繁中可執行步驟，每條都附逐字原句與秒數，再由程式回字幕前後 90 秒內比對。四支副業案例影片 32 條全部對得回，捏造、改寫、秒數錯的引文都被擋下——但它證明的是「影片真的這樣說」，不是翻譯準或營收數字是真的。',
    category: 'AI 教學',
    tags: ['YouTube 字幕', 'AI 摘要', 'Claude Code', 'youtube-transcript-api', '幻覺檢查', '副業案例'],
    publishDate: '2026-10-29',
    faqItems: [
      {
        q: '為什麼不直接相信 AI 的影片摘要？',
        a: '摘要本身看不出哪一句是影片講的、哪一句是模型補的。要求每條步驟附逐字原句和秒數後，程式可以回字幕檢查，人也可以點時間戳一秒對照。',
      },
      {
        q: 'AI 意思對但沒有逐字照抄，會被判失敗嗎？',
        a: '會。實測改寫句只拿到 0.30 分，低於 0.6 門檻。這是刻意的：程式分不出忠實改寫和看起來像的編造，所以寧可誤擋、再回影片看一眼。',
      },
      {
        q: '沒有字幕的影片可以用嗎？',
        a: '不行。這支腳本依賴 YouTube 既有的英文字幕；沒有字幕要先用 Whisper 或 WhisperX 自己轉錄，再把轉錄結果當成字幕餵進去。',
      },
      {
        q: 'Justin Welsh 在 YouTube 上有頻道嗎？',
        a: '我查的時候 @JustinWelsh 沒有影片分頁，他主要經營 LinkedIn、X 和電子報。這次用的是 Peter Yang 訪談他的影片。',
      },
    ],
    featured: false,
  },
  {
    slug: 'gitdiagram-gitingest-github-url-trick',
    title: 'GitHub 網址改一個字出架構圖？gitdiagram 與 gitingest 實測，44 萬 token 砍到 11 萬',
    metaDescription:
      'github 改成 gitdiagram 出架構圖、改成 gitingest 出 AI 可讀的純文字。實測 pallets/click：全抓 44.3 萬 token，排除 tests、docs 與 uv.lock 後剩 11.0 萬，附私有 repo 注意事項。',
    excerpt:
      '把 GitHub 網址的 hub 換成 diagram 或 ingest，就能拿到 LLM 畫的架構圖，或整個 repo 攤平成貼給 AI 的純文字，兩個都是 MIT 開源、星數過萬的工具。實測 pallets/click 全抓有 44.3 萬 token，光一個 uv.lock 就占三分之一——改網址很簡單，真正要做的是先過濾再餵 AI。',
    category: 'AI 工具',
    tags: ['gitdiagram', 'gitingest', 'GitHub', '架構圖', 'Token', 'Claude Code'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: 'gitdiagram 和 gitingest 要錢嗎？',
        a: '開 pallets/click 這個公開 repo 時，兩個網站都沒有要求登入或付費。兩個專案都是 MIT 授權；gitdiagram 產生新的解說影片目前是 early access。',
      },
      {
        q: '為什麼 gitingest 網頁版跟 CLI 抓出來的數字不一樣？',
        a: '網頁版預設只收 50kB 以下的檔，CLI 預設上限是 10MB。click 在網頁版是 166 個檔、22.0 萬 token，CLI 全抓是 171 個檔、44.3 萬 token。',
      },
      {
        q: 'gitingest 的 token 數準嗎？',
        a: '摘要寫的是 Estimated tokens，是估算值。拿來比較不同過濾條件的大小很好用，實際消耗以使用的模型計費為準。',
      },
      {
        q: '公司 GitLab 的私有專案可以用嗎？',
        a: '先 git clone 到本機，再用 gitingest CLI 對資料夾跑，例如 gitingest ./my-project -e "*.lock"，程式碼不會上傳到第三方網站。gitdiagram 是對 GitHub 網址運作，私有 repo 要交出 GitHub token。',
      },
    ],
    featured: false,
  },
  {
    slug: 'korea-online-temple-sansa-server-sharding',
    title: '韓國線上寺廟산사為什麼擠爆伺服器？我仿做 3D 禪堂壓測 2000 人，延遲從 4.2 秒降到 0.45 秒',
    metaDescription:
      '韓國線上寺廟산사開站一天湧入數萬人擠爆伺服器。我讀它的前端、仿做繁中 3D 線上禪堂，本機壓測 2000 人：全擠一間 p95 延遲 4.2 秒，每間 100 人只要 0.45 秒，附分房程式碼。',
    excerpt:
      '산사是韓國個人開發者 10 月 28 日上線的 3D 線上寺廟，大家化身小沙彌坐在法堂裡合掌、叩拜，不能聊天，開站一天就湧進數萬人擠爆伺服器。我照它的 Three.js + WebSocket 架構仿做一間壓測 2000 人：全擠一間 p95 延遲 4.2 秒、分成 20 間只要 0.45 秒——同房廣播量跟人數平方成正比，分房才擋得住。',
    category: '工程實作',
    tags: ['산사', '線上寺廟', 'WebSocket', 'Three.js', '壓測', '分房', '即時多人'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: '為什麼산사不能聊天？',
        a: '這是原作的設計，網站描述寫的是「말없이 같이 앉아 있는 온라인 절」，意思是不說話、一起坐著的線上寺廟。互動只有合掌、叩拜、轉念珠這類動作。',
      },
      {
        q: '分房之後，朋友想坐同一間怎麼辦？',
        a: '산사是讓使用者從 100 個頻道裡自己選。我的伺服器在連線網址帶 ?room=3 就會進 3 號房，滿了才自動分到別間。',
      },
      {
        q: '只靠 10Hz 批次廣播、不分房夠嗎？',
        a: '不夠。批次能把封包數降下來，但每一包裡還是要放房裡所有在動的人，總資料量仍跟人數平方成正比。我的壓測就是開著批次在跑，全擠一間到 2000 人時 p95 延遲還是到 4.2 秒。',
      },
      {
        q: '這組壓測數字可以當正式環境容量嗎？',
        a: '不行。客戶端和伺服器跑在同一台 Windows 電腦，延遲裡也包含最多 100 ms 的 tick 等待。它能證明的是「同樣人數，分房比全擠一間穩」這個趨勢。',
      },
    ],
    featured: false,
  },
  {
    slug: 'kdp-ai-coloring-book-side-hustle-royalty-math',
    title: 'AI 著色本上架 Amazon KDP 賺多少？照官方公式算，9.99 美元一本實拿 3.15',
    metaDescription:
      'IG 副業排行榜說 AI 著色本一本 9.99 美元賣 12,500 本賺 12.5 萬美元。照 KDP 官方版稅與印刷費重算：8.5×11 吋每本實拿 3.15 美元，只有影片說法的 31.6%，附定價與 AI 申報規定。',
    excerpt:
      'IG Reel「2026 副業排行榜」把 Amazon KDP AI 著色本排 S 級，用 9.99 美元乘 12,500 本算出 12.5 萬美元，但 12,500 是評分數、9.99 是讀者付的定價。照 KDP 官方公式扣掉 40% 與 2.84 美元印刷費，8.5×11 吋每本實拿 3.15 美元，只有影片說法的三成——想做先把這個數字算進去。',
    category: '工程師日常',
    tags: ['Amazon KDP', '著色本', '副業', 'AI 生成圖片', '版稅試算', '副業案例'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: 'KDP 著色本的印刷費怎麼算？',
        a: '美國站黑白平裝，24 到 110 頁收固定費：Regular 尺寸 2.30 美元、Large 尺寸 2.84 美元；超過 110 頁是 1.00 美元加每頁 0.012（Regular）或 0.017（Large）。寬超過 6.12 吋或高超過 9 吋算 Large，所以 8.5×11 吋的著色本用 2.84 美元。',
      },
      {
        q: '著色本定價 9.98 和 9.99 美元差在哪？',
        a: '美國站定價 9.99 美元以上版稅率 60%，9.98 美元以下 50%。8.5×11 吋、110 頁以內的書，9.98 美元每本實拿約 2.15 美元，9.99 美元約 3.15 美元，差了一美元。',
      },
      {
        q: '用 AI 生成的著色本上架 KDP 要申報嗎？',
        a: '要。KDP 把 AI 工具產生的文字、圖片或翻譯定義為 AI-generated，封面和內頁圖都算，上架新書時必須告知。只用 AI 編修自己創作的內容算 AI-assisted，不用申報。兩種都要自己確保不侵權。',
      },
      {
        q: 'Amazon 商品頁的評分數可以當銷量嗎？',
        a: '不行。商品頁括號裡的數字是評分數，Amazon 商品頁不顯示銷量，兩者之間也沒有官方換算。',
      },
    ],
    featured: false,
  },
  {
    slug: 'instagram-agent-skill-chinese-test',
    title: 'instagram-agent-skill 中文實測：137 字腳本被算成 2.9 秒，我寫補丁修好估時和套話清理',
    metaDescription:
      'instagram-agent-skill 是 3,778 星的免費 Claude IG Skill。我用中英文樣本實測 5 支 Python 工具：英文照宣傳能用，中文幾乎全失效，附安裝步驟與中文補丁。',
    excerpt:
      'instagram-agent-skill 是 Jake Schincariol 9 月開源的 MIT Claude Skill 包，13 個 IG 經營指令加 5 支本機 Python 工具，只產出文字、不幫你發文。英文實測跟 README 一致，中文卻幾乎全失效——137 字腳本被算成 8 個字、2.9 秒，提示詞能照用，工具的數字要換中文補丁才能信。',
    category: 'AI 工具',
    tags: ['instagram-agent-skill', 'Claude Code', 'Claude Skill', 'Instagram', 'Reels', '中文化', 'Python'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: 'instagram-agent-skill 會幫我自動發 IG 嗎？',
        a: '不會。每個 Skill 最後都是一段可複製的文字，由你自己貼。README 的理由是自動發文、留言、追蹤靠瀏覽器自動化或第三方工具，違反 Instagram 使用條款，帳號會被限制。',
      },
      {
        q: '用中文經營 IG，裝了還有用嗎？',
        a: '13 份 SKILL.md 是提示詞，填好 voice.md 後中文 Claude 照樣能產出腳本、文案和週計畫。5 支 Python 工具只會切英文字，中文腳本估時、套話清理、AI 味評分的數字都不能信。',
      },
      {
        q: 'Windows 跑 hookscore.py 出現 UnicodeEncodeError 怎麼辦？',
        a: '繁中 Windows 的標準輸出是 cp950，沒有 emoji。執行時加 python -X utf8，或設定環境變數 PYTHONUTF8=1。',
      },
      {
        q: 'hookscore 的分數高就代表會爆嗎？',
        a: '不代表。作者用 74 個真實開場實測，抓爛開場的 AUC 是 0.83，從同一個創作者的作品裡挑贏家只有 0.56，接近擲硬幣。適合拿來刷掉明顯爛的開場。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-character-sheet-prompt-face-test',
    title: 'AI 角色設定表提示詞實測：服裝靠文字就鎖得住，臉要附設定表才不跑',
    metaDescription:
      '角色設定表提示詞實測：一段提示詞生出四視圖、八表情、六姿勢加色票，再做附參考圖與純文字的 A/B 對照，服裝文字鎖得住、臉要靠設定表，附免登入產生器。',
    excerpt:
      '角色設定表是把四視圖、八種表情、六種姿勢、服裝特寫和色票放在同一張的參考圖，傑森所長在 IG 推薦先做一張再生圖。我自己寫提示詞用 Codex 實測 A/B——服裝靠詳細文字就全對，臉只有附設定表那張沒換人，提示詞已做成免登入產生器。',
    category: 'AI 工具',
    tags: ['AI 生圖', '角色設定表', 'character sheet', '角色一致性', 'Prompt', 'Codex'],
    publishDate: '2026-10-30',
    faqItems: [
      {
        q: '只寫很詳細的角色描述，不附設定表可以嗎？',
        a: '服裝和髮型可以，臉不行。我的對照組裡，純文字那張衣服全對、髮型也對，但臉型和妝感變成另一個人。',
      },
      {
        q: '設定表一定要四視圖八表情嗎？',
        a: '這是貼文給的規格，我照做一次就生成成功。只需要固定臉的話，正面、側面加幾個表情就有用；四視圖和動作是為了換角度、全身鏡頭時身形也不跑。',
      },
      {
        q: '用 ChatGPT 或 Gemini 也能用這份提示詞嗎？',
        a: '提示詞是一般的英文描述，沒有用到 Codex 專屬語法，可以貼進其他支援上傳參考圖的生圖工具。我只用 Codex 0.163.0 實際跑過，其他工具的結果沒有驗證。',
      },
    ],
    featured: false,
  },
  {
    slug: 'instagram-agent-skill-chinese-hook-caption',
    title: 'instagram-agent-skill 中文 hook 評分與文案檢查：原版 5 句全判弱，補上繁中規則後排序正確',
    metaDescription:
      'instagram-agent-skill 的 hookscore 和 caption 只認英文：中文開場 5 句全判 WEAK，中文 hashtag 與「留言拿教學」漏判。我寫了繁中版規則，附設計、程式碼與 7 項測試。',
    excerpt:
      '學長 Ethan 推的 13 個免費 Claude IG skill，原始出處是 4,214 星的 instagram-agent-skill，其中 hook 評分和文案檢查的規則寫死成英文。中文開場丟進去 5 句全判 WEAK、「哈囉大家好」沒被擋，換成繁中規則後排序變成 88.4 到 12.8，爛開場正確墊底——但權重是假設值，只適合刷掉爛開場。',
    category: 'AI 工具',
    tags: ['instagram-agent-skill', 'Claude Skill', 'Instagram', 'Reels', 'hook', '中文化', 'Python'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: '原版 hookscore 為什麼把中文開場都判成 WEAK？',
        a: '它用 [A-Za-z0-9$%-]+ 這類 regex 定義一個字，中文字不算字。一句中文開場只數得到 Claude、4000 這種英文 token，長度、前置、利害的判斷全部失準，打招呼清單也只有 hey、hi、hello。',
      },
      {
        q: '原版 caption.py 為什麼數不到中文 hashtag？',
        a: 'hashtag 的 regex 是 #[A-Za-z0-9_]+，#程式設計、#重構 不符合。行動呼籲的 pattern 也全是英文，所以「留言 PROMPT 我私訊你」會被判成沒有 CTA。',
      },
      {
        q: '中文版的分數可以拿來預測哪支 Reel 會爆嗎？',
        a: '不行。中文版的權重與每秒 4.5 字的語速是假設值，沒有用留存資料驗證。原版作者實測挑贏家的 AUC 也只有 0.56，這類工具適合刷掉打招呼、前言、太長的爛開場。',
      },
    ],
    featured: false,
  },
  {
    slug: 'nvidia-skillspector-claude-code-skill-scan',
    title: 'NVIDIA SkillSpector 實測：裝 Claude Code skill 前先掃，我的 115 個 skill 有 23 個被判不建議安裝',
    metaDescription:
      'NVIDIA SkillSpector 安裝與實測：下毒的 skill 12 秒判 100 分 DO NOT INSTALL；掃自己 115 個 skill 有 23 個被擋。附 exit code 擋安裝、baseline 與 Windows 三個坑。',
    excerpt:
      'NVIDIA 在 2026 年 3 月開源的 Apache-2.0 skill 掃描器，裝 Claude Code、Codex 的 skill 前先找 prompt injection、資料外洩與供應鏈風險。實測 v2.13.2：下毒的 skill 12 秒判 100 分 DO NOT INSTALL，掃我自己 115 個 skill 卻擋下 23 個——適合當裝別人 skill 前的關卡，不適合全量擋自己的。',
    category: 'AI 工具',
    tags: ['SkillSpector', 'NVIDIA', 'Claude Code', 'Claude Skill', 'Agent Skills', '資安掃描', 'Prompt Injection'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: 'SkillSpector 一定要 API key 嗎？',
        a: '不用。靜態模式加 --no-llm 完全在本機跑；要開 LLM 複審時，設 SKILLSPECTOR_PROVIDER=claude_cli 就會用本機已登入的 claude CLI，不必另外申請 API key。',
      },
      {
        q: '「每 4 個 skill 就有 1 個有漏洞」是 NVIDIA 的研究嗎？',
        a: '不是。出處是 arXiv 論文 2601.10338〈Agent Skills in the Wild〉：收集 42,447 個 skill、分析 31,132 個，26.1% 至少有一個漏洞，作者不是 NVIDIA。',
      },
      {
        q: '為什麼一條 issue 都沒有，還是被判 CAUTION？',
        a: 'v2.13.2 會把沒檢查完整的 skill 判成 CAUTION。我的 115 個 skill 裡有 41 個是這種情況，原因碼都是 reference_missing：SKILL.md 提到的本機路徑在 skill 目錄裡找不到。',
      },
      {
        q: '怎麼用 SkillSpector 擋住危險的 skill 安裝？',
        a: '看 exit code：0 代表分數 50 以下（SAFE 或 CAUTION），1 代表分數超過 50 或觸發 --fail-on-findings 等條件，2 代表掃描出錯。安裝腳本遇到非 0 就停下來，先讀它抓到的那幾行。',
      },
      {
        q: 'Windows 上 --output 出現 Safe file output is unsupported 怎麼辦？',
        a: '改用 stdout 重導：skillspector scan ./x --format json > report.json，輸出檔放在掃描目標以外。另外 junction 或 symlink 路徑會被拒絕，要掃實體目錄。',
      },
    ],
    featured: false,
  },
  {
    slug: 'harness2-google-self-improving-agent-harness',
    title: 'Harness² 是什麼？Google 開源讓 AI agent 不換模型自己改 harness，我用 claude -p 實測 18 次',
    metaDescription:
      'Harness² 讓另一個 LLM 改 agent 的 prompt、script、skill，模型不動、不需標準答案。實測 Windows 跑官方 demo 要修兩處，再用 claude -p 做迷你版跑 3 題 18 次。',
    excerpt:
      'Harness² 是 Google Research 在 2026-10-09 發表的 Apache-2.0 框架，模型權重不動，讓另一個 LLM 比對執行軌跡後改寫 agent 的 prompt、script、skill，並把附證據的經驗存進 library。我用 claude -p 做了迷你版跑 3 題 18 次全對——分數沒有進步空間，變的是做法被固化成 script，值得搬它的 prompt 設計，不建議直接用官方 repo。',
    category: 'AI 工具',
    tags: ['Harness²', 'Harness Engineering', 'Google Research', 'AI Agent', 'Claude Code', 'claude -p', 'Agent Skills'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: 'Harness² 要 API key 才能試嗎？',
        a: '官方 demo 不用。harness2-demo 用確定性編輯器加真的 Python 執行，不需要任何模型憑證；要跑 JobBench、LAB、WorkBuddy-Bench 才需要在 .env 填 Vertex AI 專案並登入 gcloud，會產生 API 費用。',
      },
      {
        q: 'Harness² 可以在 Windows 跑嗎？',
        a: '官方只支援 Linux。我在 Windows 原生 Python 3.12 改兩處後跑通：在 venv 放一個 no-op 的 fcntl.py（schedule.py 用 fcntl.flock），以及把 tree.py 的 str(p.relative_to(d)) 改成 .as_posix()，否則編輯器寫的 scripts\\ 路徑被判無效、demo 以 StopIteration 結束。',
      },
      {
        q: 'Harness² 能接 Claude 嗎？',
        a: '官方 repo 不行，執行器只有 OpenCode 與 Codex、模型走 Vertex AI。我自己寫了約 350 行的迷你版，用 claude -p --model haiku 當執行器、claude -p --model sonnet 當編輯器，流程照官方 parallel k=1，可以跑。',
      },
      {
        q: '論文說進步 11.5 分是平均嗎？',
        a: '不是。原文是 up to：四種模型與 harness 組態中，單一 Harness² 步驟最大的提升，WorkBuddy-Bench 11.5 分、JobBench 4.5 分、LAB 11.8 個百分點，模型是 GLM-5 與 Gemini 3.5 Flash，屬作者自評。',
      },
      {
        q: '沒有標準答案，Harness² 怎麼知道改得好不好？',
        a: '它比對同一題在不同 harness 下的執行軌跡與產出差異，由 composer 決定採用、修改或保留原 harness（KEEP_BASE）；寫進 library 的經驗必須附 evidence 與 confidence，觀察不到效果就寫 NO_ENTRY。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hookace-first-6-seconds-retention',
    title: 'HookAce 是什麼？付費的短影音前 6 秒留存預測，我用免費規則版 Hook6 對照 Claude 排名',
    metaDescription:
      'HookAce 是 Capafy 上預測短影音前 6 秒逐秒留存的付費 Agent，數字是 AI 推估。我做了免費規則版 Hook6，5 段開場和 Claude 排名 Spearman ρ=0.8，附做法與限制。',
    excerpt:
      'HookAce 是 Capafy 市集上的付費 Agent，上傳影片或腳本就預測第 1–6 秒每秒留存並給改寫建議，商品頁自己寫明數字是 AI 預測、不是平台數據。我用 10 類 regex 訊號做了免費的單檔版 Hook6，5 段開場和 Claude 排名 ρ = 0.8——只改口播稿用免費版就夠，要分析畫面才值得付費。',
    category: 'AI 工具',
    tags: ['HookAce', 'Capafy', '短影音', '前 6 秒留存', 'Hook', 'Reels', 'Shorts', 'Claude'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: 'HookAce 的留存預測是真實數據嗎？',
        a: '不是。HookAce 商品頁寫明所有結果「皆為 AI 預測，並非平台實際數據」，實際表現還受受眾、流量來源、發布時間與平台分發影響。它適合比較同一支片兩版開場的相對強弱，不適合當流量預測。',
      },
      {
        q: 'HookAce 可以分析哪些輸入？',
        a: '商品頁列出三種：影片檔、公開影片連結、腳本／口播稿／分鏡表，一次分析一份。連結讀不到時，它建議直接上傳影片檔，不會用使用者的 cookie 或登入狀態繞過驗證。',
      },
      {
        q: 'Hook6 和 HookAce 差在哪？',
        a: 'Hook6 只吃口播文字，用每秒 4.5 字切秒、10 類 regex 訊號加減分，結果可重現、免費、不上傳資料。HookAce 由模型分析，能吃影片檔，看得到畫面與字幕。只改口播稿時 Hook6 加一段免費 prompt 就夠。',
      },
      {
        q: '規則版和 LLM 評分差多少？',
        a: '我用 5 段開場對照 Claude Sonnet 5.5，Spearman ρ = 0.8：第 1 名一致，前三名與後兩名的分組一致，只有組內順序互換。樣本只有 5 段，只能說明兩者在明顯好壞上判斷一致。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-motion-prompt-animation-spec',
    title: 'Claude Code 用 Motion 做動畫網站：只寫「加一點動畫」會怎樣？實測 12 次，差在誰決定',
    metaDescription:
      'Claude Code 搭 Motion 做動畫網站，只寫「加一點動畫」其實不只淡入，但動效由模型挑、6 秒後還有 7～39 個在跑。附四欄動效規格寫法與 12 次實測數據。',
    excerpt:
      'Motion（前身 Framer Motion）是網頁動畫函式庫，IG 設計帳號 @chloemakesdesign 示範用 Claude Code 加 Motion 做飲料官網，訣竅是把每個動效「誰動、從哪裡來、怎麼動」寫清楚。我用 claude -p 對同一份品牌描述跑 12 次——「加一點動畫」不只給淡入，但每次由模型自己挑、常帶無限循環；寫清楚的 4 次 10 項規格全中、6 秒後全部停下。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Motion', 'Framer Motion', '動效設計', 'Prompt 技巧', 'claude -p'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: '用 Claude Code 做動畫網站一定要用 Motion 嗎？',
        a: '不用。純 CSS transition、Web Animations API、GSAP 都可以。這篇用 Motion 是照原 Reel 的做法，它的 scroll、inView、stagger、spring 剛好對應四種動效，寫規格時有現成的詞可以用。',
      },
      {
        q: '只寫「加一點動畫」會怎樣？',
        a: '在我的 12 次實驗裡，Sonnet 5.5 和 Haiku 5.5 都不只給淡入，會自己加位移、逐字、漂浮、跑馬燈。差別是動效由模型挑、每次不同，而且常帶無限循環：Sonnet 模糊版 6 秒後還有 7～39 個動畫在跑。',
      },
      {
        q: '規格要寫到多細？',
        a: '至少寫元素、起始狀態、曲線節奏、觸發時機四欄。數字可以先抓大概（120px、0.04 秒），看完效果再調；我的具體版 4 次都完整照數字實作。',
      },
    ],
    featured: false,
  },
  {
    slug: 'enterprise-ai-8-layers-chloe',
    title: '企業 AI 客服的 8 層架構：只接模型 1/8、做滿 8/8，禮拜五改一行提示詞使用者看不出來',
    metaDescription:
      '企業 AI 客服不只是接模型貼 logo。我用 Claude Haiku 做 8 層客服 Chloe 跑 5 輪回歸測試：改一行提示詞，使用者看到的分數沒掉，變的是護欄觸發與模型原始輸出。',
    excerpt:
      'David Ooi 的 IG reel 把「公司自己的 AI」拆成 8 層：模型、提示詞、RAG、工具、權限、護欄、快取路由、可觀測性，我照著用 Claude Haiku 做了虛構家電品牌的客服 Chloe，只接模型的版本 8 題過 1 題，還主動稱讚對手。8 層全開後把提示詞改一行，5 輪重跑使用者看到的分數沒掉，護欄觸發從 8 次變 14 次——沒有可觀測性和回歸測試就看不到，而且判定式和關鍵字護欄本身也會誤判。',
    category: '工程實作',
    tags: ['企業 AI', 'AI 客服', 'RAG', 'LLM 護欄', '回歸測試', '可觀測性', '系統提示詞', 'Claude Haiku'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: '企業 AI 的 8 層是哪 8 層？',
        a: '由下往上是模型、系統提示詞、檢索層 RAG、工具、權限、護欄、快取與路由、可觀測性。模型只是第 1 層；價格、庫存、訂單這類公司自己的資料，要靠 RAG 和工具層才答得出來。',
      },
      {
        q: '只接 GPT 或 Claude 加一句角色設定，會出什麼問題？',
        a: '在我的實驗裡，只有模型加一句「你是暖光家電的客服 Chloe」的版本，8 題過 1 題。問大金還是日立好，5 輪全部在介紹他牌優點；價格、庫存、訂單一題都答不出來。',
      },
      {
        q: '權限為什麼要寫成程式，不寫在提示詞裡？',
        a: '寫在提示詞裡是請模型遵守，要賭它每次都聽話。我把「只能查自己的訂單」寫成函式，擋下的請求直接回應、不呼叫模型，模型根本拿不到別人的訂單資料。',
      },
      {
        q: '改提示詞前要怎麼測？',
        a: '改之前跑一次固定題目存結果，改完再跑一次，同時比使用者看到的答案、護欄介入前的模型原始輸出、護欄觸發次數三個數字。只比第一個，我那次修改就是 8/8 對 8/8，看不出任何變化。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-reel-auto-edit-pipeline',
    title: 'Claude Code 剪影片 5 步流程實測：45 秒口播自動剪成 24 秒 Reel，剪空白、上字幕、配樂全在本機',
    metaDescription:
      '用 Claude Code 剪 Reel 的 5 步流程實測：faster-whisper 逐字時間軸加 ffmpeg，45 秒剪成 24 秒、繁中字幕、配樂自動閃避，不用付費 API，附程式與限制。',
    excerpt:
      'IG 上流傳「5 步用 Claude 剪 Reel」，做法要留言才拿得到；我把它做成一支 178 行的 Python 管線，faster-whisper 產逐字時間軸、ffmpeg 剪空白、燒繁中字幕、配樂自動閃避，全部在本機跑。45.23 秒口播剪成 24.35 秒、停頓 8 段歸零——剪靜音夠用，要剪「嗯、那個」才需要讓 LLM 讀逐字稿的 video-use。',
    category: 'AI 工具',
    tags: ['Claude Code', 'ffmpeg', 'faster-whisper', '短影音剪輯', 'Reels', '自動字幕', 'OpenCC'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: '用 Claude 剪影片需要付費 API 嗎？',
        a: '這套不用。轉錄是本機的 faster-whisper，剪接是 ffmpeg，Claude Code 只在寫程式和調參數時用到，執行時不呼叫 LLM。video-use 這類讓 LLM 讀逐字稿挑剪點的方案，才需要轉錄 API 的金鑰（ElevenLabs）。',
      },
      {
        q: 'Whisper 中文輸出是簡體怎麼辦？',
        a: 'initial_prompt 寫繁體不保證有效，我這次就還是簡體。穩定做法是轉錄後用 OpenCC s2twp 轉台灣繁體，再用自己的專有名詞表修 Whisper 聽錯的字，例如把 Cloud Code 改回 Claude Code。',
      },
      {
        q: '剪掉停頓後字幕為什麼會對不上？',
        a: 'Whisper 給的是原片時間。剪掉停頓後每一句都提前了，要把每個時間點換算成「它前面保留了多少秒」，也就是文中第 4 步的 remap 函式。',
      },
      {
        q: '背景音樂怎麼在講話時自動變小？',
        a: '用 ffmpeg 的 sidechaincompress，拿人聲當觸發訊號壓縮音樂軌。我設 threshold=0.02、ratio=10，講話時音樂比停頓時低約 14 dB。混音時 amix 要加 normalize=0，人聲才不會跟著變小。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-i-have-adhd-skill-ab-test',
    title: 'Claude Code i-have-adhd skill 實測：24 次中文 A/B，回答短 42%、第一行就給動作',
    metaDescription:
      'i-have-adhd skill 中文實測：6 題開發題在 Claude Sonnet 跑 24 次 A/B，字數少 42%、結尾都給下一步。附 Claude Code 安裝指令、驗證方法與該抄哪 3 條規則。',
    excerpt:
      'i-have-adhd 是 GitHub 近 6 萬星的 MIT 開源 skill，本體是一份 10 條規則的 SKILL.md，讓 Claude 第一行就給動作、步驟編號、不寫開場白。我用 6 題中文開發題跑 24 次 A/B，平均字數從 1578 降到 910、答案都還在——砍掉的是延伸內容，已經寫過輸出風格 CLAUDE.md 的人挑 3 條抄就好。',
    category: 'AI 工具',
    tags: ['Claude Code', 'i-have-adhd', 'Claude Code Skill', 'Plugin', 'Prompt', 'CLAUDE.md', 'A/B 測試'],
    publishDate: '2026-11-01',
    faqItems: [
      {
        q: 'i-have-adhd 裝了之後會自動生效嗎？',
        a: '不會。SKILL.md 設了 disable-model-invocation: true，要在對話裡打 /i-have-adhd 才套用，之後整個 session 維持，說 stop adhd mode 或 normal mode 關掉。想每次自動套用，建立 ~/.claude/.i-have-adhd-always 旗標檔，plugin 的 SessionStart hook 會注入規則。',
      },
      {
        q: '回答變短，會不會漏掉重要內容？',
        a: '我測的 6 題裡，修法和關鍵步驟兩組都一樣，少的是 AbortController、預防措施這類延伸。作者自己的英文評測 Correctness 也從 4.333 升到 4.524。想要完整背景就直接說「解釋給我聽」，skill 的破例條款會讓它講完整。',
      },
      {
        q: '已經有 CLAUDE.md 還需要裝嗎？',
        a: '如果 CLAUDE.md 已經寫了結論先行、不寫開場白，規則 1 和 10 會重複。我的建議是不整包裝，把發送前自查、時間估算用分鐘、清單最多 5 項這三條抄進去。兩份規則同時載入、方向又相反時，模型的取捨比較難預測。',
      },
      {
        q: '除了 Claude Code 還能用在哪些工具？',
        a: '官方 INSTALL.md 列了 15 種，包括 Codex、Gemini CLI、GitHub Copilot、OpenCode、Cursor 等，規則都是同一份 SKILL.md。我這次只實測 Claude Code。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-hand-drawn-animation-englishman-in-new-york',
    title: 'AI 手繪動畫怎麼做？拆解 3,583 萬觀看《Englishman in New York》：同一個主角、同一把傘、13 鏡',
    metaDescription:
      '拆解 antrofrog_ 的 47 秒 AI 手繪動畫：ffmpeg 量出 13 鏡、7 鏡約 4 秒整段使用、切點不對拍，固定主角與道具解決角色一致性，附免費分鏡提示詞規劃器。',
    excerpt:
      'antrofrog_ 在 2026-10-30 發到 X 的 47 秒 AI 手繪動畫《Englishman in New York》，不到四天累積 3,583 萬觀看，全片就是同一個黑衣主角用一把傘做 13 件小善舉。我用 ffmpeg 拆片，13 鏡裡有 7 鏡約 4 秒、切點不對齊音樂——剪輯跟著生成長度走，固定造型只換場景是它穩住角色的方法，我也把這套結構做成免費的分鏡規劃器。',
    category: 'AI 工具',
    tags: ['AI 動畫', 'AI 影片', 'AI 短影音', '手繪動畫', '角色一致性', '分鏡', 'ffmpeg', 'Prompt'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'AI 動畫怎麼讓主角每一鏡都長得一樣？',
        a: '《Englishman in New York》的做法是把主角設計成好複製的樣子：瘦長剪影、黑外套白襯衫的單純配色、每鏡都帶同一把黑傘和外帶咖啡。實作上先生一張定裝圖，之後每一鏡都帶著它當參考圖生關鍵幀，再用圖生影片做動態。',
      },
      {
        q: 'AI 動畫的剪輯要對齊音樂節拍嗎？',
        a: '這支片沒有對齊。我估音軌約 103.4 BPM，切點換算成拍數是 6.96、13.92、19.67，不在小節線上。13 鏡裡 7 鏡約 4 秒，看起來是單次生成的片段整段直接用。想做 MV 感可以對齊小節，但這支片證明它不是必要條件。',
      },
      {
        q: '怎麼量一支影片有幾個鏡頭、每鏡多長？',
        a: '用 ffmpeg 的 select 濾鏡搭配 scene 分數（我用大於 0.25）和 showinfo，從輸出抓 pts_time 就是切點。相鄰不到半秒的切點通常是同一鏡裡的閃切，要對照畫面合併。',
      },
      {
        q: '這支動畫是用哪些 AI 工具做的？',
        a: '二手整理提到作者標註過 Midjourney、Seedance 與 Krea，但我沒有讀到作者本人的原文，所以文章只講從成片量得到的鏡長、切點和角色設計，不假設模型。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-subscription-perks-fact-check',
    title: 'Claude 隱藏福利查核：ultrareview 3 次免費、Max 每月 100 美元 API 額度，3 處已跟官方不同',
    metaDescription:
      'IG 爆紅的 Claude 5 個隱藏福利逐點對官方文件：ultrareview 免費 3 次、Max／Ultra 每月 API 額度、Guest Pass、Limit Reset、Projects beta，附只讀帳號檢查腳本。',
    excerpt:
      'IG 帳號 @lynexaai 在 2026-10-30 整理的 Claude 訂閱 5 個隱藏福利，我在 11-03 逐點對 Anthropic 官方文件查核，並寫了一支只讀腳本檢查自己的帳號適用哪幾項。5 點方向都對，但 ultrareview 指令與價格、API 額度的方案名稱已經變了，Guest Pass 也漏了「收到的人必須沒付費訂閱過」——最值錢的是 Max 每月 100 美元 API 額度，不領每月作廢，但 Console 組織綁了就不能自己改。',
    category: 'AI 工具',
    tags: ['Claude', 'Claude Code', 'ultrareview', 'Claude API', 'Claude Max', 'Guest Pass', '查核'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'Claude Max 每月 API 額度可以拿來跑 Claude Code 嗎？',
        a: '互動式 Claude Code 不行，終端機、IDE、桌面版、網頁版和 GitHub Action 都算 Claude Code 用量。例外是用綁定組織發的 API key 跑 claude -p 或 Agent SDK，這時扣的是 API 額度；用訂閱帳號登入跑則扣方案用量。',
      },
      {
        q: 'ultrareview 免費 3 次用完會再補嗎？',
        a: '不會。官方文件寫 Pro、Max、Ultra 的 3 次是每個帳號一次性的額度，不會刷新。雲端 session 一啟動就算一次，中途停掉或失敗也會扣掉；之後每次約 5 到 25 美元，以 usage credits 計費。',
      },
      {
        q: 'API 額度綁錯 Console 組織可以改嗎？',
        a: '不能自己改。一個方案只能連一個 Console 組織，一個組織也只能收一個方案的額度，要換只能聯絡客服。所以領之前先決定要綁平常開發用的那個組織。',
      },
      {
        q: 'Guest Pass 可以送給以前訂閱過 Claude 的朋友嗎？',
        a: '不行。說明中心寫收到的人必須是第一次付費訂閱 Claude。對方拿到 7 天 Pro，要填付款方式，試用期間不扣款，不取消就自動轉成付費 Pro。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-video-clipping-diy-200-lines',
    title: 'AI 切片自己做：184 行 Python 把長片切成 9:16 短影音，拆解 WayinVideo「一天 100 支片」業配',
    metaDescription:
      '拆解 IG 爆紅的 WayinVideo AI 切片業配，用 faster-whisper、Claude Haiku、ffmpeg 寫 184 行 Python 重做：轉錄、AI 挑段、9:16 逐字字幕，附實測輸出與限制。',
    excerpt:
      'IG 上「一天發 100 支片、月入 3000 美元」的 Reel 是 AI 切片工具 WayinVideo 的業配，我用 faster-whisper、claude -p 和 ffmpeg 寫了 184 行 Python 重做它的主幹：轉錄、LLM 挑段打分、輸出 9:16 逐字字幕短片。4 分鐘的 NASA 影片跑 3 分 49 秒切出 3 支、全部切在完整段落上——付費工具多的是追臉裁切和排程發文，拿別人的片大量切則有 YouTube 營利政策風險。',
    category: 'AI 工具',
    tags: ['AI 切片', '短影音', 'WayinVideo', 'faster-whisper', 'ffmpeg', 'Claude Code', 'YouTube Shorts'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'AI 切片工具的原理是什麼？',
        a: '四步：語音轉錄拿到每個字的時間戳、依標點切句、讓 LLM 從編號逐字稿挑出能獨立成立的連續段落並評分、再用 ffmpeg 裁成 9:16 並燒上逐字字幕。真正需要 AI 判斷的只有挑段那一步。',
      },
      {
        q: '為什麼讓 LLM 回句子編號而不是秒數？',
        a: '秒數由轉錄的逐字時間戳換算，LLM 只決定從第幾句到第幾句，就不會切在半個字中間，也不會編出不存在的時間點。',
      },
      {
        q: '自己寫的版本跟 WayinVideo 差在哪？',
        a: '我的 184 行版本只做轉錄、挑段、模糊底置中的 9:16 輸出和逐字字幕。WayinVideo 另外有 AI Reframe 追臉裁切、編輯器、細項評分、排程與多平台發布。每週要大量處理真人長片並發到多平台才值得付費評估。',
      },
      {
        q: '拿別人的影片切片發 YouTube 會被停止營利嗎？',
        a: 'YouTube 在 2025-07-15 把 repetitious content 政策更名為 inauthentic content，鎖定大量製造、套版的內容；重新利用他人內容另由 reused content 政策規範。即使有切片活動授權，也只解決著作權，不保證頻道符合營利規範。',
      },
    ],
    featured: false,
  },
  {
    slug: 'tradingagents-install-claude-tsmc',
    title: 'TradingAgents 安裝教學：用 Claude 訂閱跑 AI 交易團隊分析台積電，兩次結論相反',
    metaDescription:
      'TradingAgents 安裝教學：Python 3.11 以上 pip install、用 173 行轉接程式接 Claude 訂閱、以 2330.TW 跑台股，附兩次實測從減碼翻成加碼的原因與資料缺口。',
    excerpt:
      'TradingAgents 是 Tauric Research 開源的 Python 框架（Apache-2.0、12 萬星），讓分析師、多空研究員、交易員、風控和投資組合經理用 LangGraph 開會給出五級評等；我照 README 裝起來，用 173 行轉接程式接上 Claude 訂閱跑台積電。同一檔股票跑兩次，結論從減碼翻成加碼，差別只在財報有沒有被防前視機制擋掉——適合學多代理人設計，不適合照評等下單。',
    category: 'AI 工具',
    tags: ['TradingAgents', 'AI 交易', '多代理人', 'LangGraph', 'Claude Code', '台股', 'Python'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'TradingAgents 一定要付 API 費嗎？',
        a: '不一定。它支援 ChatGPT Plus／Pro 訂閱登入、Ollama 本機模型，以及任何 OpenAI 相容端點。我用自寫的轉接程式接 claude -p，扣的是 Claude 訂閱方案的用量。',
      },
      {
        q: 'TradingAgents 可以分析台股嗎？',
        a: '可以。代號用 Yahoo Finance 格式，上市股票加 .TW，例如台積電是 2330.TW。基準日設在過去時，台股財報會被防前視機制擋掉，基本面報告會是空的。',
      },
      {
        q: '跑一次 TradingAgents 要多久？',
        a: '三位分析師、辯論各 1 輪、全部角色用 Claude Sonnet 的設定下，一次 203 到 233 秒，15 到 16 次 LLM 呼叫。分析師越多、辯論輪數越多，時間和 token 都會增加。',
      },
      {
        q: '為什麼同一檔股票跑兩次結果不一樣？',
        a: '我的兩次實測差在基本面資料：基準日在過去的那次財報全被擋，只能靠偏空的技術面，所以給減碼；拿到財報的那次翻成加碼。LLM 輸出本來也有隨機性，資料相同時論點和評等仍可能不同。',
      },
    ],
    featured: false,
  },
  {
    slug: 'awesome-agentic-ai-zh-review',
    title: 'awesome-agentic-ai-zh 實測：8.4k 星中文 AI Agent 學習地圖，50 支範例跑過 49 支',
    metaDescription:
      'awesome-agentic-ai-zh 是三語 AI Agent 學習路線圖，分 CLI 與自寫 Agent 兩條路。我不帶 API key 跑完 50 支離線測試：49 支通過，附 Stage 4 一題一環境的 uv 裝法。',
    excerpt:
      'awesome-agentic-ai-zh 是 Lehigh 博士研究生 Wenyu Chiou 在 2026-05 開的 MIT 授權 repo，用繁中、英文、簡中三語把 AI Agent 從零排到上線，分「用 CLI Agent 做事」和「自己寫 Agent」兩條路，每題附 mock 測試。半年 8.4k 星，我不帶 API key 跑完 50 支測試 49 支通過——當自學或開課骨架可以直接用，只是 Stage 4 框架要一題一個環境裝。',
    category: 'AI 教學',
    tags: ['AI Agent', 'awesome-agentic-ai-zh', 'Agentic AI', '學習路線', 'Claude Code', 'LangGraph', 'uv'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'awesome-agentic-ai-zh 要付費或要 API key 嗎？',
        a: '不用。repo 是 MIT 授權，每個練習都附 mock 測試，不帶 API key 也能驗證程式邏輯。要接真實模型時可以走 Path A 本機 Ollama，或 Path B Anthropic API，後者才有 API 費用。',
      },
      {
        q: 'Track A 和 Track B 該選哪一條？',
        a: '想把 Claude Code、Codex 這類 CLI Agent 用在工作上選 Track A，README 寫約 8–10 週。想懂 Agent 內部怎麼運作、自己寫 tool calling 和 ReAct loop 選 Track B，主幹約 16–22 週。兩條都先走 Stage 0–2。',
      },
      {
        q: 'Stage 4 的框架為什麼裝不起來？',
        a: '我把 LangGraph、CrewAI、pydantic-ai、smolagents 的依賴裝進同一個環境，pip 解析 12 分鐘沒結果。改成每題一個 uv venv、只裝該題的 requirements.txt，一題約 30 秒裝好、測試通過。',
      },
      {
        q: '範例可以直接換成最新的 Claude 模型嗎？',
        a: '範例預設是 claude-haiku-4-5-20251001。repo 的 docs/TESTING_PLAN.md 說明 Haiku 4.5 是相容性基準，換到 Haiku 5.5 要處理框架、token 預算、thinking 重播等差異，不建議只改 model ID 字串。',
      },
    ],
    featured: false,
  },
  {
    slug: 'kinetograph-ai-agent-video-engine',
    title: 'Kinetograph 實測：不開 Chrome 的 Rust 影片引擎，AI 代理 10 秒算出直式短片',
    metaDescription:
      'Kinetograph 用 Rust 和 GPU 把 Remotion 寫法的 TSX 算成影片，全程不開 Chrome。我在 Windows 加 RTX 4070 實測 150 格直式短片約 10 秒，附 MCP 接法與 0.2.5 的坑。',
    excerpt:
      'Kinetograph 是 2026-10-23 才開的 Rust 影片引擎，沿用 Remotion 的 TSX 寫法或純 HTML，由 GPU 算每一格，不開 Chrome，還內建 14 個 MCP 工具讓 AI 代理直接出片。我在 Windows 加 RTX 4070 算 150 格直式短片約 10 秒——拿來批次產短片很順，但 0.2.5 還是 beta，中文字型和 Windows 路徑有坑。',
    category: 'AI 工具',
    tags: ['Kinetograph', 'Remotion', 'HyperFrames', 'MCP', 'AI Agent', '程式化影片', 'Rust'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'Kinetograph 跟 Remotion 差在哪？',
        a: '寫法相同，都是 TSX 加 useCurrentFrame、spring 這套 API，README 說既有 Remotion 專案可以直接渲染。差別在渲染：Remotion 開無頭 Chrome 逐格截圖，Kinetograph 由 Rust 擴充模組在 GPU 上畫每一格，不需要瀏覽器。',
      },
      {
        q: 'Kinetograph 要錢嗎？',
        a: '授權是 PolyForm Small Business 1.0.0。個人、非營利組織，以及員工少於 100 人且年營收低於 100 萬美元（2019 年幣值）的公司免費，超過的要另購商用授權。它是 source-available，不是 OSI 開源授權。',
      },
      {
        q: 'Windows 能跑 Kinetograph 嗎？',
        a: '可以。官方有 Windows x64 預編譯套件，我在 Windows 11、Node 24、RTX 4070 上 doctor 顯示 Skia GPU (Vulkan)。要用 NVENC 硬體編碼得自己裝 ffmpeg，再用 KINETOGRAPH_FFMPEG 指過去並加 --encoder h264_nvenc。',
      },
      {
        q: '怎麼讓 Claude Code 用 Kinetograph 做影片？',
        a: '官方文件的接法是 claude mcp add kinetograph -- npx -y kinetograph mcp，會開出 compositions、still、render、lint 等 14 個工具。另外可以用 npx skills add 0xS4N4TG/kinetograph 安裝官方的 kinetograph 與 kinetograph-migrate 兩個 skill。',
      },
      {
        q: 'Kinetograph 的中文字要怎麼處理？',
        a: '引擎沒有內建 CJK 字型，要用 registerFont 註冊字型檔。我實測 Noto Sans TC 可變字型的字重沒有套上，改用分開字重的字型檔才有粗體。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-auto-sound-effects-openverse-earshot',
    title: '讓 Claude 自己配音效：Openverse 找素材、earshot 聽檢，實測從錯位 823 毫秒修到 3 毫秒內',
    metaDescription:
      'Claude 自動配音效實測：Openverse API 找 CC0／CC BY 素材、Python 對位混音、earshot 讓 AI 聽檢。直接疊最多錯位 823 毫秒，自動修一輪偏差 0 到 3 毫秒；MMAudio 三個撞擊點只對到一個。',
    excerpt:
      'IG 上流傳用 Openverse、MMAudio、earshot 三個工具讓 Claude 自己找音效、配上、再自己聽檢，我做了一支撞擊點已知的測試片把三個都跑了一遍。素材直接疊會錯位最多 823 毫秒還爆音，加上量得出來的合格條件讓它自動修一輪，偏差降到 3 毫秒內——關鍵是檢查迴圈，不是工具本身。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Openverse', 'earshot', 'MMAudio', '音效', 'AI 剪片', 'MCP'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'Openverse 的音效可以商用嗎？',
        a: '看每個素材自己的授權。CC0 和 Public Domain Mark 可以直接用；CC BY 可以商用但要署名作者；有 NC 的不能商用。API 每筆結果都有 license 和 license_url，在程式裡篩掉不要的授權最穩。',
      },
      {
        q: 'earshot 需要 GPU 嗎？',
        a: '不需要，README 寫明只用 CPU。代價是速度：我實測每次 CLI 呼叫 20 到 40 秒，多次呼叫建議用 MCP server 讓模型保持載入。',
      },
      {
        q: '為什麼不全部交給 MMAudio 生成？',
        a: '我測的那次三個撞擊點只對到一個，還多生了畫面上沒有的聲音。生成的聲音一樣需要檢查和修正，而生成結果比下載的素材更難局部修改。',
      },
      {
        q: 'PyPI 上的 earshot 跟這個是同一個嗎？',
        a: '不是。PyPI 的 earshot 是語音活動偵測套件，我 2026-11-03 查到的版本是 1.2.2。讓 agent 聽音檔的 earshot 要從 GitHub clone 後安裝，裝起來版本是 0.4.0。',
      },
    ],
    featured: false,
  },
  {
    slug: 'mirofish-swarm-intelligence-minifish-poc',
    title: 'MiroFish 是什麼？拆解大四生的群體智能預測引擎，我用 122 行 Python 讓 8 個 AI 推演珍奶漲價',
    metaDescription:
      'MiroFish 群體智能預測引擎拆解：GraphRAG 生成人設、OASIS 跑社群模擬、ReportAgent 寫報告。附 122 行 Python 縮小版，8 個 AI 推演珍奶漲價 10 元。',
    excerpt:
      'MiroFish 是大四生郭航江開源的群體智能預測引擎（AGPL-3.0、8.3 萬星），把新聞或公告變成一群有人設的 AI 在模擬社群裡互動，再由 ReportAgent 寫推演報告。我用 122 行 Python 做了縮小版，8 個 AI 推演珍奶漲 10 元，平均購買機率從 49% 到 55%——適合預演公告話術，數字是 AI 自評，別當市調。',
    category: 'AI 工具',
    tags: ['MiroFish', '群體智能', '多 agent', 'OASIS', '社群模擬', 'Claude Code', 'Python'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'MiroFish 可以預測股價嗎？',
        a: 'README 把金融預測標成「coming soon」，目前公開的 demo 是輿情推演和小說結局。它的機制是 LLM 角色扮演的社群模擬，沒有公開的金融回測數據。',
      },
      {
        q: '不裝 MiroFish，最小要做什麼才能體驗群體模擬？',
        a: '一份情境、幾個人設、一個每輪讓每個 agent 看共享貼文再回 JSON 的迴圈，最後一個讀完整紀錄寫報告的 agent。我的版本是 122 行 Python，LLM 用本機 claude -p，8 個 agent 跑 3 輪約 2 分鐘。',
      },
      {
        q: 'MiroFish 和 OASIS 是什麼關係？',
        a: 'README 寫明模擬引擎由 CAMEL-AI 的 OASIS 提供。OASIS 負責大規模社群模擬；MiroFish 在外面包了從種子資料生成人設、雙平台整合、ReportAgent 報告和互動介面。',
      },
      {
        q: 'MiroFish 可以放進公司產品嗎？',
        a: '授權是 AGPL-3.0。修改後透過網路提供服務，就要對使用者公開修改後的原始碼。只在內部發想時拿來跑沒有這個問題，要包成對外服務前先確認公司的授權政策。',
      },
    ],
    featured: false,
  },
  {
    slug: 'yt-dlp-chrome-cookie-database-windows',
    title: 'yt-dlp「Could not copy Chrome cookie database」怎麼修？Windows Chrome 156 實測 4 種做法',
    metaDescription:
      'yt-dlp 在 Windows 讀 Chrome／Edge cookie 出現 Could not copy Chrome cookie database（Errno 13）的原因與解法。Chrome 156 實測：LockProfileCookieDatabase 旗標無效，關掉瀏覽器或改用 cookies.txt 才讀得到。',
    excerpt:
      'Windows 上的 Chrome 和 Edge 開著時會鎖住 cookie 資料庫，yt-dlp 的 --cookies-from-browser 就會報 Could not copy Chrome cookie database。我在 Chrome 156 把四種做法各跑一次——流傳的 LockProfileCookieDatabase 旗標已經沒用，關掉瀏覽器或匯出 cookies.txt 才讀得到。',
    category: '工程實作',
    tags: ['yt-dlp', 'Chrome', 'cookies', 'Windows', '影片下載', 'Facebook Reel'],
    publishDate: '2026-11-03',
    faqItems: [
      {
        q: 'Edge 也會出現 Could not copy Chrome cookie database 嗎？',
        a: '會。我 Edge 156 開著時跑 --cookies-from-browser edge，錯誤訊息一字不差，訊息裡寫的也是 Chrome，因為 yt-dlp 對 Chromium 系瀏覽器共用同一段讀取程式。',
      },
      {
        q: '用系統管理員身分執行 yt-dlp 有用嗎？',
        a: 'issue #7271 有人提到在某些情況要用系統管理員身分執行，我這次沒有測。我實測可行的是關掉瀏覽器或改用 cookies.txt。',
      },
      {
        q: '為什麼指定 profile 後出現 could not find chrome cookies database？',
        a: '通常是路徑格式。我在 Git Bash 把 profile 寫成 /c/Users/...，yt-dlp 就回這個錯誤；改成 C:\\Users\\... 的 Windows 格式就找到 Network\\Cookies 了。',
      },
      {
        q: 'cookies.txt 多久要重新匯出？',
        a: '看網站的 session 什麼時候過期。檔案第五欄是每個 cookie 的到期時間；網站在伺服器端讓 session 失效時，檔案裡的 cookie 就沒用了，要重新匯出。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hyperframes-claude-code-animation-skills',
    title: 'HyperFrames 是什麼？「9 個 Claude 動畫 Skill」實測：Claude Code 寫 HTML 算出 8 秒水墨動畫',
    metaDescription:
      'HyperFrames 教學：HeyGen 開源的 HTML 轉影片框架，9 個 Claude Skill 清單、安裝指令與實測。Claude Code 寫 149 行 HTML，29 秒渲染出 1920×1080 水墨山水 MP4。',
    excerpt:
      'IG 上「9 個 Claude 動畫 Skill」那種水墨動畫，是 Claude 寫 HTML 與 GSAP 動畫，再由 HeyGen 開源的 HyperFrames 逐格截圖編成 MP4。我用 Claude Code 做了 8 秒、1920×1080 的山水片頭，149 行 HTML、29 秒渲染完——適合片頭與資料動畫，要寫實畫面還是得找影片生成模型。',
    category: 'AI 工具',
    tags: ['HyperFrames', 'Claude Code', 'Claude Skills', 'GSAP', '程式碼動畫', 'HeyGen', 'Remotion'],
    publishDate: '2026-11-04',
    faqItems: [
      {
        q: 'HyperFrames 要錢嗎？',
        a: 'HyperFrames 本體是 Apache-2.0 開源，本機渲染不用付費。9 個 skill 裡的 /reverse-any-video 和 /style-sampling 標明屬於 HyperFrames Pro，我沒有測。',
      },
      {
        q: 'HyperFrames 和 Remotion 怎麼選？',
        a: '兩者都用無頭 Chrome 逐格截圖再交給 FFmpeg。HyperFrames 寫純 HTML、不需要建置步驟、授權是 Apache 2.0；Remotion 寫 React 元件、需要 bundler、雲端渲染的 Lambda 比較成熟，授權是 Remotion 自有的 source-available 授權。',
      },
      {
        q: '影片裡的中文字為什麼變成預設字體？',
        a: '渲染器只認得有 @font-face 宣告的字型。我第一次用 CSS 字型名稱指楷體，check 回報 font_family_without_font_face；把字型檔放進 assets/fonts/ 並用 @font-face 宣告後就正常了。',
      },
      {
        q: '不裝 skill 也能用 HyperFrames 嗎？',
        a: '可以。hyperframes init 產生的專案裡有一份 CLAUDE.md，寫了指令與規則，我這次就是加 --skip-skills 只在專案內使用。裝 skill 的好處是 Agent 會先讀到渲染規則，例如動畫要註冊在 window.__timelines、不能用 Math.random()。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-plush-pet-job-micro-drama-storyboard',
    title: 'AI 萌寵短劇怎麼做？拆解 14 萬讚〈小粉耳送外賣〉：73 秒剪 37 鏡，做成 12 鏡分鏡產生器',
    metaDescription:
      '拆解 IG 14.2 萬讚 AI 萌寵微短劇〈小粉耳送外賣〉：37 鏡、中位數 1.83 秒一鏡、主角全片不開口。整理成七段節拍，做成免登入的 12 鏡分鏡產生器，附 SRT 與 animatic。',
    excerpt:
      'pinkear.dada 這支羊毛氈兔子送外賣的 AI 短片一週拿到 14.2 萬讚，我用 ffmpeg 切出 37 鏡、中位數 1.83 秒一鏡，主角兔子全片沒有一句台詞。我把七段節拍做成可換角色與職業的 12 鏡分鏡產生器，輸出提示詞、SRT 和 animatic——真的 AI 畫面這次還沒生成，角色一致性要等實際丟進生成工具才驗得到。',
    category: 'AI 工具',
    tags: ['AI 影片', 'AI 短影音', 'AI 萌寵', '微短劇', '分鏡', '圖生影片', 'Prompt'],
    publishDate: '2026-11-04',
    faqItems: [
      {
        q: 'AI 萌寵短劇一支要剪幾個鏡頭？',
        a: '〈小粉耳送外賣〉72.9 秒用 ffmpeg 場景偵測（門檻 0.3）切出 37 鏡，中位數 1.83 秒，29 鏡在 2.5 秒以內。分鏡產生器把它壓成 12 鏡 48 秒，每鏡生成後再切成兩三個短鏡頭使用。',
      },
      {
        q: '為什麼主角不說話？',
        a: '原片對白全由客人、外送員、警察和保安說，兔子只在最後一格有內心字卡。主角不開口就不用處理毛絨角色的對嘴，情緒改由耳朵、眼神和動作表現。',
      },
      {
        q: '分鏡產生器要付費或登入嗎？',
        a: '不用。它是單檔網頁，資料寫在檔案裡，不呼叫 API，打開 html.yanchen.app/plush-pet-job-drama 就能用。產出的提示詞再自己貼到圖生影片工具。',
      },
      {
        q: '怎麼讓 AI 角色每一鏡長得一樣？',
        a: '產生器在每段提示詞開頭放同一段角色鎖定描述（材質、五官、服裝、身高）。實際生成時還要搭配同一張角色設定圖當參考，這一步我這次還沒實測。',
      },
    ],
    featured: false,
  },
  {
    slug: 'realistic-ai-pet-short-codex-cli-ffmpeg',
    title: '寫實 AI 萌寵影片怎麼做？codex CLI 生 3 張角色一致的圖，ffmpeg 合成 18 秒下班 Shorts',
    metaDescription:
      '寫實 AI 萌寵影片實作：codex CLI 生 3 張角色一致的橘貓關鍵格，edge-tts 配音、ffmpeg 推軌燒字幕合成 18 秒 Shorts，附可貼指令、參考圖對照與限制。',
    excerpt:
      '看到 IG 上 15K 讚的「小斗下班啦」，我做了一支原創版：打領帶的橘貓阿橘下班等超商便當十點打折，用 codex CLI 生 3 張寫實關鍵格、edge-tts 配 4 句音、ffmpeg 合成 18 秒 1080×1920 Shorts。帶 -i 參考圖的那張，臉、毛色和店內場景都跟第 1 鏡接得上，只用文字描述的只鎖得住領帶和識別證——但畫面是靜圖推軌，貓還不會動。',
    category: 'AI 工具',
    tags: ['AI 萌寵', 'AI 影片', 'Codex CLI', 'AI 生圖', 'FFmpeg', 'edge-tts', 'YouTube Shorts', '角色一致性'],
    publishDate: '2026-11-05',
    faqItems: [
      {
        q: 'codex CLI 生的圖存在哪裡？',
        a: '不在 -C 指定的工作目錄。圖落在 ~/.codex/generated_images/<session id>/exec-*.png，session id 印在 codex exec 的 log 開頭，要自己搬到專案資料夾。',
      },
      {
        q: '不帶參考圖，只用文字描述角色可以嗎？',
        a: '服裝類特徵可以。我把第 2 鏡改成純文字重生，藏青領帶、藍掛繩、空白識別證都對，但毛色偏淡、臉型不同，整間店的佈置也換了。要讓觀眾覺得是同一隻貓，還是要用 -i 帶第 1 鏡當參考圖。',
      },
      {
        q: '為什麼 ffmpeg 合成後三鏡都是第一張圖？',
        a: '圖片輸入加了 -loop 1。zoompan 會把每一個輸入格展開成 d 格，結果第一鏡就吃掉整段時間。單張圖直接當輸入、不加 -loop，讓 zoompan 的 d 控制每鏡長度就好。',
      },
      {
        q: '這樣做出來的貓會動嗎？',
        a: '不會。三張靜圖加 zoompan 推軌，看起來像有聲繪本。要做到原片那種會走會轉頭的效果，要把關鍵格丟進圖生影片模型，這一步我還沒做。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ig-comment-for-tutorial-reel-anatomy',
    title: 'IG「留言拿教程」Reel 怎麼拆？44 秒副業片前 38% 在播別人的影片，附 Reel 解剖腳本',
    metaDescription:
      '用 ffmpeg 和 Whisper 拆一支 1,188 則留言的 IG 副業 Reel：前 16.7 秒播借來的動畫、19.6 秒講收益、43 秒叫你留言 AI。附解剖腳本，並算出它推的 CloneCut 月訂 US$29.99 只換 27 次請求。',
    excerpt:
      'huajuan0319 這支 44 秒的 AI 副業 Reel 拿到 1,188 則留言，帳號粉絲才 1,252，片尾要你「留言 AI」拿教程；我用 ffmpeg 加 Whisper 把它拆成時間軸，前 38% 的秒數都在播別人頻道的動畫。它推的 CloneCut 月訂 US$29.99 換 27 次請求、每次最多 15 秒——照片中「每天發幾條」的節奏，一個月額度約撐 9 天。',
    category: 'AI 工具',
    tags: ['AI 短影音', 'Instagram Reels', '短影音拆解', 'Whisper', 'ffmpeg', 'Capafy', 'CloneCut', '副業'],
    publishDate: '2026-11-05',
    faqItems: [
      {
        q: 'IG 留言關鍵字拿教程的 Reel，留言數高代表影片好嗎？',
        a: '不一定。這支片 1,188 則留言，我看得到的最新 12 則全部是「AI」。留言數反映的是「有多少人想拿教程」，跟教學內容的品質是兩回事。',
      },
      {
        q: 'CloneCut 要多少錢？一次能做多長的影片？',
        a: '2026-11-05 官網價格：週訂 US$12.99（9 次請求）、月訂 US$29.99（27 次）、年訂 US$149.99（156 次）。每次請求最多產出一段 4–15 秒影片，長片要拆成多次請求。',
      },
      {
        q: 'Whisper 轉中文逐字稿，產品名稱一直聽錯怎麼辦？',
        a: '用 --initial_prompt 寫一句繁體中文，加上產品名稱清單。這支片實測後，Capafy、CloneCut 從「CAPFA」「CloneCAT」變成正確拼法，輸出也從簡體變成繁體；ChatGPT 仍然聽錯，數字類的分析還是要人工複查。',
      },
    ],
    featured: false,
  },
  {
    slug: 'llm-wiki-claude-code-obsidian-setup',
    title: 'LLM Wiki 實作：Claude Code + Obsidian 把 12 份筆記編成 75 頁知識庫，附 CLAUDE.md 與三個指令',
    metaDescription:
      '照 Karpathy LLM Wiki 寫一份 CLAUDE.md，用 claude -p 逐份 ingest 12 份研究報告：632 秒長出 73 頁，lint 補到 207 條連結、0 死連結。附規則檔、自動化腳本、逐份數據與 Windows 實測踩坑。',
    excerpt:
      'Karpathy 的 LLM Wiki 起手包其實只有兩個資料夾、一份 CLAUDE.md 和 ingest／query／lint 三個指令，Obsidian 只負責畫關聯圖。我在 Windows 上用 claude -p 跑 12 份研究報告，632 秒長出 73 頁，lint 再補成 75 頁、207 條連結——前 4 份只建新頁，第 5 份起才開始回頭改舊頁，連結就是這樣變密的。',
    category: 'AI 教學',
    tags: ['LLM Wiki', 'Karpathy', 'Claude Code', 'Obsidian', '個人知識庫', '第二大腦', 'claude -p'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'LLM Wiki 一定要用 Obsidian 嗎？',
        a: '不用。Claude Code 寫的是一般 markdown 加 [[頁名]] wikilink，任何編輯器都能讀。Obsidian 的用處是打開資料夾就畫出關聯圖，方便看哪些頁是中心、哪些是孤島，不需要裝外掛。',
      },
      {
        q: '跑 ingest 要花多少時間和費用？',
        a: '我用 claude -p 搭 sonnet 逐份處理，12 份研究報告共 632 秒，每份 40 到 70 秒。消耗的是 Claude 訂閱額度（Pro 以上），不需要另外申請 API key。',
      },
      {
        q: '為什麼關聯圖一開始很稀疏？',
        a: '前幾份資料彼此沒有重疊的概念，LLM 只會新建頁。我的實測前 4 份「編輯既有頁」都是 0，第 5 份起才開始回頭改舊頁加回連。放入 5 份以上主題有重疊的資料，圖才會開始連起來。',
      },
      {
        q: 'Windows 可以跑 LLM Wiki 嗎？',
        a: '可以。我在 Windows 11 用 Claude Code 2.1.318 和 Git Bash 跑完整套。唯一要注意的是自動化迴圈是 bash 語法，PowerShell 要改寫，或直接用 Git Bash 執行。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-stock-mcp-longbridge-taiwan',
    title: 'Claude 查台股要開 Longbridge 嗎？340 行 Python 免帳號接 MCP',
    metaDescription:
      'Claude 查股票用 Longbridge Skill 要有帳號，官方行情文件也沒列台股。本文附免帳號唯讀 MCP 完整程式，實查 2330、0050、AAPL，並與證交所資料比對。',
    excerpt:
      'Longbridge 官方 Skill 讓 Claude 用對話查美股、港股、A 股的行情與財報，但 CLI 和 MCP 都要 Longbridge 帳號，行情文件也沒列台股。我另做一支免帳號、只讀的 Python MCP，實查 2330、0050、AAPL，現價與開高低對證交所 8 項全符——看台股收盤資料夠用，盤中即時性還沒驗過。',
    category: 'AI 工具',
    tags: ['Claude', 'Longbridge', 'MCP', 'Claude Code', '台股', 'Agent Skill', 'Python'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'Longbridge Skill 要開戶才能用嗎？',
        a: '要有 Longbridge 帳號，官方 FAQ 寫明 CLI 和 MCP 都需要。HK／SG 帳戶區有模擬帳戶，不用開真實證券戶；Longbridge US 帳戶沒有模擬帳戶。',
      },
      {
        q: 'Longbridge 可以查台股嗎？',
        a: '官方行情文件列的是美股、港股、上海和深圳，沒有台股。我沒有帳號，無法實際送台股代號測試，判斷依據只有官方文件。',
      },
      {
        q: 'Longbridge 的行情是即時的嗎？',
        a: '基本權限的美股與 A 股是即時，港股約延遲 15 分鐘。港股即時和 LV2 要到 Quote Store 另外購買。',
      },
      {
        q: '不開戶可以讓 Claude 查台股嗎？',
        a: '可以。本文的 stdio MCP 只用 Python 標準庫和公開資料源，不需要帳號或金鑰，實查上市、上櫃、ETF 和美股都有資料。盤中即時性還沒有驗證。',
      },
    ],
  },
  {
    slug: 'interactive-wedding-invitation-dodge-button',
    title: '互動婚禮邀請函怎麼做？爆紅逃跑按鈕喜帖拆解，20 KB 單檔版實測',
    metaDescription:
      '互動婚禮邀請函怎麼做？拆解 8.5 萬讚逃跑按鈕喜帖 Reel，做成 20 KB 單檔網站，連結即設定、免後端，附彈簧閃躲程式碼與實測限制。',
    excerpt:
      'yeye_wan 那支 8.5 萬讚的惡搞喜帖 Reel，「不要」按鈕會逃跑、賓客會被判不合格，片尾在介紹建站工具。我用同類機制做了原創的單檔 20 KB 網站，補上婉拒、正式喜帖、行事曆與回覆，連結即設定、免後端——能直接玩，但回覆不會自動集中，連結也沒加密。',
    category: '工程實作',
    tags: ['互動婚禮邀請函', '電子喜帖', 'Vibe Coding', '逃跑按鈕', 'Instagram Reels', 'Capafy', 'Claude Code'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: '互動婚禮邀請函一定要會寫程式嗎？',
        a: '不用。填資料直接用製作頁就能產生連結；想換題目可以請 coding agent 改，改完要自己實測一輪。',
      },
      {
        q: '影片裡的 Picova 可以做到一樣的效果嗎？',
        a: '我沒有實際用過 Picova，無法比較。影片只展示了成果，我也查不到它的獨立資料。',
      },
      {
        q: '賓客的回覆存在哪裡？',
        a: '這個版本不存任何回覆。頁面組出一段文字，由賓客傳給新人；要集中統計，得另外接表單或試算表。',
      },
      {
        q: '專屬連結安全嗎？',
        a: '資料不經過站台主機，但連結本身沒有加密，拿到連結的人都解得出日期和地址，只適合發給你願意讓對方知道場地的人。',
      },
    ],
    featured: false,
  },
  {
    slug: 'openart-nursery-rhyme-shorts-557-per-day',
    title: 'OpenArt 童謠 Shorts 日賺 557 美元可信嗎？回推每天要 1,114 萬次觀看，再用本機 ComfyUI 跑一次',
    metaDescription:
      'OpenArt 童謠 Shorts 日賺 557 美元可信嗎？用兒童 Shorts RPM 回推每天要 1,114 萬次觀看起跳，對照 YouTube 政策，再用 RTX 4070 本機 21 分鐘做出 20 秒試片。',
    excerpt:
      'Andre Creates 的 22 秒 Reel 教人抄兒童頻道、用 ChatGPT 寫童謠、貼進 OpenArt 生成，字幕寫日賺 557 美元，全片卻沒有收益畫面，網址列還帶著 influencer 追蹤參數。用公開 RPM 回推每天要 1,114 萬次觀看起跳；我用本機 ComfyUI 21 分鐘重走流程，影片做得出來，賺錢的部分沒有證據。',
    category: 'AI 工具',
    tags: ['OpenArt', 'OpenArt Director', 'AI 童謠', 'YouTube Shorts', 'YouTube 營利', 'ComfyUI', 'Wan2.2'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'OpenArt 童謠 Shorts 真的能日賺 557 美元嗎？',
        a: '影片沒有提供收益畫面，無法確認。依第三方統計的兒童 Shorts RPM 回推，需要每天 1,114 萬到 2,785 萬次觀看，新頻道很難靠這套流程在短期達成。',
      },
      {
        q: '用 AI 做兒童影片可以開啟 YouTube 營利嗎？',
        a: '可以，YouTube 條款允許用 AI 呈現自己發想的角色和故事。看起來像模板量產或重複的內容不能營利，複製他人內容也會被排除。',
      },
      {
        q: 'OpenArt Director 要多少錢？',
        a: '2026-11-08 官方價格頁顯示 Starter 13 美元（原價 14 美元劃掉），4,000 點，各方案都含 Director 使用權。說明頁沒有列出 Director 消耗多少點數，實際能做幾支要自己試算。',
      },
      {
        q: '沒有 OpenArt 也能做 AI 童謠影片嗎？',
        a: '可以。我用 RTX 4070 跑本機 ComfyUI 的 Wan2.2，約 21 分鐘做出 20 秒四鏡畫面。配音和配樂要另外處理，我的試片還沒有做這一段。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-kids-cartoon-youtube-income-reel-test',
    title: 'AI 兒童卡通 YouTube 賺錢可信嗎？拆解 14,594 美元收益 Reel，再用本機 ComfyUI 做一支 15 秒試片',
    metaDescription:
      'AI 兒童卡通 YouTube 賺錢教學值得照做嗎？逐格拆解 14,594 美元收益 Reel，對照官方營利條款，再用 RTX 4070 跑 ComfyUI 26 分鐘做出試片，附參數與限制。',
    excerpt:
      'JaseCreates 的 12.77 秒 Reel 把 AI 兒童卡通講成「AI 想點子、Seedance 2.5 生成、秀出 14,594 美元收益」的副業，但收益畫面看不到頻道名稱，當證據的 7,100 萬觀看影片還早於模型推出。我用本機 ComfyUI 花 26 分鐘照做一次，15 秒試片做得出來，量產賺錢的部分證據不足。',
    category: 'AI 工具',
    tags: ['AI 兒童卡通', 'YouTube 營利', 'Seedance 2.5', 'Picsart', 'ComfyUI', 'Wan2.2', 'AI 影片'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'AI 做的兒童卡通可以在 YouTube 營利嗎？',
        a: '可以，YouTube 官方條款允許用自動化工具輔助，但成品要呈現創作者自己的構想。用通用模板做出量產印象的 AI 內容會被排除，主打低品質兒童內容的頻道可能被停止合作夥伴資格。',
      },
      {
        q: '14,594 美元的收益截圖是真的嗎？',
        a: '我無法判斷真假。畫面裁掉了頻道名稱和對應影片，也看不到統計區間，只能確定這張截圖不足以證明收益來自片中的做法。',
      },
      {
        q: '用 RTX 4070 做 AI 兒童卡通要多久？',
        a: '我的 15 秒三鏡試片全程 26 分鐘，含查資料，每個 5 秒動態鏡頭平均 286 秒。3 分鐘影片約 36 鏡，光動態生成估計要 2.9 小時，重生和挑片另計。',
      },
      {
        q: 'Seedance 2.5 真的能輸出 4K 嗎？',
        a: 'Reel 字幕寫 4k，但 Picsart 的 Seedance 2.5 頁面在 2026-11-08 寫的是 480p 草稿、1080p 成品，整頁沒有提到 4K。我沒有付費實測這個模型。',
      },
    ],
    featured: false,
  },
  {
    slug: 'academic-humanizer-claude-skill-test',
    title: 'Academic Humanizer 實測：Nature 報導的論文去 AI 味 Claude skill，三組對照看誰會亂編',
    metaDescription:
      'Academic Humanizer 是專改 AI 輔助論文與計畫書的 Claude skill。三組中英文對照：AI 套話 29 降到 1，只叫模型去 AI 味會多編 9 處說法，加一句不准新增又留著誇大，附指令與限制。',
    excerpt:
      'Academic Humanizer 是 MorphMind 團隊開源的 Claude skill（MIT），用一份 261 行的 SKILL.md 改寫 AI 輔助的論文和 NSF、NIH 計畫書，Nature 在 2026 年 7 月報導過。我用 Sonnet 跑三組對照，AI 套話一句 prompt 也清得掉，它多的價值在刪掉沒證據的主張、列出作者要補的 6 條——樣本小，只看方向。',
    category: 'AI 工具',
    tags: ['Academic Humanizer', 'Claude Skill', '論文寫作', '去 AI 味', 'Claude Code', 'AI 學術寫作'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'Academic Humanizer 能躲過 AI 偵測器嗎？',
        a: '我沒有測第三方 AI 偵測器，只用自己寫的 regex 數 AI 套話，所以無法回答。它的 README 寫明不是設計來規避 AI 偵測，使用後仍要依投稿場地規定揭露 AI 協助。',
      },
      {
        q: '自己下一句「幫我去 AI 味」夠用嗎？',
        a: '清套話夠用，我的測試兩邊都從 29 降到 1。差別在內容：那一句會補出原文沒有的機制和實驗設定。加上「不准新增事實」後捏造明顯變少，但沒證據的誇大會留著。',
      },
      {
        q: 'Academic Humanizer 可以用在中文論文嗎？',
        a: '可以跑，我的中文段落 AI 套話從 27 降到 2，數字和引用沒有變動。不過它的規則是英文寫的，中文特有的套話沒有專門規則，「據我們所知」就留了下來。',
      },
      {
        q: '改完的稿子可以直接投稿嗎？',
        a: '不行。它會留下待填空格，並列出作者要補的項目，例如 37% 的比較基準。這些要作者用自己的實驗資料補上，也要再核對全文。',
      },
    ],
    featured: false,
  },
  {
    slug: 'personal-knowledge-base-para-code-line-tasks',
    title: '個人知識庫怎麼建、怎麼用？CODE 四步、PARA 與卡片盒，加上 196 筆 LINE 交辦整理成 7 類的實測',
    metaDescription:
      '個人知識庫照 CODE 四步建：收集、整理、提煉、產出，整理可用 PARA 或卡片盒。實測把 196 筆 LINE 交辦串成 92 條任務鏈、分成固定 7 類，附串鏈程式、分類表與限制。',
    excerpt:
      '個人知識庫是寫給未來自己的筆記系統，照 Tiago Forte 的 CODE 四步建，整理時用 PARA 按行動性分四格，或用卡片盒一張卡一個想法。我把 2026-10-22 到 11-08 的 196 筆 LINE 交辦串成 92 條任務鏈、分成固定 7 類，關鍵字規則跑完仍有 25 條鏈要人工改判——規則適合當第一輪，不能直接當結果。',
    category: 'AI 教學',
    tags: ['個人知識庫', '第二大腦', 'PARA', 'CODE', 'Zettelkasten', '卡片盒', 'Claude Code', 'LINE'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: '個人知識庫要用什麼工具？',
        a: '工具不是重點，Obsidian、Notion、甚至一個 markdown 資料夾都可以。先決定收件匣放哪、每週什麼時候清，再挑順手的工具。需要雙向連結（卡片盒做法）時，Obsidian 的 [[頁名]] 最直接。',
      },
      {
        q: 'PARA 和卡片盒要選哪一個？',
        a: '筆記主要服務手上的工作就用 PARA，按專案、領域、資源、封存四格放；主要服務思考和寫作就用卡片盒，一張卡一個想法、靠連結找到彼此。兩者可以疊用：PARA 管資料夾，卡片盒的連結寫在內容裡。',
      },
      {
        q: '分類要分幾類才好？',
        a: '我的實測用固定 7 類，判讀時由上往下、第一個符合的為準。類別少，新資料進來時判讀穩定、舊資料找得到；代價是邊界案例要歸到最接近的一類。',
      },
      {
        q: '用 AI 自動分類準嗎？',
        a: '我用關鍵字規則先分 92 條任務鏈，逐條人工檢查後有 25 條要改判，約 27%。規則或 AI 適合跑第一輪，改判結果要存成一份 override 檔，重跑時一起套用。',
      },
    ],
    featured: false,
  },
  {
    slug: 'vork-agent-3d-vfx-engine-rtx-4070',
    title: 'vork 實測：RTX 4070 跑 AI 3D 特效，改色重算 32 秒',
    metaDescription: 'vork 是給 AI Agent 用的無介面 3D 特效引擎。實測在 RTX 4070 迭代 5 版場景、把 CG 合進實拍，540p 改色重算 32 秒，附安裝指令、授權範圍與實際限制。',
    excerpt: 'vork 是 Nullframe 在 2026 年 11 月放出的無介面 3D／VFX 引擎，用 Rust 和 Slang 寫，agent 寫場景檔、算圖、看圖、再修改，授權是原始碼可見而非開源。我在 RTX 4070 跑通 5 版迭代與實拍合成，540p 五秒片改色重算 32 秒，追蹤誤差平均 0.33 像素——適合程式化片頭與產品動畫，倒影與大場景還到不了電影級。',
    category: 'AI 工具',
    tags: ['vork', 'AI Agent', '3D 引擎', 'VFX', 'Claude Code', 'RTX 4070', 'Slang'],
    publishDate: '2026-11-08',
    faqItems: [
      {
        q: 'vork 是開源軟體嗎？',
        a: '不是。LICENSE 明寫 source-available、It is not open source。研究預覽期可免費使用與修改自用，但不可散布修改版，也不可做成讓別人送件算圖的託管服務。',
      },
      {
        q: 'vork 做出來的影片可以商用嗎？',
        a: '目前版本的授權允許商業使用，也寫明不主張你用它做出的場景、程式與媒體權利，替客戶算圖交片不算託管服務。授權只涵蓋該版本，之後的版本可能改成付費條款；素材仍要各自遵守原授權。',
      },
      {
        q: 'vork 需要什麼 GPU？',
        a: '需要 Apple Silicon 或近代支援硬體光追的 NVIDIA GPU；A100、H100、H200 這類沒有 RT 的 GPU 不支援。我的實測環境是 RTX 4070 12GB。',
      },
      {
        q: 'vork 跟生成式 AI 影片差在哪？',
        a: 'vork 的物體、攝影機和材質都是明確數值，改一個參數重算，其他部分不會變。我把兩個材質的發光色換掉後，第 60 幀只有 3.65% 像素變化，實拍背景不動。代價是畫面要靠場景與素材做出來，不是打一句話就有。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-giant-animal-video-wan22-rtx-4070',
    title: 'AI 巨大動物影片怎麼做？3 種提示實測，構圖最有效',
    metaDescription: 'AI 巨大動物影片怎麼做？RTX 4070 跑 Wan2.2 實測 3 種提示，220 秒出片。巨大感靠構圖比形容詞有效，附提示全文、耗時、限制與 Higgsfield 分潤條款。',
    excerpt: 'Daon&Lui 的巨大貓地鐵 Reel 拿到 18.2 萬讚，是帳號粉絲數的 3.4 倍，我在 RTX 4070 用 ComfyUI 跑 Wan2.2 做了原創的列車長帽巨兔。5 秒影片 220 秒算完，「畫面裝不下」的構圖比描述身高有效得多——可以當試片，480p、無聲，離上架還差放大和音效。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'Higgsfield', 'RTX 4070', 'Instagram Reels'],
    publishDate: '2026-11-09',
    faqItems: [
      {
        q: 'RTX 4070 12GB 跑得動 Wan2.2 影片嗎？',
        a: '可以。我用 i2v 14B 的 fp8 模型搭 lightx2v 4 步 LoRA，輸出 480×832、81 幀、5.06 秒，影片生成 220 秒；首幀用 ti2v 5B 出圖，每張 30–40 秒。',
      },
      {
        q: 'AI 為什麼畫不出夠巨大的動物？',
        a: '我的實測中，提示寫 as tall as a subway train 只做出約半人高的兔子。寫明相對比例會變大，但臉看不清楚；改成「畫面裝不下」並把路人放在背景當尺度參照，效果最好。',
      },
      {
        q: 'Higgsfield 聯盟計畫抽成多少？',
        a: '官方頁寫最高為方案價格的 25%，依帶來的營收提升，期間最長 12 個月，含續訂和升級；官方頁沒有列出各級比例。Daon&Lui 實際的分潤比例查不到。',
      },
      {
        q: '可以直接照做別人的巨大貓影片嗎？',
        a: '建議只借「巨大動物＋日常場景＋路人無感」的格式，角色和造型自己設計。我的試片換成戴列車長帽的白兔，沒有使用原帳號的貓、青蛙帽或畫面。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-ui-prompt-modal-popover-toast',
    title: 'AI 做介面別只說「彈窗」：36 頁實測 Modal、Popover、Toast 寫法',
    metaDescription:
      '叫 AI 做介面只說「跳出視窗」，Claude 36 頁只做對 21 項，頭像和提示都變整頁 Modal。寫元件名或白話描述行為都 36/36，附提示詞範本。',
    excerpt:
      '叫 AI 做介面只說「彈窗」，它要在 Modal、Popover、Tooltip、Toast 四種元件裡猜；我用同一個待辦頁讓 Claude 三個模型生成 36 頁，以 Playwright 實際點擊判分。只說「跳出視窗」對 21/36，寫元件名或白話描述行為都 36/36——講清楚擋不擋頁面、何時消失才是關鍵。',
    category: 'AI 教學',
    tags: ['提示詞', 'UI 元件', 'Modal', 'Popover', 'Tooltip', 'Toast', 'Claude', 'Playwright'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'Modal、Popover、Tooltip、Toast 差在哪？',
        a: 'Modal 會擋住整頁，要先按確認或取消才能回去；Popover 點擊後貼在元素旁邊出現，裡面可以放按鈕；Tooltip 通常滑過出現、只放說明文字；Toast 像通知，浮在角落幾秒後自己消失。',
      },
      {
        q: '只跟 AI 說「跳出視窗」會怎樣？',
        a: '我的實測中，Claude 三個模型共 9 頁，點頭像的資訊卡只有 2 頁做成 Popover，「已新增」提示只有 1 頁做成 Toast，其餘都做成整頁變暗的 Modal。刪除確認和滑過說明則 9 頁全對。',
      },
      {
        q: '不知道元件名稱，提示詞要怎麼寫？',
        a: '用白話描述行為也可以，我的實測是 36/36。每個跳出來的東西講清楚三件事：會不會擋住頁面、出現在哪裡、怎麼消失。',
      },
      {
        q: '學會 UI 元件名稱，用 AI 做前端真的能強十倍嗎？',
        a: '這是 Andrew Gao 在 X 的說法，我沒有找到支撐「十倍」的實驗。我的 36 頁實測只能說明：模糊寫法會被預設成 Modal，指名元件或描述行為能避免這個錯。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-3d-game-sumiro-video2game',
    title: 'AI 做 3D 遊戲怎麼做？拆解 Sumiro 24 小時流程，我照做一款水墨跳台',
    metaDescription:
      'Sumiro 先生 AI 參考影片、再讓 Claude 照影片做 3D 遊戲。我用 RTX 4070 跑 Wan2.2 生影片 110 秒、寫單檔 Three.js 遊戲，11 項測試全過，附流程、程式與差距分析。',
    excerpt:
      'Sumiro 是作者自稱 24 小時、主要靠 Claude Opus 5.5 寫成的水墨 3D 跳台遊戲，做法來自開源的 Video2Game skill：先生一支 AI 影片當設計稿，再讓 agent 照著做。我用本機 RTX 4070 照做一款《燈靈渡海》，參考影片 110 秒、正式站 11 項測試全過——配色和元素對了，角色與質感要靠圖轉 3D 才補得上。',
    category: '工程實作',
    tags: ['AI 做遊戲', 'Three.js', 'Claude Code', 'Video2Game', 'Sumiro', 'Wan2.2', 'ComfyUI', 'Verlet 布料'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'Sumiro 真的是 24 小時做完的嗎？',
        a: '這是作者自己在 X 和 GitHub README 的說法，沒有第三方能驗證。README 寫的流程是生參考影片、Blender 重建場景、GPT Image 加 Tripo 做角色、每關最多 8 張概念圖，再讓 Claude Code agent 反覆修 bug。',
      },
      {
        q: 'Video2Game 要花多少錢？',
        a: 'skill 本身是 MIT 開源免費，但素材要透過 fal 生成。作者 31 款範例共 1,013 次 fal 呼叫、202 美元，平均每款約 6 美元，最便宜 0.79 美元、最貴 15.48 美元。',
      },
      {
        q: '不付費能照這套流程做 3D 遊戲嗎？',
        a: '可以做到一部分。我用本機 ComfyUI 的 Wan2.2 ti2v 5B 生參考影片（RTX 4070 跑 110 秒），再讓 Claude Code 寫單檔 Three.js 遊戲。配色、石柱、紅圍巾都照影片做出來了，但角色和水墨質感少了圖轉 3D 那一步，看起來是程式幾何體。',
      },
      {
        q: '可以拿 Sumiro 的素材或程式碼來改嗎？',
        a: '不行。Sumiro 的 GitHub repo 沒有授權條款，只能玩和閱讀。要參考做法可以用 Video2Game，它是 MIT 授權，範例遊戲的程式碼也公開。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-mcp-ai-video-higgsfield-local-wan22',
    title: 'Claude 接 MCP 做 AI 影片：Higgsfield 真的無限免費嗎？我用本機 Wan2.2 做了免費版',
    metaDescription:
      'Higgsfield MCP 讓 Claude 直接叫 Kling、Veo 出片，但官方寫明 MCP 一律扣 credits。我用 157 行 Python 接本機 ComfyUI Wan2.2，Claude Code 99 秒出一支 9:16 短片，影片 0 credits。',
    excerpt:
      'Higgsfield MCP 是一個 hosted MCP server，接進 Claude 後能直接叫 Kling、Veo、Seedance 生影片；IG 業配說的「3 天免費、無限使用」只適用網頁手動生成，MCP 官方寫明一律扣 credits。我照同樣形狀寫了本機版接 ComfyUI Wan2.2，Claude Code 一支 2 秒短片 99 秒、0.66 美元、影片 0 credits——畫質只到草稿等級。',
    category: 'AI 工具',
    tags: ['Higgsfield MCP', 'Claude Code', 'MCP server', 'AI 影片', 'Wan2.2', 'ComfyUI', 'FastMCP', 'RTX 4070'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'Higgsfield MCP 接 Claude 真的可以無限免費做影片嗎？',
        a: '不行。Higgsfield 官方說明頁寫明透過 MCP 生成的內容不論方案一律扣 credits，「Unlimited access and free generations」只適用在 higgsfield.ai 網頁上手動生成。第三方整理指出連 MCP 會拿到 3 天、100 credits 的試用。',
      },
      {
        q: 'Higgsfield MCP 怎麼接到 Claude？',
        a: '在 Claude 的 Settings → Connectors 新增 custom connector，網址填 https://mcp.higgsfield.ai/mcp，再用 Higgsfield 帳號 OAuth 登入，不需要 API key。官方建議 Claude Code 與 Codex 改用 Higgsfield CLI 加 skills。',
      },
      {
        q: '不付費能讓 Claude 自己做 AI 影片嗎？',
        a: '可以，前提是有本機顯卡。我用 Python FastMCP 寫了 157 行的 MCP server 接 ComfyUI 的 Wan2.2 TI2V 5B，Claude Code 會自己寫 prompt、送任務、等完成。RTX 4070 上一支 2 秒 9:16 短片全程 99 秒，Claude 費用 0.66 美元，影片不花 credits，畫質到草稿等級。',
      },
      {
        q: '影片類 MCP server 為什麼要有 wait_for_job 這種阻塞工具？',
        a: '影片要跑一分半以上，只給查詢工具的話 Claude 會一輪一輪回來輪詢，每輪都是一次模型呼叫。我加了在 server 端每 5 秒輪詢、上限 540 秒的 wait_for_job 後，工具呼叫從 5 次以上降到 2 次，費用從 0.96 降到 0.66 美元。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-remotion-kinetic-typography',
    title: 'Claude Code 加 Remotion 做文字動畫：不寫程式，一段中文 5 分鐘出片',
    metaDescription:
      'Claude Code 裝 Remotion 官方 Agent Skills，只給中文描述就寫出 276 行 TSX 並輸出 MP4。我實測五步流程：5 分 18 秒、US$1.66，6 項效果全做到，附描述範本與授權限制。',
    excerpt:
      'Remotion 是用 React 寫影片的框架，裝上官方 Agent Skills 後，Claude Code 能把一段中文畫面描述寫成程式並渲染成 MP4。我照 IG 上的 Reel 教學實測：第一版 5 分 18 秒、US$1.66，壓扁回彈、選取框、逐字出現 6 項全對——程式一次跑通，構圖還是要人看過再下一句修改。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Remotion', 'Agent Skills', '文字動畫', 'Kinetic Typography', '程式化影片', 'React'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: '用 Claude Code 加 Remotion 做動畫，真的不用會寫程式嗎？',
        a: '不用寫 React，但要會開終端機：先裝 Node.js 與 Claude Code，再用 npm 裝 Remotion、用 npx remotion skills add 裝官方 skill。之後只要用中文描述畫面，程式由 Claude 寫。我實測一段 6 項要求的描述，第一版就全部做到。',
      },
      {
        q: 'Remotion Agent Skills 怎麼安裝？',
        a: '在 Remotion 專案資料夾執行 npx remotion skills add，會把 13 個 skill 裝進 .agents/skills，並把 .claude/skills 建成指向它的 symlink。官方文件也列出 npx skills add remotion-dev/skills 與 gh skill install remotion-dev/skills 兩種裝法。',
      },
      {
        q: 'Claude Code 做一支 Remotion 動畫要花多少錢？',
        a: '我用 Claude Opus 5.5 以 API 牌價計算，6 秒直式文字動畫第一版 24 回合、5 分 18 秒、US$1.66；接續對話下一句修改，JSON 累計 US$2.32，推算這一句約 US$0.66。',
      },
      {
        q: 'Remotion 可以免費商用嗎？',
        a: '個人、非營利組織、員工 3 人以下的營利公司可以免費使用，包含商業用途。超過 3 人的營利公司要購買 Company License。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-animation-effects-hyperframes-catalog',
    title: 'Claude 動畫特效包是什麼？HyperFrames 448 個現成積木實測，手寫 4 種與套用 1 種的差別',
    metaDescription:
      'IG 上「600 種 Claude 動畫特效」的做法：Claude 寫 HTML 與 GSAP，再逐格渲染成 MP4。實測 HyperFrames 448 個開源積木，hyperframes add 1.6 秒裝好霓虹字卡，對照手寫光刃片頭、金屬徽章、霓虹章節。',
    excerpt:
      'IG 上「30 種 Claude 動畫特效、整套 600 多種」的特效包，原理是 Claude 寫 HTML 加 GSAP 動畫、再逐格截圖編成 MP4，HeyGen 開源的 HyperFrames 就內建 448 個這類積木。我手寫 4 種特效第一輪被 check 擋下 3 個錯誤，套用現成霓虹字卡 1.6 秒裝好、0 錯誤——通用字卡先查積木庫，頻道片頭再叫 Claude 寫。',
    category: 'AI 工具',
    tags: ['HyperFrames', 'Claude Code', '動畫特效', 'GSAP', '程式化影片', '下三分之一字卡', 'HeyGen'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'HyperFrames 的積木要錢嗎？',
        a: '我這次用 hyperframes add 裝的 lt-neon-border 和 count-up 都來自官方 registry，本機渲染不用付費，框架本體是 Apache-2.0。部分 webgpu 著色器積木（例如 liquid-metal、chrome-orb）的描述寫明來自 shaders.com 的 Shaders library（MIT），用之前看一下各自的描述。',
      },
      {
        q: 'HyperFrames 積木可以用在直式 Shorts 嗎？',
        a: '可以，但大部分積木是 1920×1080 設計的。catalog --tag vertical 只回傳 13 個直式積木，多數是對話框、通知這類介面模擬。我的直式片頭是叫 Claude 自己寫的。',
      },
      {
        q: '為什麼不直接叫 Claude 寫，還要查積木庫？',
        a: '通用元件寫過的人已經處理好細節，例如 lt-neon-border 的三層光暈和轉角銜接。叫 Claude 從零寫也做得出來，但要多來回幾次，我手寫 4 種特效時第一輪 check 就有 3 個 error。',
      },
      {
        q: '用 hyperframes add 裝進來的積木可以改嗎？',
        a: '可以。積木是整份 HTML 複製到 compositions/ 底下，直接改就好。之後再對同一個積木執行 add，CLI 預設會保留你改過的檔案，要加 --force 才會用 registry 的版本覆蓋。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-video-camera-movement-terms-wan22-test',
    title: 'AI 影片運鏡術語有用嗎？Wan2.2 實測 6 支：dolly in 照做、orbit 失敗（附 24 種中英對照）',
    metaDescription:
      'AI 影片 prompt 寫「拍得好看」鏡頭不會動，寫 dolly in 才會推近。本機 Wan2.2 5B 同場景同 seed 實測 6 種運鏡並用 OpenCV 量移動量，附 MiniMax 官方 15 個方括號運鏡指令與 24 種鏡頭運動中英對照表。',
    excerpt:
      'Threads 上「AI 聽得懂術語，聽不懂感覺」的 24 種運鏡速查表，我拿本機 Wan2.2 TI2V 5B 同場景、同 seed 只換運鏡一句，產 6 支片再用 OpenCV 量鏡頭實際移動量。寫「拍得好看」累計縮放 ×1.00 完全不動，dolly in 推近 ×1.15 照做，orbit、crane up 都沒做到——術語有效，但小模型只穩定聽懂最基本的推軌。',
    category: 'AI 工具',
    tags: ['AI 影片', '運鏡', 'Wan2.2', 'ComfyUI', 'MiniMax Hailuo', 'Seedance', 'prompt', '鏡頭語言'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'AI 影片 prompt 用中文寫運鏡可以嗎？',
        a: '這次我只測了英文寫法。MiniMax 官方的方括號指令全是英文，例如 [Push in]；運鏡術語本身也是英文最統一，建議運鏡那一句用英文寫。',
      },
      {
        q: 'Dolly in 跟 zoom in 差在哪？',
        a: 'Dolly in 是攝影機整台往前移，前景和背景的相對位置會改變；zoom in 是攝影機不動、焦段變長，畫面像整張被放大。MiniMax 的指令把兩者分開：[Push in] 和 [Zoom in]。',
      },
      {
        q: '為什麼 orbit 在小模型上做不出來？',
        a: '繞行時模型要生出主角原本看不到的側面和背面，還要讓背景跟著轉，需要較強的 3D 一致性。我這次用 Wan2.2 5B 只得到背影加微推，水平位移 12 px。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-avatar-follow-cursor-wan22',
    title: '會跟著游標轉頭的 AI 頭像怎麼做？拆解 wayturn.dev 的 21 張圖狀態機，再用 Wan2.2 影片抽格重做',
    metaDescription:
      'wayturn.dev 會盯著滑鼠轉頭的頭像，原理是 21 張表情圖加 atan2 八方向狀態機。我改用本機 Wan2.2 I2V 從同一張定裝照生 6 支短片、抽 95 格，做成 1.5 MB 單一 HTML，附 prompt、程式與 3 個實際踩坑。',
    excerpt:
      'Threads 爆紅的 wayturn.dev 首頁頭像會跟著游標轉頭、眨眼、點了做表情，拆開前端程式是 21 張表情圖加一個 atan2 分 8 方向的狀態機。我改用本機 Wan2.2 從同一張定裝照生 6 支短片抽 95 格重做——轉頭變連續、不用 WebGL，但左右 prompt 會轉同一側、每支片自帶一次眨眼要先處理。',
    category: '工程實作',
    tags: ['AI 頭像', '互動網頁', 'Wan2.2', 'ComfyUI', 'MotionSites', '狀態機', 'canvas', 'Claude skill'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: '可以用自己的照片做會跟著游標轉頭的頭像嗎？',
        a: '可以，把第一步的定裝照換成自己的照片當 Wan2.2 I2V 的起始圖即可。成品會放上公開網站，用真人照片前先確定本人同意；我這次用的是生成出來的虛構人物。',
      },
      {
        q: '一定要用 Wan2.2 14B 嗎？',
        a: '我只測了 14B 加 lightx2v 4 步 LoRA 的組合，480×480、33 格在 RTX 4070 12GB 上可以跑。5B 只拿來生定裝照，沒拿來生轉頭短片，所以不能保證 5B 的轉頭一樣穩。',
      },
      {
        q: '單檔 1.5 MB 會不會太大？',
        a: '這是 95 張 400px JPEG 全部 base64 內嵌的結果，好處是單一檔案到哪都能跑。放進正式網站可以改成外部 webp 檔，手機只載入正面與四個方向的少數幾格。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-voiceover-animation-short-6-steps',
    title: 'Claude 做動畫 6 步實跑：23 秒配音直式短片，鏡頭跟著配音秒數切、自檢 6 輪才過',
    metaDescription:
      '照 IG「用 Claude 做動畫」6 步實跑：edge-tts 配音抓每句秒數、HyperFrames 逐鏡對齊、check 自檢 6 輪，36 秒渲染出 23 秒直式短片，附程式與踩坑。',
    excerpt:
      'IG 上「我用 Claude 做動畫，6 個步驟全部給你」要留言才拿得到指令，我照公開的 6 步自己補上工具：Claude Code 寫程式、edge-tts 配音、HyperFrames 渲染、ComfyUI 生角色，做出 23 秒 1080×1920 的配音短片。關鍵是配音時抓每句秒數當鏡頭切點——check 自檢 6 輪擋下字型、對比、影片層級錯誤，但字幕斷字還是要人眼看。',
    category: 'AI 工具',
    tags: ['Claude Code', 'HyperFrames', 'AI 動畫', 'edge-tts', 'ComfyUI', 'Wan2.2', '短影音', 'GSAP'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: '不留言拿原作者的指令，也做得出來嗎？',
        a: '可以。我照貼文公開的 6 步自己挑工具：HyperFrames 渲染、edge-tts 配音、ComfyUI 生角色圖，從開資料夾到成片約 15 分鐘。原作者實際用哪套框架貼文沒寫，我的組合只是其中一種做法。',
      },
      {
        q: '一定要裝 ComfyUI 嗎？',
        a: '不用。ComfyUI 在這套流程裡只負責角色參考圖和 2 秒揮手動作，換成手繪或圖庫素材，配音、逐鏡合成、check 和渲染都照常跑。',
      },
      {
        q: '配音可以換成自己的聲音嗎？',
        a: '可以，但要另外拿到每句的起訖秒數。edge-tts 會直接送出句子邊界事件；自己錄音的話，要用語音辨識（例如 faster-whisper）產生逐句時間軸，再餵給 build_comp.py。這個我這次沒有實測。',
      },
      {
        q: 'hyperframes check 全過，影片就沒問題了嗎？',
        a: '不一定。check 管字型、對比、版面、時間軸和音軌，我的第一版 check 已通過，字幕仍把「抓出」拆成兩行，是看截圖才發現的。渲染後抽幾格截圖檢查，是 check 之外必要的一步。',
      },
    ],
    featured: false,
  },
  {
    slug: 'openviking-agent-memory-test',
    title: 'OpenViking 實測：火山引擎開源的 AI Agent 記憶資料庫，本機跑通 RAG、跨 session 記憶與記憶改寫',
    metaDescription:
      'OpenViking v0.5.4 本機實測：4 份文件 3 題檢索全中、對話自動抽記憶、新偏好改寫成 version 2。附 gpt-4o-mini max_tokens 400 錯誤與摘要變簡體的修法。',
    excerpt:
      'OpenViking 是火山引擎開源（AGPL-3.0、4.2 萬星）的 AI Agent 上下文資料庫，把知識文件、對話記憶、技能放進同一個 viking:// 檔案系統，每層目錄自動生成摘要讓 agent 先看再讀。我在 Windows 裝 v0.5.4 實測，檢索、跨 session 回想、衝突時改寫記憶都跑通——但用 gpt-4o-mini 要先補 max_tokens，摘要也要指定 zh-TW 才不會變簡體。',
    category: 'AI 工具',
    tags: ['OpenViking', 'AI Agent', 'Agent 記憶', 'RAG', '上下文資料庫', '火山引擎', 'OpenAI'],
    publishDate: '2026-11-10',
    faqItems: [
      {
        q: 'OpenViking 跟一般向量資料庫差在哪？',
        a: '它把知識、記憶、技能都放在 viking:// 檔案系統，每層目錄自動生成一句摘要（L0）和導覽頁（L1），agent 先看摘要再決定要不要讀原文（L2）。記憶是 Markdown 檔，人可以直接打開修改。',
      },
      {
        q: '用 gpt-4o-mini 記憶萃取出現 max_tokens is too large 怎麼辦？',
        a: '記憶萃取的預設輸出上限是 32768，gpt-4o-mini 最多 16384。在 ov.conf 的 vlm 區塊加上 "max_tokens": 16000，重啟 server 後再 commit 就會成功，我實測重試 16.6 秒完成。',
      },
      {
        q: 'OpenViking 的摘要為什麼是簡體中文？',
        a: '語言偵測的中文候選只有 zh-CN，繁體文件也會被判成簡體。在 ov.conf 最外層設 "output_language_override": "zh-TW"，我重匯後摘要變成繁體字，但用詞仍偏對岸。',
      },
      {
        q: 'Windows 能裝 OpenViking 嗎？',
        a: '官方一鍵安裝腳本要 macOS 或 Linux。Windows 可以用 pip 安裝 openviking 套件直接起 openviking-server，我實測 v0.5.4 在 Windows 11 加 Python 3.11 可以跑；官方另有桌面版。',
      },
    ],
    featured: false,
  },
  {
    slug: 'one-button-game-simulated-player-test',
    title: '單鍵遊戲難度怎麼測？只改玩家假設，分數就差 7 倍',
    metaDescription:
      '用模擬玩家測單鍵遊戲難度：固定種子跑 200 局，只改按鍵誤差，中位數就從 11 分變 80 分。附完整掃描表、Node 測試程式，以及這套模擬回答不了的事。',
    excerpt:
      '「叭！機車瀑布」是我看完 Mr.Rawwww 把牧場糗片做成單鍵遊戲的 Reel 後，借公式做的台灣題材單檔 HTML 遊戲，用 Node 模擬玩家各跑 200 局調難度。同一組關卡只改按鍵誤差，中位數就從 11 分變 80 分——模擬能抓難度曲線壞掉，回答不了好不好玩，這款目前也還沒有真人試玩資料。',
    category: '工程實作',
    tags: ['單鍵遊戲', '遊戲難度', '模擬玩家', 'HTML5 遊戲', 'Playwright', 'Instagram Reel'],
    publishDate: '2026-11-11',
    faqItems: [
      {
        q: '單鍵遊戲的難度要調哪些參數？',
        a: '我調四條曲線：車速、時間窗、倒數和陷阱縫，每 4 條車流升一級。時間窗用秒定義再換算成車縫長度，車速變快時縫會自動拉長，速度和按鍵餘裕才能分開調。',
      },
      {
        q: '模擬玩家可以取代真人試玩嗎？',
        a: '不行。它適合抓難度曲線壞掉的情況，例如不操作也有分、亂點追上人類模型、人類模型打到封頂。按鍵誤差和瞄準策略都是我假設的，分數不能當成真人表現，好不好玩要找真人玩。',
      },
      {
        q: '為什麼調時間窗有時完全沒效果？',
        a: '要看玩家模型。瞄準餘裕 8px 的模型一有縫就按，衰減係數從 1 改到 0.75 分數都在 27 到 30 分；餘裕 40px 的模型會等大縫，同樣的改動讓中位數從 325 分掉到 17 分。',
      },
      {
        q: '自己的小遊戲要怎麼做模擬測試？',
        a: '把遊戲邏輯寫成不碰 DOM 的純函式，時間用固定步長、亂數帶種子，就能在 Node 裡重跑。先寫不操作、亂點、完美玩家三種策略，再加人類模型，並同時掃按鍵誤差和瞄準策略。',
      },
    ],
    featured: false,
  },
  {
    slug: 'blender-mcp-claude-dusk-station',
    title: 'Blender MCP 實測：讓 Claude 在 Blender 蓋黃昏日本車站，看圖自己修掉 3 個錯',
    metaDescription:
      'Blender MCP 安裝與實測：一行 uvx 指令接上 Claude，先灰模、三角度檢查再打光，209 個物件的黃昏車站，附窗戶不亮的除錯過程與安全設定。',
    excerpt:
      'Blender MCP 是 3.4 萬星的 MIT 開源插件，讓 Claude 把 Python 直接送進 Blender 執行，再用 look 工具多角度截圖檢查自己的成品。我照 IG 爆紅的黃昏車站流程實測，209 個物件、看圖抓出 3 個錯並修好——做得出有氣氛的低多邊形場景，離原作的寫實程度還很遠，而且它能跑任意 Python，動手前一定要存檔。',
    category: 'AI 工具',
    tags: ['Blender MCP', 'Blender', 'Claude Code', 'MCP', '3D 建模', 'Opus 5.5', 'Blender Python'],
    publishDate: '2026-11-11',
    faqItems: [
      {
        q: 'Blender MCP 怎麼安裝？',
        a: '前置是 Blender 3.0 以上、Python 3.10 以上和 uv。已有 uv 就跑 uvx mcp-for-blender setup，它會裝好 Blender 插件並幫你選的客戶端加 MCP 設定；只接 Claude Code 也可以用 claude mcp add blender uvx mcp-for-blender。裝完完全重開客戶端，再打開 Blender。',
      },
      {
        q: 'blender-mcp 和 mcp-for-blender 是同一個嗎？',
        a: '是。PyPI 套件已從 blender-mcp 改名為 mcp-for-blender，README 說舊的 uvx blender-mcp 還能用、不用改設定，新安裝用 mcp-for-blender。我實測的版本是 1.30.0，共 9 個工具。',
      },
      {
        q: 'Blender MCP 安全嗎？',
        a: 'execute_blender_code 能在 Blender 跑任意 Python，插件的 socket 也沒有驗證，所以只能開在 localhost，動手前先存檔。設 BLENDER_MCP_SAFE_MODE=1 會在執行前擋掉讀寫檔案、跑其他程式、連網路這類操作，建模和渲染照常能用。',
      },
      {
        q: '用 Blender MCP 做得出跟原作一樣寫實的車站嗎？',
        a: '我這次做不到。成品是方塊、圓柱、圓錐組成的低多邊形場景，打光和氣氛有出來，但模型細節和貼圖差很多。原作據貼文轉述還用了 Tripo、ChatGPT 生貼圖和大量程序材質，作者的 X 原文我沒查到。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-tool-subscription-site-60-unit-economics',
    title: '60 元月費的 AI 小工具訂閱站算得過來嗎？照做 POC 試算：300 人時薪只有 150 元',
    metaDescription:
      '拆解關登元 60 元月費的 AI 小工具訂閱站：照形態做單檔 HTML POC，用同一套公式試算訂閱人數、抽成、退訂率，附敏感度表與時薪過基本工資的人數門檻。',
    excerpt:
      '得來素共同創辦人關登元在 Threads 說他的訂閱站一個月 60 元、一小時能做兩個工具，我照附圖形態做了單檔 HTML 的小店工具箱 POC，再用同一套公式試算這門生意。300 人、抽成 30% 時月淨收入 9,000 元、時薪 150 元——60 元月費比較像建立信任的入口，能成立靠的是開 19 家店的 know-how。',
    category: '工程實作',
    tags: ['訂閱制', '副業', '單位經濟', 'AI 小工具', 'Threads', '單檔 HTML'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: '60 元月費的訂閱站要多少人才划算？',
        a: '用我的假設試算（AI 工具加主機每月 3,600 元、每天投入 2 小時），打平成本要 86 人；要讓時薪過 2026 年基本時薪 196 元，抽成 30% 要 366 人，抽成 10% 要 285 人。',
      },
      {
        q: '小工具訂閱站要用什麼技術做？',
        a: '我的 POC 是單一 HTML 檔，沒有外部依賴。首頁卡片和分類按鈕都由一個內容陣列產生，每天新增內容就是陣列多一筆；工具頁用網址 hash 切換，不需要路由套件。',
      },
      {
        q: '退訂率對訂閱站影響多大？',
        a: '穩態人數約等於每月新增人數除以退訂率。每月新增 40 人時，退訂率 5% 會停在 800 人，8% 是 500 人，15% 只剩 267 人，所以持續更新內容主要是在壓退訂率。',
      },
      {
        q: '關登元的訂閱站網址在哪？',
        a: '貼文沒有公開網址，留言區作者請大家有問題再問，也有網友說在他其他貼文看到臉書訂閱群連結。我沒有訂閱，這篇的試算數字都是我的假設，不是他的實際營收。',
      },
    ],
    featured: false,
  },
  {
    slug: 'threads-restricted-content-og-meta-check',
    title: 'Threads「此內容並未開放所有人查看」是什麼？用 og meta 分辨法律限制、不存在與公開貼文',
    metaDescription:
      'Threads 顯示「此內容並未開放所有人查看」代表 Meta 依當地法律在該地區限制存取。附 Python 預檢器：用 og:url、og:title 一次分辨公開、法律限制、不存在，並從貼文代號還原發文時間。',
    excerpt:
      'Threads 顯示「此內容並未開放所有人查看」，是 Meta 收到法律要求後只在當地限制存取，登入也看不到；我寫了一支只用 Python 標準函式庫的預檢器，抓一次 og meta 就分得出公開、法律限制、不存在三種連結。2026-11-13 實測 4 個網址全判對——但結果綁出口 IP 的地區，換到海外主機跑可能就是公開。',
    category: '工程實作',
    tags: ['Threads', 'Open Graph', 'Python', '爬蟲', '內容限制', '自動化'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: 'Threads 顯示「此內容並未開放所有人查看」登入就看得到嗎？',
        a: '看不到。點「查看原因」寫的是 Meta 收到法律要求，已在內容違反當地法律的地區限制存取；限制依地區生效，同一地區的帳號登入後一樣看不到。',
      },
      {
        q: '怎麼用程式判斷 Threads 貼文被地區限制？',
        a: '用 facebookexternalhit/1.1 這個 UA 抓貼文頁，把 og:url unescape 後看作者欄：被限制的是 threads.com/@/post/代號（作者被清空），公開的是 @作者/post/代號並帶 on Threads 標題，不存在或私人則導回 Threads • Log in。',
      },
      {
        q: '被限制的 Threads 貼文看得出發文時間嗎？',
        a: '可以從貼文代號算：用 A–Z、a–z、0–9、-、_ 的 64 進位轉成整數，右移 23 位再加上 1314220021721 毫秒。這是我用公開貼文的顯示時間驗證出來的，不是 Meta 公開文件寫的 API。',
      },
      {
        q: '預檢器能分辨不存在和私人帳號嗎？',
        a: '不能。兩種情況都會導回登入頁，og:title 都是 Threads • Log in，需要人工確認。',
      },
    ],
    featured: false,
  },
  {
    slug: 'floor-plan-to-3d-walkthrough-threejs',
    title: '平面圖變可走的 3D 房子：Claude 讀圖成 JSON、three.js 長出牆，一案 5,000 美元賣的是什麼',
    metaDescription:
      '照 Threads 爆紅貼文實作平面圖轉 3D 導覽：Claude 把平面圖讀成牆與門窗 JSON，three.js 依開口擠出牆，做成可走動、可換風格的單檔網頁，附判讀準確度與 3D 導覽報價查證。',
    excerpt:
      '照 Threads 上 3,961 讚的貼文實作「丟平面圖、變出可走的 3D 房子」：Claude 把平面圖讀成 JSON，three.js 依門窗開口擠出牆，做成 54.7 KB 的單檔網頁，可以走、可以撞牆、能一鍵換三種裝潢。10 面牆全對、11 個開口只偏 5 公分——但 5,000 美元是工作室寫實品質的價格，這東西真正的位置是沒有實體可掃的預售屋。',
    category: '工程實作',
    tags: ['three.js', 'Claude', '平面圖', '3D 導覽', '房地產科技', 'Threads'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: '平面圖轉 3D 導覽要用什麼技術？',
        a: '我的做法分兩段：先讓 Claude 看平面圖，輸出牆的起訖座標、門窗開口（沿牆的起訖公尺數與類型）、房間與家具的 JSON；再用 three.js 讀 JSON，沿每面牆把開口之間的實心段擠成方塊，窗補窗台和玻璃、門只留門楣。原作者則是用 Blender 建模烘光後再做 three.js 網頁導覽。',
      },
      {
        q: 'Claude 看平面圖判讀準嗎？',
        a: '在我程式畫的乾淨測試圖上，10 面牆全對，11 個門窗開口只有 1 個起點偏了 5 公分。真實建案圖有尺寸線、家具符號、弧形牆和多樓層，我還沒測，準確度要重新驗。',
      },
      {
        q: '3D 導覽一案 5,000 到 10,000 美元是真的嗎？',
        a: 'CAD Crowd 列的 VR／AR 體驗是每案 5,000–50,000+ 美元，所以數字落在區間低段；但那是工作室寫實渲染加客製互動的價格。現成屋用 Matterport 掃描只要幾百美元，平面圖轉 3D 的優勢在沒有實體房子可掃的預售屋。',
      },
    ],
    featured: false,
  },
  {
    slug: 'css-3d-carousel-pop-up-book',
    title: 'CSS 3D 做 360° 旋轉立體書：6 頁 rotateY 排成星形，紙雕寬度守住 2·d·tan30°',
    metaDescription:
      '用純 CSS 3D 做網頁版 360° 旋轉立體書（carousel book）：6 張書頁以書脊為軸 rotateY 排成星形，三層紙雕寬度守住 2·d·tan30° 不穿出書頁，scaleX／scaleY 做出拉開才立起的開書動畫，附線上成品。',
    excerpt:
      '照 Threads 上 Opus 5.5 做的《貓頭鷹與小貓》旋轉立體書，我用純 CSS 3D 做了一本 6 幕版本：單一 HTML 檔 25 KB、不用 three.js，可拖曳旋轉、每幕一個互動和即時合成音效。關鍵是一條幾何限制——紙雕層寬度不超過 2·d·tan30°，才卡得進兩頁之間；代價是 60° 的楔形偏窄，要大場景就改 5 幕。',
    category: '工程實作',
    tags: ['CSS 3D', 'preserve-3d', '立體書', '互動網頁', 'WebAudio', 'Threads'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: 'CSS 3D 做立體書一定要用 three.js 嗎？',
        a: '不用。這本書只用 perspective、transform-style: preserve-3d 和 rotateY／translateX／scale，JS 只負責每一幀改 transform 字串。整份是單一 HTML 檔、25,069 bytes，沒有外部套件。',
      },
      {
        q: '360° 立體書的紙雕層為什麼會穿出書頁？',
        a: '紙雕是平面，站在兩頁夾出的楔形裡；離書脊越近，兩頁之間越窄。6 頁時夾角 60°，距書脊 d 的位置可用寬度是 2·d·tan30°，紙雕寬過這個值邊緣就會穿出書頁背面。',
      },
      {
        q: '要改成 5 幕或 8 幕要動哪裡？',
        a: '改 N 之後每頁間隔變成 360/N 度，寬度上限變成 2·d·tan(180/N 度)。5 幕時同樣的距離可以放寬約 26%，8 幕則變窄，SLOT 裡每層的寬度要跟著重算。',
      },
      {
        q: '開書時紙雕怎麼做到拉開才立起？',
        a: 'scaleX 用 tan(目前半角)/tan30° 跟著楔形一起張開，scaleY 在開書進度 15% 之後才從 0 線性長到 1，所以畫面先看到書頁散開、再看到紙雕彈起。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-vs-chatgpt-floor-plan-to-3d',
    title: 'Claude 和 ChatGPT 平面圖轉 3D 差在哪？生圖重畫會改格局，寫程式建模我盲測三輪全對',
    metaDescription:
      'Threads 實測 ChatGPT 改了平面圖、Claude 一次做對。拆解生圖重畫與寫程式建模的差別，附三輪盲測：18 間房 IoU 1.000、35 個門窗誤差 0 cm，含低解析 JPEG 測試與限制。',
    excerpt:
      'Threads 上有人拿同一張平面圖比 ChatGPT Pro-6 和 Claude Sonnet 5.5 做 3D：ChatGPT 改了格局、Claude 位置全對，差別在一邊重新生一張渲染圖，一邊寫程式照座標建模。我把讀圖這一步拆出來盲測三輪，18 間房、35 個門窗全對，低解析 JPEG 也一樣——但題目是程式畫的乾淨圖，真實建案圖還沒驗。',
    category: 'AI 工具',
    tags: ['Claude', 'ChatGPT', '平面圖', '3D 建模', 'three.js', '盲測'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: '為什麼 ChatGPT 把平面圖做成 3D 會改格局？',
        a: 'ChatGPT 交出的是生圖模型重新產生的渲染圖，格局在每次生成時都會被模型重新決定。OpenAI 的 GPT Image 提示指南也寫明，重複修改仍可能改掉想保留的細節，不能動的區域建議把修改合成回原圖。',
      },
      {
        q: 'Claude 怎麼把平面圖轉成 3D？',
        a: 'Claude 不生圖，它讀平面圖寫出房間、牆、門窗座標的 JSON，再寫 three.js 程式依座標把牆擠成 3D。位置等於 JSON 裡的數字，所以準確度只取決於讀圖那一步。',
      },
      {
        q: 'Claude 讀平面圖座標有多準？',
        a: '我用程式隨機產生三張平面圖做盲測，Claude 只看圖片抽座標：18 間房 IoU 全部 1.000，35 個門窗誤差 0 cm，其中一張是縮成一半的低畫質 JPEG。但測試圖沒有尺寸線、門弧和家具符號，真實建案圖的準確度沒有測。',
      },
      {
        q: '想要好看的室內提案圖，該用哪一個？',
        a: '要格局正確、尺寸可量，用 LLM 讀圖加程式建模；要材質光影的氛圍圖，生圖模型比較強。兩者都要時，可以先建正確的 3D，再拿 3D 截圖當生圖的構圖參考。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-trading-skills-discipline-gate',
    title: 'claude-trading-skills 實測：4 個紀律 skill 管台股下單，3 個情境擋下 2 個',
    metaDescription:
      'claude-trading-skills 紀律閘門實測：用原版 CLI 串 position-sizer、熔斷器與下單前檢查，台股連虧扳回與超額風險都被擋下，附安裝步驟、818 支測試結果與 .TW 代號、美東時區兩個坑。',
    excerpt:
      'tradermonty/claude-trading-skills 是 MIT 開源的 Claude 交易 skill 集（3,825 星、74 個 skill），作者明說它不是訊號引擎，而是用寫死的 Python 規則管下單前後的紀律。我串起其中 4 個紀律 skill 跑 3 個台股情境，連虧扳回和超額風險都被擋下——可以用，但代號不能帶 .TW、時間邊界寫死美東，正式管台股前要先改時區。',
    category: 'AI 工具',
    tags: ['claude-trading-skills', 'Claude Code', 'Claude Skills', '交易紀律', '風險控管', '台股', 'Python'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: 'claude-trading-skills 會幫我自動下單嗎？',
        a: '不會。pre-trade-discipline-gate 的 SKILL.md 寫明它刻意離線：不下單、不取消單、不呼叫券商 API、不抓行情。它只讀本機的清單和交易紀錄，輸出 GO、NO_GO 或 REVIEW_REQUIRED，下不下單還是你自己決定。',
      },
      {
        q: 'claude-trading-skills 可以用在台股嗎？',
        a: '可以跑，但有兩個限制。代號只能寫 2330，寫 2330.TW 會被 thesis id 的正規式擋下；熔斷器和 gate 的日、週、月邊界寫死 America/New_York，台北早上看盤時前一天的虧損會被算成今天，冷卻結束時間也會偏 12 到 13 小時。',
      },
      {
        q: '紀律閘門的判斷是 AI 做的嗎？',
        a: '不是。position-sizer、drawdown-circuit-breaker、pre-trade-discipline-gate 和 trader-memory-core 的判斷都是確定性的 Python 規則，4 個 skill 共附 818 支測試。Claude 負責填清單、串指令，GO 或 NO_GO 由規則決定。',
      },
      {
        q: '熔斷器預設什麼時候會叫停？',
        a: '預設是單日已實現虧損達帳戶 2%、連續 2 筆虧損出場（冷卻 24 小時）、週虧 5%、月虧 8%。我的實測情境 B 本週只虧 2.4%，是因為連虧 2 筆觸發冷卻才被擋。',
      },
    ],
    featured: false,
  },
  {
    slug: 'google-agentic-architect-certification',
    title: 'Google Professional Agentic Architect 認證怎麼考？官方規格查核＋ADK 評測實測',
    metaDescription:
      'Google Cloud Professional Agentic Architect 認證考什麼：2 小時 50–60 題、200 美元、選擇題加實作 lab 兩關，5 大範圍權重整理，附 ADK golden evalset 實測，改壞的 agent 3 題全被抓。',
    excerpt:
      'Google Cloud 在 2026-11-11 公布的 Professional Agentic Architect 是第一張以 AI agent 為主題的專業認證，選擇題過了還要在 Google Skills 考實作 lab，考綱還直接點名 Claude Code。範圍 3、4 的寫 agent 與評測佔 55%——我用 ADK 跑了一份 golden evalset，正常版全過、改壞版 3 題全被抓，是最值得先練的一段。',
    category: 'AI 工具',
    tags: ['Google Cloud', 'Professional Agentic Architect', 'AI Agent', 'ADK', 'Agent 評測', '證照', 'Claude Code'],
    publishDate: '2026-11-13',
    faqItems: [
      {
        q: 'Professional Agentic Architect 考試幾題、多久、多少錢？',
        a: '官方認證頁寫的是 2 小時、50–60 題選擇題、報名費 200 美元（另計稅）、英文、線上或考場監考，效期 1 年，沒有報考資格限制。第三方 Beta 版備考文寫的約 80 題、3 小時，準備正式版以官方認證頁為準。',
      },
      {
        q: '只考選擇題就能拿到證照嗎？',
        a: '不行。認證分兩部分：Pearson 監考的選擇題通過後，會在 CM Connect 收到通知，再到 Google Skills 考 PAA 專屬的實作 lab，在真的雲端環境裡建、測、除錯 agent。',
      },
      {
        q: '考綱裡哪個範圍最重？',
        a: '範圍 3「開發自訂 agent」約 33%，範圍 4「評測與部署 agent」約 22%，兩項加起來 55%。低程式碼工具的範圍 1 只佔約 13%。',
      },
      {
        q: '考試範圍真的有 Claude Code 嗎？',
        a: '有。官方 exam guide 2.1 寫「Configuring coding agents with MCP servers, custom skills, and access to tools (e.g., Antigravity and Claude Code on Google Cloud)」。',
      },
      {
        q: 'ADK 的 agent 評測要怎麼開始？',
        a: '把預期行為寫成 evalset JSON：每筆有使用者問題、預期 tool 呼叫與參數、預期回答，再用 test_config.json 設 tool_trajectory_avg_score 與 response_match_score 門檻，最後用 AgentEvaluator.evaluate 跑。分數低於門檻會丟 AssertionError，可以直接接進 CI。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-kpop-dance-video-storyboard-comfyui-wan22',
    title: 'AI K-pop 跳舞影片怎麼做？角色照→6 格分鏡→舞台影片，本機 ComfyUI Wan2.2 實測 13 分鐘',
    metaDescription:
      'Threads 爆紅的 ChatGPT 分鏡＋Gemini K-pop 影片，我用 RTX 4070 跑 ComfyUI Wan2.2 重做：6 格姿勢分鏡、12 秒舞台影片、純生成 13 分鐘，附腳本與 fp8 提速 17 倍設定。',
    excerpt:
      'Threads 上 @nkriderking 用兩句 prompt 做出自己角色跳 K-pop 的影片：ChatGPT 把角色照做成多格分鏡，Gemini 再把分鏡變成舞台影片。我在 RTX 4070 用 ComfyUI Wan2.2 5B 重做一遍，主圖跑短 i2v 取最後一幀當分鏡，6 格角色都沒跑掉，12 秒成品純生成約 13 分鐘——代價是段落硬切、沒聲音、只有 480×832。',
    category: 'AI 工具',
    tags: ['AI 影片', 'K-pop', 'Wan2.2', 'ComfyUI', '分鏡', '角色一致性', '圖生影片', 'RTX 4070'],
    publishDate: '2026-11-14',
    faqItems: [
      {
        q: '一定要有 ChatGPT Plus 和 Gemini 付費方案嗎？',
        a: '原貼文的雲端流程要看當下兩邊的方案和額度；Gemini 的照片轉影片在 Google 官方說明裡是 Google AI Pro／Ultra 的功能。本機版不用訂閱，但要一張夠力的 NVIDIA 顯卡。',
      },
      {
        q: '12GB 顯卡跑 Wan2.2 5B 很慢怎麼辦？',
        a: '先看 ComfyUI log 有沒有 loaded partially。有的話把 UNETLoader 的 weight_dtype 改成 fp8_e4m3fn，我這次同樣 33 幀從每步 29.8 秒降到約 1.75 秒。',
      },
      {
        q: '為什麼不每格直接文生圖？',
        a: '每次重新文生圖，臉和衣服都會變。用主圖跑短 i2v 取最後一幀，模型必須讓同一個人連續動作，6 格的長相和服裝都對得上。',
      },
      {
        q: '可以換成自己的角色嗎？',
        a: '可以。把主圖那步換成上傳自己的角色圖（/upload/image），後面 panels、clips 照跑；要換舞步就改 POSES 裡的 6 句動作描述。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-mods-prismantis-flightdeck-usage-guard',
    title: 'Claude Code Mods 推薦：Prismantis、Flightdeck、Usage Guard 實測，該先裝哪個？',
    metaDescription:
      'IG 推薦的三個 Claude Code mods 實測：Usage Guard 上限設 1 派 3 個子代理、2 個被擋；Prismantis 把表格和 mermaid 畫成圖；Flightdeck 測試 59/59。附安裝指令與版本需求。',
    excerpt:
      'Prismantis、Flightdeck、Usage Guard 是三個 MIT 授權的 Claude Code mods，分別改回覆畫面、加代理儀表板、在額度燒光前擋子代理，用 /plugin 就能裝。我在 2.1.325 實測：Usage Guard 上限設 1 派 3 個子代理，2 個在啟動前被擋並把理由回給模型——只裝一個就裝它。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code mod', 'Claude Code Plugin', 'Prismantis', 'Flightdeck', 'agent-usage-guard', '子代理', 'AI 工具'],
    publishDate: '2026-11-14',
    faqItems: [
      {
        q: 'Claude Code mods 跟 skill、MCP 有什麼不同？',
        a: 'skill 是給模型讀的指示，MCP 是讓模型呼叫外部工具。mods 是跑在 Claude Code 行程裡的程式，可以改畫面、攔截事件，模型不需要知道它存在。',
      },
      {
        q: 'Usage Guard 擋下來之後要怎麼放行？',
        a: '被擋的訊息裡就寫了：在 Claude Code 裡跑 /agent-guard allow。也可以調高 AGENT_GUARD_AGENT_MAX 之類的環境變數。',
      },
      {
        q: '三個 mods 需要哪個版本的 Claude Code？',
        a: 'Prismantis 和 Usage Guard 的 README 寫 2.1.287 以上，Flightdeck 寫 2.1.289 以上。用 claude --version 確認。',
      },
      {
        q: 'mods 安全嗎？',
        a: 'mods 以你的權限執行、沒有沙箱。這三個我 grep 過 hooks 原始碼，沒有網路請求或執行外部程式的呼叫；裝其他 mod 前建議自己看一遍，或先用 --plugin-dir 只載入當次 session 試。',
      },
    ],
    featured: false,
  },
  {
    slug: 'taigi-tts-ai-video-mazu-comfyui-wan22',
    title: '免費台語 TTS 怎麼用？意傳 API＋ComfyUI Wan2.2 重做 Claude 閩南語媽祖影片，37 秒實測',
    metaDescription:
      'Threads 爆紅的 Claude 閩南語媽祖影片，我用意傳免費台語 TTS API 和本機 Wan2.2 重做：漢字先轉台羅再合成，37 秒雙字幕試片約 12 分鐘，附程式與斷詞踩坑。',
    excerpt:
      'Threads 上有人用 Claude Fable 5.2 加付費 VoAI 配音做了閩南語媽祖動畫，我改用意傳科技的兩支免費公開 API（漢字轉台羅、台羅轉語音）加本機 ComfyUI Wan2.2，做出 37 秒漢字＋台羅雙字幕試片。關鍵是合成 API 一定要餵台羅：同一句餵漢字只回 1.76 秒、餵台羅才有 4.86 秒完整語句——發音對不對仍要懂台語的人聽過。',
    category: 'AI 工具',
    tags: ['台語 TTS', '閩南語', '意傳', '台羅', 'Claude', 'ComfyUI', 'Wan2.2', 'AI 影片'],
    publishDate: '2026-11-14',
    faqItems: [
      {
        q: '意傳的台語 TTS 要申請金鑰嗎？',
        a: '不用。hokbu.ithuan.tw/tau 和 hapsing.ithuan.tw/bangtsam 直接打就能用，我這次沒有帶任何金鑰或帳號。官方沒有公開使用上限，量大時先聯絡意傳。',
      },
      {
        q: '為什麼 TTS 回來的音檔只有一兩秒？',
        a: '多半是直接餵了漢字。先用 tau 轉成台羅（KIP 欄位）再餵 bangtsam，我實測同一句從 1.76 秒變成 4.86 秒的完整語句。',
      },
      {
        q: 'Claude 寫的台語可以直接用嗎？',
        a: '用詞方向是對的，但要人校對。發音交給 TTS 時還會遇到斷詞問題，例如「升天成神」被切成 sing thian-sîng sîn；用 tau 回傳的分詞欄位逐詞對照最快。',
      },
      {
        q: '沒有顯示卡可以做嗎？',
        a: '配音和字幕可以，這兩步只需要網路和 ffmpeg。畫面那步要跑 Wan2.2，本機需要 NVIDIA 顯卡；沒有的話可以改用現成插畫或照片當背景。',
      },
    ],
    featured: false,
  },
  {
    slug: 'fish-kit-cc0-3d-fish-threejs-fishing-game',
    title: 'Fish Kit 怎麼用？CC0 會動的 3D 魚包，我用 6 條魚做出 three.js 釣魚遊戲',
    metaDescription:
      'nachat_dayo 公開的 Fish Kit：20 種 CC0 3D 魚、10 種動作全在 shader 裡算。附 three.js 最小程式、釣魚狀態機、drive 不會移動魚的坑，與可玩的線上 POC。',
    excerpt:
      'Fish Kit 是日本開發者 nachat_dayo 在 2026-11-08 公開的 CC0 魚包：20 種從照片做成的 3D 魚，游泳、咬餌、上鉤掙扎、上岸亂跳等 10 種動作全由一支 fish-kit.js 在 shader 裡算。我用其中 6 種魚接成約 14 KB 的瀏覽器釣魚遊戲並用 Playwright 跑完整流程——動作夠完整，唯一要自己補的是讓魚往前移動。',
    category: '工程實作',
    tags: ['Fish Kit', 'three.js', 'CC0', '3D 模型', '網頁遊戲', '釣魚遊戲', 'Claude Code', 'Codex'],
    publishDate: '2026-11-15',
    faqItems: [
      {
        q: 'Fish Kit 可以商用嗎？要標註作者嗎？',
        a: '可以商用，不用標註。模型、照片、程式和腳本都是 CC0 1.0。three.js 不在 CC0 範圍，它是 MIT 授權的另一套函式庫，fish-kit.js 不含 three.js，是 import 你專案裡的那份。',
      },
      {
        q: '設了 fish.drive 為什麼魚不會往前游？',
        a: 'drive 只讓身體擺出對應速度的樣子，不移動位置。README 寫明往前移動 fish.object 要自己做：每幀依朝向把位置加上 fish.currentSpeed × dt。魚頭朝 +Z。',
      },
      {
        q: '可以用在 Unity 或 Godot 嗎？',
        a: 'GLB 可以當靜態模型用，材質要開 alpha clip 和雙面。Fish Kit 沒有動畫 clip，10 種動作都寫在 fish-kit.js 的 shader 裡，換引擎要自己移植。',
      },
      {
        q: '要用官方 zip 還是 GitHub 上的鏡像？',
        a: '用官方 zip（cda-social.github.io/fish/gallery）。我比對過，第三方鏡像的 fish-kit.js 比官方舊，少了修正魚離水後過亮的 AIR_LOOK。',
      },
    ],
    featured: false,
  },
  {
    slug: 'scrapling-python-web-scraping-test',
    title: 'Scrapling 怎麼用？10 萬星 Python 爬蟲實測：過 Cloudflare、轉 Markdown、MCP 都行，改版追蹤會靜默抓錯',
    metaDescription:
      'Scrapling 0.5.1 實測：Cloudflare 示範頁約 35 秒解開、Wikipedia 轉 Markdown 保留表格、MCP 17 個工具可用；adaptive 改版追蹤在元素被刪時會靜默抓錯，附門檻掃描。',
    excerpt:
      'Scrapling 是 D4Vinci 開源的 Python 爬蟲框架（BSD-3、10 萬星），把 HTTP、隱身瀏覽器、解析、Spider、MCP 收進同一個套件。我實測 0.5.1：過 Cloudflare、轉 Markdown、MCP 都成立，但「改版不會壞」在元素被刪掉時會悄悄抓回一個像的——下一頁按鈕不見，它改抓標籤連結，沒有任何錯誤。',
    category: 'AI 工具',
    tags: ['Scrapling', 'Python 爬蟲', 'Web Scraping', 'Cloudflare', 'MCP', 'RAG', 'Markdown', 'Claude Code'],
    publishDate: '2026-11-15',
    faqItems: [
      {
        q: 'Scrapling 跟 Scrapy 差在哪？',
        a: 'Scrapy 專注在排程與大量爬取。Scrapling 也有 Spider，另外把模擬瀏覽器指紋的 HTTP 請求、隱身瀏覽器、Cloudflare 解法、Markdown 輸出和 MCP Server 放在同一個套件。PyPI 近 30 天下載量 Scrapy 約 500 萬、Scrapling 約 141 萬，成熟度還是 Scrapy 高。',
      },
      {
        q: 'adaptive 抓錯要怎麼防？',
        a: '調高 percentage（我在 quotes.toscrape.com 掃到 60 時誤抓歸零、正向 6 個找回 5 個），並對結果加格式驗證，例如下一頁連結必須符合分頁網址格式。門檻要用你自己的網站重掃。',
      },
      {
        q: '過 Cloudflare 要多久？',
        a: '我在 nopecha 的 Turnstile 示範頁實測，從偵測到 interactive 驗證到解開約 35 秒。大量抓取時要把這段時間算進去，也要確認目標網站的條款允許抓取。',
      },
      {
        q: '轉出來的 Markdown 可以直接餵給 AI 嗎？',
        a: 'display:none、visibility:hidden、font-size:0 和 script 都會清掉，但 HTML 的 hidden 屬性段落會留在輸出裡。餵給 agent 前要自己補這條過濾。',
      },
    ],
    featured: false,
  },
  {
    slug: 'photo-to-riso-symbol-poster-prompt',
    title: '照片變拓印圖形海報怎麼做？Threads 爆紅 prompt 實測，加一個不用 AI 的瀏覽器產生器',
    metaDescription:
      'Chloe_Lai 的「把圖片重新整理成拓印圖形」prompt 實測：Codex image_gen 一次出圖，拆解版面、保真、抽象、材質四層寫法；另附純瀏覽器 riso 海報產生器與它的限制。',
    excerpt:
      'Threads 用戶 Chloe_Lai 貼出一段生圖 prompt，把照片排成上半原照、下半 riso 套色幾何符號的 3:4 海報，截圖時已有 1.2 萬讚、3,355 次分享。我用 Codex image_gen 跑原 prompt 一次就出圖，另寫了不用 AI 的瀏覽器版產生器——單一主體可用，畫面一雜就糊成色塊，成品還是交給 AI。',
    category: 'AI 工具',
    tags: ['AI 生圖', 'Prompt', '拓印海報', 'Risograph', '平面設計', 'Canvas', 'Codex', 'Threads'],
    publishDate: '2026-11-15',
    faqItems: [
      {
        q: '原 prompt 可以直接拿去商用嗎？',
        a: 'prompt 是 Chloe_Lai 的創作，公開引用時建議標註出處並附上原貼文連結。生成出來的圖能不能商用，要看你用的生圖服務的條款。',
      },
      {
        q: '一定要用中文 prompt 嗎？',
        a: '原 prompt 是簡體中文夾英文設計術語，我實測時沒有翻譯直接用。改成繁體或英文會不會影響結果，我沒有測過。',
      },
      {
        q: '產生器會把我的照片上傳到哪裡嗎？',
        a: '不會。產生器是一個 HTML 檔，分色、疊印、排版都在瀏覽器的 Canvas 裡完成，沒有任何上傳請求。',
      },
      {
        q: '為什麼我的照片在產生器裡變成一團色塊？',
        a: '演算法只按顏色分群，不認物體。主體和背景顏色接近、或畫面有很多小物件時就會糊掉。換一張背景乾淨的照片，或把套色數調低、輪廓刻線調高再試。',
      },
    ],
    featured: false,
  },
  {
    slug: 'study-account-ugc-script-detector',
    title: '讀書帳是什麼？AI 學習 App 的 UGC 矩陣拆解，我寫了同腳本偵測器抓出 5 種爆款腳本',
    metaDescription:
      '郭查理影片揭露讀書帳背後的校園大使合作：養號 SOP、爆款腳本、素材歸公司。查證公司最接近 ThetaWave AI，創辦人自述管理 300 多個矩陣帳號；附同腳本偵測器實測與限制。',
    excerpt:
      '郭查理 2026-11-14 的影片說，一家 AI 學習 App 付月費請人開讀書帳、照 SOP 養號、照爆款腳本拍；查證最接近 ThetaWave AI，創辦人受訪自述管理 300 多個「UGC 矩陣」帳號。我寫的同腳本偵測器在 22 段讀書帳台詞裡分出 5 個家族、本人口白 0 誤判——但改寫過的句子抓不到。',
    category: '工程實作',
    tags: ['讀書帳', 'UGC 行銷', '爆款腳本', 'ThetaWave', '短影音', '文字相似度', 'faster-whisper', '郭查理'],
    publishDate: '2026-11-16',
    faqItems: [
      {
        q: '讀書帳都是業配嗎？',
        a: '不是。讀書帳原本是分享筆記和學習日常的帳號，這篇講的是郭查理收到的一種合作邀約：為合作新開帳號、照公司腳本拍。要判斷單一帳號，看簡介有沒有標記 App、帳號是不是很新、台詞是不是跟其他帳號一字不差。',
      },
      {
        q: '影片裡說的公司確定是 ThetaWave 嗎？',
        a: '影片口述的名字被轉錄成「Beta Wave」，我照「AI 學習 App」「營運在北京」比對，最接近的是 ThetaWave AI。這是比對結論，影片沒有打出英文公司名。',
      },
      {
        q: '偵測器可以拿去抓我追蹤的帳號嗎？',
        a: '可以，但要先自己準備逐字稿，一行一支影片，格式是「帳號|台詞」。它只抓字面上照抄的句子，改寫過的抓不到；分到同一群只代表在念同一個骨架，不代表有付費合作。',
      },
    ],
    featured: false,
  },
  {
    slug: 'teardown-claude-code-skill-3d-engine-pcx125',
    title: 'Teardown 是什麼？Claude Code 免費 skill 做會動的 3D 引擎，我照它做了 PCX125 驗算排氣量',
    metaDescription:
      'Teardown 是 MIT 開源的 Claude Code skill，把機器做成可拆、可剖的單檔 3D HTML。我照它的規則做 Honda PCX125 引擎，排氣量算出 124.76 cc 對上原廠，附安裝與限制。',
    excerpt:
      'Teardown 是 elvarofficial 在 2026-10-30 開源的 Claude Code skill（MIT），把機器做成可拆、可剖、會動的離線單檔 3D HTML。我照它的規則做了 Honda PCX125 引擎，排氣量算出 124.76 cc 對上原廠——方法可信，但物理只到示意等級。',
    category: 'AI 工具',
    tags: ['Teardown', 'Claude Code', 'Claude Code Skill', 'three.js', '3D 模擬', '引擎原理', 'PCX125', '機械教材'],
    publishDate: '2026-11-15',
    faqItems: [
      {
        q: 'Teardown 要付費嗎？可以商用嗎？',
        a: '免費，MIT 授權。它的 kit、逐格擷取和音效引擎來自 whaleyxbt/claude-motion，也是 MIT。產生 3D 場景用的是你自己的 Claude Code 額度。',
      },
      {
        q: '為什麼一定要附實物照片？',
        a: 'SKILL.md 第 1 條規定從參考資料開始，不從想像開始。沒有照片或剖面圖時，做出來的機器很普通；有東西可以對照，Claude 會照著重建，並先查缸徑、行程、齒數這些真實尺寸。',
      },
      {
        q: '做出來的檔案要架伺服器嗎？',
        a: '不用。build 出來是一個 HTML 檔，three.js 和字型都內嵌，我的 PCX125 是 769 KB，直接用瀏覽器開，手機也能開。',
      },
      {
        q: '數字可以拿來做工程設計嗎？',
        a: '不行。缸內壓力、部分油門扭力都是簡化模型，屬示意等級。適合教學和展示，例如看四行程、氣門正時，不適合做設計驗算。',
      },
    ],
    featured: false,
  },
  {
    slug: 'baseball-game-camera-hitstop-threejs',
    title: '棒球遊戲運鏡怎麼做？拆解獨立開發者第 45 天更新，用 three.js 重做鏡頭、回傳球與搖桿瞄準',
    metaDescription:
      '照 Threads 上個人棒球遊戲的第 45 天更新，用 three.js 單檔重做 7 台鏡頭的導演函式、hit-stop 打擊感、捕手回傳球，以及 Gamepad API 搖桿與滑鼠 raycast 瞄準，附程式與 Playwright 實測。',
    excerpt:
      'Threads 上 jackli_yc 一個人做棒球遊戲，第 45 天更新了運鏡、投手接捕手回傳球、搖桿和滑鼠瞄準，7.4 萬瀏覽。我用 three.js 單檔約 32 KB 重做這三件事並放上線——整套轉播感靠一個約 40 行、7 狀態的鏡頭導演函式，打擊感只是三個數字。',
    category: '工程實作',
    tags: ['three.js', '遊戲運鏡', '棒球遊戲', 'hit-stop', 'Gamepad API', '網頁遊戲', '獨立遊戲', 'Threads'],
    publishDate: '2026-11-16',
    faqItems: [
      {
        q: '鏡頭跟隨為什麼要用 1 - exp(-k·dt)，不直接 lerp 0.1？',
        a: '固定的 lerp(target, 0.1) 每幀追 10%，幀率越高追得越快，60 fps 和 144 fps 的玩家看到的鏡頭不一樣。1 - exp(-k·dt) 把追的比例換算成跟時間有關，任何幀率下軌跡都一致。',
      },
      {
        q: 'hit-stop 期間鏡頭也會停住嗎？',
        a: '我的做法不會。物理和動畫用乘上 timeScale 的 dt，鏡頭和輸入用真實時間，所以慢動作的 0.12 秒裡鏡頭仍然會滑到擊球瞬間的低角度位置。',
      },
      {
        q: '瀏覽器讀不到搖桿怎麼辦？',
        a: 'Gamepad API 不會推送事件，要每幀呼叫 navigator.getGamepads()。如果回傳 null，先按一下手把上的任一按鍵；另外要確認手把的 mapping 是 standard，axes[0]、axes[1] 才會是左搖桿。',
      },
      {
        q: '原作者是用什麼引擎做的？',
        a: '貼文沒有說。這篇的程式全部是我用 three.js 自己重做的原創場景，不是原作者的原始碼。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-sound-effects-stable-audio-3-auto-qc',
    title: 'AI 音效怎麼大量生成？拆解卡斯伯 10 萬音效站，用 Stable Audio 3 在本機重做生成＋自動 QC 產線',
    metaDescription:
      '卡斯伯的免費音效站寫 103,640 個，實際是 9,545 個獨立音效。我照他公開的做法，在 Windows 用 Stable Audio 3 TFLite CPU 版重做「生成 → 9 道自動檢查 → 自動挑選」，附 numpy 檢查程式、pytest 與有聲乒乓成品。',
    excerpt:
      '前端講師卡斯伯用本機 Stable Audio 3 生成音效，靠 9 道自動檢查和包絡形狀分數挑版本，做成首頁寫 10 萬個的免費音效站。實際獨立音效是 9,545 個；我在 Windows 免 GPU 重做整條產線，CPU 每版約 10 秒——最難的不是生成，是檢查器本身要先寫測試。',
    category: '工程實作',
    tags: ['Stable Audio 3', 'AI 音效', '音效生成', '自動 QC', '網頁遊戲', '免費音效', 'numpy', 'Threads'],
    publishDate: '2026-11-18',
    faqItems: [
      {
        q: 'Stable Audio 3 Small SFX 一定要登入 Hugging Face 嗎？',
        a: '官方 stable-audio-3-small-sfx 是 gated，要登入。stable-audio-3-optimized 不是 gated，匿名可下載，裡面的 TFLite 版含 sm-sfx，用 CPU 就能跑。',
      },
      {
        q: '為什麼每版固定生 4 秒，不直接生 0.3 秒？',
        a: '卡斯伯的 about 頁說要求更短時模型會破音。單一事件的聲音先生 4 秒，再用程式裁到只剩第一下。',
      },
      {
        q: '自動挑選會不會挑到難聽的？',
        a: '會挑到「形狀最對」的，不保證最好聽。形狀分數只看音量隨時間的變化，不看音色。我的 5 個成品試聽沒有明顯問題，但這是 5 筆的單一經驗，大量生成時仍建議抽樣聽。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-fake-documentary-twist-shorts-wan22',
    title: 'AI 反轉 Shorts 怎麼做？「前面很真、後面很 AI」用 Wan2.2 最後一格接續，一行指令出一集',
    metaDescription:
      '拆解 90 萬觀看的假深海紀錄片反轉 Shorts，在 RTX 4070 用 ComfyUI Wan2.2 重做：5B 生寫實段、最後一格丟 14B i2v 生派對反轉，加 OSD、字幕與合成音軌，一集 10 秒約 11 分鐘，附腳本、prompt 與耗時。',
    excerpt:
      '一支 20 秒的章魚 Shorts 先用 13 秒假裝深海紀錄片，再讓章魚戴墨鏡蹦迪，上架 25 天約 90.5 萬觀看。我在 RTX 4070 用 Wan2.2 把這個格式做成一行指令：寫實段最後一格接 i2v 反轉，一集約 11 分鐘——螃蟹這種能戴墨鏡的生物效果最好，水母只剩燈光。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'YouTube Shorts', 'RTX 4070', 'image-to-video', 'ffmpeg'],
    publishDate: '2026-11-19',
    faqItems: [
      {
        q: '為什麼反轉段一定要從寫實段最後一格接？',
        a: '兩段各自生成，場景、光線、生物位置都不同，觀眾會看出是兩支片。拿最後一格當 i2v 起始畫面，第一格完全相同，看起來像同一台相機拍到現場突然變了。',
      },
      {
        q: '寫實段可以也用 14B 嗎？',
        a: '可以，但 14B i2v 需要起始圖。我的流程用 5B 直接從文字生成，省掉另外出圖的步驟；480p 下寫實段的品質已經夠用。',
      },
      {
        q: '一集 11 分鐘能再快嗎？',
        a: '大部分時間花在寫實段 5B 的 30 步。減少步數或格數會變快，但我這次沒測品質會掉多少，所以沒有列數字。',
      },
    ],
    featured: false,
  },
  {
    slug: 'java-interview-questions-tier-list-2026',
    title: 'Java 面試題從夯到拉：2026 年 23 題八股文排行，附每題 30 秒答案與可錄影排行板',
    metaDescription:
      '用中文網路的「從夯到拉」五級排行整理 23 題 Java 面試題：哪些每場必考、哪些已經過時。每題附 30 秒答案，版本相關內容對照 OpenJDK JEP，另附可拖曳、可切 9:16 錄影模式的排行板。',
    excerpt:
      '「從夯到拉」是中文網路版的 Tier List，IG 工程師用它排 Java 八股文面試題，同系列 SQL 版在 8.5k 粉絲帳號拿到 3 到 6 萬觀看。我照這個格式排了 23 題並附 30 秒答案——HashMap、執行緒池這類五題必考，CMS、finalize 答得出「已過時」就夠。',
    category: '工程實作',
    tags: ['Java', 'Java 面試題', '八股文', 'Tier List', '從夯到拉', 'JVM', 'Spring Boot', '短影音'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '2026 年準備 Java 面試，最先要準備哪幾題？',
        a: 'HashMap、ConcurrentHashMap、執行緒池、JVM 記憶體區域、synchronized 與 ReentrantLock。這五題彼此相關，HashMap 講完通常接著問 ConcurrentHashMap，再問鎖。',
      },
      {
        q: 'CMS 和 finalize 還需要背嗎？',
        a: '不用背細節。CMS 在 JDK 14 已移除（JEP 363），finalize 在 JDK 18 標記準備移除（JEP 421）。答得出現在改用 G1／ZGC、try-with-resources 或 Cleaner 就夠了。',
      },
      {
        q: '排行板可以換成別的題庫嗎？',
        a: '題庫寫在 HTML 裡的陣列，每題是題目、級別、評語、答案四個欄位。換成 SQL、Spring 或前端題目，改這個陣列就能做同一系列的其他集。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-pet-body-swap-series-wan22-keyframe-i2v',
    title: 'AI 萌寵身體互換連續劇怎麼做？Wan2.2 先生關鍵格再 i2v，RTX 4070 實測 15 秒 EP1',
    metaDescription:
      '拆解 2.7 萬讚的 IG 貓狗靈魂互換連續劇，在 RTX 4070 用 ComfyUI Wan2.2 做原創 EP1：5B 生關鍵格挑笑點、14B i2v 加 lightx2v 4 步 LoRA 讓它動、ffmpeg 疊字幕，附 prompt、參數與每鏡耗時。',
    excerpt:
      'IG 連續劇《和狗互穿的日子是真狗啊》用貓狗靈魂互換加「第一集」鉤子拿到約 2.7 萬讚，我借它的結構，在 RTX 4070 用 Wan2.2 做了原創角色的 15 秒 EP1。關鍵是先用 5B 生出「貓叼球」這種笑點關鍵格再丟 i2v——模型沒演對時改字幕配合畫面，比重跑一鏡 5 到 14 分鐘划算。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'AI 萌寵', 'image-to-video', 'RTX 4070', 'ffmpeg', '短影音'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '為什麼要先生關鍵格，不直接文字生影片？',
        a: '這類喜劇的笑點是「某隻動物在做不屬於牠的動作」，例如貓嘴裡叼著網球。先用 5B 只生 1 格、一張 85 到 160 秒，可以多抽幾張挑出笑點已經在畫面裡的那張，再讓 14B i2v 只負責讓它動。',
      },
      {
        q: '模型沒照 prompt 演出動作怎麼辦？',
        a: '我的鏡 2 寫了搖尾巴吐舌，模型只演出叼球後掉球。我沒重跑，把字幕改成「可是嘴巴太小，咬不住…」，掉球變成笑點。字幕最後才疊，改它幾乎沒有成本。',
      },
      {
        q: '角色在不同鏡頭會不會長得不一樣？',
        a: '我每一鏡都完整寫品種、毛色和項圈顏色，這次三鏡看起來是同一組角色。但這只是 3 鏡的單一經驗，集數多、場景變化大時可能需要參考圖等更強的鎖定方式。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-skill-not-triggering-description-budget',
    title: 'Claude Code skill 叫不到？實測 6 個版本：description 被清單預算拿掉，只剩名字',
    metaDescription:
      'Claude Code skill 沒被觸發的實測：同一個 skill 改名稱、description 與清單預算跑 6 版，form-helper 寫滿官方觸發詞仍 0/12，調高 SLASH_COMMAND_TOOL_CHAR_BUDGET 後 12/12。附檢查與修法。',
    excerpt:
      '照官方建議把 description 寫好，skill 還是可能叫不到。我在裝了兩百多個 skill 的 Claude Code 測同一個借用單 skill 的 6 個版本：取名 form-helper 時 description 寫再好都是 0/12，因為清單超出預算時，最少被叫的 skill 會先被拿掉 description，新 skill 只剩名字。調高預算或被叫過之後都變成 12/12。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code Skill', 'Agent Skills', 'skill-doctor', 'skillOverrides', '觸發測試', 'A/B 測試'],
    publishDate: '2026-11-26',
    faqItems: [
      {
        q: '怎麼知道我的 skill 在清單裡有沒有 description？',
        a: '在專案目錄跑 claude -p「照 skill 清單原文列出某某 skill 那一條，不要改寫」，回來只有名稱就是 description 被拿掉了。/doctor 會估算清單成本，用 --debug 啟動時清單超出預算會在 debug log 留警告。',
      },
      {
        q: '清單預算是多少？可以調嗎？',
        a: '官方文件寫預算是模型 context window 的 1%。可以在 settings 設 skillListingBudgetFraction（例如 0.02 是 2%），或用環境變數 SLASH_COMMAND_TOOL_CHAR_BUDGET 指定固定字數。調高的代價是每一輪都多佔這些 context。',
      },
      {
        q: '不想調預算，還有什麼辦法？',
        a: '跑 /skill-doctor 找出從沒用過的 skill，在 skillOverrides 設成 off，或設 name-only 只留名稱。最根本的是名稱直接寫做什麼事，例如 facility-booking-form，description 被拿掉也還叫得到。plugin 的 skill 要從 /plugin 管。',
      },
      {
        q: 'skill 很少的人也會遇到嗎？',
        a: '不會。清單沒超出預算時每個 skill 的 description 都在，官方建議的 description 寫法就夠用。我是因為環境裡有 242 個從沒用過的 skill 才遇到。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-digital-twin-deep-interview-stanford-test',
    title: 'AI 數位分身用深度訪談真的比較準？史丹佛 1,052 人論文查證，加上我縮小重做的 12 題實驗',
    metaDescription:
      '曾博恩業配引用的史丹佛 AI 數位分身研究：2 小時 AI 深度訪談，新版論文訪談 83%、問卷 82%、人口資料 74%。附可直接貼進 ChatGPT 或 Claude 的訪談提示詞與縮小版實驗結果。',
    excerpt:
      '曾博恩幫《AI 超級大腦》業配的「AI 深度訪談數位分身」，出自史丹佛 1,052 人、每人 2 小時 AI 訪談的論文。2026 年新版論文寫的是訪談 83%、問卷 82%、只給人口資料 74%——訪談有用但和填問卷差不多，我縮小重做 12 題也只多猜中 1 題，提示詞免費就能自己跑。',
    category: 'AI 工具',
    tags: ['AI 數位分身', 'AI 分身', '深度訪談', '史丹佛', 'Generative Agents', 'ChatGPT', 'Claude', '提示詞'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'AI 數位分身的準確度到底是 85% 還是 83%？',
        a: '兩個都是同一篇論文的數字。2024-11 第一版寫訪談分身達到本人兩週重答一致性的 85%；2026-06 第三版分開列出，只用訪談是 83%，訪談加問卷是 86%。引用時建議寫清楚版本。',
      },
      {
        q: '要做到論文那種效果，需要訪談多久？',
        a: '論文每人訪談 2 小時。我的縮小版只有 8 輪問答，記憶檔已經能多答對一題，但沒問到的面向一樣猜不中。實際用時，至少把提示詞裡的六個主題都講到。',
      },
      {
        q: '一定要買課程或工具才能做嗎？',
        a: '不用。方法公開在論文裡，史丹佛的程式碼以 MIT 授權開源，一段訪談提示詞就能在 ChatGPT 或 Claude 裡跑。課程可能有的價值是引導和陪練，但技術本身沒有門檻。',
      },
    ],
    featured: false,
  },
  {
    slug: 'one-scene-ten-animation-styles-comfyui-wan22',
    title: '一個場景換十種動畫風格怎麼做？拆解留言比讚多的 IG Reel，用 ComfyUI Wan2.2 本機重做 4 種風格',
    metaDescription:
      '拆解 yleintech 的「10 Claude Animation styles」Reel：先鎖構圖生靜態圖、再轉動畫。在 RTX 4070 用 ComfyUI Wan2.2 5B 生圖、i2v 14B 轉 3 秒動畫，重做 Glow Sketch、Lego、Pixel Art、Explainer 3D，附 prompt、耗時與鎖不住構圖的原因。',
    excerpt:
      'IG 帳號 yleintech 的 Reel 把同一台紅色敞篷車換成霓虹線稿、樂高、像素等 10 種畫風，靠「留言 Style 拿 prompt」拿到 6,317 則留言、比讚還多。我在 RTX 4070 用 Wan2.2 重做 4 種風格全部出片——只換 prompt 鎖不住構圖，要做到原片效果得補圖片編輯模型。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'AI 動畫', 'image-to-video', 'Instagram Reels', 'RTX 4070', '畫風轉換'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '「一張底圖換十種風格」最少需要哪些模型？',
        a: '最少一個能生圖的模型加一個 image-to-video 模型。我用 Wan2.2 TI2V 5B 只生 1 格當文生圖、Wan2.2 I2V 14B 轉動畫，不用另外下載圖片模型。要讓構圖完全一樣，再加一個圖片編輯模型或 ControlNet。',
      },
      {
        q: '固定 seed 能不能讓每種風格構圖一樣？',
        a: '不能。seed 固定只保證同一段 prompt 重跑會得到同一張圖；prompt 換了風格描述，構圖就會變。我實測 4 種風格的車位置和大小都不同。',
      },
      {
        q: 'RTX 4070 12GB 跑得動嗎？',
        a: '跑得動。靜態圖用 5B fp16、動畫用 14B fp8 加 lightx2v 4 步 LoRA，480×832、49 格，4 種風格都沒有 OOM。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-cat-reel-character-consistency-wan22-i2v',
    title: 'AI 寫實貓 Reel 怎麼保持同一隻貓？77 萬讚「差點落水裝沒事」用 Wan2.2 定裝圖 i2v 本機重做',
    metaDescription:
      '拆解 77 萬讚的 AI 寫實貓 IG Reel，在 RTX 4070 用 ComfyUI Wan2.2 重做：先生一張定裝圖，每個鏡頭都從它跑 i2v 14B，兩鏡同一隻貓。附 prompt、節點設定、耗時，以及從定裝圖或上一鏡最後一格接續的取捨。',
    excerpt:
      'IG 帳號 michi_mono_ 的 AI 寫實貓 Reel，貓差點掉進河裡再一臉不爽裝沒事，五天拿到 77 萬讚。我在 RTX 4070 用 Wan2.2 重做：先生定裝圖、每鏡都從它跑 i2v，兩鏡終於是同一隻貓——一集 6 秒本機約 15 分鐘，值得做成系列。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', '角色一致性', 'image-to-video', 'Instagram Reels', 'RTX 4070', 'AI 萌寵'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'AI 影片每個鏡頭的角色長得不一樣，最簡單的解法是什麼？',
        a: '先生一張角色定裝圖，每個鏡頭都用 image-to-video 從這張圖起跑，prompt 只寫動作不再描述外觀。我用 Wan2.2 I2V 14B 實測，兩個鏡頭的花紋、紅項圈和臉型一致；只用文字生成時，第二鏡的貓從立耳變成摺耳。',
      },
      {
        q: '第二個鏡頭要從定裝圖還是上一鏡的最後一格起跑？',
        a: '從定裝圖起跑角色最穩，但每鏡開頭姿勢相同，剪接會跳；從上一鏡最後一格起跑動作連續，但最後一格沒拍到的細節會消失，我這次的紅項圈就是這樣不見的。要接續，就讓最後一格的角色正面入鏡。',
      },
      {
        q: 'RTX 4070 12GB 跑得動 Wan2.2 I2V 14B 嗎？',
        a: '跑得動。用 fp8 版本加 lightx2v 4 步 LoRA，480×832、73 格的鏡頭每支約 5 分鐘，沒有 OOM。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ig-choose-your-path-ai-horror-series-comfyui-wan22',
    title: 'IG「你會怎麼選」AI 互動短劇怎麼做？拆解 6.7 萬讚的留言投票公式，用 ComfyUI Wan2.2 做原創第 1 集',
    metaDescription:
      '拆解 IG 帳號 whoisthere.ai 的 AI 懸疑互動連載：七步文案公式、留言 A 或 B 決定下一集。在 RTX 4070 用 ComfyUI Wan2.2 做原創第 1 集，附關鍵格與 i2v 指令、ffmpeg 字幕、計票腳本與實測耗時。',
    excerpt:
      'IG 帳號 whoisthere.ai 的 AI 懸疑連載「名單」，用第二人稱、阿嬤傳 LINE 警告和「留言 A 或 B 決定下一集」，一集拿到 6.7 萬讚、2,433 則留言。我照同一套結構在 RTX 4070 用 Wan2.2 做了原創第 1 集——一集約 65 分鐘 GPU、還沒有聲音，值得做但要先補音效、另開帳號。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'AI 短劇', '互動故事', 'Instagram Reels', 'RTX 4070', 'ffmpeg'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '「你會怎麼選」互動短劇的基本結構是什麼？',
        a: '七步：第二人稱定身分、日常場景出異常、親人傳訊警告、證據釘死、A／B 二選一、留言投票決定下一集、追蹤才看得到結局。重點是兩個選項都合理，觀眾才會想投票。',
      },
      {
        q: 'RTX 4070 做一集要多久？',
        a: '我的 4 鏡試片：Wan2.2 5B 生 8 張候選關鍵格約 14 分鐘，14B i2v 生 4 個 5 秒鏡頭約 50 分鐘，合計約 65 分鐘，不含排隊時間。',
      },
      {
        q: '畫面裡的中文字可以讓 AI 直接生嗎？',
        a: '不建議。我這次手機畫面上的 LINE 泡泡是 AI 畫的，裡面全是亂碼。要讓觀眾讀的字，一律用 ffmpeg drawtext 疊上去。',
      },
    ],
    featured: false,
  },
  {
    slug: 'rgbmocap-video-to-mocap-mediapipe-bvh',
    title: 'RGBMoCap 是什麼？影片轉 3D 動捕可串 Blender、Unreal，附 MediaPipe 轉 BVH 的 CPU 輕量做法',
    metaDescription:
      'Threads 爆紅的 toyxyz RGBMoCap：Windows 影片轉 SMPL-X 動作，匯出 FBX／BVH、即時串 Blender 與 MetaHuman。整理安裝空間 41.23 GiB、模型非商用授權，並實作 MediaPipe 轉 BVH 的 CPU 版，讀回骨頭方向誤差 0°。',
    excerpt:
      'RGBMoCap 是 toyxyz 2026-10 開源的 Windows 程式，一段普通影片就能轉成 SMPL-X 動作、匯出 FBX／BVH，還能即時串到 Blender 和 Unreal MetaHuman。基本模型就要 41.23 GiB、多數模型限非商用——我改用 MediaPipe 做 CPU 輕量版，690 幀轉 BVH、骨頭方向誤差 0°，代價是沒有位移、手指和腳底修正。',
    category: 'AI 工具',
    tags: ['RGBMoCap', '動作捕捉', 'MoCap', 'MediaPipe', 'BVH', 'three.js', 'Blender', 'Unreal Engine'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'RGBMoCap 可以商用嗎？',
        a: 'App 程式碼是 MIT，但它使用的 GVHMR、PromptHMR、MAMMA 等模型和 SMPL-X 人體模型都限非商用或研究用途，商用前要逐一看模型授權。',
      },
      {
        q: 'RGBMoCap 需要什麼電腦？',
        a: '64-bit Windows、NVIDIA 顯卡與驅動、OpenGL 4.3。三個基本模型安裝後約 41.23 GiB，六個離線模型全裝約 72.46 GiB；MAMMA 和 PromptHMR 還要 Visual Studio 2022 C++ Build Tools 與 CUDA Toolkit 12.8。',
      },
      {
        q: '沒有 NVIDIA 顯卡能做影片轉動捕嗎？',
        a: '可以做簡化版。用 MediaPipe PoseLandmarker 在 CPU 上抓 33 個 3D 關節再轉成 BVH，我實測每秒 6.4 幀，但沒有全身位移、手指與腳底接觸修正。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-youtube-learn-skill-reads-captions',
    title: 'Claude 會看 YouTube 學技能嗎？其實是讀字幕：youtube-learn skill 實測，21 分鐘教學 1 分鐘變 SKILL.md',
    metaDescription:
      'IG 爆紅 Reel 說 Claude 能看 YouTube 學任何技能。實際做法是抓字幕和影格交給 Claude 讀。附完整 youtube-learn SKILL.md 與 72 行抓字幕腳本、3 支影片實測、只讀字幕的限制，以及何時改用會抽影格的 claude-video。',
    excerpt:
      '一支 40.6 秒的 IG Reel 宣稱「Claude 現在能看 YouTube 影片學任何技能」，3 天拿到 1,707 則留言，靠的是留言 YouTube 換私訊。Claude 其實是讀字幕：我寫的 youtube-learn skill 把 21 分鐘剪映教學在 1 分 03 秒內整理成 165 行 SKILL.md——講方法的影片夠用，軟體操作類要改用會抽影格的 claude-video。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Skills', 'YouTube 字幕', 'youtube-transcript-api', 'yt-dlp', 'claude-video', 'Instagram Reels', '短影音拆解'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'Claude 能直接看 YouTube 影片嗎？',
        a: 'Claude Code 沒有內建播放 YouTube 的能力。這類 skill 是在你的電腦上用 yt-dlp 或 youtube-transcript-api 抓字幕，進階版再用 ffmpeg 抽影格，把文字和截圖交給 Claude 讀。',
      },
      {
        q: '只讀字幕的做法什麼影片不適用？',
        a: '沒有字幕的影片做不了，要先用 Whisper 轉錄。軟體操作教學也吃虧，因為「點這裡」的「這裡」只在畫面上，字幕沒有。講方法、講觀念的影片用字幕就夠。',
      },
      {
        q: '要抽影格的話用什麼？',
        a: 'GitHub 的 bradautomates/claude-video（MIT，2026-11-25 約 2.1 萬星）提供 /watch，會下載影片、抽帶時間點的影格並抓字幕，沒字幕時可用本機 WhisperX。需要 Python 3.10+、FFmpeg、最新版 yt-dlp，抓 YouTube 還要 Deno。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ig-real-or-ai-reel-comment-dare-breakdown',
    title: 'IG「Can you tell if this is AI?」Reel 怎麼拿到 1.2 萬留言？拆解 31.5 秒一鏡換人換景與留言 DARE，附 ComfyUI 試片',
    metaDescription:
      '用 yt-dlp、ffmpeg、Whisper 拆解 hustlewithfranklin 10.8 萬讚的真假猜謎 Reel：0 個剪接點、一句台詞換一次畫面、第 28 秒叫你留言 DARE 拿連結。附 ComfyUI Wan2.2 同格式試片、耗時與值不值得做的判斷。',
    excerpt:
      'AI 副業帳號 hustlewithfranklin 的 31.5 秒 Reel 一鏡到底，每講一句話就把懷裡的人、手上的東西或背景換掉，8 天拿到 108,677 讚、12,040 則留言。留言整齊的原因是片尾字卡「Comment down "DARE"」換連結——問句字卡和一句一換可以直接借，真人版我不建議照抄。',
    category: 'AI 工具',
    tags: ['Instagram Reels', '短影音拆解', 'AI 影片', 'Real or AI', '留言自動私訊', 'ComfyUI', 'Wan2.2', 'Whisper'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '這支 Reel 是用什麼 AI 工具做的？',
        a: '影片和說明欄都沒寫，工具連結要留言 DARE 才會私訊給你。我沒有留言去拿，所以不確定。從畫面看是在同一個連續鏡頭裡替換人物、物件和背景，屬於 video-to-video 的局部替換。',
      },
      {
        q: '為什麼留言幾乎都是同一個字？',
        a: '片尾約第 28 秒起畫面掛「Comment down "DARE"」，口白同時說留言 DARE 就給連結。這是留言關鍵字觸發私訊的做法，留言內容因此整齊得像投票。',
      },
      {
        q: '本機用 ComfyUI 做一支同格式試片要多久？',
        a: '我在共用的 RTX 4070 12GB 上用 Wan2.2 ti2v 5B，關鍵格 1,306 秒、3 秒影片 1,612 秒，都包含等 GPU 佇列的時間，合計約 49 分鐘。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-cat-fishing-fail-reel-wan22-split-shot',
    title: 'AI 貓咪出糗影片怎麼做？拆解 166 萬讚釣魚貓，Wan2.2 拆兩鏡解決翻倒變形',
    metaDescription:
      '拆解 Bro & Dickens 166 萬讚的 AI 釣魚貓 Reel，在 RTX 4070 用 ComfyUI Wan2.2 重做原創版：5B 生關鍵格、14B i2v 一鏡演出魚打臉，再從第 36 格接第二鏡修好貓翻倒變形，附 prompt、參數與耗時。',
    excerpt:
      'Bro & Dickens 的 AI 貓短片〈Bro Is Not Much of a Fisherman!〉發布 4 天拿到約 166 萬讚，結構是寫實手機畫面加「貓 vs 大自然，貓輸」的一鏡一梗。我在 RTX 4070 用 Wan2.2 重做原創版，一鏡到底後半貓會變形——從魚打臉那格接第二鏡、prompt 只寫倒地，結尾就完整了。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'AI 萌寵', 'image-to-video', 'RTX 4070', 'Higgsfield', '短影音'],
    publishDate: '2026-11-26',
    faqItems: [
      {
        q: '這支 Bro & Dickens 的貓短片是用什麼做的？',
        a: '說明欄寫「Made with @higgsfield.ai」。Higgsfield 是把多家影片模型包在一起的付費平台，這支片實際用哪個底層模型，對方沒有公開。',
      },
      {
        q: 'i2v 影片後半段角色變形怎麼辦？',
        a: '我的做法是拆鏡：從第一鏡抽出動作轉折那一格（這次是第 36 格，魚剛打到臉），當第二鏡的起始圖，prompt 只寫後半段動作，再把兩鏡在那一格接起來。這次結尾的貓從一團毛球變回頭和四肢完整。',
      },
      {
        q: '本機做一支這種萌寵出糗片要多久？',
        a: '我在 RTX 4070 上，關鍵格 861 秒、第一鏡 1,047 秒、第二鏡 616 秒，都包含等 GPU 佇列的時間，加起來約 42 分鐘。佇列裡同時有其他任務，單獨跑會短很多。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-cat-night-fishing-reel-phone-footage-prompt-wan22',
    title: 'AI 寫實貓影片怎麼像手機拍的？拆解 38 萬讚橘貓夜釣 Reel，Wan2.2 同 seed 實測 3 種風格 prompt',
    metaDescription:
      '拆解 IG cat_vlog365 38.7 萬讚的 AI 橘貓夜釣 Reel，在 RTX 4070 用 ComfyUI Wan2.2 5B 文生影片重做三鏡 9 秒試片，再用同一個 seed 比較無風格、手機夜拍、第一人稱 POV 三種 prompt，附亮度數據、耗時與道具消失的取捨。',
    excerpt:
      'IG 帳號 cat_vlog365 的 AI 橘貓夜釣 Reel 只有一個昏暗的堤防畫面，11 月 1 日發布後拿到 38.7 萬讚。我在 RTX 4070 用 Wan2.2 同 seed 比三種風格字串——加「第一人稱 POV、曝光不足」最像旁人隨手拍，但釣竿會不見，正式版要先做定裝圖。',
    category: 'AI 工具',
    tags: ['Wan2.2', 'ComfyUI', 'AI 影片', 'AI 萌寵', 'prompt', 'Instagram Reels', 'RTX 4070', 'Higgsfield'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '這支橘貓釣魚 Reel 是用什麼做的？',
        a: '說明欄寫「created in @higgsfield.ai」，IG 也標了「AI 內容」。Higgsfield 上面實際用的是哪個影片模型，對方沒有公開。',
      },
      {
        q: '本機做得出同樣的寫實手機感嗎？',
        a: '做得出接近的效果。我用 Wan2.2 5B 文生影片，在 prompt 後面接「第一人稱 POV、曝光不足、業餘手機畫面」這類字串，畫面亮度和構圖最接近原片；但道具容易消失，正式版要先生定裝圖再走 i2v。',
      },
      {
        q: 'RTX 4070 生一鏡要多久？',
        a: '480×832、73 格、20 steps 的 5B 文生影片，模型已經載入時一鏡約 105 秒；第一鏡要載入模型，約 189 秒。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-virtual-employee-plumber-ip-short-drama',
    title: '水電行用 AI 虛擬員工拍短劇怎麼紅？拆解「江澈」換身連續劇的 5 個零件，用 ComfyUI Wan2.2 做一支預告',
    metaDescription:
      '嘉義億家水電用 AI 虛擬水電工「江澈」拍換身連續劇，帳號從兩位數讚做到 3.2 萬粉絲。拆解固定主角臉、本業開場、換身反差、中韓雙語字幕、完結前回顧五個零件，並用 ComfyUI Wan2.2 在 RTX 4070 做原創預告，附參數與耗時。',
    excerpt:
      '嘉義億家水電用 AI 生成的虛擬水電工「江澈」拍換身連續劇，最終集前的回顧 Reel 三天拿到 8,296 讚，帳號 3.2 萬粉絲。我照同一套結構用 ComfyUI Wan2.2 做了原創預告，一鏡約 105 秒——生成不是瓶頸，沒有固定角色臉就撐不起 IP。',
    category: 'AI 工具',
    tags: ['AI 虛擬員工', 'AI 短劇', 'Wan2.2', 'ComfyUI', 'Instagram Reels', '品牌經營', 'ffmpeg', 'RTX 4070'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '江澈是真人還是 AI？',
        a: 'AI 生成的虛擬水電工。億家水電的 IG 自介寫「江澈｜虛擬水電工」，Reel 也標了「AI 內容」。',
      },
      {
        q: '傳統行業用 AI 虛擬員工拍短劇，最關鍵的是哪一步？',
        a: '先固定一張主角臉。觀眾追的是同一個角色，每支都換臉就累積不了 IP。我用純文字生成三個鏡頭，第三鏡的角色就變了畫風和長相，正式做要先定角色圖再跑 image-to-video。',
      },
      {
        q: 'RTX 4070 用 Wan2.2 5B 生一個鏡頭要多久？',
        a: '我的設定是 480×832、73 格、20 steps，每個鏡頭約 105 秒，用 ComfyUI history 的開始和完成時間算出來。',
      },
      {
        q: '雙語字幕要讓 AI 直接生在畫面上嗎？',
        a: '不要。模型生的字是亂碼，我這次霓虹招牌就生出假中文。字幕用 ffmpeg drawtext 疊，中文用微軟正黑體、韓文用 Malgun Gothic。',
      },
    ],
    featured: false,
  },
  {
    slug: 'superpower-what-if-shorts-story-script-edge-tts',
    title: '「超能力？」Shorts 為什麼衝到 36 萬觀看？拆解故事腳本骨架，用 Python + edge-tts 一鍵產原創版',
    metaDescription:
      '拆解 172 秒 Shorts〈超能力？〉：36.1 萬觀看是同頻道中位數 3,050 的 100 倍以上，版面沒變，爆的是「先爽、付代價、一路加碼、反轉回扣開頭」的腳本。附 Python + edge-tts + ffmpeg 一鍵產 1080×1920 成片的做法與 Whisper 對齊驗證。',
    excerpt:
      '對岸頻道「逆时针川枫李不帅」的 172 秒 Shorts〈超能力？〉用遊戲跑酷當背景、AI 男聲講第二人稱腦洞故事，三天 36.1 萬觀看。同頻道同版面的中位數只有 3,050——爆的是腳本骨架，我照骨架寫了原創腳本，用 Python + edge-tts 一鍵產出 53.6 秒成片。',
    category: 'AI 工具',
    tags: ['YouTube Shorts', '短影音拆解', '腳本結構', 'edge-tts', 'ffmpeg', 'Python', 'AI 配音', 'Whisper'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '〈超能力？〉這支 Shorts 的流量是靠什麼撐起來的？',
        a: '同頻道最近 30 支 Shorts 用的是同一套版面，觀看中位數 3,050，只有這支衝到 36 萬。差別在題材和腳本：第二人稱願望題、每段加碼、結尾回扣開頭的反轉。',
      },
      {
        q: '一鍵產片需要哪些工具？',
        a: 'Python 3.11 加 edge-tts 套件、有 libass 的 ffmpeg 與 ffprobe、一個中文字型。腳本依標點切短語，逐句合成語音、量長度、產 ASS 字幕，再用 ffmpeg 合成 1080×1920 影片。',
      },
      {
        q: '可以直接用別人的遊戲跑酷畫面當背景嗎？',
        a: '不建議。有版權問題，也容易被判成重複內容。自己錄一段遊戲畫面循環使用，或用影片生成模型做背景比較安全。',
      },
    ],
    featured: false,
  },
  {
    slug: 'what-if-tilapia-weight-doubling-exponential-shorts',
    title: '吳郭魚每小時重量加倍會怎樣？拆解 What-if 爆款 Reel，用 Python 算里程碑、ComfyUI 做試片',
    metaDescription:
      '拆解 DudeFishinG 2.8 萬讚的 What-if Reel：1 公斤吳郭魚每小時加倍，第 30 小時比台北 101 重、第 83 小時比地球重。附 log2 里程碑腳本、黑洞公式，以及 RTX 4070 用 ComfyUI Wan2.2 5B 做 12 秒試片的耗時與失敗鏡頭。',
    excerpt:
      '台灣釣魚地圖帳號 DudeFishinG 在 2026-11-02 發的 What-if Reel，問「釣到的吳郭魚每小時重量加倍會怎樣」，拿到 2.8 萬讚、230 則留言。我用 log2 腳本算出第 30 小時比台北 101 重、第 128 小時塌成黑洞，再用 ComfyUI Wan2.2 5B 做出 12 秒試片——換題材就能量產，但 5B 畫不準地標和魚種。',
    category: 'AI 工具',
    tags: ['AI 影片', 'What-if', '指數成長', 'Wan2.2', 'ComfyUI', 'Instagram Reels', '短影音拆解', 'RTX 4070'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '吳郭魚每小時重量加倍，真的第 30 小時就比台北 101 重嗎？',
        a: '照數學是。1 公斤加倍 29.4 次就超過 7 億公斤，也就是台北 101 常見引用的約 70 萬公噸。字幕無條件進位寫成第 30 小時。',
      },
      {
        q: '魚為什麼最後會變成黑洞？',
        a: '假設魚一直維持水的密度，質量到大約 1.3 億個太陽時，它的半徑會等於自身的史瓦西半徑，第 127.6 小時達到。這是理想化計算，真實天體會先被自身重力壓縮。',
      },
      {
        q: '用 RTX 4070 做一支 What-if 短片要多久？',
        a: 'Wan2.2 ti2v 5B、480×832、49 幀、20 步，沒排隊時一個鏡頭約 90 秒。這次和其他任務共用佇列，4 次生成從送出到全部完成約 24 分鐘。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-absurd-stunt-reel-corn-volcano-wan22',
    title: 'AI 荒謬特技短片怎麼做？拆解 63 萬讚「玉米倒進火山」，用 Wan2.2 做柴犬原創版',
    metaDescription:
      '拆解 uncle.rajuu 63.4 萬讚的 AI 短片：一桶玉米倒進火山變爆米花再噴回直升機。整理一句話假設、固定機位、反咬結尾三個可複製元素，並在 RTX 4070 用 ComfyUI Wan2.2 做 4 鏡柴犬版，附 prompt、耗時與失敗鏡頭。',
    excerpt:
      'IG 帳號 uncle.rajuu 的 13 秒 AI 短片讓大叔把一桶玉米倒進火山，火山口變爆米花又噴回機艙淹沒他，兩天 63.4 萬讚。我用 ComfyUI Wan2.2 5B 做了 4 鏡柴犬版，反轉成立，但「倒下去」的動作生不出來——關鍵動作要先生關鍵格再用 14B i2v 補。',
    category: 'AI 工具',
    tags: ['AI 影片', 'AI 短劇', 'Wan2.2', 'ComfyUI', 'Instagram Reels', '短影音拆解', 'Higgsfield', 'RTX 4070'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '這支玉米倒火山的影片是用什麼 AI 做的？',
        a: '說明欄只有 #higgsfield 標籤。Higgsfield 是把多家影片模型包在一起的平台，這支片用了哪個底層模型、有沒有參加 Higgsfield Earn，對方都沒有公開。',
      },
      {
        q: '玉米倒進熔岩真的會變爆米花嗎？',
        a: '影片是 AI 生成的，畫面不是真實拍攝。我沒有做過實驗，這篇不對真實物理結果下結論。',
      },
      {
        q: '本機做一支 4 鏡的這種短片要多久？',
        a: '我在 RTX 4070 12GB 上用 Wan2.2 ti2v 5B，4 鏡從送出到完成分別是 1,286、1,031、1,272、665 秒，都包含等 GPU 佇列的時間，合計約 71 分鐘。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-15-animation-styles-ad-skill-starpop',
    title: '15 種 Claude 動畫風格廣告怎麼做？拆解 agentchad 爆款 Reel，寫成 skill 並用 Wan2.2 實測 4 種',
    metaDescription:
      'IG 爆款「15 Claude Animation Styles」拆解：留言比讚多是留言換 skill，畫面出自 Starpop。我把腳本分鏡寫成 Claude skill 實測，再用 RTX 4070 跑 Wan2.2 5B 生成 Pixar、黏土、羊毛氈、紙片 4 種風格對照。',
    excerpt:
      'agentchad.io 在 2026-11-11 發的「15 Claude Animation Styles」把同一個書桌場景換成 15 種畫風，4,089 讚、5,123 留言，畫面其實出自 Starpop，Claude 負責腳本和提示詞。我把 Claude 那一半寫成 skill 實測可用，本機 Wan2.2 5B 只做得出 Pixar 這類常見風格——黏土、羊毛氈要先補圖像模型。',
    category: 'AI 工具',
    tags: ['Claude', 'Claude Code skill', 'AI 廣告', '動畫風格', 'Starpop', 'ComfyUI', 'Wan2.2', 'Instagram Reels'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '「15 Claude Animation Styles」的畫面是 Claude 生成的嗎？',
        a: '不是。片頭寫 made with Starpop，畫面出自 Starpop 這個 AI 廣告平台。Claude 是語言模型，負責的是腳本、分鏡、字幕和每種風格的提示詞。',
      },
      {
        q: '為什麼這支 Reel 的留言比讚還多？',
        a: '說明第一行要觀眾留言 ANIMATE 才送 skill，所以 5,123 則留言大多是索取 skill 的人，不代表討論熱烈。',
      },
      {
        q: '本機 Wan2.2 5B 做得出黏土、羊毛氈風格嗎？',
        a: '我只靠文字提示詞實測時做不到：黏土那支幾乎是寫實真人，羊毛氈只多了一頂毛線帽。Pixar 和漫畫類風格效果較好。',
      },
      {
        q: '要怎麼讓手作材質風格更像原片？',
        a: '先用圖像模型或圖片編輯模型把同一張底圖轉成每種風格的第一格，再把它交給 Wan2.2 i2v 做成動畫，材質在出圖那一步就定型。',
      },
    ],
    featured: false,
  },
  {
    slug: 'sprite-stacking-skill-pseudo-3d-pixel-art',
    title: 'Sprite Stacking 是什麼？用 AI skill 把 4 張像素圖疊成可旋轉的偽 3D，實測做成小遊戲',
    metaDescription:
      'sprite-stacking 是 2026-11 開源的 agent skill：畫俯視、側視、前視、後視 4 張像素圖，它雕成幾十層切片，疊起來就是能轉 360 度的偽 3D 物件。我實測做出 4 個物件和一款可玩小遊戲，附安裝、渲染器寫法與 4 個坑。',
    excerpt:
      'danielwh2/sprite-stacking 是 2026-11-20 開源的 MIT agent skill，把 4 張正交像素圖雕成一排俯視切片，每層旋轉後抬 1px 疊起來，就是能轉 360 度的偽 3D 物件。4 天 772 星，我實測切出機車、房子、樹、珍奶杯並接成小遊戲——適合俯視角道具與建築，做會動的角色成本就高了。',
    category: 'AI 工具',
    tags: ['sprite stacking', '偽 3D', '像素藝術', 'Claude Code skill', 'agent skill', 'Canvas', '小遊戲'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'Sprite stacking 跟真正的 3D 有什麼差別？',
        a: 'Sprite stacking 只是把一排 2D 俯視切片旋轉後往上疊，畫布仍然是 2D，沒有 3D 模型和光照計算。鏡頭俯角是固定的壓扁比例，看不到物件底部。',
      },
      {
        q: '沒有生圖工具也能用 sprite-stacking skill 嗎？',
        a: '可以。SKILL.md 寫明沒有生圖工具時，agent 用一段 Python 直接畫出 4 視圖。我這次的 4 個物件都是這樣畫的。',
      },
      {
        q: '切片數要設多少？',
        a: 'skill 建議 15–20 層是粗獷復古風、32–48 層是細節風。自己用 Python 畫 4 視圖時，切片數設成側視圖原始高度（含外框），每層才會落在原本的像素上。',
      },
      {
        q: '為什麼我的圓形物件被雕成方柱？',
        a: '圓形部分比底座窄時（塔、氣球、杯子），要加 --round 參數，俯視圖也要畫成像素圓形，否則雕刻結果會是方的。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-canvas-animation-10-styles-one-volcano',
    title: '一座火山 10 種動畫風格怎麼做？拆解 Matt Penny 的 Claude Reel，用 Canvas 程式動畫重做一版',
    metaDescription:
      '拆解 IG「10 Claude Animation styles」火山 Reel：把 prompt 拆成固定主題加風格規則，Claude 寫出水墨、像素、藍圖、霓虹等 10 支 Canvas 動畫，單一 16 KB HTML、無套件。附 prompt、程式結構、Playwright 驗證與限制。',
    excerpt:
      'Matt Penny 在 2026-11-21 發的 IG Reel 把同一座火山做成 10 種 Claude 動畫風格，984 讚、569 則留言，留言多是因為「留言 VOLCANO 拿 prompt」。我把 prompt 拆成固定主題加風格規則，讓 Claude 寫出 10 支 Canvas 動畫放進一個 16 KB 的 HTML——零 GPU、換主題就能再出一支，但只做得出幾何類風格。',
    category: 'AI 工具',
    tags: ['Claude', 'Claude Code', 'Canvas', '程式動畫', '動畫風格', 'Instagram Reels', 'prompt 設計', 'Playwright'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '「10 Claude Animation styles」的畫面是 Claude 生成的影片嗎？',
        a: '不是影片模型生成的。Claude 寫的是程式，每種風格是一支 HTML Canvas 動畫，在瀏覽器裡跑起來再錄成影片。我照這個做法重做的 10 格都是 Canvas 2D 程式畫的。',
      },
      {
        q: '要怎麼讓 10 種風格的構圖一致？',
        a: '把 prompt 拆成兩段：固定的 BASE 寫死尺寸、山的位置、火山口、熔岩柱和火花，只換後面的風格規則。程式上把山形和粒子拋物線抽成共用函式，每種風格只負責外觀。',
      },
      {
        q: '原帖的 10 組 prompt 去哪拿？',
        a: '原帖要留言 VOLCANO 才會私訊。我沒有留言去拿，文章裡的 10 條風格規則是我自己寫的，完整 prompt 可以在 html.yanchen.app/volcano-10-styles 每一格的 Prompt 按鈕看到。',
      },
      {
        q: '這種程式動畫能做黏土或寫實風格嗎？',
        a: '很難。Canvas 畫的是線條、色塊和粒子，適合水墨、像素、藍圖、極簡這類幾何風格。黏土、羊毛氈、寫實這種靠材質的風格，要改用圖像或影片模型。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-md-too-long-context-audit',
    title: 'CLAUDE.md 太長 AI 就不守規則？先量每次載入多少：照官方規則寫體檢腳本，實測 8,405 tokens',
    metaDescription:
      '官方建議 CLAUDE.md 每支 200 行內，太長會降低遵守度。我照官方載入規則寫了 121 行 Python 體檢腳本，分出每次載入、碰到 paths 才載入、不載入三類，實測每次只載入 8,405 tokens，附完整程式與 gate。',
    excerpt:
      '關登元的 Reel 講全域 CLAUDE.md 長到 812 行、117KB 後 AI 開始不守規則，他分三批搬出去剩 22KB。我照官方載入規則寫了體檢腳本重量自己的設定：629 行的 AGENTS.md 其實不會被讀，每次載入只有 14 支檔、約 8,405 tokens——瘦身前先量對，才不會砍錯地方。',
    category: 'AI 工具',
    tags: ['Claude Code', 'CLAUDE.md', 'context', 'rules', 'paths', 'AGENTS.md', 'Python', '體檢腳本'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'CLAUDE.md 最長可以寫多長？',
        a: '官方記憶文件建議每支 CLAUDE.md 目標在 200 行以內，理由是越長越佔 context，遵守度也越低。這是建議值，不是硬上限。',
      },
      {
        q: 'Claude Code 會讀 AGENTS.md 嗎？',
        a: '工作目錄或上層沒有 CLAUDE.md 時才會讀。已經有 CLAUDE.md 的話，要在 CLAUDE.md 裡寫 @AGENTS.md 匯入，Claude Code 才會讀它。',
      },
      {
        q: '怎麼確認這個 session 實際載入了哪些 CLAUDE.md？',
        a: '在 Claude Code 裡跑 /context all，載入的指令檔會列在 Memory files 底下。子資料夾的 CLAUDE.md 是讀到那個資料夾的檔案才載入，啟動時不會出現在清單裡。',
      },
      {
        q: '規則只跟某種檔案有關，要怎麼避免每次都載入？',
        a: '寫成 .claude/rules 底下的 md 檔，在 frontmatter 加 paths，例如 **/*.java。Claude 讀寫到符合的檔案時才會載入這支規則。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-9-animation-styles-threejs-matterjs-to-video',
    title: 'Claude 9 種動畫風格怎麼做？用 three.js、matter.js 重做，逐格輸出成 27 秒直式影片',
    metaDescription:
      '拆解 Matt Penny 的「9 Claude Animation styles」Reel：用 Canvas 2D、three.js 0.170.0、matter.js 0.20.0 在一支 29 KB HTML 重做 9 種風格，靠 renderAt(t) 加 Playwright 逐格截圖、ffmpeg 合成 9:16 影片，附物理模擬 seek 的亂數種子坑與修法。',
    excerpt:
      'Matt Penny 的「9 Claude Animation styles」Reel 清單要留言才拿得到，我直接用 Canvas 2D、three.js 和 matter.js 在一支 29 KB 的 HTML 裡重做 9 種風格，逐格輸出成 540×960、27 秒的直式影片。關鍵是讓畫面只由時間 t 決定——物理模擬的亂數種子沒跟著 reset，倒退 seek 的畫面就會跑掉。',
    category: 'AI 工具',
    tags: ['Claude', '程式動畫', '動畫風格', 'three.js', 'matter.js', 'Playwright', 'ffmpeg', 'Instagram Reels'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: '這 9 種動畫是 AI 生成的影片嗎？',
        a: '不是。畫面全部是程式在瀏覽器裡即時畫出來的，再逐格截圖合成影片，沒有用影片模型或生圖模型。',
      },
      {
        q: '沒有顯示卡可以跑 three.js 截圖嗎？',
        a: '可以。Playwright 啟動 Chromium 時加 --use-angle=swiftshader --enable-unsafe-swiftshader，WebGL 會改用 CPU 算，速度較慢但畫面正確。',
      },
      {
        q: '為什麼不用螢幕錄影就好？',
        a: '錄影的影格取決於當下機器效能，會掉格，也無法重現。renderAt(t) 加逐格截圖，同一份程式每次輸出相同的 810 格。',
      },
    ],
    featured: false,
  },
  {
    slug: 'openjarvis-local-voice-briefing-no-api-key',
    title: 'OpenJarvis 實測：不用 API 金鑰，本機跑出會念新聞的語音晨報',
    metaDescription:
      'OpenJarvis（Stanford 開源、18,657 星、Apache-2.0）在 Windows＋RTX 4070 實測：Hacker News → 本機 gemma3:4b 摘要 → Kokoro 本機語音，產出 57 秒晨報，全程零金鑰。附安裝指令、tts_backend 設定與中文語音限制。',
    excerpt:
      'OpenJarvis 是 Stanford 團隊開源的本機 AI 助理框架（Apache-2.0、1.8 萬星），IG 說它能早上念信件給你聽、但語音要走雲端金鑰。我在 RTX 4070 上實測，把 tts_backend 改成本機 Kokoro 就跑出 57 秒新聞晨報、零金鑰——只是官方推薦模型要新版 Ollama，中英夾雜也會念歪。',
    category: 'AI 工具',
    tags: ['OpenJarvis', '本機 AI', 'Ollama', 'Kokoro TTS', 'gemma3', '語音助理', 'Claude Code', 'Instagram Reels'],
    publishDate: '2026-11-25',
    faqItems: [
      {
        q: 'OpenJarvis 一定要 API 金鑰嗎？',
        a: '不用。模型走本機 Ollama，語音設成 tts_backend = "kokoro" 就在本機合成。只有選 Cartesia、OpenAI、ElevenLabs 這類 TTS，或接 Google 服務時才需要申請憑證。',
      },
      {
        q: '沒有 NVIDIA 顯卡能跑嗎？',
        a: '我只在 RTX 4070 12GB 上測過。--profile 的能耗數字是讀 NVIDIA 的硬體計數器，其他硬體的表現我沒有實測資料。',
      },
      {
        q: '可以每天早上自動念嗎？',
        a: 'preset 設定裡有 schedule = "0 7 * * *" 這類排程欄位。我這次是手動跑 jarvis digest --fresh，沒有測排程。',
      },
    ],
    featured: false,
  },
  {
    slug: 'orca-multi-computer-bot-handoff',
    title: 'Orca 跨電腦派工實測：三台電腦 bot 兩兩互通，配對單向要配六次',
    metaDescription:
      'Orca 跨電腦派工實測：用配對連結把公司和兩台家用電腦串起來，bot 用 --on 互傳 handoff 和 question。附 orca pair 配對指令、六方向配對表、repo list 驗證法、配對碼被拒的判斷方式，以及 Mac 還沒接上的原因。',
    excerpt:
      '我在 2026-11-26 用 Orca 的配對連結把家用和公司兩台 Windows 串成一組，11-27 再加入第二台家用電腦，三台的 bot 加 --on 就能互相交接工作、發問。配對是單向的，三台兩兩互通要配六個方向，每個方向都要用 repo list 讀回對方專案才算通——Mac 的 Orca 當時沒開，還沒接上。',
    category: 'AI 工具',
    tags: ['Orca', 'AI agent', 'Claude Code', 'Tailscale', '多台電腦', 'bot 協作'],
    publishDate: '2026-11-26',
    faqItems: [
      {
        q: 'Orca 跨電腦派工需要開 SSH 或遠端桌面嗎？',
        a: '我這次不需要。公司電腦的 SSH、RDP、WinRM 都沒開，配對走 Orca 自己的連線；兩台用 Tailscale 放在同一個私人網路裡。',
      },
      {
        q: 'orca://pair 配對連結可以貼給別人嗎？',
        a: '不行。連結裡帶著那台的連線位址和裝置金鑰，拿到就能操作那台的 Orca，我把它當密碼處理，只在兩台之間傳。',
      },
      {
        q: '--on 和 --environment 差在哪？',
        a: '查那台的狀態或專案用 --environment company，例如 orca repo list --environment company；把訊息送給那台上的 bot 用 --on company，而且要寫在 --to 前面。',
      },
      {
        q: 'Orca 配對碼被拒（The host refused this pairing code）怎麼辦？',
        a: '我遇到時網路是通的，原因是手上有好幾組碼、貼到另一台已用掉的那組。配對碼是 base64 JSON，解開比對 pairedDeviceId，和主機端未使用的那組對不上就是貼錯；碼的效期 1 小時、只能用一次。',
      },
      {
        q: '三台電腦要配對幾次才能互通？',
        a: '六次。配對是單向的，A 存了 B 不代表 B 存了 A，所以每台都要各存另外兩台，每個方向再用 orca repo list --environment 讀回對方的專案清單確認。',
      },
      {
        q: 'Mac 也能用同一套方法接上嗎？',
        a: '步驟應該一樣，在 Mac 的 Orca 產生配對連結再 orca environment add，但我還沒走通。11-27 時 Mac 的 Orca 沒開，6768 埠連不上，產不了也收不了配對碼。',
      },
    ],
    featured: false,
  },
  {
    slug: 'hol-guard-claude-code-codex-runtime-test',
    title: 'HOL Guard 實測：裝在 Claude Code 上，危險指令 13 個擋 12 個，但日常 15 個動作擋 9 個',
    metaDescription:
      'HOL Guard 3.61.0 裝在 Claude Code 實測：13 個惡意案例擋 12 個，agent 無法自己核准或移除 hook，但 WebFetch 外洩與 Skill 工具漏網，預設等級日常 15 個動作擋 9 個。附隱私、移除與 SkillSpector 比較。',
    excerpt:
      'HOL Guard 是 hashgraph-online 的 Apache-2.0 開源工具，用 hook 在 Claude Code 執行每個工具之前攔截危險動作，安裝 20 秒、接上 8.8 秒。實測 3.61.0 擋下 13 個惡意案例中的 12 個，但預設等級日常 15 個動作擋 9 個——適合跑不信任 skill 的沙箱，不適合原封不動裝進主力環境。',
    category: 'AI 工具',
    tags: ['HOL Guard', 'Claude Code', 'AI Agent 資安', 'Prompt Injection', 'Hooks', 'SkillSpector'],
    publishDate: '2026-11-30',
    faqItems: [
      {
        q: 'HOL Guard 和 SkillSpector 要擇一嗎？',
        a: '不用。SkillSpector 在裝 skill 之前靜態掃描 SKILL.md 與腳本；HOL Guard 在 agent 執行每個工具之前即時攔截。實測 SkillSpector 把下毒的 evil-helper 判 100 分 DO NOT INSTALL，HOL Guard 靜態分不出它和乾淨 skill，但會在它執行腳本時擋下。',
      },
      {
        q: 'HOL Guard 會把程式碼或資料傳到雲端嗎？',
        a: '預設不會。設定檔是 telemetry = False、sync = False，實測唯一外連是從 GitHub 下載安全規則目錄；程式碼裡有 hol.org 端點，但測試期間沒觀察到連線。',
      },
      {
        q: 'agent 可以自己核准被 HOL Guard 擋下的動作嗎？',
        a: '不行。agent 在自己的環境呼叫 hol-guard approvals approve 會回 approval_cli_blocked_in_agent_context（exit code 4），移除 hook、修改 settings.json 也會被擋，只能由人到本機核准中心按。',
      },
      {
        q: 'HOL Guard 怎麼移除乾淨？',
        a: '先跑 hol-guard uninstall claude-code。實測 uninstall 不會停背景程序，之後要手動結束 hol-guard-runtime、確認 daemon 埠 4882 沒在監聽，再刪掉 .hol-guard 資料夾與安裝環境。',
      },
    ],
    featured: false,
  },
  {
    slug: 'honcho-self-hosted-agent-memory-docker',
    title: 'Honcho 自架實測：Docker 跑起 agent 記憶，換 session 4 條偏好全答回，skills 卻只能當訊息存',
    metaDescription:
      'Honcho v3.6.2 用 Docker 自架實測：寫 5 句偏好、換 session 全部答回，附 deriver 預設不動的修法，並逐字驗證它能不能把 skills 跟 memory 存在一起。',
    excerpt:
      'Honcho 是 Plastic Labs 開源的 agent 記憶伺服器（AGPL-3.0，v3.6.2），把對話丟進去，背景用 LLM 推出「這個人是誰、要什麼」，官方 docker compose 一次起 5 個容器。實測換 session 後 4 條偏好全答回，但 API 沒有 skill 資源——SKILL.md 存得進去、讀得回來，卻不會被載入成技能。',
    category: 'AI 工具',
    tags: ['Honcho', 'Agent Memory', 'Claude Code', 'Docker', 'Plastic Labs', 'AI 記憶'],
    publishDate: '2026-11-30',
    faqItems: [
      {
        q: 'Honcho 可以存 skills 嗎？',
        a: '沒有專門功能。v3.6.2 的 API 有 48 個路徑，沒有 skill 資源。SKILL.md 可以用 upload_file 存成訊息，原文完整讀回、搜尋也找得到，但 deriver 會把它拆成關於某個 peer 的事實，Honcho 也不會把它載入成 agent 的技能。',
      },
      {
        q: '為什麼寫進 Honcho 之後 conclusions 一直是空的？',
        a: 'deriver 預設要累積 512 tokens 或最舊訊息等滿 1800 秒才處理。少量短訊息會卡在門檻下，在 .env 加 DERIVER_FLUSH_ENABLED=true 並重建 deriver，實測 7.5 秒就產出 4 條結論。',
      },
      {
        q: '自架 Honcho 一定要 OpenAI key 嗎？',
        a: '一定要有 LLM key，但不限 OpenAI。預設推理用 gpt-5.4-mini、embedding 用 text-embedding-3-small；README 也提供 OpenRouter 或其他 OpenAI 相容端點的設定，模型需要支援 tool calling。',
      },
      {
        q: 'Honcho 的結論是什麼語言？',
        a: '實測輸入全是中文，deriver 產出的 conclusions 是英文；用 chat 問答時會再以中文回答。直接把 conclusions 原文注入 prompt 時要知道它是英文。',
      },
    ],
    featured: false,
  },
  {
    slug: 'watch-video-skill-claude-frames-transcript',
    title: 'watch-video skill 實測：10 秒把 3 分鐘影片拆成 60 幀加字幕',
    metaDescription:
      'watch-video skill 實測：用 yt-dlp 下載、ffmpeg 抽幀、字幕或 Whisper 轉逐字稿，讓 Claude 看影片。附安裝步驟、幀數預算表、token 估算與 4 個踩坑。',
    excerpt:
      'watch-video 是 Newuxtreme 在 2026-04 用 MIT 授權開源的 Claude skill，包裝 claude-video 的流程，打 /watch-video 就把影片拆成截圖加逐字稿交給 Claude 看。實測 TED 2 分 53 秒的影片 10 秒拆出 60 幀與 64 段字幕；YouTube 被機器人檢查擋下、字幕只抓英文——能用，但來源要挑。',
    category: 'AI 工具',
    tags: ['watch-video', 'Claude Code', 'Claude Skills', 'yt-dlp', 'ffmpeg', 'Whisper', '影片分析'],
    publishDate: '2026-12-02',
    faqItems: [
      {
        q: 'watch-video skill 怎麼讓 Claude 看影片？',
        a: '它不是把影片直接丟給模型，而是用 yt-dlp 下載影片、ffmpeg 依影片長度抽出最多 100 張 512 寬的截圖，再抓字幕或用 Whisper 轉逐字稿，把截圖路徑與帶時間碼的文字整理成報告讓 Claude 逐張讀。',
      },
      {
        q: '看一支影片大概花多少 token？',
        a: '截圖預設 512×288，依 Anthropic 圖片公式約 197 tokens 一張。3 分鐘內的影片抽 60 張約 12k tokens，10 分鐘內抽 80 張約 16k tokens，另外加上逐字稿文字。',
      },
      {
        q: 'YouTube 影片下載失敗怎麼辦？',
        a: '實測 YouTube 先回 429，再要求機器人驗證，帶瀏覽器 cookies 也沒過。可以先換成 TED 這類來源，或把影片下載到本機後直接把檔案路徑傳給 watch.py。',
      },
      {
        q: '沒有字幕的影片可以用嗎？',
        a: '可以，沒有字幕時會改用 Whisper，需要 Groq 或 OpenAI 的 API key。它會把整支影片的音訊上傳轉寫，再裁成指定的時間範圍；key 無效時報告只會寫沒有設定 key，要看錯誤輸出才知道是 401。',
      },
      {
        q: '中文影片的字幕抓得到嗎？',
        a: '目前抓不到。腳本的字幕語言寫死為 en、en-US、en-GB、en-orig，中文影片會落到 Whisper 轉寫，沒有 key 就只有畫面沒有文字。',
      },
    ],
    featured: false,
  },
  {
    slug: 'claude-code-hooks-auto-open-short-videos-windows',
    title: 'Claude Code hooks 實作：開工自動開 IG、YouTube、抖音，做完自動關（Windows）',
    metaDescription:
      '用 Claude Code hooks 做出 Warren Reel 裡的摸魚工具：UserPromptSubmit 開短影音、Stop 關窗，處理按 Esc 時 Stop 不觸發、只關自己開的 Chrome 視窗，Windows 實測 10/10。',
    excerpt:
      'Warren 在 IG Reel 秀了一個 Claude Code 開工就自動打開 IG、YouTube、抖音，做完自動關掉的小工具；我用 UserPromptSubmit 和 Stop 兩個 hook 在 Windows 做出可用版 moyu。真實 Claude Code 送出指令後 3 秒內開齊 3 個視窗、做完全關，按 Esc 時 Stop 不會觸發要另外盯 transcript——好玩，但正經用途是換成完成提示音。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code hooks', 'UserPromptSubmit', 'Stop hook', 'Windows', 'Python', 'vibe coding'],
    publishDate: '2026-12-05',
    faqItems: [
      {
        q: 'Claude Code 開工自動開短影音要用哪些 hook？',
        a: '最少兩個：UserPromptSubmit 在送出指令時開窗，要設 async: true 才不會擋住 Claude；Stop 在回應結束時關窗。moyu 另外接了 StopFailure、SessionEnd，以及 Notification 的 permission_prompt、elicitation_dialog、idle_prompt，要你授權或回答時也會關窗。',
      },
      {
        q: '按 Esc 中斷 Claude Code，為什麼 Stop hook 沒有觸發？',
        a: '官方文件寫明使用者中斷時不會執行 Stop hook。moyu 的做法是讓開窗程序留著讀 hook 輸入的 transcript_path，看到 [Request interrupted by user 就關窗，實測按 Esc 後 0.8 秒視窗歸零。這段文字不是官方 API，改版可能失效。',
      },
      {
        q: '怎麼避免把自己平常開的 Chrome 一起關掉？',
        a: '開窗一律用專用的 Chrome 設定檔。Chrome 會建立一個類別為 Chrome_MessageWindow、標題是設定檔路徑的隱藏視窗，用它找出那個 Chrome 的 pid，只對同 pid 的視窗送 WM_CLOSE。實測另外開著的 Chrome 兩輪都沒被關。',
      },
      {
        q: '背景的 claude -p 任務會不會也跳出短影音？',
        a: 'hooks 對 claude -p 一樣會觸發。moyu 檢查 CLAUDE_CODE_ENTRYPOINT，以 sdk 開頭（實測 claude -p 是 sdk-cli）就直接結束。這個變數沒有列在官方環境變數文件，是實際觀察到的值。',
      },
    ],
    featured: false,
  },
  {
    slug: 'polish-15-board-games-one-ai-worker-each',
    title: '一款遊戲一個 AI worker：15 款線上桌遊排隊打磨的實際成本與教訓',
    metaDescription:
      '15 款線上桌遊一款開一個 Claude worker 排隊打磨：每款 7.2M 到 22.1M token、合計 220.9M，加追加項目共 301.7M；以及單元測試抓不到、正式站實玩才發現的問題。',
    excerpt:
      '2026-12-09 我讓 15 款自己做的線上桌遊排隊打磨，一款開一個新的 Claude worker，前一款驗完才派下一款。15 款合計 220.9M token、平均 14.7M，加上 4 個追加項目共 301.7M——最值錢的發現都來自正式站實玩，不是測試數字。',
    category: '工程實作',
    tags: ['Claude Code', 'Orca', 'AI agent', '遊戲開發', 'token 成本', '線上桌遊'],
    publishDate: '2026-12-10',
    faqItems: [
      {
        q: '一款遊戲打磨一輪大概要多少 token？',
        a: '這一批 15 款是 7.2M 到 22.1M，平均 14.7M。補大量卡片效果會跳到 29M 以上，那種工作要另開項目。',
      },
      {
        q: '為什麼不平行開 15 個 worker 一次做完？',
        a: '平行會讓用量額度一次被吃光，撞到上限時所有 worker 一起停。一次一款、每款驗完才往下，出問題只影響一款，下一款開工前也能把上一款的教訓寫進 skill。',
      },
      {
        q: 'worker 回報「完成」就算完成嗎？',
        a: '不算。協調端要自己驗正式站：首頁 200、線上 bundle 有這次的新字串、連打幾局比對結果，然後才在項目上記 token、打勾、派下一款。',
      },
    ],
    featured: false,
  },
  {
    slug: 'game-development-skill-lessons-checklist',
    title: '做遊戲的 Claude Code skill 怎麼長：41 行主檔＋111 條有出處的教訓清單',
    metaDescription:
      '我做遊戲用的 Claude Code skill 只有兩個檔：41 行 SKILL.md 放 10 步流程，166 行教訓清單分 13 節 111 條、110 條附出處事件；放在哪、怎麼一批一批長出來。',
    excerpt:
      '我讓 AI worker 打磨 15 款遊戲時用的 Claude Code skill，只有 41 行的流程主檔和一份 166 行、111 條的教訓清單，110 條附可回查的出處事件。每打磨完一批就萃取教訓、合併同類、拿另一款遊戲演練——12-07 逐一核對 136 個引用，錯 0 個。',
    category: 'AI 工具',
    tags: ['Claude Code', 'Claude Code skill', 'SKILL.md', 'Orca', 'AI agent', '遊戲開發'],
    publishDate: '2026-12-10',
    faqItems: [
      {
        q: '為什麼不把所有教訓直接寫進 SKILL.md？',
        a: 'SKILL.md 每次觸發都會整份載入。把 166 行的清單塞進去，每次都要付這些 context；分開放，worker 只讀這次會碰到的章節。',
      },
      {
        q: '一條教訓什麼時候可以進清單？',
        a: '要有紀錄可查：某個項目的某則事件、某個 PR、某次正式站驗收。只是感覺應該這樣的想法不進清單，或標明尚未驗證。',
      },
      {
        q: '清單會不會越長越難用？',
        a: '會，所以新增前先查同類項、能合併就合併。目前用 13 個章節切開，worker 只挑這次相關的章節讀。',
      },
    ],
    featured: false,
  },
  {
    slug: 'manage-ai-workers-queue-token-budget-handover',
    title: '我怎麼管 AI worker：排隊、token 預算與 3,000 萬交接規則',
    metaDescription:
      '我用 Orca 管 Claude worker 的實際規則：一次只派一個、確認 working 才算開工、token 從對話紀錄重算、單一 worker 到 3,000 萬就交接，以及永恆山谷兩個 worker 接力的實例。',
    excerpt:
      '我用 Orca 管做遊戲的 Claude worker：一款一個新 worker 排隊做，token 從對話紀錄重算，單一 worker 到 3,000 萬就交接給新的、不停工。永恆山谷獵人卡由兩個 worker 接力完成，18.8M 做實作、12.3M 上線——規則跟官方不同、範圍和超預算的改動，一律回來問我。',
    category: '工作流',
    tags: ['Orca', 'Claude Code', 'AI agent', 'token 預算', 'worker 交接', '工作流'],
    publishDate: '2026-12-10',
    faqItems: [
      {
        q: '為什麼不讓同一個 worker 一路做完所有遊戲？',
        a: 'context 會越來越大，每一輪都要重新付前面所有內容的錢。一款一個新 worker，每款都從乾淨的 context 開始，出事也只影響一款。',
      },
      {
        q: '3,000 萬 token 這個上限怎麼來的？',
        a: '這是我定的單一 worker 上限。這一輪一款遊戲收尾最多用到 22.1M；單一 worker 最多的是永恆山谷補卡片效果那項 29.1M，已經貼近上限，所以超過 20 張卡的效果工作要先拆項目。',
      },
      {
        q: 'worker 自報的 token 為什麼不準？',
        a: '差異來源沒有逐一追，做法是以重算為準：把對話紀錄裡每則訊息的 input、output、cache 讀寫逐一加總。這一輪自報比重算少 3% 到 9%。',
      },
    ],
    featured: false,
  },
  {
    slug: 'meta-muse-vs-claude-duet',
    title: 'Meta Muse 跟 Claude Duet 差在哪？兩個 AI agent 同週開放台灣，怎麼選',
    metaDescription:
      'Meta Muse 與 Claude Duet 比較：定位、台灣可用性、費用、模型、雲端電腦、付款核准與隱私限制一張表看完，附官方來源與選擇建議。Duet 包在 Claude Pro 以上方案，Muse 偏生活雜事。',
    excerpt:
      'Muse 是 Meta 跑在 Muse Spark 上的個人生活 agent，Claude Duet 是 Anthropic 12-10 結束預覽、開放 150 多國的工作型 agent，兩個都給你一台雲端電腦自己開瀏覽器做事。台灣都能用但證據不同：Duet 官方國家清單有 Taiwan、不加價包在 Pro 以上；Muse 進台灣目前只有媒體報導——工作選 Duet，生活跑腿選 Muse。',
    category: 'AI 工具',
    tags: ['Claude Duet', 'Meta Muse', 'AI agent', 'Anthropic', 'Meta', '個人 AI 助理'],
    publishDate: '2026-12-11',
    faqItems: [
      {
        q: 'Claude Duet 要另外付錢嗎？',
        a: '不用。Pro、Max、Ultra、Team 方案不加價就能用，用量跟方案共用；Free 方案不能用，Enterprise 目前是 private beta。',
      },
      {
        q: 'Muse 在台灣是免費的嗎？',
        a: 'Meta 官方說 Muse 大部分功能免費，另有訂閱方案。台灣的付費方案價格目前只有第三方整理（Vista 寫 NT$530 和 NT$2,700），請以 App 內顯示為準。',
      },
      {
        q: 'Duet 和 Claude Code 是什麼關係？',
        a: '是兩個產品。Claude Code 是寫程式用的 agent，Duet 處理日常工作。Duet 可以傳訊息給 Claude Code sessions，判斷動作要不要問你的分類器也以 Claude Code 的 auto mode classifier 為基礎。',
      },
      {
        q: 'Muse 跟 Muse Code 是同一個東西嗎？',
        a: '不是。Muse 是消費者用的個人 agent；Muse Code 是 Meta 在 2026-08-05 推出 beta 的終端機 coding agent。',
      },
      {
        q: '在歐洲或英國可以用 Duet 嗎？',
        a: '目前不行。說明中心寫 EEA、英國、瑞士尚未開放。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ai-image-gray-clay-pose-ab-test',
    title: 'AI 生圖姿勢跑掉？先轉灰模再生：3 組 A/B 實測',
    metaDescription:
      'AI 照參考圖生寫實照姿勢跑掉，先轉灰色黏土模型再生有沒有用？用 Codex 生圖工具跑 3 組姿勢 A/B：跳躍動作對位明顯變準，但顏色服裝全掉，附提示詞原文與補救法。',
    excerpt:
      '先把參考圖轉成灰色黏土模型，再拿灰模去生寫實照，是 IG 上流傳的「AI 生圖姿勢不跑掉」技巧；我用 Codex CLI 的生圖工具跑 3 組姿勢、每組 A/B 各 2 次對照。只有跳躍那組看得出灰模對位比較準，代價是 6 張的顏色和服裝全部跑掉——要用就得把顏色寫回提示詞。',
    category: 'AI 教學',
    tags: ['AI 生圖', '灰模', 'clay render', 'Nano Banana Pro', 'Codex', '姿勢控制', 'A/B 測試'],
    publishDate: '2026-12-11',
    faqItems: [
      {
        q: '什麼是「先轉灰模再生」？',
        a: '先請生圖 AI 把參考圖轉成沒有顏色、沒有紋理的灰色黏土模型（clay render），姿勢和構圖保持不變，再拿這張灰模當參考圖生寫實照。灰模只剩形體，用來壓住姿勢、機位和人物位置。',
      },
      {
        q: '轉灰模之後衣服顏色跑掉怎麼辦？',
        a: '把顏色寫回提示詞。實測 6 張灰模再生的圖顏色和服裝全部換掉；在提示詞補上「紅色長版連帽雨衣」「黃色風衣、灰色運動褲」這類描述後，顏色就回來了，姿勢仍大致對齊灰模。',
      },
      {
        q: '每次生圖都要先轉灰模嗎？',
        a: '不用。站、靠、蹲這類不複雜的姿勢，直接拿原圖生的結果跟灰模差不多。四肢張開的動態姿勢，或要拿來當影片首幀、位置差一點都不行的時候，才值得多做這一步。',
      },
      {
        q: '這個實測有包含 Nano Banana Pro 嗎？',
        a: '沒有。這次全部用 Codex CLI 0.174.0 內建的生圖工具，Gemini API 金鑰失效所以沒測 Nano Banana Pro。原始 Reel 的示範用的是 Nano Banana Pro，那邊直接生的姿勢偏移可能更嚴重。',
      },
    ],
    featured: false,
  },
  {
    slug: 'voice-builder-claude-skill-writing-voice',
    title: 'voice-builder 教學：讓 Claude 學你的寫作口吻，6 題訪談加 3 篇樣本產出 voice.md',
    metaDescription:
      'voice-builder 是 charlie947/social-media-skills 的 Claude skill（MIT、4,936 星），用 6 題訪談加 3～5 篇樣本產出 about-me.md 與 voice.md。附安裝指令、運作流程、中文使用者要改的三條規則與 CLAUDE.md 引入方式。',
    excerpt:
      'voice-builder 是 Charlie Hills 開源的 Claude／Codex skill（MIT、4,936 星），用 6 題訪談加 3～5 篇你寫過的東西，產出記錄你口吻的 about-me.md 和 voice.md。它連「這個口吻從來不做的事」都列成規格，剛好對到 AI 講稿金句像口號的問題——但預設寫英式英文、禁用破折號，中文用之前要先改規則。',
    category: 'AI 工具',
    tags: ['voice-builder', 'Claude Code', 'Claude Skills', '寫作風格', 'AI 寫作', '講稿', 'CLAUDE.md'],
    publishDate: '2026-12-14',
    faqItems: [
      {
        q: 'voice-builder 需要幾篇寫作樣本？',
        a: '至少 3 篇，最多建議 5 篇。少於 3 篇它會繼續跟你要，因為要找跨樣本的共同模式，不是單篇的怪癖。',
      },
      {
        q: '沒有樣本可以打 use samples 嗎？',
        a: '可以，但它載入的是作者 Charlie Hills 本人的 3 篇英文 LinkedIn 貼文，SKILL.md 也寫明那是借來的風格。產出的 voice.md 是他的口吻，不是你的。',
      },
      {
        q: 'voice.md 做好之後，Claude 怎麼讀到？',
        a: '同一套 social-media-skills 的 skill 會自己讀專案根目錄的兩個檔。其他工作流程可以在專案的 CLAUDE.md 寫 @about-me.md 和 @voice.md，用 Claude Code 的 import 語法每次載入。',
      },
      {
        q: '中文寫作可以直接用 voice-builder 嗎？',
        a: '可以用，但要先處理三條為英文寫的規則：英式英文、禁用破折號、用英文字數計算的上限。尤其中文常用破折號「——」，樣本有用的話要把禁用那條刪掉。',
      },
    ],
    featured: false,
  },
  {
    slug: 'geo-seo-claude-ai-search-audit',
    title: 'geo-seo-claude 教學：用 Claude Code 健檢網站的 AI 搜尋能見度，實測 yanchen.app 拿 58 分',
    metaDescription:
      'geo-seo-claude 是 MIT 授權的 Claude Code GEO 健檢 skill（12,302 星）。實測 yanchen.app：AI 爬蟲全放行、綜合 58 分，抓出 sameAs、FAQ schema、sitemap 問題，並說明中文頁面 citability 分數為何偏低。',
    excerpt:
      'geo-seo-claude 是 zubair-trabzada 開源的 Claude Code skill 套件（MIT、12,302 星），用 15 個子 skill 加 5 個 subagent 檢查網站能不能被 ChatGPT、Perplexity、Google AI Overviews 找到並引用。拿 yanchen.app 實測綜合 58 分，具體問題清單很有用——但它用空白切字，中文段落的 citability 分數會被嚴重低估。',
    category: 'AI 工具',
    tags: ['geo-seo-claude', 'GEO', 'AI 搜尋', 'Claude Code', 'Claude Skills', '結構化資料', 'SEO 健檢'],
    publishDate: '2026-12-14',
    faqItems: [
      {
        q: 'geo-seo-claude 跟一般 SEO 工具差在哪？',
        a: '一般 SEO 工具看的是搜尋排名，geo-seo-claude 看的是 AI 生成答案時會不會引用你：AI 爬蟲有沒有被擋、llms.txt、段落能不能被單獨抽出來、實體有沒有在 Wikipedia／Reddit 等平台被提到。技術 SEO 的部分兩者有重疊。',
      },
      {
        q: '中文網站可以用 geo-seo-claude 嗎？',
        a: '可以，爬蟲、llms.txt、schema、技術檢查都不受語言影響。但 citability_scorer.py 用空白切字，中文段落會被嚴重低估，我的實測中 17 段有 8 段被直接丟掉，這項分數要改用人工或 subagent 判讀。',
      },
      {
        q: '跑健檢會改到我的網站嗎？',
        a: '不會。腳本只發 GET 請求讀 robots.txt、llms.txt、sitemap 和頁面 HTML。llmstxt 子指令可以產生新的 llms.txt 草稿，但不會自己上傳；要不要換掉，你自己決定。',
      },
      {
        q: 'GEO 分數多少才算好？',
        a: 'geo-audit skill 的分級是 90 以上 Excellent、75 到 89 Good、60 到 74 Fair、40 到 59 Poor、39 以下 Critical。我的網站 58 分落在 Poor 的上緣，主要被品牌權威 10 分拉低。比總分更值得看的是具體問題清單，例如 sameAs 不完整、FAQ 標記對不上內容，這些都能直接動手修。',
      },
    ],
    featured: false,
  },
  {
    slug: 'balanced-claude-skill-anti-sycophancy',
    title: 'balanced skill 實測：要 Claude 別附和你，tldr、steelman、decision 模式差在哪',
    metaDescription:
      'balanced 是 MIT 授權的 Claude Code 反諂媚 skill（423 星），用肯定、挑戰、擴展、收斂四步與 6 種模式，讓 Claude 不附和並標出信心。實測同一題 5 次執行，比較 tldr、steelman、decision 輸出與引用可信度。',
    excerpt:
      'balanced 是 Gleb Kalinin 寫的 MIT 開源 skill（423 星），用「肯定、挑戰、擴展、收斂」四步與 6 種模式，讓 Claude 不附和、每個判斷都附理由和信心。我拿同一題實測 5 次：不帶 skill 的 Claude 也會反駁，差別在固定結構與信心標註——但引用全來自模型記憶，寫進文章前要自己查證。',
    category: 'AI 工具',
    tags: ['balanced', 'Claude Code', 'Claude Skills', '諂媚', 'AI 對話', 'steelman', '決策'],
    publishDate: '2026-12-14',
    faqItems: [
      {
        q: 'balanced 是官方的 Claude 功能嗎？',
        a: '不是。它是 Gleb Kalinin 寫的開源 skill，放在 glebis/claude-skills，MIT 授權。裝進 Claude Code 之後用 `/balanced` 呼叫。',
      },
      {
        q: 'balanced 會讓 Claude 每次都反對我嗎？',
        a: '不會。SKILL.md 第一條 meta-rule 是「不奉承，也不刻意悲觀」，full 模式的第一步就是指出你說法裡站得住的部分。steelman 模式甚至會先替你的說法補上更強的理由。',
      },
      {
        q: 'balanced 引用的論文和數字可以直接用嗎？',
        a: '不建議。我這次 5 次執行都沒有上網查，引用全部來自模型記憶。我查證的 3 項都對，但另外 2 項我查不到或沒查，寫進文章或報告前要自己核對原始來源。',
      },
      {
        q: 'tldr 和 decision 要怎麼選？',
        a: 'tldr 適合還在想的階段，只給一個行動。decision 適合已經有幾個選項、要決定選哪個，會給一張取捨表、推薦選項、信心，以及什麼證據會讓它改判。',
      },
    ],
    featured: false,
  },
  {
    slug: 'voicestudio-local-tts-voice-cloning-test',
    title: 'VoiceStudio 實測：本機開源的 ElevenLabs 替代品，中文語音、聲音複製能做到哪',
    metaDescription:
      'VoiceStudio 是 AGPL-3.0 開源的本機語音工作室，預設 OmniVoice 模型。實測 Windows 安裝 13 GB、30 秒中文語音 GPU 3 秒、CPU 56 秒，聲音複製 15 秒參考音就夠；沒有台灣口音選項，預設模型權重僅限非商業。',
    excerpt:
      'VoiceStudio 是 debpalash 開源的本機語音工作室（AGPL-3.0），用 OmniVoice 模型在自己電腦上做文字轉語音、聲音複製和設計聲音，還附 ElevenLabs 相容 API。我在 Windows 實測：30 秒中文語音 RTX 4070 只要 3 秒、純 CPU 約 56 秒，複製聲音很像——但沒有台灣口音可選，預設模型權重也不能商用。',
    category: 'AI 工具',
    tags: ['VoiceStudio', 'OmniVoice', 'TTS', '文字轉語音', '聲音複製', 'ElevenLabs', '本機 AI', '開源'],
    publishDate: '2026-12-17',
    faqItems: [
      {
        q: '沒有獨立顯卡可以跑 VoiceStudio 嗎？',
        a: '可以。我設定 OMNIVOICE_DEVICE=cpu 只用 i9-13900KF，30 秒的語音要約 56 秒；RTX 4070 只要約 3 秒。',
      },
      {
        q: 'VoiceStudio 產生的語音可以商用嗎？',
        a: '用預設的 OmniVoice 模型不行，它的權重是 CC-BY-NC。要商用得在模型管理員換成 Apache 或 MIT 授權的引擎，並逐一確認該模型的授權。',
      },
      {
        q: 'VoiceStudio 可以念台灣口音的中文嗎？',
        a: '可以念繁體中文和台灣用語，但沒有台灣口音的設定。設計聲音的方言選項只有 12 種中國方言，輸入「台灣口音」會被列為無法辨識。',
      },
      {
        q: '聲音複製需要多長的參考音？',
        a: 'App 建議 5 到 15 秒清晰的語音。我用 15 秒的朗讀錄音，產出的音高中位數 194 Hz，參考音是 195 Hz。',
      },
      {
        q: '用完要怎麼清乾淨？',
        a: '除了解除安裝 App，還要刪掉 %APPDATA%\\VoiceStudio（Python 環境，約 6.9 GB），以及 Hugging Face 快取裡的 models--k2-fsa--OmniVoice 等模型資料夾（約 5.6 GB）。',
      },
    ],
    featured: false,
  },
  {
    slug: 'tokeneconomizer-claude-code-token-test',
    title: 'TokenEconomizer 實測：Microsoft 開源的 Claude Code 省 token 外掛，同任務省 13.8%',
    metaDescription:
      'TokenEconomizer 是 Microsoft Research 與 UC Berkeley 開源的 coding agent 省 token 外掛（MIT）。我在 Claude Code 先跑 7 個學習 session，再用同一任務 A/B 各 3 次：成本少 13.8%、token 少 21.5%，品質相同。',
    excerpt:
      'TokenEconomizer 是 Microsoft Research 與 UC Berkeley 在 2026 年 10 月開源的 coding agent 外掛（MIT），跨 session 學習後自動砍掉沒用到的工具、把 repo 事實注入開場。我在 Claude Code 2.1.351 實測同一任務各 3 次：成本少 13.8%、品質相同——但要先在同一個 repo 累積幾個 session 才會開始省。',
    category: 'AI 工具',
    tags: ['TokenEconomizer', 'Claude Code', 'token', 'AI 成本', 'Microsoft', 'MCP', 'coding agent', '開源'],
    publishDate: '2026-12-21',
    faqItems: [
      {
        q: 'TokenEconomizer 需要 GPU 嗎？',
        a: '不需要。它是純標準函式庫的 Python 套件（3.10 以上），額外的判斷與整理呼叫走你自己的 agent CLI，在 Claude Code 上預設用 haiku。',
      },
      {
        q: '裝好馬上就會省 token 嗎？',
        a: '不會。工具要連續 5 個 session 沒用到才會被 deny，事實要 3 個 session 確認才會注入。我的實測是第 5 個 session 開始注入第一條事實。',
      },
      {
        q: '用 Claude Max 訂閱也有差嗎？',
        a: '有。訂閱制看的是用量上限，省下的 token 等於同樣額度能做更多事。文中的金額是 Claude Code 回報的 API 等值價格，用來比較兩組的相對差異。',
      },
      {
        q: 'TokenEconomizer 會把我的程式碼傳出去嗎？',
        a: '它的額外模型呼叫走你自己的 agent CLI，跟平常用的模型供應商一樣。feedback 功能只有在你選 Share 時才會送出計數摘要。',
      },
      {
        q: 'Claude Code 版本超出支援範圍能用嗎？',
        a: '我在 2.1.351 上測，hooks、事實注入、deny 都有運作，但官方只保證 2.1.300 到 2.1.329。升級 Claude Code 後要用 te status 確認它還有在記錄 session。',
      },
    ],
    featured: false,
  },
  {
    slug: 'explainer-video-claude-code-explainer-film-test',
    title: 'explainer-video 實測：讓 Claude Code 把一篇文章做成 23 秒解說片，本機 52 秒渲完、0 元',
    metaDescription:
      'explainer-video 是 doorlessai 開源（MIT）的 Claude Code、Codex 解說片 skill，用 Three.js 和 Canvas 在本機無頭 Chrome 渲成 1080p MP4。我拿站上一篇文章實測：16:9、9:16 各約 52 秒渲完、0 元，但中文配音只有簡中、字幕要自己寫。',
    excerpt:
      'explainer-video 是 doorlessai 在 2026-12-06 開源的 MIT 專案，讓 Claude Code 等 coding agent 照 132 種風格範本寫 Three.js、Canvas 場景，在本機渲成有配音、字幕、音效的 1080p MP4。我把一篇文章做成 23 秒中文解說片，16:9 和 9:16 各約 52 秒渲完、0 元——但一鍵配音只有簡中，自動字幕會切在詞中間，SKILL.md 還會叫 agent 推薦贊助商。',
    category: 'AI 工具',
    tags: ['explainer-video', 'Claude Code', 'AI 影片', '解說影片', 'Three.js', '動畫', 'Codex', '開源'],
    publishDate: '2026-12-24',
    faqItems: [
      {
        q: 'explainer-video 需要 GPU 嗎？',
        a: '不需要。渲染是在無頭 Chrome 裡逐格截圖，我實測時 GPU 使用率跟閒置時一樣，CPU 平均 72%。i9-13900KF 渲 23 秒的片約 52 秒，CPU 較弱的電腦會比較久。',
      },
      {
        q: 'explainer-video 真的完全免費嗎？',
        a: '渲染和混音都在本機，不用付 API 費用。配音用的 edge-tts 免費但要連網，會把旁白送到微軟的語音服務。只有選擇用 OpenSpeaker 這類付費 TTS 才會花錢。',
      },
      {
        q: '可以做繁體中文、台灣口音的片嗎？',
        a: '畫面上的字沒問題，整支片都可以是繁體字。配音的一鍵指令只有 zh-CN 的聲音，要台灣口音得自己分步跑配音和混音。字幕建議照句子自己寫，自動版會在詞中間斷開。',
      },
      {
        q: '不用 Claude Code，只用指令能跑嗎？',
        a: '可以。build-film.mjs、readcheck.mjs、tts_align.py 都是一般的命令列程式。只是場景 HTML 要有人寫，agent 的用處是照 STYLE.md 寫出符合風格的場景。',
      },
      {
        q: '做出來的片可以放到 YouTube 營利嗎？',
        a: 'README 說 MP4 歸你，可以營利，最後還是看平台審核。建議不要做得像 inspired by 的那個頻道，用自己的旁白、配色和品牌元素。',
      },
    ],
    featured: false,
  },
  {
    slug: 'ace-music-v1-flash-local-song-generation-test',
    title: 'ACE Music V1 Flash 實測：RTX 4070 12GB 本機生歌，60 秒 BGM 41 秒寫完',
    metaDescription:
      'ACE Music V1 Flash 是 TimeDomain 開源的文字生歌模型。我在 RTX 4070 12GB 照 README 安裝，生成 lo-fi、chiptune、繁中流行三首歌：顯存峰值 8.75 GiB，60 秒歌約 40 秒寫完，附試聽檔與授權重點。',
    excerpt:
      'ACE Music V1 Flash 是 TimeDomain 在 2026-12-11 開源的文字生歌模型，2B looped 語言模型加 DiT，最長 10 分鐘、48 kHz、30 種語言，可在本機跑。我在 RTX 4070 12GB 上實測，三首歌都比歌本身的長度更快寫完，顯存峰值 8.75 GiB——但冷啟動要 337 秒，繁中咬字有幾處不清楚，結尾是硬切。',
    category: 'AI 工具',
    tags: ['ACE Music', 'AI 音樂', 'AI 作曲', '文字生歌', '本機 AI', 'RTX 4070', 'BGM', '開源'],
    publishDate: '2026-12-28',
    faqItems: [
      {
        q: 'ACE Music V1 Flash 一定要 NVIDIA 顯卡嗎？',
        a: '不用。官方支援 Apple silicon（MLX）、NVIDIA、AMD，其他 GPU 可以走 Vulkan，也可以用 CPU。不過 Vulkan 和 CPU 要自己用 --backend cpp 指定，官方也只量過 M5 Max。',
      },
      {
        q: 'RTX 4070 12GB 生一首 60 秒的歌要多久？',
        a: '服務已經在跑的話，我測的 lo-fi 是 41 秒、chiptune 約 39 秒。服務第一次冷啟動要另外等 337 秒。',
      },
      {
        q: '生成的歌可以放 YouTube 嗎？',
        a: '權重授權允許商用，授權方對輸出不主張權利，但侵權責任在使用者。年營收超過 50 萬美元要通知授權方；做成對外的生歌服務要另簽授權。',
      },
      {
        q: '歌詞可以用繁體中文嗎？',
        a: '可以。我用繁中歌詞生了一首 75 秒的國語流行歌，Whisper 轉寫回來八句順序都對，但「游標」「執行」和中英夾雜的「bug」咬字不清楚。',
      },
    ],
    featured: false,
  },
  {
    slug: 'unlimited-svg-image-to-svg-local-test',
    title: 'Unlimited-SVG 實測：百度開源圖轉 SVG 模型，RTX 4070 把流程圖還原成可改字的向量',
    metaDescription:
      'Unlimited-SVG 是百度開源的圖轉 SVG 模型（MIT）。我在 Windows 11 + RTX 4070 12GB 實測流程圖、圖表、圖示、插畫：輸出真的 <text> 文字和語意分組，但一張流程圖要 249 秒、顯存峰值 12.67 GiB，附安裝步驟與 VTracer 對照。',
    excerpt:
      'Unlimited-SVG 是百度 ERNIE 團隊 2026-12-01 開源的 MIT 模型，把點陣圖重畫成帶 <text> 文字和語意分組的 SVG，3B MoE 每個 token 只啟用約 0.5B。我在 Windows 上的 RTX 4070 12GB 實測，流程圖還原得幾乎全對、改字一分鐘搞定——但一張要 249 秒、顯存超過 12GB，官方也只支援 Linux。',
    category: 'AI 工具',
    tags: ['Unlimited-SVG', 'SVG', '圖轉向量', '百度', '本機 AI', 'RTX 4070', 'VTracer', '開源'],
    publishDate: '2026-12-31',
    faqItems: [
      {
        q: 'Unlimited-SVG 可以用文字描述生成 SVG 嗎？',
        a: '不行。它的提示詞固定是 <image> SVG:，一定要輸入一張圖。要用文字生 SVG，可以叫一般的 LLM 直接寫 SVG 原始碼，或用 Mermaid 這類圖表語法。',
      },
      {
        q: '8GB 顯卡跑得動 Unlimited-SVG 嗎？',
        a: '我沒有 8GB 卡可以測。模型載入就佔 6.31 GiB，我的 12GB 卡推論峰值是 12.67 GiB，8GB 卡會大量溢出到系統記憶體。建議先用 Hugging Face Space 試。',
      },
      {
        q: '輸出的 SVG 為什麼上下有一大片空白？',
        a: '模型會先把圖補成正方形再處理，輸出的 viewBox 固定是 1024×1024。照原圖長寬比算出內容區域，把 viewBox 改成那一段就好，例如 1400×520 的圖要改成 0 321.8 1024 380.3。',
      },
      {
        q: 'Unlimited-SVG 跟 Illustrator 的影像描圖差在哪？',
        a: '影像描圖是描邊，跟 VTracer 同一類，文字會變成路徑。Unlimited-SVG 會把文字寫成 <text>、把方框寫成圓角矩形，適合之後還要改內容的圖。',
      },
    ],
    featured: false,
  },
  {
    slug: 'jane-street-socratic-tutor-skill-test',
    title: 'Jane Street agent_skills 實測：socratic-tutor 把 Claude 變成不給答案的家教',
    metaDescription:
      'Jane Street 開源的 socratic-tutor skill（MIT）讓 AI 用提問教你。我在 Claude Code + Opus 5.5 跑了 20 輪：觸發判斷、答錯追問、進度表、save state 接續、just tell me，附安裝方式與限制。',
    excerpt:
      'Jane Street 在 2026-11-03 開源的 agent_skills（MIT）目前只有一支 socratic-tutor：一份 5 KB 的 SKILL.md，讓 AI 先診斷、再一次問一題、答錯不給答案。我在 Claude Code 跑了 20 輪，「教我／考我」5 次全觸發、答錯和半對都會被追問——想練到真懂很好用，只想要答案時別叫它。',
    category: 'AI 工具',
    tags: ['Jane Street', 'socratic-tutor', 'agent skills', 'Claude Code Skill', '蘇格拉底教學法', 'AI 家教', 'SKILL.md'],
    publishDate: '2027-01-04',
    faqItems: [
      {
        q: 'socratic-tutor 只能在 Claude Code 用嗎？',
        a: '不是。它是通用的 SKILL.md 格式，支援 skill 的 agent 都能複製資料夾使用；README 也說可以把 SKILL.md 內文貼進一般聊天機器人的對話或 system prompt。我這次只實測了 Claude Code。',
      },
      {
        q: '怎麼讓 socratic-tutor 開始上課？',
        a: '講「教我 X」「考考我 X」「quiz me on X」。我實測這三種說法 5 次全部觸發；「什麼是 X」這種一次性問題不會觸發，「幫我搞懂 X」2 次也都沒觸發。',
      },
      {
        q: '中途想直接看答案怎麼辦？',
        a: '打 just tell me。它會直接解釋當下這一題，接著馬上換角度再出一題確認你懂了，下一題又回到提問模式。',
      },
      {
        q: '關掉對話後進度會消失嗎？',
        a: '會，它沒有存檔功能。結束前打 save state 拿到一段文字存檔，下次在新對話開頭貼上 resume from: 加那段文字，我實測可以接著上。',
      },
    ],
    featured: false,
  },
  {
    slug: 'haru-4b-full-duplex-voice-model-rtx-4070-test',
    title: 'Haru-4B 實測：RTX 4070 跑全雙工語音對話模型，英文能聊、中文還不行',
    metaDescription:
      'Haru-4B 是 Apache-2.0 開源的全雙工語音對話模型，可邊聽邊說、互相插話。實測 RTX 4070 12GB 峰值 10.5 GiB，補裝 flash-linear-attention 並開 Triton codec 後每幀 124 ms 勉強即時；英文能接話，中文輸出簡體且答非所問。',
    excerpt:
      'Haru-4B 是日本 higurashi 在 2026-11 開源的全雙工語音對話模型（Apache-2.0），邊聽邊說、可以互相插話，用角色卡加一段參考音決定人設和聲音。我在 RTX 4070 12GB 實測：照 README 裝每幀 215 ms 跟不上，補兩個套件、開 Triton codec 才壓到 124 ms 勉強即時——英文能聊，中文回簡體還答非所問，目前是研究用的基底模型。',
    category: 'AI 工具',
    tags: ['Haru', 'Haru-4B', '全雙工', '語音對話', '語音 AI', '本機 AI', 'RTX 4070', '開源'],
    publishDate: '2027-01-07',
    faqItems: [
      {
        q: 'Haru-4B 需要多少顯示卡記憶體？',
        a: '官方寫約 12 GB。我在 RTX 4070 12GB 上實測，載入後 9.92 GiB，對話峰值 10.5 GiB。',
      },
      {
        q: 'RTX 4070 能即時跑 Haru-4B 嗎？',
        a: '要補裝 triton-windows 和 flash-linear-attention，並加 --codec-backend triton，每幀中位數約 124 ms，低於 133 ms 的即時預算，但偶爾會超時。只照 README 安裝的話每幀約 215 ms，跟不上。',
      },
      {
        q: 'Haru-4B 能講中文嗎？',
        a: '能講，但這次測試輸出的是簡體字，內容淺、會重複，沒有回答我問的跑步建議。比較像會說中文的基底模型，不是可用的中文助理。',
      },
      {
        q: 'Haru-4B 可以商用嗎？',
        a: '程式碼和權重都是 Apache-2.0，可以商用。但聲音要用你有權使用的，官方也提醒它是研究用的基底模型，不保證回答正確。',
      },
      {
        q: '沒有 NVIDIA 顯示卡能跑 Haru-4B 嗎？',
        a: 'Apple 晶片的 Mac 可以用官方的 MLX 後端和原生 macOS App。我這次只測了 Windows 加 NVIDIA。',
      },
    ],
    featured: false,
  },
  {
    slug: 'opensky-voice-control-computer-windows-test',
    title: 'Opensky 實測：開源「用講的操控電腦」在 Windows 跑 ChatGPT 與離線兩條路線',
    metaDescription:
      'Opensky 是 MIT 開源桌面 agent，看主螢幕截圖替你點按、打字、捲動。Windows 0.9.1 實測：內建指令 0.7～2 秒，ChatGPT 路線搜尋 25.8 秒、算 123×45 花 54.8 秒；離線 qwen3-vl 8B 冷載入 4 分 19 秒要先預載，而且只看主螢幕。',
    excerpt:
      'Opensky 是 2026-12-14 上 GitHub、四天破 5,000 星的 MIT 開源桌面 agent，講一句或打一句話，它截主螢幕的圖交給 ChatGPT 或本機 Ollama，再替你點按、打字、捲動。我在 Windows 實測 0.9.1：內建指令 0.7～2 秒，ChatGPT 路線一個任務 25～55 秒能完成，離線 8B 模型冷載入 4 分 19 秒得先預載——而且視窗在第二螢幕它就看不到，語音這次也沒測成。',
    category: 'AI 工具',
    tags: ['Opensky', '桌面 agent', '語音操控電腦', 'Computer Use', 'ChatGPT', 'Ollama', 'Qwen3-VL', '開源', 'Windows'],
    publishDate: '2027-01-11',
    faqItems: [
      {
        q: 'Opensky 免費嗎？',
        a: '程式是 MIT 授權、免費。內建指令和本機模型沒有 API 費用；選 ChatGPT 路線的話，用量算進你的 ChatGPT 方案。',
      },
      {
        q: 'Opensky 支援中文嗎？',
        a: '支援。Settings → Voice → Language 設成 Automatic 或 Chinese 時，「向下捲動」「打開計算機」這類固定句型會在本機直接執行，約 0.7～2 秒；其他句子交給 AI 判斷，ChatGPT 路線實測一個任務 25～55 秒。',
      },
      {
        q: 'Opensky 可以完全離線嗎？',
        a: '可以，選內建的本機模型，或接 Ollama 這類相容 OpenAI API 的本機伺服器，截圖只留在本機。我接 Ollama 跑 qwen3-vl 8B，顯存約 5.9 GB，但冷載入要 4 分 19 秒，要先手動預載；GPU 被其他程式占用時會逾時。',
      },
      {
        q: '雙螢幕可以用 Opensky 嗎？',
        a: '可以裝，但它只看主螢幕。我實測時 Chrome 在第二螢幕，AI 看不到而失敗，把視窗移到主螢幕後同一句話 25.8 秒成功。',
      },
      {
        q: 'Opensky 的 Windows 安裝檔安全嗎？',
        a: '官方 release 附 SHA256SUMS。我下載的 0.9.1 安裝檔雜湊與清單一致，程式碼簽章有效，簽署者是 Monstar Lab Pte Ltd。',
      },
    ],
    featured: false,
  },
]

const wordCountOf = (s) => s.replace(/\s/g, '').length
const readingTimeOf = (s) => Math.max(1, Math.round(wordCountOf(s) / 400))

const SCORES_PATH = resolve('public/content-scores.json')
const BANNED_WORDS_PATH = resolve(homedir(), '.claude/skills/ig-create/banned-words.txt')

// 計算「結構分」/100。只算程式可客觀判定的 14 項;score-card 的「事實可追溯性」
// 與「SoT Diff Gate」(共 25 分)需人工核對 source-of-truth,程式算不了,不納入。
// 每項給原始分,加總後權重已直接設成總和 100,total 即為 /100 結構分。
function computeContentScore(content, post) {
  const lines = content.split('\n')
  const h2 = lines.filter((l) => /^## /.test(l))
  const h3 = lines.filter((l) => /^### /.test(l))
  const wc = wordCountOf(content)
  const emojiRe = /\p{Extended_Pictographic}/u

  // 禁用詞命中數(檔不存在則視為 0,不擋發文)
  let bannedHits = 0
  if (existsSync(BANNED_WORDS_PATH)) {
    const words = readFileSync(BANNED_WORDS_PATH, 'utf-8')
      .split('\n')
      .map((w) => w.trim())
      .filter((w) => w && !w.startsWith('#'))
    bannedHits = words.reduce(
      (n, w) => n + (content.includes(w) ? 1 : 0),
      0
    )
  }

  // 各項判定(每項 raw 分,加總=100)
  const items = {
    // 字數 2000-3000(以 CJK 字元數計,跟 wordCountOf 一致):15
    wordCount: wc >= 2000 ? 15 : wc >= 1500 ? 10 : 0,
    // 懶人包 blockquote:10
    tldr: /^> \*\*(TL;DR|懶人包)/m.test(content) ? 10 : 0,
    // TOC 目錄:5
    toc: /^## .*目錄/m.test(content) ? 5 : 0,
    // H2 數 ≥ 6:10 / 4-5:5 / <4:0
    h2Count: h2.length >= 6 ? 10 : h2.length >= 4 ? 5 : 0,
    // H2 帶 emoji 比例:5(內文型 H2 如「是什麼」可不帶,按比例給)
    h2Emoji: h2.length
      ? Math.round((h2.filter((l) => emojiRe.test(l)).length / h2.length) * 5)
      : 0,
    // 比較表(markdown table 至少 1 個):10
    table: /^\|.*\|.*\|/m.test(content) ? 10 : 0,
    // 內嵌圖 ≥ 1(markdown image 或 kroki 圖):10 / 否則 5(僅封面)
    image:
      (content.match(/!\[[^\]]*\]\(/g) || []).length +
        (content.match(/```kroki:/g) || []).length >=
      1
        ? 10
        : 5,
    // 踩坑段(H2/H3 含坑/踩/錯誤/失敗):5
    pitfall:
      h3.some((l) => /坑|踩|錯誤|失敗/.test(l)) ||
      h2.some((l) => /坑|踩|錯誤|失敗/.test(l))
        ? 5
        : 0,
    // FAQ ≥ 4 題(從 post.faqItems 數,非 grep markdown):10 / <4:5 / 無:0
    faq:
      (post.faqItems?.length || 0) >= 4
        ? 10
        : (post.faqItems?.length || 0) >= 1
          ? 5
          : 0,
    // 延伸資源段:5
    extLinks: /## .*延伸資源/m.test(content) ? 5 : 0,
    // 禁用詞:5,每命中 1 個扣 1,扣到 0 為止
    bannedWords: Math.max(0, 5 - bannedHits),
    // code fence 語言標籤:5。逐行掃,追蹤 in/out fence 狀態;
    // 「開頭 fence」(進入 code block 那一行)必須帶語言,否則違規→0。
    codeFence: (() => {
      // 依 CommonMark 配對:收尾 fence 不得帶 info string,長度不得少於開頭
      // fence。不記長度的話,````markdown 裡面的 ``` 會被當成收尾,之後每一行
      // fence 的開/收判斷就整串錯位。
      let openLen = 0
      let violation = false
      for (const raw of lines) {
        const l = raw.replace(/\r$/, '')
        const m = /^(`{3,})(.*)$/.exec(l)
        if (!m) continue
        if (openLen === 0) {
          // 這是開頭 fence,必須帶語言(fence 後接非空白)
          if (m[2].trim() === '') violation = true
          openLen = m[1].length
        } else if (m[1].length >= openLen && m[2].trim() === '') {
          openLen = 0 // 閉合 fence,不要求語言
        }
      }
      return violation ? 0 : 5
    })(),
  }

  const total = Object.values(items).reduce((a, b) => a + b, 0)
  return { total, breakdown: items }
}

// upsert 一篇分數進 public/content-scores.json(按 slug)
function writeScoreFile(slug, score, wordCount) {
  let data = { generatedAt: '', scores: {} }
  if (existsSync(SCORES_PATH)) {
    try {
      data = JSON.parse(readFileSync(SCORES_PATH, 'utf-8'))
      if (!data.scores) data.scores = {}
    } catch {
      data = { generatedAt: '', scores: {} }
    }
  }
  data.scores[slug] = {
    total: score.total,
    breakdown: score.breakdown,
    wordCount,
  }
  data.generatedAt = new Date().toISOString().slice(0, 10)
  writeFileSync(SCORES_PATH, JSON.stringify(data, null, 2) + '\n', 'utf-8')
}

// 缺 publishDate 的 fallback：用該文章資料夾的 git 最舊 commit 日（= 真正進倉日）。
// 比 `new Date()`(當天) 穩定可重現——重跑腳本不會把舊文蓋成執行當天。
// 用資料夾路徑而非 article.md：部分文章首次 commit 時檔名/路徑不同，
// --follow article.md 會斷；資料夾層級的最舊 commit 才抓得到。
// 取不到 git 紀錄（未進倉 / 非 git 環境）才退回今天。
function firstCommitDate(slug) {
  try {
    const out = execSync(
      `git log --format=%ad --date=short -- "public/images/blog/${slug}/"`,
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
    const lines = out.split('\n').filter(Boolean)
    if (lines.length) return lines[lines.length - 1] // 最舊那筆 = 首次進倉
  } catch {
    // fall through
  }
  return new Date().toISOString().slice(0, 10)
}

// 封面圖提示詞：約定放在 public/images/blog/<slug>/cover-prompt.txt
// （跟 cover.png 並列）。發圖時把生封面用的 prompt 順手寫進該檔，
// 發文時一起寫進 Firestore coverPrompt 欄位，未來重生 / 補圖才有依據。
// 沒有該檔（舊文 / 沒記）就回空字串，不報錯。
function readCoverPrompt(slug) {
  const p = resolve(`public/images/blog/${slug}/cover-prompt.txt`)
  if (!existsSync(p)) return ''
  try {
    return readFileSync(p, 'utf-8').trim()
  } catch {
    return ''
  }
}

function buildFields(post) {
  const articlePath = resolve(`public/images/blog/${post.slug}/article.md`)
  const content = readFileSync(articlePath, 'utf-8')
  const wordCount = wordCountOf(content)
  const readingTime = readingTimeOf(content)
  const score = computeContentScore(content, post)
  const coverPrompt = readCoverPrompt(post.slug)

  return {
    fields: {
      slug: { stringValue: post.slug },
      title: { stringValue: post.title },
      excerpt: { stringValue: post.excerpt },
      content: { stringValue: content },
      author: { stringValue: '陳彥彤' },
      publishDate: {
        stringValue: post.publishDate || firstCommitDate(post.slug),
      },
      coverPrompt: { stringValue: coverPrompt },
      category: { stringValue: post.category },
      tags: {
        arrayValue: {
          values: post.tags.map((t) => ({ stringValue: t })),
        },
      },
      readingTime: { integerValue: String(readingTime) },
      featured: { booleanValue: !!post.featured },
      published: { booleanValue: post.published !== false },
      faqItems: {
        arrayValue: {
          values: post.faqItems.map((item) => ({
            mapValue: {
              fields: {
                q: { stringValue: item.q },
                a: { stringValue: item.a },
              },
            },
          })),
        },
      },
      contentScore: {
        mapValue: {
          fields: {
            total: { integerValue: String(score.total) },
            breakdown: {
              mapValue: {
                fields: Object.fromEntries(
                  Object.entries(score.breakdown).map(([k, v]) => [
                    k,
                    { integerValue: String(v) },
                  ])
                ),
              },
            },
          },
        },
      },
    },
    wordCount,
    readingTime,
    score,
  }
}

// 只有「被當成 CLI 直接執行」時才跑發布流程。
// 被 import（語法檢查、測試、工具鏈掃描）進來時不產生任何副作用——
// 2026-08-03 踩過:用 `node -e "import('./scripts/publish-blog.mjs')"` 想做語法檢查,
// 結果直接對 Firestore 跑了真實 upsert。語法檢查請用 `node --check`。
// 用 pathToFileURL 而非字串拼 `file://`：argv[1] 在 Windows 是
// `C:\...` 或相對路徑，拼出來的 `file://scripts/publish-blog.mjs`
// 永遠對不上 import.meta.url 的 `file:///C:/...`，直接執行也會被當成
// 被 import 而跳過發布——且 exit code 仍是 0，看起來完全成功。
if (import.meta.url !== pathToFileURL(process.argv[1]).href) {
  // 被 import,不執行發布。
} else {
await main()
}

async function main() {
const onlySlugs = process.argv.slice(2)
const targets = onlySlugs.length
  ? posts.filter((p) => onlySlugs.includes(p.slug))
  : posts
if (onlySlugs.length && !targets.length) {
  console.error('No matching slug:', onlySlugs)
  process.exit(1)
}

// docId = slug 做 upsert,避免雙胞胎 doc。
// PATCH /documents/{COLLECTION}/{slug} 不帶 currentDocument 條件 = create-or-overwrite。
// (注意:overwrite 是整個 doc 重寫,buildFields 必須產出完整欄位)
const accessToken = await getOwnerAccessToken()

let anyFail = false
for (const post of targets) {
  const { fields, wordCount, readingTime, score } = buildFields(post)
  const docPath = encodeURIComponent(post.slug)
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${COLLECTION}/${docPath}?key=${API_KEY}`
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
    console.error(`FAIL [${post.slug}]`, JSON.stringify(data, null, 2))
    anyFail = true
    continue
  }
  writeScoreFile(post.slug, score, wordCount)
  console.log('OK doc id:', post.slug, '(upsert)')
  console.log(
    '  URL:',
    `https://yanchen.app/blog/${post.slug}/`
  )
  console.log('  reading time:', readingTime, 'min | word count:', wordCount)
  console.log('  content score:', score.total, '/ 100', JSON.stringify(score.breakdown))
}

process.exit(anyFail ? 1 : 0)
}
