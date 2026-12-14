/** 作品清單：首頁 #portfolio 與 /about/ 共用。 */
export interface PortfolioItem {
  label: string;
  title: string;
  subtitle: string;
  body: string;
  techs: string[];
  link: string;
  cta?: string;
  color: string;
}

// Portfolio — 真的寫過、上線過的東西，給「Path 03 觀察期」讀者直接看 GitHub
export const portfolio: PortfolioItem[] = [
  {
    label: 'flagship',
    title: '醫療 AI 看診輔助平台',
    subtitle: '6-repo 微服務 · 與醫院合作',
    body: '臨床端工作台 + 民眾端 LIFF + AI 服務（OCR + 去敏 + 自研 Multi-Agent + RAG）+ 醫院系統介接層。Spring Boot 4 + Python + React 全棧落地，要過資安、要評估 token 成本、要長期維運。',
    techs: ['Spring Boot 4', 'Python', 'React + TS', 'Multi-Agent', 'RAG', 'OCR'],
    link: 'https://github.com/yanchen184',
    color: '#ff6ec7',
  },
  {
    label: 'oss · ai tools',
    title: '開源 AI 工程工具箱',
    subtitle: '自己每天在用 · MIT / Apache-2.0 開源',
    body: 'ccs：額度爆掉時一鍵切帳號、同一串對話接著跑（Claude Code / Codex）。browser-record：讓 AI 操作瀏覽器順便錄教學影片，注入假游標。ai-serving-load-test：用 SLO goodput 回答「這個 LLM 服務撐得住幾個人」。',
    techs: ['Claude Code Skill', 'Codex', 'Playwright', 'LLM 壓測', 'TTFT / TPOT'],
    link: 'https://github.com/yanchen184?tab=repositories',
    color: '#00ffd1',
  },
  {
    label: 'ai apps',
    title: '自建 AI 應用 · 資料不出內網',
    subtitle: '會員專區有完整拆解',
    body: 'letsMeet：開會即時逐字稿，AI 站在你的視角生成該追問的問題。OCR 報帳填表：一疊收據照片，本地多模態模型讀圖、分類、扣抵判定，自動填進四張報帳 Excel。另有專家定稿驅動、越用越準的 AI 判斷架構。',
    techs: ['Whisper ASR', 'WebSocket', 'Gemma 多模態', 'OCR', 'RAG'],
    link: '/members',
    cta: 'members →',
    color: '#ffaa00',
  },
  {
    label: 'teaching',
    title: 'Kubernetes 從零到上線 · 完整教材',
    subtitle: '中文 K8s 教學系列 · 已開放閱讀',
    body: '完全沒碰過 K8s 的工程師向。從「為什麼需要 K8s」、Pod / Deployment / Service、Probe、HPA 一路到上線。每一課對應一個搜尋意圖，邊讀邊跑得起來。',
    techs: ['Kubernetes', 'Docker', '微服務部署', 'HPA / Probe'],
    link: '/blog/#k8s',
    color: '#7cc0ff',
  },
  {
    label: 'teaching',
    title: 'Claude Code 企業內訓系列',
    subtitle: 'Memory 治理 + 初階班 + Skill 開發',
    body: 'Claude Code 怎麼真正用在 production——auto memory 治理 SOP、Skill / Subagent 設計、Hook 整合。完全是我自己每天在用的工具,內訓現場跟 blog 同步迭代。',
    techs: ['Claude Code', 'AI Agent', 'CLAUDE.md', 'MCP'],
    link: '/blog/',
    color: '#ffaa00',
  },
  {
    label: 'oss',
    title: 'Spring Boot Starters · 工程基建',
    subtitle: '跨專案共用 starter',
    body: '統一日誌、統一回應、JPA 通用模組、安全模組——把跨專案重複的 boilerplate 抽成 starter。團隊接新專案少寫一個禮拜。Java 高併發實戰經驗整理。',
    techs: ['Spring Boot starter', 'JPA', 'Java 21', '高併發'],
    link: 'https://github.com/yanchen184',
    color: '#00ffd1',
  },
];
