/**
 * 靜態預渲染:在 vite build 之後,為每位球員產生 /player/{slug}/index.html
 * ============================================================================
 * 目的:GitHub Pages 是純 CSR SPA,爬蟲/LLM(GPTBot、PerplexityBot 多半不執行 JS)
 * 只會拿到空的 #root。這支腳本把每位球員的中文名、個人資料、球季數據、最近出賽
 * 直接寫進靜態 HTML,並附上 JSON-LD(Person/SportsTeam),讓搜尋引擎與 LLM 可讀、可引用。
 * React 載入後會依網址接管同一頁(見 App.jsx 的 player 路由),內容一致故閃動極小。
 *
 * 另外產出:sitemap.xml、robots.txt,並把首頁 #root 填入可爬取的球員索引與 meta。
 *
 * 執行(build 後):BASE_PATH=/tw-baseball-tracker/ node scripts/prerender.mjs
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { alumniBestSeason as bestSeasonAt, alumniHighlightText, alumniTeams as teamsAt, buildFeed, fastballOf, groupMedia, metricFaq, padLatin, postseasonStat, recentForm, romanName, seasonLine, seasonPhase, thinPhrase, thinSample } from "../src/lib/recap.js";
import { pickSpotlight } from "../src/lib/spotlight.js";

// 季後賽場次標籤(與 App.jsx 的 PostTag 同步)
const postTag = (g, sm = false) => (g && g.post ? `<span class="post-tag${sm ? " post-tag-sm" : ""}">${sm ? "季後" : "季後賽"}</span>` : "");
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DIST = resolve(ROOT, "dist");

const BASE = (process.env.BASE_PATH || "/").replace(/\/*$/, "/"); // 保證結尾斜線
const ORIGIN = (process.env.SITE_ORIGIN || "https://simon30254.github.io").replace(/\/$/, "");
const SITE = ORIGIN + BASE; // 例:https://simon30254.github.io/tw-baseball-tracker/

const data = JSON.parse(readFileSync(resolve(ROOT, "public/data/players.json"), "utf-8"));
// 有哪些球員的哪些年份有逐場頁(public/data/gamelogs/{slug}.json)。
// 讀一次就好,讓球員頁的年份標題可以連過去。
const seasonLogIndex = new Map();
try {
  for (const f of readdirSync(resolve(ROOT, "public/data/gamelogs"))) {
    if (!f.endsWith(".json")) continue;
    const slug = f.slice(0, -5);
    const store = JSON.parse(readFileSync(resolve(ROOT, "public/data/gamelogs", f), "utf-8"));
    seasonLogIndex.set(slug, new Set(Object.keys(store)));
  }
} catch {
  /* 還沒抓過逐場就是空的,不影響其他頁 */
}

// clutchgtime.com 上有專文的球員。兩個站同屬 clutchgtime.com,同一位球員若兩邊
// 都主打「{名} 成績」會跨站互搶,所以這裡分工:文章站主打「成績/最新動態」,
// 追蹤站改主打「逐場紀錄/數據」。沒有專文的球員不受此限,照常主打成績。
let wpArticleNames = new Set();
try {
  wpArticleNames = new Set(
    JSON.parse(readFileSync(resolve(ROOT, "scripts/wp_articles.json"), "utf-8")).articles.map((a) => a.name)
  );
} catch {
  wpArticleNames = new Set();
}

// 球場導覽對照(scripts/venue_guides.json)。內容在主站 clutchgtime.com,這裡只有連結。
// 只有這兩個層級放球場導覽。**放在檔首** —— 這個檔是從上往下執行的,const 不會
// 提升,而 venueCallout 的呼叫點在前段的球員頁渲染裡(這個坑踩過四次了)。
const VENUE_LEVELS = new Set(["MLB", "一軍"]);

// ---- 姊妹站「日本職棒情報站」(npb.clutchgtime.com,repo npb-tracker)----------------
// 那邊是 NPB 12 球團 1083 位選手的成績,本站只追 14 位旅日台將,兩邊互補。
// **空字串 = 全站一條交叉連結都不輸出。** 2026-12-11 建站時那個網域還是 NXDOMAIN
// (Cloudflare Pages 還沒接),而把死連結放進 644 頁比晚幾天連過去糟得多。
// 網域活了之後:把下面這行填成 "https://npb.clutchgtime.com",**同時**改 src/App.jsx
// 的 NPB_SITE(頁尾兩份實作要一致,見 footerHtml 的註解),再 build 一次就全部長出來。
// 本機要預覽可以 NPB_SITE=https://npb.clutchgtime.com node scripts/prerender.mjs。
const NPB_SITE = (process.env.NPB_SITE || "https://npb.clutchgtime.com").replace(/\/+$/, "");
// 本站的日職球隊短名 → 日本職棒情報站的球隊代碼(就是 npb.jp 自己的網址代碼)
const NPB_TEAM_CODE = {
  阪神: "t", 巨人: "g", DeNA: "db", 廣島: "c", 養樂多: "s", 中日: "d",
  軟銀: "h", 日本火腿: "f", 歐力士: "b", 樂天: "e", 西武: "l", 羅德: "m",
};

/** 旅日球員頁 → 那一隊在日本職棒情報站的全隊成績。寫法與 venueCallout 一致。 */
function npbSiteCallout(p) {
  if (!NPB_SITE || p.league !== "npb") return "";
  const code = NPB_TEAM_CODE[p.org];
  if (!code) return "";
  return `<p class="faq-more"><a href="${NPB_SITE}/team/${code}/">` +
    `📊 ${esc(p.org)}全隊成績與選手名單 —— 一軍、二軍逐人數據(日本職棒情報站) →</a></p>`;
}
let venueGuides = { teams: {}, leagues: {} };
try {
  venueGuides = JSON.parse(readFileSync(resolve(ROOT, "scripts/venue_guides.json"), "utf-8"));
} catch { venueGuides = { teams: {}, leagues: {} }; }

// 首頁下方「主站深度內容」。分組設定在 scripts/home_articles.json(人維護),
// 清單由 scripts/fetch_home_articles.py 每天從主站 WP REST 讀回來。檔案不在就
// 整塊不渲染 —— 這是加值區塊,缺了不影響首頁其他內容。**放在檔首**,理由同上。
let homeArticles = [];
try {
  homeArticles = JSON.parse(readFileSync(resolve(ROOT, "public/data/home_articles.json"), "utf-8")).groups || [];
} catch { homeArticles = []; }

let reviews = [];
try {
  reviews = JSON.parse(readFileSync(resolve(ROOT, "scripts/season_review.json"), "utf-8")).reviews || [];
} catch {
  reviews = [];
}

// ---- 純資料常數:查表與格式化,零依賴 ----
// **一律宣告在這裡,不要散落在使用點附近。** 這個檔案是由上而下執行的長腳本,
// 函式宣告會提升、`const` 不會(TDZ);把查表放在半路宣告,只要有人把呼叫插在
// 它前面就會炸「Cannot access X before initialization」。這個檔案為此踩過四次
// (asiad、homeNewsBlock、scoutingPages、milestonesPage),每次都是同一個原因。
// 有資料依賴的(hasPerfPage 等)留在原處,它們本來就得等資料載入。
const fmtDateZh = (iso) => { const [, m, d] = iso.split("-"); return `${Number(m)}月${Number(d)}日`; };
// fmtDateZh 與 mdZh 只差空格(「9月24日」vs「9 月 24 日」),看起來像重複但**不要合併** ——
// 兩者用在不同頁面,合併會改動已上線頁面的文字。
const mdZh = (d) => `${Number(d.split("-")[1])} 月 ${Number(d.split("-")[2])} 日`;
const perfLineTxt = (g) => (g.type === "pitching" ? pitchLineTxt(g) : hitLineTxt(g));
const LEAGUE_ZH = { mlb: "旅美", milb: "旅美", npb: "旅日", kbo: "旅韓" };
const MS_LEVELS = [["MLB", "大聯盟"], ["一軍", "日職一軍"], ["韓職一軍", "韓職一軍"]];
const MS_BAT = [
  ["h", "安打", [50, 100, 200, 500, 1000]],
  ["hr", "全壘打", [10, 25, 50, 100, 200]],
  ["rbi", "打點", [50, 100, 250, 500]],
  ["g", "出賽", [100, 250, 500, 1000]],
];

let scouting = [];
let gradesData = {};
let pipelineData = {};
let externalSrc = {};
let profiles = {};
let prospects = null;
// 薪水與合約(scripts/contracts.json):人工查證、每個數字附出處。key = 球員 slug
let contracts = { players: {} };
try {
  const _sc = JSON.parse(readFileSync(resolve(ROOT, "scripts/scouting.json"), "utf-8"));
  scouting = _sc.reports || [];
  externalSrc = _sc.external || {};
} catch { scouting = []; }
try {
  gradesData = JSON.parse(readFileSync(resolve(ROOT, "public/data/grades.json"), "utf-8"));
} catch { gradesData = {}; }
try {
  pipelineData = JSON.parse(readFileSync(resolve(ROOT, "public/data/pipeline.json"), "utf-8"));
} catch { pipelineData = {}; }
try {
  profiles = JSON.parse(readFileSync(resolve(ROOT, "public/data/profiles.json"), "utf-8"));
} catch { profiles = {}; }
try {
  prospects = JSON.parse(readFileSync(resolve(ROOT, "scripts/prospects.json"), "utf-8"));
} catch { /* 沒有名單就不渲染「下一個旅外台將」 */ }
// 首頁焦點球星的人工開關(置頂/排除)。缺檔或壞檔就只跑自動排序 —— 這是加值設定,
// 不該因為它不在就讓整個區塊消失。
let spotlightCfg = { pin: [], mute: [] };
try {
  spotlightCfg = JSON.parse(readFileSync(resolve(ROOT, "scripts/spotlight.json"), "utf-8"));
} catch { spotlightCfg = { pin: [], mute: [] }; }
try {
  contracts = JSON.parse(readFileSync(resolve(ROOT, "scripts/contracts.json"), "utf-8"));
} catch { contracts = { players: {} }; }

// 國際賽名單(scripts/asiad.json)。跟 events.json 同一類的人工維護檔:名單異動
// 是官方異動與逐場資料都推不出來的事。賽事結束把 active 設 false 即可。
let asiad = null;
try {
  asiad = JSON.parse(readFileSync(resolve(ROOT, "scripts/asiad.json"), "utf-8"));
} catch {
  asiad = null;
}

// 人工撰寫的事件摘要(scripts/events.json)。官方資料與逐場資料都推不出來的事
// (國家隊名單、傷勢、合約、農場排名)寫在這裡,只寫事實並列出全部出處。
let events = [];
try {
  events = JSON.parse(readFileSync(resolve(ROOT, "scripts/events.json"), "utf-8")).events || [];
} catch {
  events = [];
}

// 精彩打席與 Statcast(scripts/fetch_plays.py)。分享圖卡用。
let plays = [];
try {
  plays = JSON.parse(readFileSync(resolve(ROOT, "public/data/plays.json"), "utf-8")).plays || [];
} catch {
  plays = [];
}

// 旅韓(KBO)的資料來源說明。2026-11-22 起不再自動抓 koreabaseball.com(該站 robots.txt
// 明文禁止未經事前許可的自動收集),王彥程的數據改成人工維護 —— 頁面因此**必須**寫明
// 「這是人工維護、最後核對於某日」:頁面其他地方的「資料更新於」是整站管線跑的時間,
// 不說的話讀者會以為韓職數字也是當天抓的。
let kboSrc = null;
try {
  const kb = JSON.parse(readFileSync(resolve(ROOT, "public/data/kbo.json"), "utf-8"));
  kboSrc = kb.source_asof ? { asof: kb.source_asof, note: kb.source_note || "", sources: kb.sources || [] } : null;
} catch { kboSrc = null; }

// 國際賽成績(scripts/fetch_intl.py,MLB Stats API 官方 box score)。
// **只有經典賽系列** —— 2024 世界十二強、亞運、亞冠賽都沒有可用的官方 API
// (WBSC 全站在 CloudFront 後面連 robots.txt 都 403,不繞過機器人防護)。
// 所以頁面文案一律寫「經典賽」不寫「國際賽全紀錄」,否則球迷看不到十二強
// 會以為資料壞了。範圍講清楚比假裝完整重要。
let intlData = { games: [], players: [] };
try {
  intlData = JSON.parse(readFileSync(resolve(ROOT, "public/data/international.json"), "utf-8"));
} catch {
  intlData = { games: [], players: [] };
}
// 沒有官方 API 的國際賽(十二強、亞運)——手動登錄、每項附出處,規矩同 contracts.json。
// **只有賽事層級的事實,沒有逐球員逐場數據**:那需要官方 box score,而 WBSC 全站在
// CloudFront 後面連 robots.txt 都 403,不繞過機器人防護。
let intlManual = { events: [] };
try {
  intlManual = JSON.parse(readFileSync(resolve(ROOT, "scripts/intl_manual.json"), "utf-8"));
} catch {
  intlManual = { events: [] };
}

// 以 MLB person id 對照站上球員(players.json / alumni.json 都用 `id`)
const intlById = new Map((intlData.players || []).map((r) => [String(r.id), r]));
// 收錄門檻:看**實際內容量**而不是出賽場次 —— 場次對投手是壞代理,
// 後援投手 2 場投 5.2 局比打者 3 場 10 個打數的內容還多。
// 手動登錄的賽事(十二強)按 slug 索引,給逐球員頁用。一位球員可能參與多個賽事。
const intlManualBySlug = new Map();
for (const ev of intlManual.events || []) {
  for (const pl of ev.players || []) {
    if (!pl.slug) continue;
    if (!intlManualBySlug.has(pl.slug)) intlManualBySlug.set(pl.slug, []);
    intlManualBySlug.get(pl.slug).push({ ev, pl });
  }
}
// **「站上還沒有什麼」只能列真的沒有的賽事。** 這份清單要跟 intl_manual.json 的
// events 一起維護:收錄一項就從這裡刪一項。同一個坑踩過兩次 —— 2026-11-13 收錄亞運後
// 亞運頁上還印著「這頁有亞運的成績嗎?沒有」,2026-11-14 收錄亞冠賽時又是同一句。
// 所以下面加了開機檢查:清單和已收錄的賽事對撞就當場喊出來,不要等讀者看到。
const UNCOVERED_EVENTS = ["亞錦賽"];
for (const ev of intlManual.events || []) {
  const bad = UNCOVERED_EVENTS.filter((k) => `${ev.name}${ev.short || ""}`.includes(k));
  if (bad.length) {
    console.warn(`\u26a0 UNCOVERED_EVENTS 還寫著「${bad.join("、")}」,但 intl_manual.json 已經收錄 ${ev.name}`
      + ` —— 請把它從 prerender.mjs 的清單裡刪掉,否則頁面會自己打自己`);
  }
}

// 中文與英數之間補一個空白。手動登錄的賽事名以數字開頭(「2026 名古屋亞運棒球」),
// 串在「是」「的」後面就變成「陽柏翔是2026 名古屋亞運棒球中華隊成員」(2026-11-14 在
// 線上抓到)。這是 2026-11-13 那次中文排版清理的另一半:那次刪中文之間多餘的空白,
// 這次補中文與英數之間缺的空白。
// **就是 recap.js 的 padLatin,不要再寫第二份** —— 2026-11-14 我在這裡複製了一份一模
// 一樣的實作,而 tidyZh 的註解早就在講「padLatin 刻意留的空白要保留」。同一條排版規則
// 有兩份實作,改一邊另一邊就不一致 ——「兩份須同步」這個坑這站踩過太多次了。
const padZh = padLatin;

// 自己組 FAQ 陣列的頁面(亞運、排行榜、聯盟索引、國際賽、合約、季後賽…)不走 tidyFaq,
// 所以另給一個只補空白的版本。**刻意不順便套 tidyZh** —— 合約頁的年薪字串要保留中文
// 之間的空白(dee8a18:刪掉會把「2026 年,約 100 萬美元」黏成「年約」=年度合約),
// 補空白到哪都安全,刪空白不是。接受 {q,a} 與 [q,a] 兩種形狀(國際賽那頁用後者)。
const padFaq = (items) => items.map((it) => (Array.isArray(it)
  ? it.map((x) => (x == null ? x : padZh(x)))
  : { ...it, q: it.q == null ? it.q : padZh(it.q), a: it.a == null ? it.a : padZh(it.a) }));

// meta description 的 A/B 量測(2026-11-25 起)。實驗組的**搜尋摘要**把「最近一場出賽在
// X。」換成「這一頁還有什麼」,頁面上看得見的介紹文一字不動。分組、基線與量測規矩都在
// scripts/desc_experiment.json —— 要看結果就讀那份的 baseline_daily 跟現在比。
// **檔案不見就是整個實驗關掉**(空集合 → 所有頁都走原本的寫法),不會讓 build 掛掉。
let descExpSet = new Set();
const descExpOn = new Set();    // 實際換成功的
const descExpSkip = new Set();  // 換上去會擠掉近況句、所以放棄的
try {
  descExpSet = new Set(JSON.parse(readFileSync(resolve(ROOT, "scripts/desc_experiment.json"), "utf-8")).treatment || []);
} catch { descExpSet = new Set(); }

const INTL_MIN_AB = 10;
const INTL_MIN_OUTS = 9; // 3.0 局
const intlRich = (r) =>
  !!r && (((r.bat_total || {}).ab || 0) >= INTL_MIN_AB || ((r.pit_total || {}).outs || 0) >= INTL_MIN_OUTS);

// MLB 官方異動(scripts/fetch_transactions.py)。消息頁的事實主要來自這裡。
let transactions = [];
try {
  transactions = JSON.parse(readFileSync(resolve(ROOT, "public/data/transactions.json"), "utf-8")).items || [];
} catch {
  transactions = [];
}

// 媒體新聞(scripts/fetch_news.py)。抓不到就是空的,不擋 build —— 新聞是加值,
// 不是這個站的核心資料。
let news = [];
try {
  news = JSON.parse(readFileSync(resolve(ROOT, "public/data/news.json"), "utf-8")).items || [];
} catch {
  news = [];
}

// 歷代球員(已離開大聯盟體系)。檔案不存在時視為空,不擋 build。
// alumniLastmod:歷史資料很少變動,sitemap 用它而不是「今天」
let alumni = [];
try {
  alumni = JSON.parse(readFileSync(resolve(ROOT, "public/data/alumni.json"), "utf-8")).players || [];
} catch {
  alumni = [];
}
// 歷代投手的最快球速(人工查證,與現役同放 scripts/bio_extra.json、key = alumni id)。
// alumni.json 由 fetch_alumni 產生、不經 build_players,所以在這裡併進 bio
try {
  const be = JSON.parse(readFileSync(resolve(ROOT, "scripts/bio_extra.json"), "utf-8"));
  for (const p of alumni) {
    const x = be[String(p.id)];
    if (x && x.velo) p.bio = { ...(p.bio || {}), velo: x.velo, velo_src: x.velo_src };
  }
} catch {
  /* 沒有補充檔就算了 */
}
// 歷代前輩的現況(scripts/alumni_status.json):只放中職官網現役名單核對過的人。
// 這是休季期間最大的意圖落差 —— GSC 近 18 天歷代頁 32,350 曝光(已超過現役頁的
// 26,084),但 CTR 只有 1.02%(現役 1.96%)。曝光前三名陳聖平、胡智為、黃暐傑現在
// 都在中職,搜他們名字的人想知道「他現在在哪」,而頁面只講六年前的小聯盟成績。
let alumniStatus = {};
try {
  alumniStatus = JSON.parse(readFileSync(resolve(ROOT, "scripts/alumni_status.json"), "utf-8")).players || {};
} catch { alumniStatus = {}; }
/** 現況一句話,沒有核對過的人回空字串 —— 過期的現況比沒有現況更傷。 */
function alumniNowText(p) {
  const st = alumniStatus[p.slug];
  if (!st) return "";
  // 再度提出旅外申請的話,那是比「現在在哪一隊」更要緊的事 —— 搜他名字的人當下
  // 要的就是這個,而摘要只有 155 字,放後面會被截掉。所以接在球隊之後、生涯數據之前。
  // 「(X 核對)」指的是**球隊名單**的核對日,所以要緊貼在球隊後面。接在旅外那句後面
  // 會被讀成「旅外是那時候核對的」—— 兩個日期講的是兩件事。
  const fa = st.fa ? `,${st.fa.text}` : "";
  return `返台後效力中職${st.team}（${String(st.asof).slice(0, 7)} 核對）${fa}`;
}
let alumniLastmod = "";
try {
  alumniLastmod = (JSON.parse(readFileSync(resolve(ROOT, "public/data/alumni.json"), "utf-8")).updated_at || "").slice(0, 10);
} catch {
  alumniLastmod = "";
}
const template = readFileSync(resolve(DIST, "index.html"), "utf-8");
const season = data.season;

const LEVEL_LABEL = {
  MLB: "大聯盟", AAA: "3A", AA: "2A", "High-A": "高階1A", A: "1A", Rookie: "新人聯盟",
  一軍: "一軍", 二軍: "二軍",
};
const LEAGUE_LABEL = { mlb: "旅美", milb: "旅美", npb: "旅日", kbo: "旅韓" };
// 歷代前輩的「分聯盟」定義(alumniByLeague 用;純資料常數放檔首避免 TDZ)。
// levels 由高到低,top = 該聯盟的頂層;where 是顯示用的層級中文。
// 歷代前輩的分聯盟分組(首頁區塊與 /alumni/ 共用;錨點 id 用英文,不拿中文去 encode)。
// 純資料常數放檔首避免 TDZ —— 首頁區塊是 const,在檔案前段就求值。
const ALUMNI_SECTIONS = [
  ["us", "美職", "美職（MLB／小聯盟）"],
  ["jp", "日職", "日職（NPB）"],
  ["kr", "韓職", "韓職（KBO）"],
  ["cross", "cross", "跨聯盟"],
];
const LEAGUE_GROUPS = [
  { key: "us", zh: "美職", trip: "旅美", top: "MLB", levels: ["MLB", "AAA", "AA", "High-A", "A", "Rookie"],
    where: (lv) => (lv === "MLB" ? "大聯盟" : `小聯盟${LEVEL_LABEL[lv] || lv}`) },
  { key: "jp", zh: "日職", trip: "旅日", top: "一軍", levels: ["一軍", "二軍"],
    where: (lv) => `日職${LEVEL_LABEL[lv] || lv}` },
  { key: "kr", zh: "韓職", trip: "旅韓", top: "韓職一軍", levels: ["韓職一軍", "韓職二軍"],
    where: (lv) => lv },
];

// 薪水與合約頁的「性質」標籤(純資料常數放檔首避免 TDZ)
const BASIS_ZH = { official: "官方公告", reported: "媒體報導", estimate: "媒體推估", unknown: "未公開" };
// 各球團台將頁 /team/{slug}/ 的球團定義(teamPages() 用;純資料常數放檔首避免 TDZ)
const TEAM_DEFS = [
  // [slug, 聯盟, 全名, 別名(資料裡出現的短名/舊名/英文名)]
  ["dodgers", "mlb", "洛杉磯道奇", ["道奇"]], ["yankees", "mlb", "紐約洋基", ["洋基"]],
  ["red-sox", "mlb", "波士頓紅襪", ["紅襪", "Boston Red Sox"]], ["guardians", "mlb", "克里夫蘭守護者", ["守護者", "印地安人", "Cleveland Guardians", "Cleveland Indians"]],
  ["orioles", "mlb", "巴爾的摩金鶯", ["金鶯"]], ["marlins", "mlb", "邁阿密馬林魚", ["馬林魚"]],
  ["rockies", "mlb", "科羅拉多洛磯", ["洛磯", "落磯"]], ["nationals", "mlb", "華盛頓國民", ["國民"]],
  ["tigers", "mlb", "底特律老虎", ["老虎"]], ["pirates", "mlb", "匹茲堡海盜", ["海盜", "Pittsburgh Pirates"]],
  ["brewers", "mlb", "密爾瓦基釀酒人", ["釀酒人"]], ["rays", "mlb", "坦帕灣光芒", ["光芒", "Tampa Bay Rays"]],
  ["cubs", "mlb", "芝加哥小熊", ["小熊"]], ["royals", "mlb", "堪薩斯市皇家", ["皇家"]],
  ["blue-jays", "mlb", "多倫多藍鳥", ["藍鳥"]], ["mets", "mlb", "紐約大都會", ["大都會"]],
  ["astros", "mlb", "休士頓太空人", ["太空人"]], ["twins", "mlb", "明尼蘇達雙城", ["雙城"]],
  ["athletics", "mlb", "運動家", ["運動家", "Oakland Athletics", "Athletics"]], ["rangers", "mlb", "德州遊騎兵", ["遊騎兵"]],
  ["diamondbacks", "mlb", "亞利桑那響尾蛇", ["響尾蛇"]], ["mariners", "mlb", "西雅圖水手", ["水手"]],
  ["sf-giants", "mlb", "舊金山巨人", ["巨人"]], ["reds", "mlb", "辛辛那提紅人", ["紅人"]],
  ["phillies", "mlb", "費城費城人", ["費城人"]], ["cardinals", "mlb", "聖路易紅雀", ["紅雀"]],
  ["padres", "mlb", "聖地牙哥教士", ["教士"]], ["angels", "mlb", "洛杉磯天使", ["天使"]],
  ["braves", "mlb", "亞特蘭大勇士", ["勇士"]], ["white-sox", "mlb", "芝加哥白襪", ["白襪"]],
  ["yomiuri-giants", "npb", "讀賣巨人", ["巨人"]], ["hanshin-tigers", "npb", "阪神虎", ["阪神"]],
  ["chunichi-dragons", "npb", "中日龍", ["中日"]], ["seibu-lions", "npb", "埼玉西武獅", ["西武"]],
  ["lotte-marines", "npb", "千葉羅德海洋", ["羅德", "每日"]], ["softbank-hawks", "npb", "福岡軟銀鷹", ["軟銀", "大榮", "南海", "近畿大環", "近畿日本"]],
  ["nippon-ham-fighters", "npb", "北海道日本火腿鬥士", ["日本火腿"]], ["orix-buffaloes", "npb", "歐力士猛牛", ["歐力士", "阪急"]],
  ["rakuten-eagles", "npb", "東北樂天金鷲", ["樂天"]], ["dena-baystars", "npb", "橫濱DeNA海灣之星", ["DeNA", "橫濱", "大洋"]],
  ["yakult-swallows", "npb", "東京養樂多燕子", ["養樂多"]], ["hiroshima-carp", "npb", "廣島東洋鯉魚", ["廣島"]],
  ["hanwha-eagles", "kbo", "韓華鷹", ["韓華"]],
];
const LEAGUE_ORG = { mlb: "MLB 大聯盟", milb: "MLB 小聯盟", npb: "日本職棒 NPB", kbo: "韓國職棒 KBO" };

const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const roleZh = (p) => (p.role === "pitcher" ? "投手" : "野手");

// meta description 的裁切。**不要直接 slice** —— 摘要末尾是近況句(「…較球季的
// 5.16 低,共 22 次三振。」),硬切會停在數字前面,搜尋結果裡看起來是壞的
// (2026-10-19 實測 6 頁都切在句子中間)。改成切在句號,寧可長度不整齊也要完整。
//
// **只往前切會為了省幾個字丟掉一整句。** 2026-12-31 實測:這個 build 裡有 34 次裁切,
// 其中 11 頁是 151~165 字,為了壓回 150 丟掉整句 42~46 字的近況;9 個排行榜頁是 178 字
// 丟掉 39 字的表格說明。張弘稜那頁最極端:**151 字,為了省 1 個字丟掉 45 字**。
// 所以先往後看一小段(預設上限的四分之一):那裡有句號就讓它超出,保住一整句;
// 超出太多才退回往前切。Google 的摘要本來就是按像素寬度截斷、不是按字數,
// 一份完整但偏長的句子,比一份被攔腰砍掉的好。
// 超出的上限是 170:scripts/audit_dist.py 的 DESC_MAX,超過那裡就算不合格。
// 這裡讓 clampDesc 自己守住同一條線,不要靠稽核事後抓。
const DESC_CEIL = 170;
function clampDesc(s, max = 150, slack = Math.max(0, Math.min(Math.round(max * 0.25), DESC_CEIL - max))) {
  const t = String(s || "");
  if (t.length <= max) return t;
  const END = ["。", "！", "？", "!", "?"];
  const ahead = t.slice(max, max + slack);
  const j = Math.min(...END.map((ch) => { const k = ahead.indexOf(ch); return k < 0 ? Infinity : k; }));
  if (Number.isFinite(j)) return t.slice(0, max + j + 1);
  const cut = t.slice(0, max);
  const i = Math.max(...END.map((ch) => cut.lastIndexOf(ch)));
  if (i > max * 0.5) return cut.slice(0, i + 1);
  // 整段都沒有句號(新聞頁的導言常常是一個很長的句子,用頓號與分號串起來)。
  // 硬切會停在數字或半個詞上,看起來像壞掉;切在次一級的停頓並補刪節號,
  // 至少讀得出來「還有後文」而不是「這個站產不出完整的句子」。
  const soft = Math.max(...["、", ";", ";", ",", ",", "(", "("].map((ch) => cut.lastIndexOf(ch)));
  return (soft > max * 0.5 ? cut.slice(0, soft) : cut.replace(/[\s((]+$/, "")) + "…";
}


// 靜態頁首導覽列(與 React SiteHeader 的 NAV 一致;React 掛載後會取代 #root,此為首次載入/爬蟲用)
// 累積數據/評比是 SPA 內的分頁、沒有自己的網址,靜態版只能連回首頁。
// 第三個元素 = 子選單,第一項是項目本身(手機點一下是展開,要有路回本頁)。
// 戰績/排行榜每一季一個網址;導覽、頁尾與頁內互連都直接連到最新一季(根網址只是轉址)
function latestSeasonOf(file) { try { return JSON.parse(readFileSync(resolve(ROOT, `public/data/${file}`), "utf-8")).season; } catch { return null; } }
const LY = { st: latestSeasonOf("standings.json"), ml: latestSeasonOf("mlb_leaders.json"), npb: latestSeasonOf("npb_standings.json") };
const yp = (dir, y) => (y ? `${dir}/${y}/` : `${dir}/`);
const NAV = [
  ["", "每日戰報"],
  ["news/", "最新消息", [["news/", "最新消息"], ["weekly/", "每週戰報"]]],
  ["media/", "各家報導"], ["latest/", "最新表現", [["latest/", "最新表現"], ["postseason/", "季後賽台將"], [yp("standings", LY.st), "MLB 戰績排名"], [yp("mlb-leaders", LY.ml), "MLB 排行榜"], [yp("npb-standings", LY.npb), "日職戰績與排行"], ["mlb-awards/", "MLB 歷屆冠軍與獎項"], ["npb-awards/", "日職歷屆冠軍與獎項"]]],
  ["", "累積數據", [["", "累積數據"], ["data/", "數據總覽"], ["leaders/", "生涯紀錄排行榜"], ["milestones/", "下一個里程碑"], ["players/", "全部球員索引"]]],
  ["scouting/", "球探報告", [["scouting/", "球探報告"], ["prospects/", "旅外觀察名單"]]],
  ["", "評比", [["", "評比與新秀排名"], ["velocity/", "投手最快球速排行"]]],
  ["alumni/", "歷代球員", [["alumni/", "歷代球員"], ["mlb/", "台灣大聯盟球員"], ["npb/", "台灣旅日球員"], ["kbo/", "台灣旅韓球員"],
    ["teams/", "各球團台將"], ["contracts/", "薪水與合約"]]],
];
// 靜態頁沒有 React,子選單用一小段腳本:有滑鼠的裝置滑過展開(CSS)、點名稱照舊換頁;
// 觸控裝置點一下展開。手機導覽列可橫向捲動,選單用 fixed 定位才不會被裁掉,
// 所以展開時算好座標;導覽列或頁面捲動時跟著重算(點按時瀏覽器可能自動捲動導覽列,不能一捲就收)。只認 data-sdd,React 掛載後的頁首不受影響。
const NAV_DD_JS =
  `<script>(function(){function place(d){var r=d.firstChild.getBoundingClientRect(),m=d.lastChild;` +
  `m.style.setProperty("--dd-top",Math.round(r.bottom+2)+"px");m.style.setProperty("--dd-left",Math.round(Math.max(8,Math.min(r.left,innerWidth-200)))+"px")}` +
  `function shut(x){document.querySelectorAll("[data-sdd].open").forEach(function(d){if(d!==x)d.classList.remove("open")})}` +
  `document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("[data-sdd]>.nav-dd-btn");` +
  `if(!b){if(!(e.target.closest&&e.target.closest("[data-sdd]")))shut();return}` +
  `if(matchMedia("(hover: hover)").matches)return;e.preventDefault();var d=b.parentNode;shut(d);` +
  `if(d.classList.toggle("open"))place(d)});` +
  `document.addEventListener("mouseover",function(e){var d=e.target.closest&&e.target.closest("[data-sdd]");d&&place(d)});` +
  `function re(){document.querySelectorAll("[data-sdd].open").forEach(place)}addEventListener("scroll",re,{passive:true});addEventListener("resize",re);` +
  `var n=document.querySelector(".topnav");n&&n.addEventListener("scroll",re,{passive:true});` +
  `document.addEventListener("keydown",function(e){e.key==="Escape"&&shut()})})();</script>`;
function topbarHtml() {
  const link = (path, label, cls) => `<a class="${cls}" href="${BASE}${path}">${label}</a>`;
  const nav = NAV.map(([path, label, sub]) =>
    sub
      ? `<div class="nav-dd" data-sdd>${link(path, label, "topnav-btn nav-dd-btn")}` +
        `<div class="nav-menu">${sub.map(([p, l]) => link(p, l, "nav-menu-item")).join("")}</div></div>`
      : link(path, label, "topnav-btn")).join("");
  return (
    `<header class="topbar"><div class="topbar-in wrap">` +
    `<a class="brand" href="${BASE}"><img class="brand-mark" src="${BASE}logo.svg" alt="" width="26" height="34" />旅外球員情報站<span class="brand-sub">台灣旅外棒球員即時數據</span></a>` +
    `<nav class="topnav" aria-label="主導覽">${nav}</nav>` +
    `</div></header>` + NAV_DD_JS
  );
}
// 把內容包成與 React 相同的版型:頁首導覽 + 置中內容區
const siteWrap = (inner) => `${topbarHtml()}<div class="wrap page">${inner}</div>`;

// 對手隊名裡的層級與列首的層級標籤重複時去掉後者。小聯盟附屬球團的隊名是
// 「母隊 層級」(team_zh.json 的小聯盟附屬球隊),層級一定要在資料裡 —— 否則
// 「對老虎」會跟大聯盟母隊搞混;但逐場表已經在列首印了 [2A],兩個併起來就變成
// 「[2A] 老虎 2A」。資料不動,只在這一種版面上去重。
// 隊名尾端的層級與同列的層級欄位重複時去掉 —— 小聯盟附屬球團的隊名是「母隊 層級」,
// 層級必須在資料裡(否則「對老虎」會跟大聯盟母隊搞混),但表格另有一欄層級。
const stripLevel = (name, lv) => {
  const t = String(name || "");
  return lv && t.endsWith(` ${lv}`) ? t.slice(0, -(String(lv).length + 1)) : t;
};
const oppWithLevel = (g) => {
  const lv = g.level ? (LEVEL_LABEL[g.level] || g.level) : "";
  return (lv ? `[${lv}] ` : "") + stripLevel(g.opponent, lv);
};

// 出賽最多的主層(答案優先摘要用)
function pickMainLevel(p) {
  const ss = p.season_stats || {};
  const keys = Object.keys(ss);
  if (!keys.length) return null;
  const lv = keys.reduce((a, b) => ((ss[b].g || 0) > (ss[a].g || 0) ? b : a));
  return { level: lv, s: ss[lv] };
}

// JSON-LD 一律走這裡輸出。JSON.stringify 不會轉義 "<",若資料裡出現 "</script>"
// (影片標題來自 YouTube,是外部不可信來源)整頁就被截斷。把 < 轉成 \u003c,
// 在 JSON 裡等價、在 HTML 裡則不再是標籤起頭。
const ldScript = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

// 當季戰績一句話摘要(全用既有數據,不編造)
function seasonSummary(p) {
  const ml = pickMainLevel(p);
  if (!ml) return null;
  const s = ml.s;
  const lv = LEVEL_LABEL[ml.level] || ml.level;
  let parts;
  if (p.role === "pitcher") {
    parts = [`${s.g} 場`, `${s.w}勝${s.l}敗`];
    if (s.sv > 0) parts.push(`${s.sv} 救援`);
    if (s.hld > 0) parts.push(`${s.hld} 中繼`);
    parts.push(`${s.ip} 局`, `${s.so} 次三振`);
    // 空值不要印(NPB 資料源沒有 WHIP,照印會變成結尾一句「WHIP 。」);
    // 樣本太小的率值也不印(見 thinSample)
    if (s.era && !thinSample(p, s)) parts.push(`防禦率 ${s.era}`);
    if (s.whip && !thinSample(p, s)) parts.push(`WHIP ${s.whip}`);
  } else {
    parts = [`${s.g} 場`];
    if (thinSample(p, s)) parts.push(`${Number(s.ab) || 0} 打數 ${s.h ?? 0} 安打`);
    else if (s.avg) parts.push(`打擊率 ${s.avg}`);
    if (s.hr) parts.push(`${s.hr} 轟`);
    if (s.rbi) parts.push(`${s.rbi} 打點`);
    if (s.ops) parts.push(`OPS ${s.ops}`);
  }
  return `${season} 球季在${lv}出賽 ${parts.join("、")}。`;
}

// 戰績摘要後面接的「最新表現」一句話(與 App.jsx 的 latestGameText 同一套,兩份要同步)。
// 只用在球員頁的戰績摘要;FAQ 的「球季成績如何」問的是累積,維持原樣。
function latestGameLine(p) {
  const logs = p.game_logs || [];
  const g = logs.reduce((a, x) => (!a || x.date > a.date ? x : a), null);
  if (!g) return null;
  const ml = pickMainLevel(p);
  // 最近一場若不在主要層級(如大聯盟球員被下放打 3A),標出來才不會誤導
  const lvNote = ml && g.level && g.level !== ml.level ? `在${LEVEL_LABEL[g.level] || g.level}` : "";
  const opp = g.opponent ? `對${g.opponent}` : "";
  const d = fmtDateZh(g.date) + (g.post ? "的季後賽" : "");
  if (g.type === "pitching") {
    const decision = g.win ? "拿下勝投" : g.loss ? "吞下敗投"
      : g.save ? "拿下救援成功" : g.hold ? "拿下中繼成功" : "";
    const line = [`投 ${g.ip} 局`, `被 ${g.h} 支安打`, `失 ${g.r} 分`, `${g.so} 次三振`];
    return `最近一場出賽是 ${d}${lvNote}${g.started ? "先發" : "後援"}${opp}${decision},${line.join("、")}。`;
  }
  const line = [g.ab > 0 ? `${g.ab} 打數 ${g.h} 安` : "未有打數"];
  if (g.hr) line.push(`${g.hr} 轟`);
  if (g.rbi) line.push(`${g.rbi} 打點`);
  if (g.bb) line.push(`${g.bb} 次保送`);
  if (g.sb) line.push(`${g.sb} 次盜壘`);
  return `最近一場出賽是 ${d}${lvNote}${opp},${line.join("、")}。`;
}

// 常見問答的字串來自兩套寫法:prerender 這邊用半角「?」、recap.metricFaq 用全角「？」,
// 而且不少是 `${p.name} 目前效力於 ${p.org}` 這種串接 —— 中文與中文之間多了一個空白。
// 兩者都看得見:同一個「常見問題」區塊裡會同時出現「…如何?」與「…是多少？」,
// 問句也寫成「耿伯軒 小聯盟1A 生涯成績如何?」。在這裡統一收口,是因為 faqHtml 與
// faqJsonLd 都走同一個 items 陣列,改一處就同時修好頁面文字與結構化資料。
// **只刪前後都是中日韓字元的空白** —— padLatin 刻意在中文與英數之間留的空白要保留
// (「小聯盟1A 生涯成績」的那個空白是對的)。
const CJK = "\\u3000-\\u303f\\u4e00-\\u9fff\\uff01-\\uff5e";
function tidyZh(t) {
  let out = String(t);
  const re = new RegExp(`([${CJK}]) ([${CJK}])`, "g");
  // 連續空白會互相吃掉比對位置,所以跑到不再變動為止
  for (let i = 0; i < 4; i++) {
    const next = out.replace(re, "$1$2");
    if (next === out) break;
    out = next;
  }
  return out;
}
// padZh 收尾(2026-11-23):FAQ 裡「小聯盟1A」「在2A出賽」「0勝0敗」這類中文緊黏英數,
// 來源是 prerender 自己那幾十處字串模板;recap.js 那邊的答案本來就過 padLatin,所以同一
// 個「常見問題」區塊會一半有空白、一半沒有。在這裡統一補而不是去改幾十個模板,理由跟
// 問號統一半角一樣:faqHtml 與 faqJsonLd 走同一個 items 陣列,改這一處兩邊同時對。
// (補空白比刪空白安全 —— dee8a18 那次的教訓是「黏起來會不會變成另一個詞」,拆開不會。)
function tidyFaq(items) {
  return items.map((it) => ({
    ...it,
    q: padZh(tidyZh(it.q).replaceAll("？", "?")),
    a: padZh(tidyZh(it.a)),
  }));
}

// 常見問答(FAQPage schema + 頁面顯示;答案皆由資料生成)
function faqItems(p) {
  const items = [];
  const sum = seasonSummary(p);
  if (sum) items.push({ q: `${p.name} ${season} 球季成績如何?`, a: sum });
  items.push({
    q: `${p.name} 目前效力哪一隊?`,
    a: `${p.name} 目前效力於 ${p.org}（${LEAGUE_LABEL[p.league]}${LEVEL_LABEL[p.level] || p.level}）。`,
  });
  const b = p.bio || {};
  if (b.velo && p.role === "pitcher")
    items.push({ q: `${p.name} 最快球速多少?`, a: `${p.name} 最快球速為 ${b.velo}。` });
  const arse = (b.pitches || []).filter((x) => x.pct >= 5);
  if (arse.length && p.role === "pitcher")
    items.push({
      q: `${p.name} 會投哪些球種?`,
      a: `${p.name} ${b.pitches_season || season} 球季主要使用 ${arse.map((x) => `${x.name}（使用率 ${x.pct}%${x.kmh ? `、平均 ${x.kmh} km/h` : ""}）`).join("、")}。` +
         `球種與球速為該季實際投球追蹤資料。`,
    });
  if (b.debut)
    items.push({
      q: `${p.name} 何時在大聯盟初登場?`,
      a: `${p.name} 於 ${b.debut.replaceAll("-", "/")} 完成 MLB 初登場。`,
    });
  // 指標型問題(OPS/防禦率/進階數據/英文名)。依 GSC 實際查詢補的 —— 見 recap.metricFaq。
  // 旅日/旅韓的 name_en 存的是中文,所以傳 romanName(由 slug 還原的羅馬拼音)。
  items.push(...metricFaq(p, season, romanName(p)));
  return tidyFaq(items);
}

// 同聯盟其他球員(內鏈用);以自身在排序中的位置取後 n 位(環繞)→ 連結分散不集中
// 全站統一層級排序:大聯盟>日職一軍>韓職一軍>3A>2A>日/韓二軍>高階1A>1A>新人聯盟
function rankLevel(lgZh, level) {
  if (level === "MLB") return 0;
  if (level === "一軍") return lgZh === "旅日" ? 1 : 2;
  if (level === "AAA") return 3;
  if (level === "AA") return 4;
  if (level === "二軍") return 5;
  if (level === "High-A") return 6;
  if (level === "A") return 7;
  if (level === "Rookie") return 8;
  return 9;
}
const levelRankP = (p) => rankLevel(LEAGUE_LABEL[p.league], p.level);
function relatedPlayers(p, all, n = 6) {
  const lg = LEAGUE_LABEL[p.league];
  const group = all
    .filter((x) => x.slug && LEAGUE_LABEL[x.league] === lg)
    .sort((a, b) => levelRankP(a) - levelRankP(b) || a.slug.localeCompare(b.slug));
  const others = group.filter((x) => x.id !== p.id);
  let picked = [];
  if (others.length <= n) {
    picked = others;
  } else {
    const i = group.findIndex((x) => x.id === p.id);
    for (let k = 1; picked.length < n; k++) {
      const g = group[(i + k) % group.length];
      if (g.id !== p.id) picked.push(g);
    }
  }
  if (picked.length < n) {
    const extra = all
      .filter((x) => x.slug && x.id !== p.id && !picked.includes(x) && LEAGUE_LABEL[x.league] !== lg)
      .sort((a, b) => levelRankP(a) - levelRankP(b));
    picked = picked.concat(extra.slice(0, n - picked.length));
  }
  return picked;
}

function bioLine(p) {
  const b = p.bio || {};
  // LEAGUE_ORG 是「MLB 大聯盟」、LEVEL_LABEL 是「大聯盟」,兩者字串不同但語意重複,
  // 直接串會寫成「MLB 大聯盟・大聯盟・太空人」。層級已包含在聯盟字串裡就略過。
  const lg = LEAGUE_ORG[p.league] || "";
  const lv = LEVEL_LABEL[p.level] || p.level || "";
  const parts = [lg, lg.includes(lv) ? "" : lv, p.org].filter(Boolean);
  const sub = [];
  if (b.age) sub.push(`${b.age}歲`);
  if (b.pos_zh) sub.push(b.pos_zh);
  if (b.throws && b.bats) sub.push(`${b.throws}投${b.bats}打`);
  if (b.ht && b.wt) sub.push(`${b.ht}cm / ${b.wt}kg`);
  if (b.velo) sub.push(`最快 ${b.velo}`);
  // 速球均速(完整球種另列「球種與均速」表;均速是追蹤資料、最快球速是人工維護,分開標)
  const fb = fastballOf(b.pitches || []);
  if (fb) sub.push(`速球均速 ${fb.kmh} km/h(${fb.name}${b.pitches_season ? `・${b.pitches_season} 年` : ""})`);
  return parts.concat(sub).join("・");
}

// 最快球速的出處(人工查證的媒體報導,bio_extra.json 的 velo_src)。數字是人工維護、
// 會過時,附上報導日期讓讀者自己判斷新舊
function veloSrcHtml(p) {
  const v = (p.bio || {}).velo_src;
  if (!(p.bio || {}).velo || !v) return "";
  return `<p class="sc-note">最快球速出處:<a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.org)} ${esc((v.date || "").replaceAll("-", "/"))}</a>　<a href="${BASE}velocity/">台灣投手最快球速排行 →</a></p>`;
}

// forMeta:產生 meta description 用的版本(頁面上的介紹文不走這條)。跟歷代頁的
// alumniIntro 同一個做法 —— 同一段文字在頁面上與搜尋摘要裡的價值不一樣。
function introText(p, { forMeta = false } = {}) {
  const b = p.bio || {};
  const league = LEAGUE_LABEL[p.league];
  const role = roleZh(p);
  let s = p.heritage
    ? `${p.name}（${romanName(p)}）是效力於${p.org}${LEVEL_LABEL[p.level] || p.level}、具台灣血統的台裔旅美${role}`
    : `${p.name}（${romanName(p)}）是效力於${p.org}${LEVEL_LABEL[p.level] || p.level}的台灣${league}${role}`;
  if (b.velo && p.role === "pitcher") s += `，最快球速 ${b.velo}`;
  if (b.debut) s += `，${b.debut.replaceAll("-", "/")} 完成大聯盟初登場`;
  // 原本這裡是固定句「以下為 X 球季累積數據與最近出賽紀錄」,39 頁一字不差,
  // 造成這些頁在「旅外球員 數據」這類泛用詞上互搶。改成用該球員自己的數字
  // 收尾:每頁都不同,也順便讓摘要在搜尋結果裡就有實質內容。
  const ml = pickMainLevel(p);
  if (ml) {
    const st = ml.s;
    const lv = LEVEL_LABEL[ml.level] || ml.level;
    s += thinSample(p, st)
      ? `。${season} 球季在${lv}出賽 ${st.g} 場、${thinPhrase(p, st)}。`
      : p.role === "pitcher"
        ? `。${season} 球季在${lv}出賽 ${st.g} 場、${st.w}勝${st.l}敗、防禦率 ${st.era}。`
        : `。${season} 球季在${lv}出賽 ${st.g} 場、打擊率 ${st.avg}、${st.hr} 轟。`;
  } else {
    // 摘要就是搜尋結果裡那兩行。「尚無出賽紀錄」等於告訴點進來之前的人這裡沒東西,
    // 而旅日這批人多半不是沒打球,是打在 npb.jp 不統計的地方(三軍、冬季聯盟)。
    // 黃錦豪那一頁每月幾千次曝光,查的就是「他今年去哪了」—— 括號這句才是答案。
    s += p.league === "npb"
      ? `。${season} 球季一、二軍無出賽紀錄(三軍與冬季聯盟不在 npb.jp 的統計裡)。`
      : `。${season} 球季無出賽紀錄。`;
  }
  const gl = (p.game_logs || [])[0];
  // 量測組只換這一句。為什麼是這一句:下面那段註解自己就寫過「原本摘要結尾只有一個
  // 日期,搜尋結果裡等於沒回答問題」—— 光禿禿的日期對搜尋者沒有資訊價值。而摘要只有
  // 150 字、17 頁已經貼著上限,**所以是「換掉」不是「加上」**:append 會被 clampDesc
  // 整句切掉,等於什麼都沒改。長度也刻意相當(13 字 → 16 字),免得把近況句擠掉而
  // 變成同時改兩件事。頁面上這一句照舊,日期在版面裡是有用的。
  // 近況一句話。GSC 近兩個月「{名}近況/現況」共 48 個查詢、231 曝光,排名 3~8 名
  // 但點擊只有 2 次 —— 原本摘要結尾只有一個日期,搜尋結果裡等於沒回答問題。
  // recentForm 是頁面上本來就有的句子(最後 5 場的局數/防禦率/三振,並與球季平均
  // 比較),放進摘要既是實質內容、每頁也都不同。
  const rf = recentForm(p) || "";
  const dateLine = gl ? `最近一場出賽在 ${fmtDateZh(gl.date)}。` : "";
  if (forMeta && descExpSet.has(p.slug)) {
    // **換上去不能讓後面的近況句被 clampDesc 切掉** —— 那會變成同時改兩件事。
    // (實測:林辰勳那頁兩個項目的版本把 148 字壓成 106 字,整句近況不見了。)
    // 先試兩個項目 → 退一個項目 → 都不行就維持原本的日期句,該頁等於沒進實驗:
    // 寧可少一頁也不要髒的對照組。實際生效的名單由 build 時印出來。
    // **判準:近況句的「有/無」要跟原本一樣,而且新句本身不能被切掉。**
    // 不是比字數 —— 第一版寫成字數不可減少,誤殺兩頁(一個項目的新句比日期句短 3 字,
    // 字數當然少 3,但一個字都沒被切掉)。也不是只看近況句有沒有被切 —— 莊陳仲敖那頁
    // 原本 152 字、近況句被 clampDesc 整句切掉,新句短 4 字反而讓近況句擠得進來,
    // 那一頁就同時改了兩件事,對照會變髒。兩邊都要一樣才算合格。
    const rfIn = (x) => (rf ? clampDesc(s + x + rf).includes(rf) : true);
    const baseRf = rfIn(dateLine);
    const ok = (x) => rfIn(x) === baseRf && clampDesc(s + x + rf).includes(x);
    const fit = [pageHasLine(p, 2), pageHasLine(p, 1)].filter(Boolean).find(ok);
    if (fit) descExpOn.add(p.slug); else descExpSkip.add(p.slug);
    s += fit || dateLine;
  } else s += dateLine;
  s += rf;
  return s;
}

function statTable(levels, isP, post = null) {
  // 「救援」欄在有中繼成功時併顯成「救援/中繼」。旅外台灣投手幾乎都是中繼,原本
  // 整欄只看救援,等於把他們的主要成績藏起來(KBO 的 hld 本來就在資料裡卻沒畫)。
  // 併進同一欄而不新增一欄,是因為這張表在 390px 已經快撐滿(見下方 .table-scroll 註解)。
  // hld 為 null = 資料源沒有這一欄(NPB 二軍成績頁),畫「—」而不是 0。
  const hldN = (s) => ((s || {}).hld == null ? null : Number(s.hld) || 0);
  const anyHld = isP && (levels.some(([, s]) => hldN(s) > 0) || hldN(post) > 0);
  const svCell = (s) => (anyHld ? `${s.sv ?? 0}/${hldN(s) ?? "—"}` : s.sv);
  const head = isP
    ? ["層級", "出賽", "勝敗", anyHld ? "救援/中繼" : "救援", "局數", "被安", "保送", "K", "ERA", "WHIP"]
    : ["層級", "出賽", "打數", "安打", "轟", "打點", "得分", "盜", "保送", "K", "打率", "OPS"];
  const rows = levels.map(([lv, s]) => {
    const cells = isP
      ? [LEVEL_LABEL[lv] || lv, s.g, `${s.w}-${s.l}`, svCell(s), s.ip, s.h ?? "—", s.bb, s.so, s.era, s.whip]
      : [LEVEL_LABEL[lv] || lv, s.g, s.ab, s.h, s.hr, s.rbi, s.r ?? "—", s.sb, s.bb ?? "—", s.so ?? "—", s.avg, s.ops];
    return `<tr>${cells.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
  });
  // 季後賽另列一列(與 App 的 StatTableJsx 同步)
  if (post) {
    const lv = post.levels.map((l) => LEVEL_LABEL[l] || l).join("/");
    const pc = isP
      ? [post.g, `${post.w}-${post.l}`, svCell(post), post.ip, post.h, post.bb, post.so, post.era, post.whip]
      : [post.g, post.ab, post.h, post.hr, post.rbi, post.r, post.sb, post.bb, post.so, post.avg, post.ops];
    rows.push(`<tr class="row-post"><td>季後賽<span class="row-post-lv">${esc(lv)}</span></td>${pc.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`);
  }
  // 包 .table-scroll 且掛 stat-table —— 與 App 的 StatTableJsx 一致。
  // 原本這張是裸 <table>:沒有 stat-table 樣式,也沒有捲動容器,手機版(390px)會把
  // 整頁撐寬到 421px 產生橫向捲動(野手欄位較多,投手表剛好不會超出所以沒被發現)。
  return `<div class="table-scroll"><table class="stat-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.join("")}</tbody></table></div>` +
    (post ? `<p class="table-note">上方各層級為例行賽成績;季後賽由逐場加總,另列一列。<a href="${BASE}postseason/">看所有台將季後賽表現 →</a></p>` : "");
}

function seasonTable(p) {
  const levels = Object.entries(p.season_stats || {});
  // 「本季尚無累積數據。」只講了一半,而這一半會誤導。黃錦豪 2026 年有出賽 ——
  // 在巨人三軍與冬季聯盟 —— 只是那些比賽不在 npb.jp 的公式戦統計裡;
  // 旅美那邊同理,複健賽與春訓不會進 MLB 官方統計。
  // 這一頁每個月有幾千次曝光,讀者來查的正是「他今年去哪了」,
  // 回一句「尚無累積數據」等於把人推回搜尋結果。
  if (!levels.length) {
    const why = p.league === "npb"
      ? `本站的日職成績取自 npb.jp 的一軍與二軍公式戰統計,<b>三軍、教育聯盟與各國冬季聯盟不在那份統計裡</b> —— 他這一季就算有出賽,這張表也會是空的。有的話下面的「近況」會寫。`
      : p.league === "kbo"
        ? `本站的韓職成績取自官方統計,二軍與熱身賽不在內。`
        : `本站的旅美成績取自 MLB 官方統計(MLB Stats API),<b>複健賽、春訓與教學聯盟不在內</b>。`;
    return `<p>${season} 球季在本站的資料來源裡沒有出賽紀錄。</p><p class="table-note">${why}</p>`;
  }
  return statTable(levels, p.role === "pitcher", postseasonStat(p));
}

// 球季總結頁的入口。當季不在 prev_season 裡,所以生涯逐年表的年份連結蓋不到,
// 而那是這站最值得被看到的一頁,要給它一個明確的入口。
function reviewCallout(p) {
  const out = [];
  const rv = reviews.find((r) => r.slug === p.slug);
  if (rv) {
    out.push(`<a href="${BASE}player/${p.slug}/${rv.year}/">` +
      `${esc(p.name)} ${rv.year} 球季總結:${esc(rv.headline)} →</a>`);
  }
  // 球探報告可以有多份(不同時間點各一份),新的排前面
  for (const sc of scouting.filter((x) => x.slug === p.slug)
    .sort((a, b) => (a.date < b.date ? 1 : -1))) {
    out.push(`<a href="${BASE}scouting/${sc.id}/">` +
      `${esc(p.name)} ${sc.season} 球探報告:${esc(sc.title)} →</a>`);
  }
  return out.length ? `<p class="rv-cta">${out.join("")}</p>` : "";
}

// 生涯逐年一張表(Baseball Reference 的作法)。原本每個球季各一張只有一列的小表、
// 每張都重複一次表頭 —— 四個球季就有四行「層級 出賽 打數…」,右側三分之二空白,
// 看起來像沒有內容,而且完全無法跨年比較。改成年份當列、生涯合計放最後。
// App.jsx 的 CareerYearTable 是等效實作,兩份要同步。
// 球種與均速(與 App 的 ArsenalTable 同步)
function arsenalHtml(p) {
  if (p.role !== "pitcher") return "";
  const b = p.bio || {};
  const ps = (b.pitches || []).filter((x) => x.pct >= 1);
  if (!ps.length) return "";
  return `<h2>球種與均速${b.pitches_season ? `(${b.pitches_season} 年)` : ""}</h2>` +
    `<div class="table-scroll"><table class="stat-table ars-table"><thead><tr><th>球種</th><th>使用率</th><th>均速</th></tr></thead><tbody>` +
    ps.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.pct}%</td><td>${x.kmh ? `${x.kmh} km/h` : "—"}</td></tr>`).join("") +
    `</tbody></table></div><p class="table-note">MLB Stats API 逐球追蹤資料(只有裝設追蹤設備的球場有);均速以球數加權。最快球速另列於個人資料。</p>`;
}

// 歷代投手逐年球種與均速(與 App 的 AlumniArsenal 同步)
function alumniArsenalHtml(p) {
  if (p.role !== "pitcher" || !p.arsenal) return "";
  const years = Object.keys(p.arsenal).sort((a, b) => b - a);
  if (!years.length) return "";
  return `<h2>逐年球種與均速</h2><div class="table-scroll"><table class="stat-table ars-table">` +
    `<thead><tr><th>年份</th><th>速球均速</th><th>主要球種(使用率・均速)</th></tr></thead><tbody>` +
    years.map((y) => {
      const ps = p.arsenal[y];
      const fb = fastballOf(ps);
      return `<tr><td>${y}</td><td>${fb ? `${fb.kmh} km/h` : "—"}</td><td class="ars-list">` +
        esc(ps.filter((x) => x.pct >= 5).slice(0, 4).map((x) => `${x.name} ${x.pct}%・${x.kmh ?? "—"}`).join("、")) + `</td></tr>`;
    }).join("") +
    `</tbody></table></div><p class="table-note">2008 年起有逐球追蹤的球季(大聯盟與有追蹤設備的小聯盟球場);均速單位 km/h。</p>`;
}

// 「這一頁還有什麼」。**從頁面真的有的區塊組出來,不寫固定句** —— introText 上面那段
// 註解記著一個坑:固定句讓 39 頁一字不差,結果這些頁在「旅外球員 數據」這類泛用詞上
// 互搶。優先挑比較獨特的項目(球種、分項、合約、國際賽),都沒有才退回逐場/逐年;
// 只取兩個,長度才跟被換掉的那句相當。
function pageHasLine(p, n) {
  const items = [];
  if (arsenalHtml(p)) items.push("球種與均速");
  if (splitsTable(p)) items.push("左右投分項");
  if (contractCallout(p)) items.push("薪水與合約");
  if (intlCallout(p)) items.push("國際賽成績");
  if (items.length < 2 && recentGames(p)) items.push("逐場紀錄");
  if (items.length < 2) items.push("逐年數據");
  if (items.length < n) return "";
  return `頁內另有${items.slice(0, n).join("、")}。`;
}

function careerYearTable(p) {
  // **本季也要有一列。** prev_season 只放過去幾年(現役是 3 年的窗口),當季的數字在
  // season_stats —— 原本整張表就缺最重要的那一年。李灝宇最明顯:他的大聯盟生涯 114 場
  // 全部發生在 2026,「生涯」那列印著 MLB 114 場,逐年表裡卻找不到任何一列對應,
  // 讀者加總逐年永遠對不上生涯。37 位現役球員(有季累積的全部)都有這個洞。
  // 歷代球員沒有 season_stats(117 位全部沒有),所以這一行對歷代頁沒有任何影響。
  const cur = p.season_stats || {};
  const hist = Object.keys(cur).length ? { ...(p.prev_season || {}), [season]: cur } : (p.prev_season || {});
  const years = Object.keys(hist).sort((a, b) => Number(b) - Number(a));
  const career = Object.entries(p.career || {});
  if (!years.length && !career.length) return "";
  const isP = p.role === "pitcher";
  const head = isP
    ? ["年份", "球隊", "層級", "出賽", "勝敗", "救援", "局數", "被安", "保送", "K", "ERA", "WHIP"]
    : ["年份", "球隊", "層級", "出賽", "打數", "安打", "轟", "打點", "得分", "盜", "保送", "K", "打率", "OPS"];
  const cells = (s) => isP
    ? [s.g, `${s.w}-${s.l}`, s.sv, s.ip, s.h ?? "—", s.bb, s.so, s.era || "—", s.whip || "—"]
    : [s.g, s.ab, s.h, s.hr, s.rbi, s.r ?? "—", s.sb, s.bb ?? "—", s.so ?? "—", s.avg || "—", s.ops || "—"];
  const rows = [];
  for (const y of years) {
    const levels = Object.entries(hist[y] || {});
    levels.forEach(([lv, st], i) => {
      const hasPage = (seasonLogIndex.get(p.slug) || new Set()).has(String(y));
      rows.push(`<tr>` +
        // 同一年有多個層級時,年份只寫在第一列,視覺上才分得出是同一年。
        // 有逐場頁就讓年份變成連結 —— 球季頁缺的一直是內鏈,不是內容。
        `<td>${i === 0 ? (hasPage ? `<a href="${BASE}player/${p.slug}/${y}/">${y}</a>` : y) : ""}</td>` +
        // 小聯盟長隊名會被 CSS 截斷,補 title 讓滑過看得到完整名稱。
        // 隊名尾端的層級要去掉 —— 右邊就是層級欄,否則變成「費城人 高階1A｜高階1A」。
        `<td title="${esc(stripLevel(st.team, LEVEL_LABEL[lv] || lv))}">` +
        `${esc(stripLevel(st.team, LEVEL_LABEL[lv] || lv) || "—")}</td>` +
        `<td>${esc(LEVEL_LABEL[lv] || lv)}</td>` +
        cells(st).map((c) => `<td>${esc(c)}</td>`).join("") + `</tr>`);
    });
  }
  const totalRows = career.map(([lv, st], i) =>
    `<tr class="yr-total">` +
    `<td>${i === 0 ? "生涯" : ""}</td><td>—</td><td>${esc(LEVEL_LABEL[lv] || lv)}</td>` +
    cells(st).map((c) => `<td>${esc(c)}</td>`).join("") + `</tr>`).join("");
  return `<h2>生涯逐年數據</h2><div class="table-scroll">` +
    `<table class="stat-table yr-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.join("")}${totalRows}</tbody></table></div>`;
}

function recentGames(p) {
  const games = (p.game_logs || []).slice(0, 10);
  if (!games.length) return "";
  const isP = p.role === "pitcher";
  const head = isP
    ? ["日期", "對手", "局", "安", "失", "K", "BB", "HR"]
    : ["日期", "對手", "打數", "安", "轟", "打點", "得", "盜", "BB"];
  const rows = games.map((g) => {
    const date = g.date.slice(5).replace("-", "/");
    const opp = oppWithLevel(g);
    const cells = isP
      ? [date, opp, g.ip, g.h, g.r, g.so, g.bb, g.hr]
      : [date, opp, g.ab, g.h, g.hr, g.rbi, g.r, g.sb, g.bb];
    return `<tr>${cells
      .map((c, i) => `<td${i === 1 ? ' class="rc-opp"' : ""}>${esc(c)}${i === 0 ? postTag(g, true) : ""}</td>`)
      .join("")}</tr>`;
  });
  return `<h2>最近出賽</h2><div class="table-scroll"><table class="stat-table rc-table"><thead><tr>${head
    .map((h) => `<th>${h}</th>`)
    .join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

// ---- 球員頁「最新動態」時間軸 ----
// 與 App.jsx 的 buildTimeline/Timeline 同一套邏輯,兩份要一起改。
// 視窗從「最新一筆動態」往回算 30 天(不是從今天),長期未出賽的球員才不會空白。
function buildTimeline(p, days = 30, max = 10) {
  const items = [];
  (p.moves || []).forEach((m) => items.push({ date: m.date, kind: "move", moveType: m.type, text: m.text }));
  // 亮點出賽 +「最近一場」(即使表現平平也收,否則「最新動態」會漏掉最新消息)
  const logs = p.game_logs || [];
  const newest = logs.reduce((a, g) => (!a || g.date > a.date ? g : a), null);
  logs.forEach((g) => {
    if (isHot(g) || g === newest) items.push({ date: g.date, kind: "game", game: g });
  });
  ((p.content || {}).articles || []).forEach((a) => {
    if (a.date) items.push({ date: a.date, kind: "article", article: a });
  });
  if (!items.length) return [];
  const rank = (it) => (it.kind === "move" ? 0 : it.kind === "game" ? 1 : 2);
  items.sort((a, b) => (a.date === b.date ? rank(a) - rank(b) : a.date < b.date ? 1 : -1));
  const cut = new Date(items[0].date + "T00:00:00").getTime() - days * 86400000;
  return items.filter((it) => new Date(it.date + "T00:00:00").getTime() >= cut).slice(0, max);
}

// 與 App.jsx 首頁「近期異動」同一組圖示
const MOVE_ICON = { promote: "↑", demote: "↓", il: "🏥", return: "↩" };

function timelineHtml(p, items) {
  if (!items.length) return "";
  const li = items
    .map((it) => {
      const d = `<span class="tl-date">${it.date.slice(5).replace("-", "/")}</span>`;
      if (it.kind === "move")
        return `<li class="tl-item tl-move-${esc(it.moveType)}">${d}<span class="tl-body">` +
          `<span class="tl-icon">${MOVE_ICON[it.moveType] || "・"}</span>` +
          `<span class="tl-line">${esc(it.text)}</span></span></li>`;
      if (it.kind === "game" && !hasPerfPage(p.slug, it.game.date))
        // 該場沒有表現頁(在視窗外)→ 顯示但不連結,免得連到 404
        return `<li class="tl-item">${d}<span class="tl-body">` +
          `<span class="badge">${esc(badgeText(it.game))}</span>` + postTag(it.game) +
          `<span class="tl-line">${esc(perfLineTxt(it.game))}</span>` +
          (it.game.opponent ? `<span class="tl-opp">對${esc(it.game.opponent)}</span>` : "") +
          `</span></li>`;
      if (it.kind === "game")
        return `<li class="tl-item">${d}<a class="tl-body tl-link" href="${BASE}performance/${p.slug}/${it.game.date}/">` +
          `<span class="badge">${esc(badgeText(it.game))}</span>` + postTag(it.game) +
          `<span class="tl-line">${esc(perfLineTxt(it.game))}</span>` +
          (it.game.opponent ? `<span class="tl-opp">對${esc(it.game.opponent)}</span>` : "") +
          (it.game.video ? `<span class="tl-video" title="有精華影片">▶</span>` : "") +
          `</a></li>`;
      return `<li class="tl-item">${d}<a class="tl-body tl-link" href="${esc(it.article.url)}">` +
        `<span class="tl-icon">📰</span><span class="tl-line">${esc(it.article.title)}</span></a></li>`;
    })
    .join("");
  return `<section class="tl"><h2 class="tl-title">📌 最新動態</h2><ol class="tl-list">${li}</ol></section>`;
}

// 球員頁的「近況與消息」。內容由本站資料寫成:近況出自 game_logs(src/lib/recap.js
// 計算)、異動出自 MLB 官方紀錄;官方推不出來的才引用媒體原標題並註明出處。
// 這裡刻意不列一串外站標題 —— 球員頁的價值是「看完就知道他最近怎麼樣」,
// 而不是把讀者送去別的網站看別人寫的。
const NEWS_PER_PLAYER = 4;
const txByPlayer = new Map();
for (const t of transactions) {
  const k = String(t.id);
  if (!txByPlayer.has(k)) txByPlayer.set(k, []);
  txByPlayer.get(k).push(t);
}
const quotesByPlayer = new Map();   // 官方推不出來、只能引用的媒體消息

function buildPlayerQuotes() {
  const feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 30 });
  for (const day of feed) {
    for (const e of day.entries) {
      if (!e.quote) continue;
      const k = String(e.player.id);
      if (!quotesByPlayer.has(k)) quotesByPlayer.set(k, []);
      quotesByPlayer.get(k).push({ ...e.quote, date: e.date, others: e.others, sources: e.sources });
    }
  }
}
buildPlayerQuotes();

// 球員 → 他相關的事件(新→舊)。球員頁是全站唯一有搜尋流量的頁面(GSC:有曝光的
// 37 頁全是球員頁 + 首頁),事件頁卻只有 /news/ 與 /media/ 連過去 —— 這條內鏈是
// 讓事件頁被看見的最短路徑,對讀者也是「這位球員最近發生什麼事」。
const eventsByPlayer = new Map();
for (const ev of [...events].sort((a, b) => (a.date < b.date ? 1 : -1))) {
  if (!ev.id) continue;
  for (const pid of ev.players || []) {
    const k = String(pid);
    if (!eventsByPlayer.has(k)) eventsByPlayer.set(k, []);
    eventsByPlayer.get(k).push(ev);
  }
}

function recapHtml(p) {
  const form = recentForm(p);
  const txs = (txByPlayer.get(String(p.id)) || []).filter((t) => t.big).slice(0, NEWS_PER_PLAYER);
  const quotes = (quotesByPlayer.get(String(p.id)) || []).slice(0, NEWS_PER_PLAYER);
  if (!form && !txs.length && !quotes.length && !(eventsByPlayer.get(String(p.id)) || []).length) return "";

  const md = (d) => `${Number(d.split("-")[1])}/${Number(d.split("-")[2])}`;
  let out = `<section class="related"><div class="related-block">` +
    `<h2 class="related-title">📋 ${esc(p.name)}的近況</h2>`;
  if (form) out += `<p class="rc-form">${esc(form)}</p>`;
  if (txs.length) {
    out += `<ul class="rc-list">` + txs.map((t) =>
      `<li><span class="rc-d">${esc(md(t.date))}</span><span class="rc-t">${esc(t.text || t.official)}</span></li>`
    ).join("") + `</ul><p class="rc-src">異動來源：MLB 官方異動紀錄</p>`;
  }
  if (quotes.length) {
    out += `<p class="rc-sub">其他消息（本站資料無法取得，引用媒體報導）</p><ul class="rc-list rc-list-q">` +
      quotes.map((q) =>
        `<li><span class="rc-d">${esc(md(q.date))}</span><span class="rc-t">「${esc(q.title)}」` +
        `<span class="rc-attr">據《${esc(q.source || "媒體")}》報導` +

        `</span></span></li>`
      ).join("") + `</ul>`;
  }
  const evs = (eventsByPlayer.get(String(p.id)) || []).slice(0, 4);
  if (evs.length) {
    out += `<p class="rc-sub">相關消息</p><ul class="rc-list rc-list-ev">` +
      evs.map((ev) =>
        `<li><span class="rc-d">${esc(md(ev.date))}</span>` +
        `<a class="rc-t rc-ev" href="${BASE}news/${ev.id}/">${esc(ev.title)}</a></li>`
      ).join("") + `</ul>`;
  }

  const mediaN = news.filter((n) => (n.players || []).some((x) => String(x.id) === String(p.id))).length;
  out += `<p class="related-more"><a href="${BASE}news/">看全部旅外球員消息 →</a>` +
    (mediaN ? `<a class="related-more2" href="${BASE}media/">${esc(p.name)}的媒體報導（${mediaN} 則）→</a>` : "") +
    `</p></div></section>`;
  return out;
}

// hideUrls:已經在「最新動態」列過的報導不再重複(這裡只留較舊的那些)
function relatedHtml(p, hideUrls) {
  const c = p.content || {};
  const articles = (c.articles || []).filter((a) => !(hideUrls && hideUrls.has(a.url)));
  const qa = c.qa || [];
  let out = "";
  if (articles.length) {
    const li = articles
      .map(
        (a) =>
          `<li><a href="${esc(a.url)}">${esc(a.title)}</a>${
            a.date ? ` <span class="related-date">${a.date.slice(5).replace("-", "/")}</span>` : ""
          }</li>`
      )
      .join("");
    out += `<h2>相關報導</h2><ul>${li}</ul>`;
  }
  if (qa.length) {
    const li = qa.map((q) => `<li><a href="${esc(q.url)}">${esc(q.q)}</a></li>`).join("");
    out += `<h2>延伸問答</h2><ul>${li}</ul>`;
  }
  return out;
}

// 該球員在 clutchgtime 最新的一篇報導(導流回 The Clutch Time)
function newestArticle(p) {
  const arts = (p.content && p.content.articles) || [];
  if (!arts.length) return null;
  return arts.slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
}

function faqHtml(p) {
  const items = faqItems(p);
  if (!items.length) return "";
  const blocks = items
    .map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`)
    .join("");
  const a = newestArticle(p);
  const HUB = {
    旅美: { url: "https://clutchgtime.com/taiwan-mlb-players/", title: "台灣旅美球員全整理" },
    旅日: { url: "https://clutchgtime.com/npb-taiwan-players/", title: "台灣旅日球員全整理" },
    旅韓: { url: "https://clutchgtime.com/kbo-to-mlb-stars/", title: "韓職 KBO 焦點" },
  };
  const link = a ? { url: a.url, title: a.title } : HUB[LEAGUE_LABEL[p.league]];
  const more = link
    ? `<p class="faq-more">延伸閱讀:<a href="${esc(link.url)}">The Clutch Time —《${esc(link.title)}》</a></p>`
    : "";
  return `<section class="faq"><h2>常見問題</h2>${blocks}${more}</section>`;
}

function morePlayersHtml(p) {
  const rel = relatedPlayers(p, data.players, 6);
  if (!rel.length) return "";
  const li = rel
    .map(
      (x) =>
        `<a href="${BASE}player/${x.slug}/">${esc(x.name)}<span>${esc(LEVEL_LABEL[x.level] || x.level)}・${esc(x.org)}</span></a>`
    )
    .join("");
  return `<section class="morep"><h2>其他旅外球員</h2><nav class="morep-list">${li}</nav></section>` +
    alumniLinksHtml(p);
}

// 現役球員頁連向歷代球員頁的連結本來是 **0 條** —— 歷代那 35 頁是全站唯一不受
// 球季影響的資產(王建民、陳金鋒全年都有人搜),卻拿不到有流量那幾頁的任何權重。
// 取樣方式與 relatedPlayers 一樣繞圈取,讓連結分散到每一位前輩身上,
// 而不是 39 個現役頁全部連到同樣那三位名人。
const ALUMNI_LEAGUE_KEY = { mlb: "MLB", milb: "MLB", npb: "一軍", kbo: "韓職一軍" };
function alumniLinksHtml(p, n = 3) {
  const key = ALUMNI_LEAGUE_KEY[p.league];
  if (!key) return "";
  const pool = alumni
    .filter((x) => x.slug && (x.career || {})[key])
    .sort((a, b) => (a.first_year || 0) - (b.first_year || 0) || a.slug.localeCompare(b.slug));
  if (pool.length < 2) return "";
  // 起點由「這位球員在同聯盟現役名單裡的序位 × n」決定,繞圈取 n 位 ——
  // 用雜湊當起點會有前輩完全沒被連到(實測漏了郭泰源、呂明賜),照序位切則是
  // 把名單平均切完,每位前輩都輪得到。
  const peers = data.players
    .filter((x) => x.slug && ALUMNI_LEAGUE_KEY[x.league] === key)
    .sort((a, b) => a.slug.localeCompare(b.slug));
  const seed = Math.max(0, peers.findIndex((x) => x.id === p.id)) * n;
  const picked = [];
  for (let k = 0; picked.length < Math.min(n, pool.length); k++) {
    picked.push(pool[(seed + k) % pool.length]);
  }
  const li = picked.map((x) => {
    const c = (x.career || {})[key] || {};
    const line = x.role === "pitcher"
      ? `${c.g} 場・${c.w}勝${c.l}敗・防禦率 ${c.era}`
      : `${c.g} 場・打擊率 ${c.avg}・${c.hr} 轟`;
    const yrs = x.first_year && x.last_year ? `${x.first_year}–${x.last_year}` : "";
    return `<a href="${BASE}player/${x.slug}/">${esc(x.name)}` +
      `<span>${esc([yrs, line].filter(Boolean).join("・"))}</span></a>`;
  }).join("");
  return `<section class="morep"><h2>${esc(LEAGUE_LABEL[p.league] || "")}的歷代前輩</h2>` +
    `<nav class="morep-list">${li}</nav></section>`;
}

function faqJsonLd(p) {
  const items = faqItems(p);
  if (!items.length) return "";
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((it) => ({
      "@type": "Question",
      name: it.q,
      acceptedAnswer: { "@type": "Answer", text: it.a },
    })),
  };
  return ldScript(schema);
}

function jsonLd(p) {
  const b = p.bio || {};
  const url = `${SITE}player/${p.slug}/`;
  const person = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: p.name,
    alternateName: romanName(p),
    url,
    nationality: { "@type": "Country", name: "Taiwan" },
    jobTitle: `職業棒球${roleZh(p)}`,
    affiliation: { "@type": "SportsTeam", name: p.org, sport: "Baseball" },
  };
  // 生日是實體辨識用的關鍵欄位(歷代頁本來就有,現役頁因為 fetch_data.py 只留
  // currentAge 而缺)。age 會逐年漂移、birthDate 不會,所以 schema 用後者。
  if (b.birth) person.birthDate = b.birth;
  if (b.ht) person.height = { "@type": "QuantitativeValue", value: b.ht, unitCode: "CMT" };
  if (b.wt) person.weight = { "@type": "QuantitativeValue", value: b.wt, unitCode: "KGM" };
  // 評比條目(人工核實過才會進 accolades.json)當作 award
  const awards = ((p.accolades || {}).list || []).map((a) => `${a.y} ${a.t}`).filter(Boolean);
  if (awards.length) person.award = awards;
  // 官方球員頁,幫搜尋引擎把這個人跟既有實體對上。
  // 只放能穩定組出網址的:旅美用 MLB 球員 id、旅韓用 KBO playerId;
  // 旅日的 npb.jp 需要另一組 id(名冊裡多半是空的)→ 不放,寧缺勿錯。
  const sameAs = [];
  if (typeof p.id === "number" || /^\d+$/.test(String(p.id))) {
    sameAs.push(`https://www.mlb.com/player/${p.id}`);
  } else if (String(p.id).startsWith("kbo")) {
    const kid = String(p.id).slice(3);
    const kind = p.role === "pitcher" ? "Pitcher" : "Hitter";
    sameAs.push(`https://www.koreabaseball.com/Record/Player/${kind}Detail/Basic.aspx?playerId=${kid}`);
  }
  if (sameAs.length) person.sameAs = sameAs;
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
      { "@type": "ListItem", position: 2, name: p.name, item: url },
    ],
  };
  return (
    ldScript(person) +
    ldScript(breadcrumb)
  );
}

// ---- 最新表現(亮點)helpers(與 App.jsx 同邏輯,須同步)----
const LEVEL_CLASS = { MLB: "MLB", AAA: "AAA", AA: "AA", "High-A": "HighA", A: "A", Rookie: "Rookie", 一軍: "ichigun", 二軍: "nigun" };
const levelClassMjs = (lv) => LEVEL_CLASS[lv] || "other";
const HUB_FALLBACK = {
  旅美: { url: "https://clutchgtime.com/taiwan-mlb-players/", title: "台灣旅美球員全整理" },
  旅日: { url: "https://clutchgtime.com/npb-taiwan-players/", title: "台灣旅日球員全整理" },
  旅韓: { url: "https://clutchgtime.com/kbo-to-mlb-stars/", title: "韓職 KBO 焦點" },
};
function pitchLineTxt(g) {
  const parts = [`${g.ip}局`, `${g.h}安`, `失${g.r}分`, `${g.so}K`];
  if (g.bb > 0) parts.push(`${g.bb}BB`);
  if (g.hr > 0) parts.push(`被${g.hr}轟`);
  return parts.join("　");
}
function hitLineTxt(g) {
  const parts = [`${g.ab}打數${g.h}安`];
  if (g.hr > 0) parts.push(`${g.hr}轟`);
  if (g.rbi > 0) parts.push(`${g.rbi}打點`);
  if (g.r > 0) parts.push(`得${g.r}分`);
  if (g.bb > 0) parts.push(`${g.bb}保送`);
  if (g.sb > 0) parts.push(`${g.sb}盜`);
  return parts.join("　");
}
function isHot(g) {
  if (!g) return false;
  if (g.type === "pitching") {
    if (g.win || g.save) return true;
    if (g.started && parseFloat(g.ip) >= 6 && (g.er ?? g.r) <= 2) return true; // 優質先發
    if (g.so >= 7) return true;
    // 中繼投手的門檻。原本的規則只為先發設計(勝敗/救援/優質先發/7 次三振),而台灣
    // 旅日投手幾乎全是中繼 —— 投 1 局、拿不到勝敗也不是救援、三振 3 次,於是「最新
    // 表現」整頁只剩旅美,看起來像壞掉(實測近三週旅日 26 場亮點 0 場)。
    // 宋家豪 9/26 投一局飆 3K 無失分是完美的一局,對中繼投手就是亮點。
    if (!g.started) {
      if (g.hold) return true;                                  // 中繼成功
      const [w, f] = String(g.ip ?? "0").split(".");
      const ip = ((Number(w) || 0) * 3 + (Number(f) || 0)) / 3;
      const earned = g.er ?? g.r ?? 0;
      // 無失分,且「每局兩次三振的壓制」或「跨局中繼」。門檻刻意保守:
      // 單純一局無失分是中繼的日常,不算亮點(實測大聯盟的亮點數完全沒變多)
      if (earned === 0 && ip >= 1 && ((g.so || 0) >= ip * 2 || ip >= 2)) return true;
    }
    return false;
  }
  return g.hr > 0 || g.h >= 2 || g.rbi >= 2;
}
function badgeText(g) {
  if (g.type === "pitching") {
    if (g.win) return "勝投";
    if (g.save) return "救援";
    if (g.hold) return "中繼";
    if (g.loss) return "敗投";
    return g.started ? "先發" : "後援";
  }
  return g.hr > 0 ? "開轟" : "出賽";
}
const WD = "日一二三四五六";
const weekdayZh = (iso) => "週" + WD[new Date(iso + "T00:00:00").getDay()];
const ytSearchUrl = (p, g) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`${p.name} ${g.date.slice(0, 4)} 精華`)}`;

function perfBody(p, g) {
  const arts = (p.content && p.content.articles) || [];
  const oppLevel = oppWithLevel(g);
  const hub = HUB_FALLBACK[LEAGUE_LABEL[p.league]];
  const video =
    g.video && g.video.id
      ? `<div class="perf-video-frame"><iframe src="https://www.youtube-nocookie.com/embed/${esc(g.video.id)}" title="${esc(p.name)} 精華" loading="lazy" allowfullscreen></iframe></div>${g.video.title ? `<p class="perf-video-cap">${esc(g.video.title)}</p>` : ""}`
      : `<a class="perf-video-search" href="${esc(ytSearchUrl(p, g))}" target="_blank" rel="noopener">▶ 在 YouTube 搜尋「${esc(p.name)} 精華」</a>`;
  const newsList = arts.length
    ? `<ul class="related-list">${arts.map((a) => `<li><a href="${esc(a.url)}">${esc(a.title)}</a>${a.date ? ` <span class="related-date">${a.date.slice(5).replace("-", "/")}</span>` : ""}</li>`).join("")}</ul>`
    : `<p class="perf-muted">暫無站內收錄的相關報導。</p>`;
  const hubLink = hub ? `<p class="faq-more">延伸閱讀:<a href="${esc(hub.url)}">The Clutch Time —《${esc(hub.title)}》</a></p>` : "";
  const others = (p.game_logs || []).filter((x) => x !== g && isHot(x) && hasPerfPage(p.slug, x.date)).slice(0, 6);
  const othersHtml = others.length
    ? `<section class="perf-sec"><h2 class="perf-sec-t">${esc(p.name)} 其他亮點</h2><nav class="perf-more-grid">${others.map((x) => `<a class="perf-mini" href="${BASE}performance/${p.slug}/${x.date}/"><span class="perf-mini-d">${esc(fmtDateZh(x.date))} ${esc(badgeText(x))}</span>${postTag(x)}<span class="perf-mini-l">${esc(perfLineTxt(x))}</span></a>`).join("")}</nav></section>`
    : "";
  return (
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(fmtDateZh(g.date))}表現</span></nav>` +
    `<div class="perf-hero level-${levelClassMjs(p.level)}"><div class="perf-hero-top"><span class="badge">${esc(badgeText(g))}</span>${postTag(g)}<span class="perf-date">${esc(fmtDateZh(g.date))}（${esc(weekdayZh(g.date))}）</span></div>` +
    `<h1 class="perf-h1"><a class="perf-h1-link plink" href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="perf-h1-sub"> ${esc(fmtDateZh(g.date))} ${esc(badgeText(g))}</span></h1>` +
    `<p class="perf-opp">對戰 ${esc(oppLevel)}</p><p class="perf-stat">${esc(perfLineTxt(g))}</p></div>` +
    `<section class="perf-sec"><h2 class="perf-sec-t">🎬 比賽影片</h2><div class="perf-video">${video}</div></section>` +
    `<section class="perf-sec"><h2 class="perf-sec-t">📰 消息來源</h2>${newsList}${hubLink}</section>` +
    `<section class="perf-sec"><h2 class="perf-sec-t">關於 ${esc(p.name)}</h2>${seasonSummary(p) ? `<p class="perf-about">${esc(seasonSummary(p))}</p>` : ""}<a class="perf-btn" href="${BASE}player/${p.slug}/">看 ${esc(p.name)} 完整數據與近況 →</a></section>` +
    othersHtml +
    `<p class="perf-back"><a class="perf-btn ghost" href="${BASE}latest/">← 看更多最新表現</a></p>` +
    `</article>`
  );
}
function perfBreadcrumbLd(p, g) {
  const url = `${SITE}performance/${p.slug}/${g.date}/`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
      { "@type": "ListItem", position: 2, name: p.name, item: `${SITE}player/${p.slug}/` },
      { "@type": "ListItem", position: 3, name: `${fmtDateZh(g.date)}表現`, item: url },
    ],
  };
  return ldScript(schema);
}

// 表現頁的結構化資料。**這裡刻意沒有 SportsEvent**(2026-09-25 拿掉):
// 原本用它描述「某場比賽裡的某位球員」,但 GSC 的網址檢查顯示 232 頁全部
// 「Missing field location」ERROR —— Google 的活動複合式結果是給「可以去參加
// 的活動」用的,要 location 也要 offers,而這裡是一場已經打完的比賽的數據頁,
// 本來就不該是 Event。補 location 的路也不通:MLB 的 gameLog 沒有 venue 欄位
// (要逐場打 /game/{gamePk},七千多場),NPB/KBO 根本沒有這個資料,拿城市充數
// 也只蓋得到主場。留著它兩週以來一個複合式結果都沒產出,只是讓報表持續紅著。
// 這頁的事實本來就寫在可見的 HTML 裡(LLM 讀的是那個),球員實體在球員頁的
// Person,麵包屑也還在,所以直接拿掉、不補替代標記。
// 有精華影片且知道上傳日時加 VideoObject —— uploadDate 是必要欄位,
// 不知道就不發這段,寧可少一個結構化資料也不要餵錯資訊給搜尋引擎。
function perfVideoLd(p, g) {
  const out = [];
  const v = g.video;
  if (v && v.id && v.published) {
    out.push({
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: v.title || `${p.name} ${fmtDateZh(g.date)} 精華`,
      description: `${p.name} ${fmtDateZh(g.date)}${g.opponent ? `對${g.opponent}` : ""}的表現:${perfLineTxt(g)}`,
      thumbnailUrl: [`https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`],
      // 只有日期的舊資料補成台灣時間的當日零時 —— Google 要求 uploadDate 帶時區,
      // 沒有時區會被判 invalid、影片的複合式結果就拿不到。新抓的是 YouTube 給的
      // 完整 RFC3339 時間(fetch_videos 已不再截斷),backfill 會逐步把舊的換掉。
      uploadDate: /^\d{4}-\d{2}-\d{2}$/.test(v.published) ? `${v.published}T00:00:00+08:00` : v.published,
      embedUrl: `https://www.youtube.com/embed/${v.id}`,
      contentUrl: `https://www.youtube.com/watch?v=${v.id}`,
    });
  }
  return out.map((x) => ldScript(x)).join("");
}

// ---- AdSense 版位 ----
// 設定在 scripts/adsense.json;slot 留空或 enabled=false 就完全不輸出任何程式碼
// (連 <script> 都不會有),所以預設狀態與現在完全相同。
// 刻意用手動單元而非 Auto Ads:Auto Ads 自行決定插入位置(含錨定/插頁),
// 無法保證不動版面。這裡固定版位 + 預留高度避免位移。
// 腳本延遲到捲近版位才載入 —— 球員頁靜態化後只有 12KB,不該為廣告在首屏付 100KB。
let adsConf = { enabled: false, client: "", slot: "" };
try {
  adsConf = JSON.parse(readFileSync(resolve(ROOT, "scripts/adsense.json"), "utf-8"));
} catch {
  /* 沒有設定檔就是不放廣告 */
}
const adsOn = !!(adsConf.enabled && adsConf.client && adsConf.slot);
// AdSense 網站層級程式碼(驗證所有權 / 啟用 Auto Ads 用)。與下面的手動版位是
// 兩條獨立的路:這一段沒有 data-ad-slot,不受 density 控制 —— 後台一旦打開
// Auto Ads,插入位置就由 Google 決定。詳見 adsense.json 的 _網站層級程式碼。
const adSiteTag = !!(adsConf.site_tag && adsConf.client)
  ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${adsConf.client}" crossorigin="anonymous"></script>`
  : "";
// 哪些頁面輸出廣告。scope.mode: off / pages(指定 slug) / ratio(雜湊抽樣) / all
// **比例測試不要用隨機抽頁面** —— 這站的曝光極度集中(李灝宇一頁佔 29.9%、
// 中位數每頁 29 曝光),隨機 10% 的頁面只有約 0.76% 的曝光,什麼都量不出來。
// 詳細數字與理由寫在 scripts/adsense.json 的 _範圍。
const adScope = adsConf.scope || { mode: "all" };
const adPages = new Set(adScope.pages || []);
// 雜湊要穩定:同一個 slug 每次 build 都落在同一組,不然同一個網址會今天有廣告、
// 明天沒有 —— 既量不出差異,對使用者也是忽隱忽現。
function adHash(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
const adSlugs = [];
function adWanted(slug) {
  if (!adsOn || !slug) return false;
  switch (adScope.mode) {
    case "off": return false;
    case "pages": return adPages.has(slug);
    case "ratio": return adHash(slug) < Number(adScope.ratio || 0);
    default: return true;              // all
  }
}

// ---- 直售贊助 Banner(scripts/sponsor.json)----
// 列在 pages 的頁面:AdSense 版位改放贊助 Banner,而且不輸出 adsbygoogle(博弈廣告不能與 AdSense 同頁)。
// 走期用 build 當天的台灣日期判斷,每日排程重建,過期隔天就自動回到 AdSense。
let spConf = { enabled: false, pages: [] };
try {
  spConf = JSON.parse(readFileSync(resolve(ROOT, "scripts/sponsor.json"), "utf-8"));
} catch {
  /* 沒有設定檔就沒有贊助 Banner */
}
const spToday = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const spOn = !!(spConf.enabled && spConf.url && spConf.img_mobile &&
  (!spConf.start || spToday >= spConf.start) && (!spConf.end || spToday <= spConf.end));
const spPages = new Set(spConf.pages || []);
function spWanted(slug) {
  return spOn && !!slug && spPages.has(slug);
}
function spSlotHtml(tag) {
  const [mu, mw, mh] = spConf.img_mobile;
  const d = spConf.img_desktop;
  const src = d ? `<source media="(min-width:800px)" srcset="${d[0]}" width="${d[1]}" height="${d[2]}">` : "";
  return (
    `<div class="spbox" data-s="${tag}" role="complementary" aria-label="贊助">` +
    `<span class="spbox-label">${esc(spConf.label || "贊助")}</span>` +
    `<a class="spbox-link" href="${spConf.url}" rel="sponsored nofollow noopener" target="_blank">` +
    `<picture>${src}<img src="${mu}" width="${mw}" height="${mh}" alt="${esc(spConf.alt || "")}" loading="lazy" decoding="async"></picture>` +
    `</a></div>`
  );
}
// 曝光(i)、可見 50% 滿 1 秒(v)、點擊(c)送主站 bn-hit,格式與主站外掛相同。
function spLoaderScript(bodyHtml) {
  if (!String(bodyHtml).includes('class="spbox"')) return "";
  // 只在正式網域計數:本機 preview、GitHub Pages 預設網址不會灌進主站報表。
  return `<script>(function(){if(location.hostname!=='players.clutchgtime.com')return;var bs=[].slice.call(document.querySelectorAll('.spbox[data-s]'));if(!bs.length)return;` +
    `var A='https://clutchgtime.com/wp-json/ct/v1/bn-hit';` +
    `function send(e,s){var b=JSON.stringify({e:e,s:s});try{if(navigator.sendBeacon&&navigator.sendBeacon(A,new Blob([b],{type:'text/plain'})))return;}catch(x){}` +
    `try{fetch(A,{method:'POST',body:b,mode:'no-cors',keepalive:true});}catch(x){}}` +
    `send('i',bs.map(function(b){return b.getAttribute('data-s');}));` +
    `bs.forEach(function(b){var s=b.getAttribute('data-s');var a=b.querySelector('a');if(a)a.addEventListener('click',function(){send('c',[s]);});` +
    `if(!('IntersectionObserver' in window))return;var t,io=new IntersectionObserver(function(es){es.forEach(function(e){` +
    `if(e.isIntersecting){t=setTimeout(function(){send('v',[s]);io.disconnect();},1000);}else{clearTimeout(t);}});},{threshold:0.5});io.observe(b);});})();</script>`;
}

function adSlotHtml(slug, slot = adsConf.slot) {
  if (spWanted(slug) && slot) return spSlotHtml(slot === adsConf.slot_mid ? "post_mid.players" : "post_end.players");
  if (!adWanted(slug) || !slot) return "";
  adSlugs.push(slug);
  // 不給 data-ad-format="auto" —— 那是把高度交給 Google 決定,無法控制版面占比。
  // 尺寸由載入腳本量完頁高後寫進 style(見 adLoaderScript),所以這裡先不給寬高。
  return (
    `<div class="adbox"><span class="adbox-label">贊助廣告</span>` +
    `<ins class="adsbygoogle" style="display:inline-block" data-ad-client="${adsConf.client}"` +
    ` data-ad-slot="${slot}"></ins></div>`
  );
}

// 只在頁面真的有版位時輸出;IntersectionObserver 讓腳本延到捲近才載入
function adLoaderScript(bodyHtml) {
  // 只有真的有 .adbox 的頁面才需要這段。原本每一頁都輸出,靠執行時
  // querySelector 找不到就 return —— 450 頁各背一段沒用的 script。
  if (!adsOn || !String(bodyHtml).includes('class="adbox"')) return "";
  // 尺寸在執行時決定:量整頁高度 × density,從 AdSense 標準尺寸裡挑最接近又不超過
  // 的那個。手機與桌機各自量自己的版面,不必猜兩套數字;寬度也會夾在容器內,
  // 不會溢出(窄欄時自動退到 300x250 或 320x100)。
  // 尺寸一決定就立刻寫進 style —— 腳本在距版位 300px 時才跑,那時高度已經撐好,
  // 廣告成交時不會在使用者眼前把版面推開(CLS)。
  const dens = Number(adsConf.density) > 0 ? Number(adsConf.density) : 0.1;
  // 一頁可以有多個 .adbox(球員頁:數據表後一個、FAQ 後一個)。每個版位各自偵測、各自量尺寸;
  // adsbygoogle.js 只載一次,先到的版位等它載完再 push,晚到的直接 push。
  return `<script>(function(){if(!('IntersectionObserver' in window))return;var boxes=document.querySelectorAll('.adbox');if(!boxes.length)return;` +
    `var target=document.documentElement.scrollHeight*${dens};` +
    // AdSense 標準尺寸由高到低。中間一定要有 200/150 兩階 —— 只放 280/250/100 的話,
    // 頁高 2,430px(目標 243)會因為放不下 250 而直接掉到 100,占比從 8% 變 4%。
    `var SIZES=[[336,280],[300,250],[200,200],[180,150],[320,100]];` +
    `var state=0,q=[];function ready(f){if(state===2){f();return;}q.push(f);if(state)return;state=1;` +
    `var s=document.createElement('script');s.async=true;s.crossOrigin='anonymous';` +
    `s.src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${adsConf.client}';` +
    `s.onload=function(){state=2;q.forEach(function(g){g();});q=[];};document.head.appendChild(s);}` +
    `Array.prototype.forEach.call(boxes,function(b){var ins=b.querySelector('ins.adsbygoogle');if(!ins)return;` +
    `var avail=b.clientWidth||ins.parentNode.clientWidth||320;var pick=SIZES[SIZES.length-1];` +
    `for(var i=0;i<SIZES.length;i++){if(SIZES[i][0]<=avail&&SIZES[i][1]<=target){pick=SIZES[i];break;}}` +
    `if(pick[0]>avail){pick=[320,100];}` +
    // 占位高度要等到「真的要去載廣告了」才設,不要一進頁面就先挖一個洞 ——
    // 裝廣告阻擋器的人腳本根本不會載,一開始就占位等於留一塊貼著「贊助廣告」的空白。
    // 另外加一道 5 秒後的回收:連 iframe 都沒生出來就把整塊收起來。
    // 成交的情況不受影響 —— 占位在 push 之前就設好,廣告出現時不會推開版面。
    `var done=false;var io=new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting||done)return;done=true;io.disconnect();` +
    `ins.style.width=pick[0]+'px';ins.style.height=pick[1]+'px';b.style.minHeight=(pick[1]+20)+'px';` +
    `ready(function(){(window.adsbygoogle=window.adsbygoogle||[]).push({});});` +
    `setTimeout(function(){if(!ins.querySelector('iframe'))b.style.display='none';},5000);});},` +
    `{rootMargin:'300px'});io.observe(b);});})();</script>`;
}

// 網站頁尾。放在 renderPage 裡,所以每一個預渲染頁面都有(首頁與 /latest/ 沒走
// siteWrap,若把頁尾綁在 siteWrap 會漏掉那兩頁)。
// 這裡是全站唯一每頁都出現的位置,所以把幾個索引頁放進來傳遞權重 —— 原本靜態頁
// 完全沒有頁尾,爬蟲與不掛 React 的索引頁一個頁尾連結都看不到。
// App.jsx 的 SiteFooter 是等效實作,改這裡要同步。
function footerHtml(updatedAt) {
  const col = (title, links) =>
    `<div class="ft-col"><h3>${title}</h3><ul>` +
    links.map(([href, text, ext]) =>
      `<li><a href="${href}"${ext ? ' target="_blank" rel="noopener"' : ""}>${esc(text)}</a></li>`).join("") +
    `</ul></div>`;
  const stamp = updatedAt ? `資料更新於 ${esc(String(updatedAt).slice(0, 16).replace("T", " "))}・` : "";
  return (
    `<footer class="foot"><div class="wrap">` +
    `<div class="ft-grid">` +
    col("球員", [
      ...(asiad && asiad.active ? [[`${BASE}asiad/`, `${asiad.name}旅外球員`]] : []),
      [`${BASE}players/`, "全部球員索引"],
      [`${BASE}alumni/`, "歷代旅外球員"],
      [`${BASE}teams/`, "各球團台將"],
      [`${BASE}contracts/`, "薪水與合約"],
      // 全站頁尾 —— 這個站驗證過的結論是「內鏈才會被爬,sitemap 不會」,
      // 總覽頁不進頁尾就等於沒上線(2026-09 的表現頁就是這樣學到的)。
      [`${BASE}international/`, "國際賽成績"],
      [`${BASE}velocity/`, "投手最快球速排行"],
      [`${BASE}${yp("standings", LY.st)}`, "MLB 戰績排名"],
      [`${BASE}${yp("mlb-leaders", LY.ml)}`, "MLB 排行榜"],
      [`${BASE}${yp("npb-standings", LY.npb)}`, "日職戰績與排行"],
      [`${BASE}mlb-awards/`, "MLB 歷屆冠軍與獎項"],
      [`${BASE}npb-awards/`, "日職歷屆冠軍與獎項"],
      [`${BASE}mlb/`, "台灣大聯盟球員"],
      [`${BASE}npb/`, "台灣旅日球員"],
      [`${BASE}kbo/`, "台灣旅韓球員"],
    ]) +
    col("數據", [
      [`${BASE}data/`, "數據總覽"],
      [BASE, "每日戰報"],
      [`${BASE}news/`, "最新消息"],
      [`${BASE}weekly/`, "每週戰報"],
      [`${BASE}media/`, "各家報導"],
      [`${BASE}latest/`, "最新表現"],
      [`${BASE}leaders/`, "生涯紀錄排行榜"],
      ...(scouting.length ? [[`${BASE}scouting/`, "球探報告"]] : []),
      [`${BASE}milestones/`, "生涯里程碑"],
    ]) +
    col("延伸閱讀", [
      // 姊妹站放第一個:新網域沒有任何外部連結,爬蟲要先有人連過去才找得到它,
      // 而這個頁尾是全站唯一每一頁都出現的位置(「內鏈才會被爬」那條教訓的反面用法)。
      ...(NPB_SITE ? [[`${NPB_SITE}/`, "日本職棒情報站:NPB 12 球團成績", 1]] : []),
      ["https://clutchgtime.com/taiwan-mlb-players/", "台灣旅美球員全整理", 1],
      ["https://clutchgtime.com/npb-taiwan-players/", "台灣旅日球員全整理", 1],
      ["https://clutchgtime.com/kbo-to-mlb-stars/", "韓職 KBO 焦點", 1],
    ]) +
    `</div>` +
    `<p class="ft-note">資料來源:MLB Stats API、npb.jp（日本野球機構）、koreabaseball.com（KBO，人工維護，不自動抓取）` +
    `官方公開資料,每日台灣時間清晨自動更新;季後賽期間(10、11 月)另於當日深夜加跑一次。` +
    `數據僅供參考,以各聯盟官方紀錄為準。</p>` +
    `<p class="ft-copy">${stamp}© ${season} 旅外球員情報站</p>` +
    `</div></footer>`
  );
}

// 把 head 的 title/description/canonical/OG 換掉,並在 #root 注入內容
function renderPage(html, { title, description, canonical, bodyHtml, headExtra = "", image, noJs = false }) {
  // noJs:這一頁的預渲染內容本來就完整,不需要 React 接手 —— 直接把 bundle 的
  // <script> 拿掉。實測球員頁靜態內容比掛載後還多(2094 vs 1830 字),導覽是真的
  // <a>、連結都有 href,掛載只是把同樣的東西重畫一次。省下 64KB JS + 33KB
  // players.json ≈ 97KB;而 GSC 顯示有曝光的 37 頁裡 36 頁是球員頁,搜尋流量
  // 幾乎全部直接落在這種頁。(main.jsx 的 STATIC_PAGES 仍留著當保險。)
  // 每位球員有自己的分享圖(scripts/make_og.py 產生);其餘頁面沿用全站那張
  const ogImage = image ? `${SITE}${image}` : `${SITE}og.png`;
  let out = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
  out = out.replace(
    /<meta name="description"[^>]*>/,
    `<meta name="description" content="${esc(description)}" />`
  );
  const meta = [
    `<link rel="canonical" href="${canonical}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="zh_TW" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${canonical}" />`,
    `<meta property="og:site_name" content="旅外球員情報站" />`,
    `<meta property="og:image" content="${ogImage}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:image" content="${ogImage}" />`,
    headExtra,
    adSiteTag,
  ].join("\n    ");
  out = out.replace("</head>", `    ${meta}\n  </head>`);
  out = out.replace('<div id="root"></div>', `<div id="root">${bodyHtml}${footerHtml(data.updated_at)}</div>`);
  if (noJs) out = out.replace(/<script type="module"[^>]*><\/script>\s*/g, "");
  out = out.replace("</body>", `  ${adLoaderScript(bodyHtml)}${spLoaderScript(bodyHtml)}\n  </body>`);
  return out;
}

// 進階數據一行。只有大聯盟層級有(sabermetrics endpoint 不含小聯盟與日韓職)。
// ERA-/FIP- 是相對聯盟平均的指標,100 是平均、越低越好,所以標註出來免得被誤讀。
function advLine(st, isPitcher) {
  const a = (st || {}).adv;
  if (!a) return "";
  const parts = isPitcher
    ? [a.fip != null ? `FIP ${a.fip}` : "", a.xfip != null ? `xFIP ${a.xfip}` : "",
       a.eraMinus != null ? `ERA- ${a.eraMinus}` : "", a.war != null ? `WAR ${a.war}` : ""]
    : [a.woba != null ? `wOBA ${String(a.woba).replace(/^0/, "")}` : "",
       a.wrcPlus != null ? `wRC+ ${a.wrcPlus}` : "", a.war != null ? `WAR ${a.war}` : ""];
  const body = parts.filter(Boolean).join("・");
  if (!body) return "";
  return `<p class="adv-line"><span class="adv-t">進階數據</span>${esc(body)}` +
    `<span class="adv-note">${isPitcher ? "ERA-／FIP- 以 100 為聯盟平均,越低越好" : "wRC+ 以 100 為聯盟平均"}</span></p>`;
}

// 分項數據表(對左/右、主/客)。只顯示主要層級那組,列出全部層級會太雜。
// 投手的 avg 是「被打擊率」、野手的是自己的打擊率 —— 同欄位在投打意思不同,
// 欄名要跟著換,否則會讀成投手自己打擊率兩成六。
const SPLIT_COLS = [["vl", "對左"], ["vr", "對右"], ["h", "主場"], ["a", "客場"]];

function splitsTable(p) {
  const ml = pickMainLevel(p);
  const sp = ml && (ml.s.splits || null);
  if (!sp) return "";
  const isP = p.role === "pitcher";
  const rows = isP
    ? [["防禦率", "era"], ["被打擊率", "avg"], ["WHIP", "whip"], ["投球局數", "ip"],
       ["奪三振", "so"], ["被全壘打", "hr"]]
    : [["打擊率", "avg"], ["OPS", "ops"], ["打數", "ab"], ["全壘打", "hr"], ["三振", "so"]];
  const cols = SPLIT_COLS.filter(([code]) => sp[code]);
  if (!cols.length) return "";
  const head = `<tr><th>${isP ? "對戰／場地" : "對戰／場地"}</th>` +
    cols.map(([, label]) => `<th>${label}${isP ? (label.startsWith("對") ? "打" : "") : (label.startsWith("對") ? "投" : "")}</th>`).join("") + "</tr>";
  const body = rows.map(([label, key]) => {
    const cells = cols.map(([code]) => sp[code][key]);
    if (cells.every((c) => c === undefined || c === null || c === "")) return "";
    return `<tr><td>${label}</td>` +
      cells.map((c) => `<td>${esc(String(c ?? "—"))}</td>`).join("") + "</tr>";
  }).join("");
  if (!body) return "";
  return `<h2>${season} 分項數據（${esc(LEVEL_LABEL[ml.level] || ml.level)}）</h2>` +
    `<div class="table-scroll"><table class="stat-table split-table"><thead>${head}</thead>` +
    `<tbody>${body}</tbody></table></div>`;
}

// ---- 歷代球員(alumni)----
// 已離開大聯盟體系的前輩,只有季級資料(逐年 + 生涯合計),沒有本季與逐場。
// 沿用 /player/{slug}/ 網址空間 —— 他們就是球員,沒有理由另開一套網址。
function alumniBio(p) {
  const b = p.bio || {};
  const sub = [];
  if (b.pos_zh) sub.push(b.pos_zh);
  if (b.throws && b.bats) sub.push(`${b.throws}投${b.bats}打`);
  if (b.ht && b.wt) sub.push(`${b.ht}cm / ${b.wt}kg`);
  // 日治時代那幾位,npb.jp 的生年月日只有年份(羅道厚「1910年」)。ISO 8601 允許
  // 只到年的精度,schema 照放;版面要寫「1910 年生」而不是「1910 生」。
  if (b.birth) sub.push(/^\d{4}$/.test(b.birth) ? `${b.birth} 年生` : `${b.birth.replaceAll("-", "/")} 生`);
  if (b.velo) sub.push(`最快 ${b.velo}`);
  return sub.join("・");
}

// forMeta:產生 meta 描述用的版本。差別只有一句 ——「以下為完整生涯逐年數據」在
// 頁面上是有用的(它引導下面的「生涯戰績」表格),但在搜尋摘要裡對搜尋者毫無資訊價值,
// 還吃掉 12–18 個可見字元。描述只有 155 字,而歷代頁有 27 頁正好貼著上限 ——
// 那 12–18 字原本是真的生涯數據或旅美/旅日的跨聯盟資訊,被這句擠掉了。
// 描述不是排名因子,所以這個改動沒有 be79d52 改標題那種排名風險(見該處註解)。
function alumniIntro(p, { forMeta = false } = {}) {
  const b = p.bio || {};
  const m = alumniMain(p);
  const c = m && m.c;
  const isNpb = p.league === "npb";
  // 旅日前輩的 name_en 就是中文名,寫成「郭源治（郭源治）」很蠢
  const en = p.name_en && p.name_en !== p.name ? `（${p.name_en}）` : "";
  // 沒上過大聯盟的(只打到小聯盟、或美日都待過但沒上大聯盟的陽耀勳)不能寫「效力大聯盟」
  const both = !isNpb && p.npb_seasons;
  const hasMLB = !!(p.career || {}).MLB;
  let s = `${p.name}${en}是台灣${isNpb ? "旅日" : both ? "旅美、旅日" : "旅美"}${roleZh(p)}`;
  const span = alumniSpan(p).trim();
  const league = isNpb ? "日本職棒" : hasMLB ? "大聯盟" : both ? "美日職棒" : "美國職棒小聯盟";
  // 「2006–2012 年間效力」通;單季的「2014 年間效力」不通 —— 只有區間才加「間」。
  const teams = m ? teamsAt(p, m.level) : [];
  if (span) s += `，${span}${span.includes("–") ? "間" : ""}效力${league}${teams.length ? `（${teams.join("、")}）` : ""}`;
  if (b.debut) s += `，${b.debut.replaceAll("-", "/")} 完成大聯盟初登場`;
  s += "。";
  // 現況緊接在身分句之後、生涯數據之前。摘要只有 155 字,放在最後會被截掉,
  // 而這一句正是「{名}」這種裸名字查詢最想要的答案。
  const nowTxt = alumniNowText(p);
  if (nowTxt) s += `${nowTxt}。`;
  if (c) {
    s += p.role === "pitcher"
      ? `${m.where}生涯出賽 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、${c.so} 次三振、防禦率 ${c.era}。`
      : `${m.where}生涯出賽 ${c.g} 場、打擊率 ${c.avg}、${c.hr} 轟、${c.rbi} 打點。`;
    s += alumniHighlightText(p, m.level);
  }
  // 橫跨多聯盟的球員(陳偉殷美日、王維中美韓、陽耀勳日職+小聯盟)每一段都要交代,
  // 那正是這站能提供而別處沒有的東西。原本這段只補日職/韓職,所以主要層級在日職
  // 的人(陽耀勳、廖任磊)整段描述裡完全沒有旅美,「陽耀勳旅美成績」自然對不上。
  for (const gp of alumniByLeague(p)) {
    if (m && gp.levels.includes(m.level)) continue;   // 主段落已經講過就不重複
    const other = gp.c;
    const at = `${gp.trip}期間在${gp.whereZh}`;
    s += p.role === "pitcher"
      ? `${at}出賽 ${other.g} 場、${other.w}勝${other.l}敗、${other.ip} 局、防禦率 ${other.era}。`
      : `${at}出賽 ${other.g} 場、打擊率 ${other.avg}、${other.hr} 轟。`;
  }
  // 名冊上的人工註記(台裔、育成選手、僅二軍紀錄這類身分說明)。接在數據後面、
  // 「以下為…」之前,所以 meta description 也帶得到 —— 這種頁面資料很薄,
  // 讀者需要知道「為什麼只有 12 場」。
  if (p.note) s += p.note;
  if (!forMeta) {
    s += isNpb ? "以下為完整生涯逐年數據。" : "以下為完整生涯逐年數據（含小聯盟各層級）。";
  }
  return s;
}

function alumniLd(p) {
  const url = `${SITE}player/${p.slug}/`;
  const b = p.bio || {};
  const person = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: p.name,
    alternateName: p.name_en,
    url,
    nationality: { "@type": "Country", name: "Taiwan" },
    jobTitle: `職業棒球${roleZh(p)}`,
    sameAs: [p.league === "npb"
      ? `https://npb.jp/bis/players/${String(p.id).replace(/^npba/, "")}.html`
      : `https://www.mlb.com/player/${p.id}`],
  };
  if (b.birth) person.birthDate = b.birth;
  if (b.ht) person.height = { "@type": "QuantitativeValue", value: b.ht, unitCode: "CMT" };
  if (b.wt) person.weight = { "@type": "QuantitativeValue", value: b.wt, unitCode: "KGM" };
  return (
    ldScript(person) +
    ldScript({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
        { "@type": "ListItem", position: 2, name: "歷代球員", item: `${SITE}alumni/` },
        { "@type": "ListItem", position: 3, name: p.name, item: url },
      ],
    })
  );
}

// 標題裡的核心數字:有數字的標題點擊率較好,也更容易命中長尾查詢
// 標題用的一句數據。**樣本太小時不印率值** —— 林睿杰 2026 年總共投 1.0 局(兩場、
// 7 次四壞、7 分自責),防禦率算出來是 63.00,數字沒錯,但拿它當標題的主打會讓整頁
// 看起來像壞的,而且 1 局的防禦率本來就不帶任何資訊。改印局數與三振(可累加的量,
// 小樣本一樣誠實)。野手同理:打數太少時印打數與安打,不印打擊率。
// 門檻:投手 5 局(15 個出局數)、野手 20 打數 —— 低於此的率值只是噪音。
function titleStats(p, st) {
  if (!st) return "";
  if (thinSample(p, st)) return `${st.g} 場 ${thinPhrase(p, st)}`;
  return p.role === "pitcher"
    ? `${st.g} 場 ${st.w}勝${st.l}敗、防禦率 ${st.era}`
    : `${st.g} 場、打擊率 ${st.avg}、${st.hr} 轟`;
}

// 主站專文確實拿下「成績」類查詢的球員(GSC 比對結果,見 playerTitle 註解)
const WP_WINS_STATS = new Set(["王彥程"]);

function playerTitle(p) {
  const ml = pickMainLevel(p);
  // 沒有本季數據的投手,標題原本只剩「{名} 2026 成績｜旅外球員情報站」—— 什麼都沒講。
  // 這種頁如果有查證過的最快球速就放進去:GSC 兩個月「{名}球速」類共 895 曝光,
  // 賴謙凡那種剛簽約、沒出賽的人正是靠球速被搜到的(「賴謙凡球速」60 曝光)。
  // **有球季數據的投手不動標題** —— 10/10 那次把數據塞進標題的改動,事後比對 CTR
  // 反而下滑(李灝宇成績 3.26%→1.69%),不在休季的小樣本上再賭一次。
  const core = ml ? titleStats(p, ml.s)
    : (p.role === "pitcher" && (p.bio || {}).velo ? `最快球速 ${p.bio.velo}` : "");
  // 原本有 clutchgtime 專文的人一律用「逐場紀錄與數據」避免跟專文搶「成績」。
  // 2026-10-10 GSC 比對(近 28 天、成績/打擊率/數據類查詢):除了王彥程(主站 1021 曝光 vs
  // 子站 44),其餘全是子站在吃 —— 李灝宇子站 2.5 萬曝光、主站 277;林安可 1164 vs 75。
  // 讓開沒有讓到主站,只是讓子站標題對不上搜尋字(「李灝宇打擊率」CTR 1.5%)。
  // 所以只保留「主站確實贏成績查詢」的人。
  const hasWp = WP_WINS_STATS.has(p.name);
  // 層級放進標題,**但只放旅日二軍**。GSC 近 28 天含層級字眼的查詢共 12 個,
  // 全部是日職一/二軍(「林家正 二軍成績」排名 2.3 CTR 31%、「陽柏翔 二軍成績」
  // 排名 2.0 CTR 22%),**沒有任何一個是 3A/2A/1A** —— 旅美小聯盟的使用者是打
  // 「{名} 成績」,硬加 3A 反而稀釋完全比對。有需求證據才加。
  const lvTag = p.league === "npb" && ml && ml.level === "二軍" ? "二軍" : "";
  const head = hasWp ? `${p.name}逐場紀錄與數據` : `${p.name} ${season} ${lvTag}成績`;
  // 沒有專文的那組標題開頭已經有年份了,中段就別再寫一次「2026 賽季」
  const mid = hasWp ? `${season} 賽季 ${core}` : core;
  return core ? `${head}｜${mid}｜旅外球員情報站` : `${head}｜旅外球員情報站`;
}

const allPerf = [];
for (const p of data.players) {
  if (!p.slug) continue;
  for (const g of p.game_logs || []) allPerf.push({ p, g });
}
allPerf.sort((a, b) => (a.g.date !== b.g.date ? (a.g.date < b.g.date ? 1 : -1) : levelRankP(a.p) - levelRankP(b.p)));
const latestGameDate = allPerf.length ? allPerf[0].g.date : null;
// 休季:所有視窗都是從最新比賽日往回算,球季結束後頁面不會變空,但「近三週」
// 「即時」這類標籤會一直騙人,所以文案要跟著換。
const phase = seasonPhase(data.players);
const windowMs = 30 * 86400000;
const inWindow = (d) =>
  latestGameDate ? new Date(d + "T00:00:00").getTime() >= new Date(latestGameDate + "T00:00:00").getTime() - windowMs : false;


// 哪些場次真的會有表現頁 —— 只有視窗內的會產生。先算好,讓球員頁的「最新動態」
// 與表現頁的「其他亮點」都只連到真的存在的頁,不要製造 404。
// (稽核發現 66 個斷掉的站內連結,全是連到視窗外的表現頁,其中一個被連了 25 次。)
const perfPageKeys = new Set(
  allPerf.filter(({ g }) => inWindow(g.date)).map(({ p, g }) => `${p.slug}/${g.date}`)
);
const hasPerfPage = (slug, date) => perfPageKeys.has(`${slug}/${date}`);

// ---- 每位球員頁 ----
// 進 sitemap 的現役球員頁。剛簽約還沒出賽、又還沒有任何消息的人要排除(見下方
// emptyPlayer),所以不能直接用 data.players 全列。
const playerUrls = [];
let playerEmpty = 0;
let count = 0;
for (const p of data.players) {
  const title = playerTitle(p);
  const description = clampDesc(introText(p, { forMeta: true }));
  const canonical = `${SITE}player/${p.slug}/`;
  const timeline = buildTimeline(p);
  const timelineUrls = new Set(timeline.filter((it) => it.kind === "article").map((it) => it.article.url));
  // 「剛簽約、還沒出賽,也還沒有消息」的頁面:整頁只剩生平一行、一句「本季尚無
  // 累積數據」,其餘全是 FAQ 與導覽清單。每年新加盟的人都會先經過這個狀態。
  // 這裡用「有沒有資料」判斷而不是字數 —— 何樺 362 字會被字數門檻抓到,賴謙凡
  // 560 字卻過得了球季頁那條 480 字門檻,但兩頁一樣什麼都沒有。
  // 與表現頁、球季頁、消息獨立頁同一個規矩:noindex,follow + 不進 sitemap。
  // 有數據或有消息就照常收錄(黃錦豪、劉致榮雖然還沒出賽,但有媒體報導)。
  // **要在 bodyHtml 之前算**:這種頁不該掛廣告(薄內容 + 廣告是 AdSense
  // 政策上最該避開的組合),所以 adSlotHtml 的條件要用得到它。
  const hasStats = Object.values(p.season_stats || {}).some((st) => (st || {}).g > 0)
    || (p.game_logs || []).length > 0
    || Object.keys(p.prev_season || {}).length > 0;
  // 「有沒有消息」不能看 timeline —— 球員頁的近況區塊(recapHtml)另外讀
  // quotesByPlayer / txByPlayer / eventsByPlayer,黃錦豪、劉致榮就是這樣:
  // timeline 是空的,頁面上卻有媒體報導。改成直接問 recapHtml 有沒有產出內容。
  const hasNews = recapHtml(p) !== "" || timeline.length > 0;
  // 查證過的最快球速也算內容。它附出處連結、能回答「{名}球速」(GSC 近兩個月
  // 這類查詢 895 曝光),而且剛簽約沒數據的新秀正是靠球速被搜到 —— 把它排除在外
  // 等於讓補球速這件事白做在最需要的人身上(何樺補完球速後 362→471 字,
  // 但仍被判定空頁)。
  const hasVelo = p.role === "pitcher" && !!(p.bio || {}).velo;
  const emptyPlayer = !hasStats && !hasNews && !hasVelo;
  const bodyHtml =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(p.name)}</span></nav>` +
    `<h1>${esc(p.name)} <span class="pd-en">${esc(romanName(p))}</span></h1>` +
    `<p class="pd-bio">${esc(bioLine(p))}</p>` +
    veloSrcHtml(p) +
    kboSrcHtml(p) +
    (p.heritage ? `<p class="pd-heritage">🇹🇼 台裔球員 · 具台灣血統</p>` : "") +
    `<p class="pd-intro">${esc(introText(p))}</p>` +
    (seasonSummary(p)
      ? `<p class="pd-summary"><b>戰績摘要</b>：${esc(seasonSummary(p))}` +
        (latestGameLine(p) ? `<span class="pd-latest">${esc(latestGameLine(p))}</span>` : "") +
        `</p>`
      : "") +
    `<h2>${season} 球季累積數據</h2>${seasonTable(p)}` +
    advLine((p.season_stats || {}).MLB, p.role === "pitcher") +
    // 第二個版位:本季數據表之後。多數讀者看完數據就離開,頁尾那個版位常常捲不到
    // (2026-10 子站 30 天只有 208 次瀏覽有出廣告)。只放在有成績的頁面,空頁不放。
    (hasStats && adsConf.slot_mid ? adSlotHtml(p.slug, adsConf.slot_mid) : "") +
    splitsTable(p) +
    arsenalHtml(p) +
    reviewCallout(p) +
    contractCallout(p) +
    intlCallout(p) +
    venueCallout(p) +
    npbSiteCallout(p) +
    careerYearTable(p) +
    recentGames(p) +
    timelineHtml(p, timeline) +
    recapHtml(p) +
    relatedHtml(p, timelineUrls) +
    faqHtml(p) +
    (emptyPlayer ? "" : adSlotHtml(p.slug)) +
    morePlayersHtml(p) +
    `</article>`;
  if (emptyPlayer) playerEmpty++;
  else playerUrls.push(canonical);
  const html = renderPage(template, {
    title, description, canonical, bodyHtml: siteWrap(bodyHtml),
    headExtra: jsonLd(p) + faqJsonLd(p)
      + (emptyPlayer ? `\n    <meta name="robots" content="noindex,follow" />` : ""),
    image: `og/${p.slug}.png`,
    noJs: true,   // 球員頁靜態內容已完整
  });
  const dir = resolve(DIST, "player", p.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "index.html"), html);
  count++;
}

// ---- 表現頁 /performance/{slug}/{date}/ 與 最新表現總覽 /latest/ ----
// 蒐集所有場次,取「最新場次日期往前 30 天」為視窗(控制頁數、保持新鮮)
const perfSitemapUrls = [];
let perfCount = 0;
let perfNoindex = 0;
// 分享連結時展開的圖卡由 scripts/make_play_cards.py 在 build 之後產進 dist/og/play/。
// 社群爬蟲不跑 JS,所以 og:image 必須是真實檔案;這裡用與那支腳本相同的 key 規則
// (一場一張,同場多打席取最具代表性的)。playCardKeys 只是為了統計有幾張是打席卡。
const playCardKeys = new Set(plays.filter((x) => x.slug && x.date).map((x) => `${x.slug}-${x.date}`));
let perfCards = 0;
const perfPageKeysMade = [];
for (const { p, g } of allPerf) {
  if (!inWindow(g.date)) continue;
  const hot = isHot(g);
  const bt = badgeText(g);
  const canonical = `${SITE}performance/${p.slug}/${g.date}/`;
  const title = `${p.name} ${fmtDateZh(g.date)} ${g.post ? "季後賽" : ""}${bt}｜${perfLineTxt(g)}｜旅外球員情報站`;
  const description = clampDesc(`${p.name}（${romanName(p)}）${season} 球季 ${fmtDateZh(g.date)} 對 ${g.opponent || "對手"} 的表現:${perfLineTxt(g)}。含數據、消息來源與精華影片。`, 155);
  // 2026-10-18 起**全部 noindex、不進 sitemap**,頁面仍產生供站內導覽(/latest/ 是
  // 導覽項,拿掉會壞)。改這個的理由是實測數字:
  //   近 15 天單場頁共 141 曝光 / 2 點擊,占全站曝光 0.3%(球員頁占 89%)
  //   而且它們只產生「最新場次往前 30 天」內的,視窗一過就從 deploy 消失 ——
  //   整季 351 場亮點、現存 61 頁,約 290 個曾經進過 sitemap 的網址現在是 404。
  // 一份網址會持續 404 的 sitemap 比薄頁更傷(sitemap-seasons 那 162 頁已經
  // 示範過整檔失去信任)。用 2 點擊換這個風險不值得。
  const headExtra = perfBreadcrumbLd(p, g) + perfVideoLd(p, g) + `\n    <meta name="robots" content="noindex,follow" />`;
  const cardKey = `${p.slug}-${g.date}`;
  perfPageKeysMade.push(cardKey);
  // 每個表現頁都有卡:有精彩打席的是專屬打席卡,其餘由 make_play_cards 照
  // _pages.json 補整場數據卡,所以 og:image 一律指過去。
  if (playCardKeys.has(cardKey)) perfCards++;
  const html = renderPage(template, {
    title, description, canonical, bodyHtml: siteWrap(perfBody(p, g)), headExtra,
    image: `og/play/${cardKey}.png`,
  });
  const dir = resolve(DIST, "performance", p.slug, g.date);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "index.html"), html);
  perfCount++;
  perfNoindex++;
}

// 最新表現總覽(亮點,近 21 天,依日期分組)
const hlWindowMs = 21 * 86400000;
const highlights = allPerf.filter(
  ({ g }) => isHot(g) && (latestGameDate ? new Date(g.date + "T00:00:00").getTime() >= new Date(latestGameDate + "T00:00:00").getTime() - hlWindowMs : false)
);
const hlGroups = [];
{
  let cur = null;
  for (const it of highlights) {
    if (!cur || cur.date !== it.g.date) { cur = { date: it.g.date, list: [] }; hlGroups.push(cur); }
    cur.list.push(it);
  }
}
const latestBody =
  `<article class="pd"><nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">最新表現</span></nav>` +
  `<h1>最新表現・旅外台將亮點</h1>` +
  // 導言要在缺漏說明之前。原本順序是反的,讀者先看到「旅韓沒有亮點」這種否定句,
  // 才看到這一頁是什麼 —— H1 之後第一段應該先講頁面在做什麼。
  `<p class="latest-lead">${phase.over
    ? `${season} 球季最後三週`
    : "近三週"}旅美、旅日、旅韓台灣旅外球員的亮點表現(開轟・勝投・救援・優質先發・多安打),點進看數據、消息來源與精華影片。</p>` +
  // 某個聯盟在視窗內真的一場亮點都沒有時要明講。整頁只剩旅美會被當成資料壞掉,
  // 但那其實是真的沒有(旅日二軍球季 9 月下旬就結束、一軍台將多是短局數中繼)。
  missingLeagueNote() +
  hlGroups
    .map(
      (grp) =>
        `<section class="latest-day"><h2 class="latest-date">${esc(fmtDateZh(grp.date))}<span class="latest-wd">${esc(weekdayZh(grp.date))}</span></h2><div class="latest-grid">` +
        grp.list
          .map(
            ({ p, g }) =>
              `<div class="perf-card level-${levelClassMjs(p.level)}"><div class="perf-card-top"><a class="perf-card-name plink" href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="badge">${esc(badgeText(g))}</span>${postTag(g)}</div><a class="perf-card-body" href="${BASE}performance/${p.slug}/${g.date}/"><span class="perf-card-meta">${esc((g.level ? `${LEVEL_LABEL[g.level] || g.level}・` : "") + LEAGUE_LABEL[p.league])}</span><span class="perf-card-line">${esc(perfLineTxt(g))}</span></a></div>`
          )
          .join("") +
        `</div></section>`
    )
    .join("") +
  `</article>`;
const latestLd = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: `旅外台將最新亮點表現（${season}）`,
  numberOfItems: highlights.length,
  itemListElement: highlights.slice(0, 50).map((it, i) => ({
    "@type": "ListItem",
    position: i + 1,
    url: `${SITE}performance/${it.p.slug}/${it.g.date}/`,
    name: `${it.p.name} ${fmtDateZh(it.g.date)} ${badgeText(it.g)}`,
  })),
};
function missingLeagueNote() {
  const want = [["npb", "旅日"], ["kbo", "旅韓"]];
  const have = new Set(highlights.map(({ p }) => p.league));
  const miss = want.filter(([k]) => !have.has(k)).map(([, zh]) => zh);
  if (!miss.length) return "";
  return `<p class="off-season">${esc(miss.join("、"))}球員近三週沒有符合亮點門檻的表現` +
    `（開轟、多安打、勝投、救援、優質先發、壓制性中繼），因此未出現在本頁。` +
    `他們的逐場紀錄仍在各自的球員頁。</p>`;
}

const latestHtml = renderPage(template, {
  title: "最新表現｜旅外台將亮點 開轟・勝投・救援・好投｜旅外球員情報站",
  description: `${phase.over ? `${season} 球季最後三週` : "近三週"}旅美、旅日、旅韓台灣旅外球員的亮點表現彙整,含逐場數據、消息來源與精華影片。共 ${highlights.length} 場亮點。`,
  canonical: `${SITE}latest/`,
  bodyHtml: latestBody,
  headExtra:
    ldScript(latestLd) +
    ldScript({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
        { "@type": "ListItem", position: 2, name: "最新表現", item: `${SITE}latest/` },
      ],
    }),
});
mkdirSync(resolve(DIST, "latest"), { recursive: true });
writeFileSync(resolve(DIST, "latest", "index.html"), latestHtml);
// 產圖腳本要知道「哪些表現頁真的存在」,否則它會為每位球員的所有逐場都產一張,
// 多出來的全是沒有頁面可掛的孤兒(實測會從 232 張變成 804 張)。
// 放在 dist 之外:這是兩支腳本之間的中間產物,不該被部署出去。
writeFileSync(resolve(ROOT, ".perf-pages.json"), JSON.stringify({ keys: perfPageKeysMade }));
console.log(`表現頁:${perfCount} 頁(全部 noindex、不進 sitemap,僅供站內導覽;` +
  `分享圖卡:打席卡 ${perfCards}、其餘整場數據卡)+ 最新表現總覽(${highlights.length} 場)`);

// 首頁下方的「主站深度內容」。兩個站同屬 clutchgtime.com,分工是:追蹤站每日數據、
// 主站敘事與解說(見 scripts/home_articles.json)。這裡只有連結,不搬內容過來 ——
// 把主站的文字複製一份到追蹤站等於自己跟自己打重複內容。
// 刻意不顯示日期:這些是常青解說,日期只會讓人以為過期;而且主站的名詞解說是整批
// 上線的,排出來會是一整排同一天(JSON 裡仍存 date,供排序與除錯)。
// SPA 版在 App.jsx 的 HomeArticles,兩邊的 class 與文案要一致;差別只有那邊會把
// 側欄已列過的專文去掉(靜態首頁沒有側欄)。
function homeArticlesBlock() {
  if (!homeArticles.length) return "";
  const groups = homeArticles
    .filter((g) => (g.items || []).length)
    .map((g) =>
      `<div class="ha-g"><h3>${esc(g.label)}</h3><ul>` +
      g.items.map((a) =>
        `<li><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a></li>`).join("") +
      `</ul>` +
      // 「更多」的文字用分類自己的名稱(fetch 時從主站讀的),不用組名 ——
      // 跨國那組連過去只會是「運動旅遊・看球攻略」,寫組名會與落地頁不符
      (g.more ? `<p class="ha-more"><a href="${esc(g.more)}" target="_blank" rel="noopener">更多:${esc(g.more_label || g.label)} →</a></p>` : "") +
      `</div>`)
    .join("");
  if (!groups) return "";
  return `<section class="home-arts"><h2>延伸閱讀:The Clutch Time 棒球專文</h2>` +
    `<p class="ha-intro">這個站只做每日數據與逐場紀錄。球員的故事、規則與數據怎麼看、` +
    `赴美赴日看球怎麼排,都寫在主站 <a href="https://clutchgtime.com/" target="_blank" rel="noopener">clutchgtime.com</a>。</p>` +
    `<div class="ha-grid">${groups}</div></section>`;
}

// ---- 首頁:填 #root 讓爬蟲有內容,並列出所有球員連結供發現 ----
const byLeague = { mlb: [], npb: [], kbo: [] };
for (const p of data.players) {
  const key = p.league === "milb" ? "mlb" : p.league;
  (byLeague[key] || byLeague.mlb).push(p);
}
const leagueBlock = (key, label) =>
  byLeague[key].length
    ? `<section><h2>${label}</h2><ul>${byLeague[key]
        .map((p) => `<li><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>（${esc(LEVEL_LABEL[p.level] || p.level)}・${esc(p.org)}）</li>`)
        .join("")}</ul></section>`
    : "";
const homeHighlights = highlights.slice(0, 10);
const homeHlBlock = homeHighlights.length
  ? `<section><h2><a href="${BASE}latest/">${phase.over ? "球季最後亮點" : "最新亮點"}</a></h2><ul>${homeHighlights
      .map(({ p, g }) => `<li><a href="${BASE}performance/${p.slug}/${g.date}/">${esc(p.name)} ${esc(fmtDateZh(g.date))} ${esc(badgeText(g))}</a>（${esc(perfLineTxt(g))}）</li>`)
      .join("")}</ul></section>`
  : "";
// 歷代球員區塊:先前首頁只有 39 個現役球員連結、0 個歷代 —— 35 個新頁除了
// 導覽列以外拿不到首頁的權重傳遞,也讓「歷代旅外球員」這個查詢沒有入口。
// 首頁的歷代前輩區塊。117 位全列(每一頁都拿到一條首頁連結,那是站內最強的內部
// 連結,不該為了版面砍掉),但要依聯盟分組 —— 原本排成一條,而最早的十幾位全是
// 日治時期旅日,首頁上要往下滑很久才看得到王建民、陳金鋒那一批。
// 分組標題用 h3,與上方「各聯盟球員一覽」的層級一致。
const alumniHomeBlock = alumni.length
  ? `<section><h2><a href="${BASE}alumni/">歷代旅外球員</a></h2>` +
    `<p>從 ${Math.min(...alumni.map((x) => x.first_year || 9999))} 年至今、已退役或離開美日韓職棒的 ${alumni.length} 位台灣前輩,完整生涯逐年數據,依聯盟分組。</p>` +
    alumniSectioned([...alumni].sort((a, b) => (a.first_year || 0) - (b.first_year || 0)))
      .map((g) => `<h3>${esc(g.label)}（${g.list.length} 位）</h3><ul>` +
        g.list.map((p) => `<li><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
          `（${esc(g.id === "cross" ? alumniByLeague(p).map((x) => x.zh).join("・") : g.key)} ` +
          `${p.first_year}–${p.last_year}）</li>`).join("") + `</ul>`).join("") +
    `</section>`
  : "";
const activeMlb = data.players.filter((x) => (x.season_stats || {}).MLB).length;
const homeBody =
  `<div class="prerender-home">` +
  `<h1>台灣旅外球員數據｜旅美・旅日・旅韓即時戰報</h1>` +
  // H1 與 title 不隨球季變動(那是站上排名最好的字串,一年翻兩次只會自傷),
  // 改用一行狀態列說清楚資料停在哪天 —— 讀者不該以為九月的比賽是今天打的。
  (phase.over
    ? `<p class="off-season">${season} 球季已結束,最後一場台將出賽是 ${esc(fmtDateZh(phase.last))}。以下為球季最終數據。</p>`
    : "") +
  (phase.over
    ? `<p>${season} 球季本站追蹤旅美 ${data.players.filter((p) => p.league === "mlb" || p.league === "milb").length} 位、` +
      `旅日 ${data.players.filter((p) => p.league === "npb").length} 位、旅韓 ${data.players.filter((p) => p.league === "kbo").length} 位,` +
      `其中 ${data.players.filter((p) => (p.season_stats || {}).MLB).length} 位登上大聯盟、` +
      `${data.players.filter((p) => (p.season_stats || {})["一軍"]).length} 位登上日職一軍。` +
      `以下為各人的最終成績與完整逐場紀錄。</p>`
    : "") +
  (phase.over
    ? `<p>另收錄 ${alumni.length} 位歷代前輩的完整生涯逐年成績,最早回溯至 ${alumni.length ? Math.min(...alumni.map((x) => x.first_year || 9999)) : season} 年。</p>`
    : `<p>每日追蹤旅美、旅日、旅韓共 ${data.players.length} 位現役台灣旅外棒球員的出賽表現與 ${season} 球季數據,` +
      `另收錄 ${alumni.length} 位歷代前輩的完整生涯逐年成績,最早回溯至 ${alumni.length ? Math.min(...alumni.map((x) => x.first_year || 9999)) : season} 年。</p>`) +
  // 焦點球星放在首頁最前面 —— 它回答的是「現在最該看誰」,其餘區塊都是清單
  homeSpotlightBlock() +
  (phase.over ? "" : homeHlBlock) +
  // 球季總結頁放在首頁 —— 它們在 sitemap-seasons 裡排不上隊(那份 sitemap 有 162 頁
  // 是 Google 已經拒絕過的薄頁,新加的排很後面;對照組 /asiad/ 在 sitemap-core,
  // 一週就收錄了)。首頁是全站被爬最勤的一頁,從這裡連過去是目前唯一還能推的槓桿。
  (reviews.length
    ? `<section><h2>${season} 球季總結</h2><ul>` +
      reviews.map((r) => {
        const p = data.players.find((x) => x.slug === r.slug);
        return p ? `<li><a href="${BASE}player/${r.slug}/${r.year}/">` +
          `${esc(p.name)} ${r.year} 球季總結：${esc(r.headline)}</a></li>` : "";
      }).join("") + `</ul></section>`
    : "") +
  // 休季時亮點改放在總結之後,並標明那是球季最後三週的比賽,不是最近發生的
  (phase.over ? homeHlBlock : "") +
  // 預渲染首頁原本完全沒有消息區塊(只有 SPA 側欄有)。休季時逐場資料整季不動,
  // 消息是唯一還會更新的東西 —— 靜態首頁沒有它,爬蟲每次來看到的都一模一樣。
  homeNewsBlock() +
  `<section><h2>各聯盟球員一覽</h2><ul>` +
  (asiad && asiad.active
    ? `<li><a href="${BASE}asiad/">${esc(asiad.name)}中華隊的旅外球員（名單與本季成績）</a></li>`
    : "") +
  `<li><a href="${BASE}mlb/">台灣大聯盟球員一覽（歷代＋現役）</a></li>` +
  `<li><a href="${BASE}npb/">台灣旅日球員一覽（歷代＋現役）</a></li>` +
  `<li><a href="${BASE}kbo/">台灣旅韓球員一覽</a></li>` +
  `<li><a href="${BASE}leaders/">台灣旅外生涯紀錄排行榜</a></li>` +
  `<li><a href="${BASE}players/">全部球員索引（可搜尋）</a></li>` +
  `</ul></section>` +
  leagueBlock("mlb", "旅美（MLB / 小聯盟）") +
  leagueBlock("npb", "旅日（NPB）") +
  leagueBlock("kbo", "旅韓（KBO）") +
  alumniHomeBlock +
  // 主站專文放在最後:首頁的主角是本站的數據,導流區塊不該擠在資料前面
  homeArticlesBlock() +
  `</div>`;
// 首頁是全站權重最高的頁,原本 title 只有 19 字、H1 是品牌名,等於沒有經營
// 任何查詢。改成主打「台灣旅外球員數據」,並用人數與年份當信任訊號。
const homeDesc = `台灣旅外棒球員完整數據庫:每日追蹤旅美、旅日、旅韓 ${data.players.length} 位現役球員的逐場表現與 ${season} 球季成績,` +
  `另收錄王建民、陳偉殷、郭源治等 ${alumni.length} 位歷代前輩的生涯逐年數據。`;
// 首頁結構化資料:網站實體 + 發行組織(關聯 logo) + 球員名冊 ItemList
// WebSite 與 Organization 用 @id 互指,搜尋引擎才知道是同一個發布者而非兩個實體
const homeSchemas = [
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE}#website`,
    name: "旅外球員情報站",
    alternateName: "台灣旅外棒球員即時數據",
    url: SITE,
    inLanguage: "zh-Hant",
    publisher: { "@id": `${SITE}#org` },
  },
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE}#org`,
    name: "旅外球員情報站",
    url: SITE,
    logo: `${SITE}apple-touch-icon.png`,
  },
  {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `台灣旅外棒球員名冊（${season}）`,
    numberOfItems: data.players.length,
    itemListElement: data.players.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${SITE}player/${p.slug}/`,
      name: p.name,
    })),
  },
];
const homeJsonLd = homeSchemas
  .map((s) => ldScript(s))
  .join("\n    ");
const homeHtml = renderPage(template, {
  title: `台灣旅外球員數據｜${data.players.length} 位現役、${alumni.length} 位歷代生涯成績｜旅外球員情報站`,
  description: homeDesc,
  canonical: SITE,
  bodyHtml: homeBody,
  headExtra: homeJsonLd,
});
writeFileSync(resolve(DIST, "index.html"), homeHtml);

// ---- 自訂 404(GitHub Pages 對未匹配路徑會服務此檔;自帶樣式、不依賴 SPA)----
const quick = data.players
  .filter((p) => p.slug)
  .sort((a, b) => levelRankP(a) - levelRankP(b))
  .slice(0, 6);
const quickLinks = quick
  .map((p) => `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>`)
  .join("");
const notFound = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>找不到頁面｜旅外球員情報站</title>
<meta name="robots" content="noindex" />
<link rel="icon" type="image/svg+xml" href="${BASE}logo.svg" />
<style>
:root{--ink:#182420;--ink3:#8b968f;--paper:#f6f8f6;--card:#fff;--line:#e3e8e4;--green:#0f5138}
@media(prefers-color-scheme:dark){:root{--ink:#e7ece9;--ink3:#71807a;--paper:#121513;--card:#1b201d;--line:#2b322d;--green:#52c194}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:var(--paper);color:var(--ink);
font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei","Noto Sans TC",sans-serif;
line-height:1.6;padding:24px;text-align:center}
.box{max-width:440px}
img{width:60px;height:auto;margin-bottom:8px}
.code{font-size:56px;font-weight:800;color:var(--green);margin:0;letter-spacing:.04em}
h1{font-size:22px;margin:4px 0 8px}
p{color:var(--ink3);margin:0 0 20px;font-size:14.5px}
.btn{display:inline-block;background:var(--green);color:#fff;text-decoration:none;
padding:11px 22px;border-radius:10px;font-size:15px;font-weight:500}
.q{margin-top:24px}
.q-t{font-size:12px;color:var(--ink3);margin-bottom:8px}
.q-list{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
.q-list a{border:1px solid var(--line);border-radius:999px;padding:5px 13px;
text-decoration:none;color:var(--ink);font-size:13px;background:var(--card)}
</style>
</head>
<body>
<main class="box">
<img src="${BASE}logo.svg" alt="旅外球員情報站" />
<p class="code">404</p>
<h1>找不到這個頁面</h1>
<p>這個網址可能不存在,或球員頁尚未建立。</p>
<a class="btn" href="${BASE}">← 回首頁</a>
<div class="q">
<div class="q-t">熱門球員</div>
<div class="q-list">${quickLinks}</div>
</div>
</main>
</body>
</html>
`;
writeFileSync(resolve(DIST, "404.html"), notFound);

// 歷代球員的答案優先摘要與問答。全部由生涯/逐年資料算出,不做主觀評價
// (所以問的是「單季最多勝的一年」這種事實,而不是「最好的一季」)。
// 主舞台:旅美看大聯盟、旅日看一軍。回傳 {c, 場域名稱, 該層級 key}
function alumniMain(p) {
  const car = p.career || {};
  if (car.MLB) return { c: car.MLB, where: "大聯盟", level: "MLB" };
  if (car["一軍"]) return { c: car["一軍"], where: "日職一軍", level: "一軍" };
  // 沒上過大聯盟/日職一軍的前輩:取最高的小聯盟層級,或日職二軍(App/prerender 兩份同步)
  // 挑出賽最多的那一層 —— 最高層級常常只打過兩三場(羅錦龍 3A 2 場),不具代表性
  const MINORS = [["AAA", "3A"], ["AA", "2A"], ["High-A", "高階1A"], ["A", "1A"], ["Rookie", "新人聯盟"]];
  const mi = MINORS.filter(([lv]) => car[lv]).sort((x, y) => (car[y[0]].g || 0) - (car[x[0]].g || 0))[0];
  if (mi) return { c: car[mi[0]], where: `小聯盟${mi[1]}`, level: mi[0] };
  if (car["二軍"]) return { c: car["二軍"], where: "日職二軍", level: "二軍" };
  return null;
}

function alumniSpan(p) {
  const y = p.mlb_seasons || p.npb_seasons || [];
  // 只打過一季的人寫「2014–2014 年」很怪(林恩宇、黃志龍、曹竣崵等 7 位都是),同一年就只寫一次
  const fmt = (a, b) => ` ${a === b ? a : `${a}–${b}`} 年`;
  if (y.length) return fmt(y[0], y[y.length - 1]);
  return p.first_year ? fmt(p.first_year, p.last_year) : "";
}

function alumniSummary(p) {
  const m = alumniMain(p);
  if (!m) return "";
  const { c, where } = m;
  return p.role === "pitcher"
    ? `${p.name}${alumniSpan(p)}在${where}出賽 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、${c.so} 次三振、防禦率 ${c.era}、WHIP ${c.whip}。`
    : `${p.name}${alumniSpan(p)}在${where}出賽 ${c.g} 場、打擊率 ${c.avg}、${c.hr} 轟、${c.rbi} 打點、OPS ${c.ops}。`;
}

// 代表作那一季。指標:投手看勝場、野手看全壘打;但生涯 0 勝或 0 轟的人
// (陳金鋒大聯盟 0 轟、倪福德 0 勝)問「單季最多全壘打」會得到「0 轟」,
// 讀起來像壞掉 → 這種情況改問出賽數最多的一季,一樣是事實陳述。
function alumniBestSeason(p) {
  const r = bestSeasonAt(p, (alumniMain(p) || {}).level || "MLB");
  return r ? { yr: r.y, s: r.s, by: r.by } : null;
}

function alumniTeams(p) {
  return teamsAt(p, (alumniMain(p) || {}).level || "MLB");
}

// ---- 跨聯盟前輩的分聯盟成績 ----
// 美日(或美韓)都待過的前輩,搜尋意圖本來就是分開的:「陽耀勳日職成績」和
// 「陽耀勳旅美成績」是兩個查詢。原本整頁只有一張混著各層級的逐年表 + 一段
// 以「主要層級」為準的小結,另一邊等於沒有落點。這裡按聯盟切出各自段落,
// 讓日職/旅日/美職/旅美四種問法各有一處(標題或 FAQ 問句)對得上。
/** 分聯盟的顯示順序:alumniMain 挑中的那個聯盟排前面(陽耀勳主場在日職 → 日職在前)。
 *  標題與內文段落共用同一個順序,不然標題寫「日職・美職」內文卻先列美職。 */
function alumniLeagueOrder(p) {
  const lv = (alumniMain(p) || {}).level;
  return [...alumniByLeague(p)].sort(
    (a, b) => Number(b.levels.includes(lv)) - Number(a.levels.includes(lv)));
}

/** 這位前輩該歸在哪一組。跨兩個聯盟的自成一組,不重複列在兩區。
 *  **不要用 p.league / p.npb_seasons 判斷** —— 王維中(美職+韓職)沒有 npb_seasons,
 *  那套會把他算成單純「旅美」,韓職那段就消失了。 */
function alumniBucket(p) {
  const gs = alumniByLeague(p).map((g) => g.zh);
  return gs.length > 1 ? "cross" : (gs[0] || "other");
}

/** 分組後的清單,空組會被濾掉。 */
function alumniSectioned(rows) {
  return ALUMNI_SECTIONS
    .map(([id, key, label]) => ({ id, key, label, list: rows.filter((p) => alumniBucket(p) === key) }))
    .filter((g) => g.list.length);
}

function alumniByLeague(p) {
  const car = p.career || {};
  const out = [];
  for (const g of LEAGUE_GROUPS) {
    const have = g.levels.filter((lv) => car[lv]);
    if (!have.length) continue;
    // 代表層級:上得去頂層就用頂層,否則用出賽最多的那層 ——
    // 最高層級常常只有兩三場(羅錦龍 3A 2 場),不具代表性。與 alumniMain 同原則。
    const lv = have.includes(g.top) ? g.top
      : [...have].sort((a, b) => (car[b].g || 0) - (car[a].g || 0))[0];
    const years = [];
    const teams = new Set();
    for (const [yr, byLevel] of Object.entries(p.prev_season || {})) {
      if (!g.levels.some((x) => byLevel[x])) continue;
      years.push(Number(yr));
      const t = (byLevel[lv] || {}).team;
      if (t) t.split("、").forEach((x) => teams.add(x));
    }
    years.sort((a, b) => a - b);
    out.push({ ...g, lv, c: car[lv], whereZh: g.where(lv), reachedTop: !!car[g.top], years, teams: [...teams] });
  }
  return out;
}

/** 該聯盟的年份區間。中間缺的那幾年要分兩種情況看,混在一起會寫出假的連續期間。
 *  - 缺的那年有別聯盟紀錄 → 真的離開過,斷開(陳偉殷 2012–2019 在大聯盟,
 *    寫成「旅日 2005–2021」會讓人以為他在日本待了 17 年)
 *  - 缺的那年完全沒紀錄 → 可能只是該層級沒出賽(陽耀勳 2007、2011 還在軟銀
 *    但沒登上一軍),不斷開 */
function alumniYearSpan(p, gp) {
  const years = gp.years;
  if (!years.length) return "";
  const abroad = new Set();
  for (const [yr, byLevel] of Object.entries(p.prev_season || {})) {
    if (Object.keys(byLevel).some((lv) => !gp.levels.includes(lv))) abroad.add(Number(yr));
  }
  const out = [];
  let start = years[0], prev = years[0];
  for (const y of years.slice(1)) {
    let gapAbroad = false;
    for (let x = prev + 1; x < y; x++) if (abroad.has(x)) gapAbroad = true;
    if (gapAbroad) { out.push([start, prev]); start = y; }
    prev = y;
  }
  out.push([start, prev]);
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join("、");
}

/** 某一聯盟的成績句。reachedTop=false 的旅美段要講明沒上大聯盟,不能讓讀者誤會。 */
function alumniLeagueLine(p, gp) {
  const c = gp.c;
  // 「在大聯盟出賽 219 場」順,「最高層級為小聯盟2A出賽 11 場」不順 —— 後者要斷句
  const head = gp.reachedTop
    ? `${p.name}${gp.trip}期間在${gp.whereZh}`
    : `${p.name}${gp.trip}期間最高層級為${gp.whereZh},`;
  const body = p.role === "pitcher"
    ? `出賽 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、${c.so} 次三振、防禦率 ${c.era}` +
      (c.whip ? `、WHIP ${c.whip}` : "")
    : `出賽 ${c.g} 場、打擊率 ${c.avg}、${c.hr} 轟、${c.rbi} 打點` + (c.ops ? `、OPS ${c.ops}` : "");
  const tail = gp.key === "us" && !gp.reachedTop ? ",未登上大聯盟" : "";
  return `${head}${body}${tail}。`;
}

function alumniLeagueSections(p) {
  const gs = alumniLeagueOrder(p);
  if (gs.length < 2) return "";
  const blocks = gs.map((gp) => {
    const meta = [gp.trip, alumniYearSpan(p, gp)].filter(Boolean).join(" ");
    return `<h3>${esc(p.name)}${gp.zh}成績${meta ? `（${esc(meta)}）` : ""}</h3>` +
      `<p>${esc(alumniLeagueLine(p, gp))}` +
      (gp.teams.length ? esc(`${gp.trip}期間效力過 ${gp.teams.join("、")}。`) : "") + `</p>`;
  }).join("");
  return `<section class="al-lg"><h2>${esc(p.name)} 分聯盟成績</h2>` +
    `<p>${esc(p.name)}橫跨 ${gs.map((g) => g.zh).join("、")},兩邊的成績不能混在一起看,以下分開列出。</p>` +
    `${blocks}</section>`;
}

// 生涯亮點。**全部由資料算出,不編造** —— 受傷、轉隊原因、名場面那種需要外部
// 來源的敘事一律不寫。這裡只講數字本身就能證明的事:里程碑、連續球季、生涯跨度、
// 跨聯盟。目的是讓純數字的歷代球員頁讀起來像有內容,而不是一張表。
// App.jsx 的 careerHighlights 是等效實作,兩份要同步。
function careerHighlights(p) {
  const m = alumniMain(p);
  if (!m) return [];
  const c = m.c;
  const isP = p.role === "pitcher";
  const lv = m.level;
  const out = [];

  // 生涯跨度與效力球隊(球隊數由逐年表的 team 欄去重)
  const yearsAtLevel = Object.keys(p.prev_season || {})
    .filter((y) => (p.prev_season[y] || {})[lv]).sort();
  const teams = [...new Set(Object.values(p.prev_season || {})
    .flatMap((by) => ((by[lv] || {}).team || "").split("、")).filter(Boolean))];
  if (yearsAtLevel.length) {
    // 只有一季的人(青山誠、林恩宇、曹竣崵…)寫「橫跨 1 個球季（2014–2014）」讀起來像壞掉
    const y0 = yearsAtLevel[0], y1 = yearsAtLevel[yearsAtLevel.length - 1];
    let t = yearsAtLevel.length === 1
      ? `${m.where}生涯只有 ${y0} 年一個球季`
      : `${m.where}生涯橫跨 ${yearsAtLevel.length} 個球季（${y0}–${y1}）`;
    if (teams.length > 1) t += `,效力過 ${teams.length} 支球隊：${teams.join("、")}`;
    else if (teams.length === 1) t += `,生涯僅效力${teams[0]}`;
    out.push(t + "。");
  }

  // 整數里程碑:只列真的達到的
  const marks = isP
    ? [["w", 100, "勝"], ["so", 1000, "次三振"], ["sv", 100, "次救援成功"], ["hld", 100, "次中繼成功"]]
    : [["hr", 100, "支全壘打"], ["h", 1000, "支安打"], ["rbi", 500, "分打點"]];
  const hit = marks.filter(([k, n]) => (c[k] || 0) >= n)
    .map(([k, n, unit]) => `${n} ${unit}（生涯 ${c[k]}）`);
  if (hit.length) out.push(`達成${m.where}生涯 ${hit.join("、")}。`);

  // 連續兩季同樣的成績:數字自己會說話(王建民 2006、2007 連兩季 19 勝)
  const key = isP ? "w" : "hr";
  const floor = isP ? 10 : 15;
  for (let i = 0; i < yearsAtLevel.length - 1; i++) {
    const a = yearsAtLevel[i], b = yearsAtLevel[i + 1];
    if (Number(b) - Number(a) !== 1) continue;
    const va = (p.prev_season[a][lv] || {})[key], vb = (p.prev_season[b][lv] || {})[key];
    if (va != null && va === vb && va >= floor) {
      out.push(`${a}、${b} 連兩季${isP ? `拿下 ${va} 勝` : `擊出 ${va} 支全壘打`}。`);
      break;
    }
  }

  // 跨聯盟(陳偉殷美日、王維中美韓)
  const others = [["一軍", "日職一軍"], ["韓職一軍", "韓職一軍"]]
    .filter(([k]) => k !== lv && (p.career || {})[k]);
  if (others.length) {
    out.push(`除了${m.where}之外,也有${others.map(([, l]) => l).join("、")}的出賽紀錄,` +
      `是少數橫跨多國職棒的台灣球員。`);
  }
  return out.slice(0, 4);
}

function highlightsHtml(p) {
  const items = careerHighlights(p);
  if (!items.length) return "";
  return `<section class="hl"><h2>生涯亮點</h2><ul class="hl-list">` +
    items.map((t) => `<li>${esc(t)}</li>`).join("") + `</ul>` +
    `<p class="hl-note">以上皆由官方逐年紀錄計算,不含未經查證的敘述。</p></section>`;
}

function alumniFaqItems(p) {
  const items = [];
  const where = (alumniMain(p) || {}).where || "大聯盟";
  const sum = alumniSummary(p);
  if (sum) items.push({ q: `${p.name} ${where} 生涯成績如何?`, a: sum });
  // 跨聯盟的人:用「旅日成績/旅美成績」的問法各補一題。段落標題用的是
  // 「日職成績/美職成績」,兩種說法都是真的有人這樣搜,分開落在標題與問句。
  const gs = alumniLeagueOrder(p);
  if (gs.length > 1) {
    for (const gp of gs) {
      items.push({ q: `${p.name}${gp.trip}成績如何?`, a: alumniLeagueLine(p, gp) });
    }
  }
  // 沒上過大聯盟的旅美前輩(139 位裡有 59 位)最常被問的就是這題,
  // 而標題以前還寫著「大聯盟」,等於把人騙進來又不回答。
  const us = gs.find((g) => g.key === "us");
  if (us && !us.reachedTop) {
    items.push({
      q: `${p.name}有上過大聯盟嗎?`,
      a: `沒有。${p.name}旅美期間最高層級為${us.whereZh}` +
         (us.years.length ? `(${alumniYearSpan(p, us)} 年)` : "") + `,未登上大聯盟。`,
    });
  }
  const teams = alumniTeams(p);
  if (teams.length) {
    items.push({ q: `${p.name} 在${where}效力過哪些球隊?`, a: `${p.name} ${where}時期效力過 ${teams.join("、")}。` });
  }
  const b = p.bio || {};
  if (b.debut) {
    items.push({ q: `${p.name} 何時完成大聯盟初登場?`, a: `${p.name} 於 ${b.debut.replaceAll("-", "/")} 完成大聯盟初登場。` });
  } else if (p.first_year && p.league === "npb") {
    items.push({ q: `${p.name} 哪一年開始在日本職棒出賽?`, a: `${p.name} 自 ${p.first_year} 年起在日本職棒出賽,最後一個球季為 ${p.last_year} 年。` });
  }
  const best = alumniBestSeason(p);
  if (best) {
    const s = best.s;
    const q = best.by === "win" ? `${p.name} ${where}單季最多勝是哪一年?`
      : best.by === "hr" ? `${p.name} ${where}單季最多全壘打是哪一年?`
      : `${p.name} 在${where}出賽最多的一季是哪一年?`;
    items.push({
      q,
      a: p.role === "pitcher"
        ? `${best.yr} 年,該季出賽 ${s.g} 場、${s.w}勝${s.l}敗、${s.ip} 局、防禦率 ${s.era}。`
        : `${best.yr} 年,該季出賽 ${s.g} 場、打擊率 ${s.avg}、${s.hr} 轟、${s.rbi} 打點。`,
    });
  }
  return tidyFaq(items);
}

function alumniFaqHtml(p) {
  const items = alumniFaqItems(p);
  if (!items.length) return "";
  const blocks = items.map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`).join("");
  // 這些前輩在 clutchgtime 沒有專屬文章(查過,搜到的都是別人的文章提到他們),
  // 所以連該聯盟的總表 pillar。**要看球員的聯盟** —— 郭源治是旅日,連到
  // 「台灣旅美球員全整理」是錯的。
  const hub = HUB_FALLBACK[p.league === "npb" ? "旅日" : "旅美"];
  const more = hub
    ? `<p class="faq-more">延伸閱讀:<a href="${esc(hub.url)}">The Clutch Time —《${esc(hub.title)}》</a></p>`
    : "";
  return `<section class="faq"><h2>常見問題</h2>${blocks}${more}</section>`;
}

function alumniFaqLd(p) {
  const items = alumniFaqItems(p);
  if (!items.length) return "";
  return ldScript({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((it) => ({
      "@type": "Question", name: it.q,
      acceptedAnswer: { "@type": "Answer", text: it.a },
    })),
  });
}

// ---- 歷代球員頁 + /alumni/ 索引 ----
const alumniUrls = [];
for (const p of alumni) {
  const canonical = `${SITE}player/${p.slug}/`;
  const span = alumniSpan(p).trim().replace(" 年", "");
  // 這裡也曾寫死「npb 就日職、其餘就大聯盟」,所以只打到新人聯盟的黃佳安頁首掛著
  // 「歷代旅外球員・大聯盟」。與標題用同一個來源:alumniMain 算出來的真實層級。
  const where = (alumniMain(p) || {}).where || (p.league === "npb" ? "日職" : "美職");
  const bodyHtml =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<a href="${BASE}alumni/">歷代球員</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">${esc(p.name)}</span></nav>` +
    `<h1>${esc(p.name)}${p.name_en && p.name_en !== p.name ? ` <span class="pd-en">${esc(p.name_en)}</span>` : ""}</h1>` +
    `<p class="pd-bio">${esc(alumniBio(p))}</p>` +
    veloSrcHtml(p) +
    `<p class="pd-heritage">🏅 歷代旅外球員${span ? `・${where} ${span}` : ""}` +
      (alumniStatus[p.slug] ? `・現效力中職${esc(alumniStatus[p.slug].team)}` : "") + `</p>` +
    `<p class="pd-intro">${esc(alumniIntro(p))}</p>` +
    (alumniSummary(p) ? `<p class="pd-summary"><b>生涯戰績</b>：${esc(alumniSummary(p))}</p>` : "") +
    reviewCallout(p) +
    contractCallout(p) +
    intlCallout(p) +
    careerYearTable(p) +
    // 第二個版位(同現役球員頁):逐年成績表之後,而且只放在有「各聯盟細項」的長頁
    // (跨聯盟的長生涯)。郭泓志這類頁面表後到 FAQ 只有約 900 字元,兩個版位會貼在
    // 同一個畫面裡;短頁讀者本來就捲得到頁尾那個版位。
    (adsConf.slot_mid && careerYearTable(p) && alumniLeagueSections(p) ? adSlotHtml(p.slug, adsConf.slot_mid) : "") +
    alumniLeagueSections(p) +
    alumniArsenalHtml(p) +
    ((p.career || {}).MLB && (p.career || {}).MLB.war != null
      ? `<p class="adv-line"><span class="adv-t">生涯 WAR</span>${(p.career || {}).MLB.war}` +
        `<span class="adv-note">大聯盟生涯勝場貢獻值,由逐年 WAR 相加</span></p>`
      : "") +
    highlightsHtml(p) +
    alumniFaqHtml(p) +
    adSlotHtml(p.slug) +
    `<section class="morep"><h2>其他歷代旅外球員</h2><nav class="morep-list">` +
    alumni.filter((x) => x.slug !== p.slug).slice(0, 8)
      .map((x) => `<a href="${BASE}player/${x.slug}/">${esc(x.name)}</a>`).join("") +
    `</nav></section>` +
    `</article>`;
  writeFileSync(
    (mkdirSync(resolve(DIST, "player", p.slug), { recursive: true }), resolve(DIST, "player", p.slug, "index.html")),
    renderPage(template, {
      // clutchgtime 沒有任何一位歷代前輩的專文(查過 WP REST),所以這裡沒有
      // 跨站競爭問題,可直接主打搜尋量最大的「{名}生涯成績」。
      title: (() => {
        const m = alumniMain(p);
        const core = m ? titleStats(p, m.c) : "";
        // 層級**一定要用 alumniMain 算出來的那個**。原本這裡寫死
        // 「npb 就是日職一軍、其餘就是大聯盟」,但頁面上的數字是 alumniMain 挑的,
        // 兩者對不上 —— 61 頁的標題都在說謊:江少慶寫「大聯盟」其實是 3A、
        // 陽耀勳寫「大聯盟」其實是日職一軍、呂彥青寫「日職一軍」其實是二軍。
        // 標題寫大聯盟、內容是小聯盟,點進來的人會立刻跳出。
        const where = m ? m.where : "";
        // 跨聯盟的前輩:「{名}日職成績」和「{名}旅美成績」是兩個查詢,標題兩邊都帶。
        // 主要層級所在的聯盟排前面(陽耀勳主場是日職 → 日職在前)。
        const gs = alumniLeagueOrder(p);
        const lead = gs.length > 1
          ? `${p.name}${gs.map((x) => x.zh).join("・")}成績`
          : `${p.name}生涯成績`;
        // 名字查詢要的是「他是誰」:球隊放最前面(只取前兩隊免得太長),投手有查證過的最快球速也帶上
        //
        // **這一段的歷史有一個我自己造成的錯誤判斷,記在這裡免得重犯。**
        // 10-24(be79d52)我把可見前段改成「現況/年代」;11-04(f62af5a)我又改回來,
        // 理由是「量到同查詢掉 6–8 名」。**那個理由是錯的。** 11-08 拉逐日資料才發現:
        //   宋文華:10/08–10/16 排名 1.0–2.4 → **10/17 掉到 10.0** → 之後一直 9–11
        //   改標題是 10/24,在掉下來的一週之後。
        // 我當初用「區間平均」比(10/01–10/23 對 10/25–11/02),而前一個窗口裡含了
        // 10/17 之前的好日子,把平均拉到 2.5,於是看起來像是改標題造成的。
        // 真正的原因是新頁面的新鮮度加成退場:10/08 之前宋文華 0 曝光,剛被索引時
        // Google 給一段加成衝到第 1–2 名,約兩週後回到真實位置 9–11。歷代頁整體的
        // 週排名也是漸進滑落(6.5 → 7.9 → 8.4 → 8.9 → 9.0),不是某一天的斷崖。
        //
        // 教訓(這個才是對的):**比較「改動前後」絕不能只比區間平均 —— 要先看逐日
        // 序列確認轉折點落在改動當天,否則窗口裡任何中途發生的變化都會被誤記在你頭上。**
        // 標題目前維持回復後的樣子,不是因為它比較好,而是因為兩週內改第三次會讓
        // Google 無法穩定評估。要再動的話等 11 月下旬,而且要留對照組。
        const teams = m ? teamsAt(p, m.level).slice(0, 2) : [];
        const tTag = teams.length ? `${teams.join("、")}・` : "";
        const b = p.bio || {};
        const kmh = p.role === "pitcher" && b.velo && b.velo_src ? parseFloat(b.velo) : null;
        const vTag = kmh ? `・最快 ${kmh} 公里` : "";
        return core && where
          ? `${lead}｜${tTag}${where} ${core}${vTag}｜旅外球員情報站`
          : `${lead}｜旅外球員情報站`;
      })(),
      description: clampDesc(alumniIntro(p, { forMeta: true }), 155),
      canonical,
      bodyHtml: siteWrap(bodyHtml),
      headExtra: alumniLd(p) + alumniFaqLd(p),
      image: `og/${p.slug}.png`,
      noJs: true,
    })
  );
  alumniUrls.push([canonical, alumniLastmod]);
}

if (alumni.length) {
  const rows = [...alumni].sort((a, b) => (a.first_year || 0) - (b.first_year || 0));
  // 依聯盟分組。原本 117 位排成一條,只靠行內一個小標籤區分美職/日職 ——
  // 要找「台灣旅日的前輩有誰」得自己一列列掃。跨聯盟的人(陳偉殷美日、王維中美韓)
  // 另成一組,不重複列在兩區,順便讓「橫跨兩個聯盟」這件事看得見。
  // 組別直接用 alumniByLeague 算,不用 p.league / p.npb_seasons 猜 ——
  // 後者對王維中會算成「旅美」,漏掉韓職那段。
  const liOf = (list, showTag) => list.map((p) => {
    const m = alumniMain(p);
    const c = m && m.c;
    const lvTag = m && m.level !== "MLB" && m.level !== "一軍" ? `${m.where}・` : "";
    const line = !c ? "" : lvTag + (p.role === "pitcher"
      ? `${c.g} 場・${c.w}勝${c.l}敗・防禦率 ${c.era}`
      : `${c.g} 場・打擊率 ${c.avg}・${c.hr} 轟`);
    // 分組之後,組內再標「旅美」是贅字;只有跨聯盟那組需要說明是哪兩個聯盟
    const tag = showTag ? alumniByLeague(p).map((g) => g.zh).join("・") : "";
    return `<li><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      (tag ? `<span class="al-tag">${esc(tag)}</span>` : "") +
      `<span class="al-yr">${p.first_year ? `${p.first_year}–${p.last_year}` : ""}</span>` +
      `<span class="al-line">${esc(line)}</span></li>`;
  }).join("");
  // **不要叫 groups** —— 檔案後面(sitemap)有一個模組層的 const groups,同名會讓人誤判
  const alumniGroups = alumniSectioned(rows);
  const nOf = (id) => (alumniGroups.find((g) => g.id === id) || { list: [] }).list.length;
  const sectionsHtml = alumniGroups.map((g) =>
    `<h2 id="al-${g.id}">${esc(g.label)}（${g.list.length} 位）</h2>` +
    `<ol class="al-list">${liOf(g.list, g.id === "cross")}</ol>`).join("");
  const jump = `<p class="faq-more">跳到:` +
    alumniGroups.map((g) => `<a href="#al-${g.id}">${esc(g.label)}（${g.list.length}）</a>`).join("、") +
    `</p>`;
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">歷代球員</span></nav>` +
    `<h1>歷代旅外球員</h1>` +
    `<p class="pd-intro">已退役或離開美日韓職棒體系的台灣旅外球員共 ${alumni.length} 位,` +
    `最早可回溯到 ${Math.min(...alumni.map((x) => x.first_year || 9999))} 年。` +
    `依美職、日職分組,組內按初登場年份排序;` +
    `${nOf("cross")} 位橫跨兩個聯盟的球員另列一組。` +
    `資料為完整生涯逐年累積(旅美含小聯盟各層級)。</p>` +
    jump +
    sectionsHtml +
    `<p class="faq-more">依聯盟瀏覽:<a href="${BASE}mlb/">台灣大聯盟球員一覽</a>、` +
    `<a href="${BASE}npb/">台灣旅日球員一覽</a>、<a href="${BASE}kbo/">台灣旅韓球員一覽</a>、<a href="${BASE}leaders/">生涯紀錄排行榜</a></p>` +
    `</article>`;
  writeFileSync(
    (mkdirSync(resolve(DIST, "alumni"), { recursive: true }), resolve(DIST, "alumni", "index.html")),
    renderPage(template, {
      // 原本標題只寫「台灣大聯盟球員」,但這頁有三分之一是旅日前輩(42 位),
      // 名實不符,也接不到「台灣旅日球員 歷代」這類查詢。
      title: `歷代旅外球員｜美職 ${nOf("us")} 位、日職 ${nOf("jp")} 位生涯數據總覽｜旅外球員情報站`,
      description: `王建民、陳偉殷、郭源治、郭泰源、陽岱鋼等 ${alumni.length} 位台灣旅外前輩的完整生涯逐年數據總覽,依美職、日職分組,跨聯盟者另列。`,
      canonical: `${SITE}alumni/`,
      bodyHtml: siteWrap(body),
      headExtra:
        ldScript({
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: "歷代旅外球員",
          numberOfItems: rows.length,
          itemListElement: rows.map((p, i) => ({
            "@type": "ListItem", position: i + 1,
            url: `${SITE}player/${p.slug}/`, name: p.name,
          })),
        }) +
        ldScript({
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
            { "@type": "ListItem", position: 2, name: "歷代球員", item: `${SITE}alumni/` },
          ],
        }),
    })
  );
  alumniUrls.push([`${SITE}alumni/`, alumniLastmod]);
  console.log(`歷代球員:${alumni.length} 頁 + 索引頁`);
}

// ---- 聯盟索引頁 /mlb/ /npb/ /kbo/ ----
// 「台灣有幾個人打過大聯盟」「台灣旅日球員有誰」這類查詢需要的是一覽頁,
// 而 /alumni/ 只有退役的。這裡把歷代與現役合在一起,並給出確切人數 ——
// 那是這站算得出來、而別處講不清楚的東西。
// 台灣出生與台裔分開計數:柯賓·卡洛爾、費爾柴德是海外出生的台裔,
// 混在一起講「台灣人打過大聯盟幾個」會失準。
function leagueIndexPage({ path, title, h1, lead, levelKey, activeLevelKey, activeFilter, faq: faqIn, seasonsKey,
                          secondKey, secondLabel, secondActiveFilter }) {
  const faq = padFaq(faqIn);
  const aKey = activeLevelKey || levelKey;   // 現役 KBO 的層級寫「一軍」,歷代寫「韓職一軍」
  const alu = alumni.filter((p) => (p.career || {})[levelKey]);
  const act = data.players.filter(activeFilter);
  // 次要層級:/npb/ 標題叫「台灣旅日球員」,但 levelKey 只收一軍,於是只打過二軍的人
  // 整個消失 —— 現役 14 位裡有 7 位(林家正、徐翔聖、蕭齊、張峻瑋、林冠臣、黃錦豪、
  // 劉致榮)、歷代 3 位(呂彥青、蔡森夫、青山誠)。他們都有自己的球員頁,只是從導覽
  // 點不到。分開一區列出,主區的「一軍」人數就還是準的。
  // /mlb/ 不給這組參數 —— 那頁叫「台灣大聯盟球員」,排除小聯盟是名實相符的。
  const alu2 = secondKey
    ? alumni.filter((p) => !(p.career || {})[levelKey] && (p.career || {})[secondKey]) : [];
  const act2 = secondActiveFilter ? data.players.filter(secondActiveFilter) : [];
  // 年份要用該聯盟的,不是整體生涯 —— 王維中在 /kbo/ 應該顯示 2018,不是 2013–2019
  const yrs = (p) => {
    const ys = seasonsKey && p[seasonsKey];
    if (ys && ys.length) return `${ys[0]}–${ys[ys.length - 1]}`;
    const inLeague = Object.keys(p.prev_season || {}).filter((y) => (p.prev_season[y] || {})[levelKey]).sort();
    if (inLeague.length) return `${inLeague[0]}–${inLeague[inLeague.length - 1]}`;
    return `${p.first_year}–${p.last_year}`;
  };
  const line = (p, st) => !st ? "" : (p.role === "pitcher"
    ? `${st.g} 場・${st.w}勝${st.l}敗・防禦率 ${st.era}`
    : `${st.g} 場・打擊率 ${st.avg}・${st.hr} 轟`);
  const aluList = (list, key) => [...list].sort((a, b) => (a.first_year || 0) - (b.first_year || 0))
    .map((p) => `<li><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      `<span class="al-yr">${yrs(p)}</span>` +
      `<span class="al-line">${esc(line(p, (p.career || {})[key]))}</span></li>`).join("");
  const alumniLi = aluList(alu, levelKey);
  const alumni2Li = aluList(alu2, secondKey);
  const actList = (list, key) => list.map((p) => {
    const st = (p.season_stats || {})[key];
    return `<li><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      `<span class="al-tag">${p.heritage ? "台裔" : "現役"}</span>` +
      `<span class="al-line">${esc(st ? `${season} 年 ${line(p, st)}` : `${season} 年於${esc(LEVEL_LABEL[p.level] || p.level)}`)}</span></li>`;
  }).join("");
  const actLi = actList(act, aKey);
  const act2Li = actList(act2, secondKey);
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">${esc(h1)}</span></nav>` +
    `<h1>${esc(h1)}</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    (actLi ? `<h2>現役球員（${act.length} 人）</h2><ol class="al-list">${actLi}</ol>` : "") +
    (act2Li ? `<h2>現役球員・${esc(secondLabel)}（${act2.length} 人）</h2><ol class="al-list">${act2Li}</ol>` : "") +
    (alumniLi ? `<h2>歷代球員（${alu.length} 人）</h2><ol class="al-list">${alumniLi}</ol>` : "") +
    (alumni2Li ? `<h2>歷代球員・${esc(secondLabel)}（${alu2.length} 人）</h2><ol class="al-list">${alumni2Li}</ol>` : "") +
    `<section class="faq"><h2>常見問題</h2>` +
    faq.map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`).join("") +
    `</section>` +
    `<p class="faq-more">另見:<a href="${BASE}alumni/">歷代旅外球員總覽</a></p>` +
    `</article>`;
  writeFileSync(
    (mkdirSync(resolve(DIST, path), { recursive: true }), resolve(DIST, path, "index.html")),
    renderPage(template, {
      title, description: clampDesc(lead, 155), canonical: `${SITE}${path}/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra:
        ldScript({
          "@context": "https://schema.org", "@type": "ItemList", name: h1,
          // 二軍那兩區也算進來 —— 結構化資料要跟頁面上真的列出的人一致
          numberOfItems: alu.length + act.length + alu2.length + act2.length,
          itemListElement: [...act, ...act2, ...alu, ...alu2].map((p, i) => ({
            "@type": "ListItem", position: i + 1,
            url: `${SITE}player/${p.slug}/`, name: p.name,
          })),
        }) +
        ldScript({
          "@context": "https://schema.org", "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
            { "@type": "ListItem", position: 2, name: h1, item: `${SITE}${path}/` },
          ],
        }) +
        ldScript({
          "@context": "https://schema.org", "@type": "FAQPage",
          mainEntity: faq.map((it) => ({
            "@type": "Question", name: it.q,
            acceptedAnswer: { "@type": "Answer", text: it.a },
          })),
        }),
    })
  );
  return `${SITE}${path}/`;
}

const mlbAlumni = alumni.filter((p) => (p.career || {}).MLB);
const mlbActive = data.players.filter((p) => (p.season_stats || {}).MLB ||
  Object.values(p.prev_season || {}).some((y) => y.MLB));
const mlbNative = mlbAlumni.length + mlbActive.filter((p) => !p.heritage).length;
const mlbHeritage = mlbActive.filter((p) => p.heritage).map((p) => p.name);
const npbAlumni = alumni.filter((p) => (p.career || {})["一軍"]);
const npbActive = data.players.filter((p) => p.league === "npb" &&
  ((p.season_stats || {})["一軍"] || Object.values(p.prev_season || {}).some((y) => y["一軍"])));
// 只在二軍出賽過的旅日球員。/npb/ 的主區以一軍為準,這兩組另外列,
// 不然導覽點「台灣旅日球員」會找不到半數的現役旅日球員。
const npbFarmActive = data.players.filter((p) => p.league === "npb" &&
  !((p.season_stats || {})["一軍"] || Object.values(p.prev_season || {}).some((y) => y["一軍"])));
const npbFarmAlumni = alumni.filter((p) => !(p.career || {})["一軍"] && (p.career || {})["二軍"]);
const kboActive = data.players.filter((p) => p.league === "kbo");
const kboAlumni = alumni.filter((p) => (p.career || {})["韓職一軍"]);
const firstMlb = [...mlbAlumni].sort((a, b) => (a.first_year || 0) - (b.first_year || 0))[0];

const indexUrls = [
  leagueIndexPage({
    path: "mlb",
    title: `台灣大聯盟球員一覽｜歷代 ${mlbNative} 位台灣球員登上 MLB｜旅外球員情報站`,
    h1: "台灣大聯盟球員一覽（歷代＋現役）",
    lead: `登上美國職棒大聯盟的台灣出生球員至今共 ${mlbNative} 位` +
      (firstMlb ? `,最早是 ${firstMlb.name}` : "") +
      `;另有 ${mlbHeritage.length} 位海外出生的台裔球員（${mlbHeritage.join("、")}）。` +
      `以下依年份列出每一位的生涯成績,點進去看完整逐年數據（含小聯盟各層級）。`,
    levelKey: "MLB",
    activeFilter: (p) => (p.season_stats || {}).MLB || Object.values(p.prev_season || {}).some((y) => y.MLB),
    faq: [
      { q: "台灣有幾位球員登上過美國職棒大聯盟?",
        a: `台灣出生的球員至今共 ${mlbNative} 位登上大聯盟` +
           (mlbHeritage.length ? `,另有 ${mlbHeritage.length} 位海外出生的台裔球員（${mlbHeritage.join("、")}）也在大聯盟出賽。` : "。") },
      ...(firstMlb ? [{ q: "第一位登上大聯盟的台灣球員是誰?",
        a: `${firstMlb.name},${firstMlb.bio && firstMlb.bio.debut ? `${firstMlb.bio.debut.replaceAll("-", "/")} 完成大聯盟初登場` : `${firstMlb.first_year} 年登上大聯盟`}。` }] : []),
    ],
  }),
  leagueIndexPage({
    path: "npb",
    title: `台灣旅日球員一覽｜歷代 ${npbAlumni.length + npbActive.length} 位台將登上日職一軍｜旅外球員情報站`,
    h1: "台灣旅日球員一覽（歷代＋現役）",
    lead: `在日本職棒一軍出賽過的台灣球員至今共 ${npbAlumni.length + npbActive.length} 位,` +
      `最早可回溯至 ${Math.min(...npbAlumni.map((p) => p.first_year || 9999))} 年;` +
      `另有 ${npbFarmActive.length + npbFarmAlumni.length} 位目前或曾經只在二軍出賽,也一併收錄。` +
      `包含郭源治、郭泰源、莊勝雄、陽岱鋼等前輩,以及目前效力日職的現役球員。`,
    levelKey: "一軍",
    activeFilter: (p) => p.league === "npb" &&
      ((p.season_stats || {})["一軍"] || Object.values(p.prev_season || {}).some((y) => y["一軍"])),
    secondKey: "二軍",
    secondLabel: "僅二軍出賽",
    secondActiveFilter: (p) => p.league === "npb" &&
      !((p.season_stats || {})["一軍"] || Object.values(p.prev_season || {}).some((y) => y["一軍"])),
    faq: [
      { q: "台灣有幾位球員在日本職棒一軍出賽過?",
        a: `至今共 ${npbAlumni.length + npbActive.length} 位,最早是 ${Math.min(...npbAlumni.map((p) => p.first_year || 9999))} 年。` },
      { q: "只在日職二軍出賽過的台灣球員也收錄嗎?",
        a: `收錄。本頁上半為日職一軍出賽過的球員,下方另列 ${npbFarmActive.length + npbFarmAlumni.length} 位` +
           `目前或曾經只在二軍（育成選手多從二軍起步）出賽的球員,` +
           `包含${[...npbFarmActive, ...npbFarmAlumni].slice(0, 4).map((p) => p.name).join("、")}等人。` },
      { q: "日本職棒生涯成績最好的台灣投手是誰?",
        a: (() => {
          const best = npbAlumni.filter((p) => p.role === "pitcher")
            .sort((a, b) => (((b.career || {})["一軍"] || {}).w || 0) - (((a.career || {})["一軍"] || {}).w || 0))[0];
          if (!best) return "資料整理中。";
          const c = (best.career || {})["一軍"];
          return `以勝場計是${best.name},日職一軍生涯 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、防禦率 ${c.era}。`;
        })() },
    ],
  }),
  leagueIndexPage({
    path: "kbo",
    title: `台灣旅韓球員一覽｜韓職 KBO 台灣球員完整名單｜旅外球員情報站`,
    h1: "台灣旅韓球員一覽",
    lead: `在韓國職棒 KBO 出賽過的台灣球員至今僅 ${kboAlumni.length + kboActive.length} 位。` +
      `KBO 自 ${season} 年起實施亞洲外援（亞援）制度、每隊可登錄一名亞洲外籍球員,` +
      `在此之前台灣球員需以一般洋將身分競爭名額,因此人數極少。`,
    levelKey: "韓職一軍",
    activeLevelKey: "一軍",
    seasonsKey: "kbo_seasons",
    activeFilter: (p) => p.league === "kbo",
    faq: [
      { q: "台灣有幾位球員打過韓國職棒?",
        a: `至今僅 ${kboAlumni.length + kboActive.length} 位:${[...kboAlumni, ...kboActive].map((p) => p.name).join("、")}。` },
      { q: "第一位在韓職出賽的台灣球員是誰?",
        a: kboAlumni.length
          ? `${kboAlumni[0].name},${(kboAlumni[0].kbo_seasons || [])[0]} 年效力 NC 恐龍。`
          : "資料整理中。" },
    ],
  }),
];
console.log(`聯盟索引頁:${indexUrls.length} 頁`);

// ---- /asiad/ 國際賽的旅外球員 ----
// 國際賽期間搜「亞運中華隊名單」的人很多,但媒體給的是名單本身;這站能給的是
// **這些人今年在國外打成什麼樣** —— 名單每一位的本季成績與近況都是站上現成的資料。
// 沒能參賽的那幾位也列出來:讀者會搜「古林睿煬 亞運」,而答案是他傷退。
// 賽程只寫查證過的兩件事(開幕日、首戰對手),其餘不編。
function asiadPage() {
  if (!asiad || !asiad.active) return null;
  const byId = new Map(data.players.map((p) => [String(p.id), p]));
  const path = "asiad";
  const pick = (row) => ({ ...row, p: byId.get(String(row.id)) });
  const inRoster = (asiad.roster || []).map(pick).filter((x) => x.p);
  const outRoster = (asiad.out || []).map(pick).filter((x) => x.p);
  if (!inRoster.length) return null;

  const card = (x, extra) => {
    const p = x.p;
    const form = recentForm(p);
    return `<a class="ev-p" href="${BASE}player/${p.slug}/">` +
      `<span class="ev-p-n">${esc(p.name)}` +
      (x.role ? `<span class="as-role">${esc(x.role)}</span>` : "") +
      (x.status ? `<span class="as-st">${esc(x.status)}</span>` : "") +
      `</span>` +
      `<span class="ev-p-m">${esc([LEAGUE_ZH[p.league] || "", LEVEL_LABEL[p.level] || p.level, p.org].filter(Boolean).join("・"))}</span>` +
      `<span class="ev-p-s">${esc(seasonLine(p))}</span>` +
      (form ? `<span class="ev-p-f">${esc(form)}</span>` : "") +
      (extra ? `<span class="as-note">${esc(extra)}</span>` : "") +
      `</a>`;
  };

  const pitchers = inRoster.filter((x) => x.role === "投手").length;
  const h1 = `${asiad.name}中華隊的旅外球員`;
  const lead = `${asiad.name}${asiad.sport}項目 ${mdZh(asiad.start)}開打` +
    `${asiad.concluded ? `、${mdZh(asiad.status_asof)}結束` : ""},` +
    `${asiad.first_game ? `中華隊${asiad.first_game}。` : ""}` +
    `中華隊名單裡有 ${inRoster.length} 位是本站追蹤的旅外球員（${pitchers} 位投手）,` +
    `另有 ${outRoster.length} 位因傷勢、球團未放行或生涯考量未能參賽。` +
    `以下列出每一位本季在國外的實際成績與近況。`;
  const faq = padFaq([
    { q: `${asiad.name}中華隊有哪些旅外球員?`,
      a: `本站追蹤的旅外球員中有 ${inRoster.length} 位入選:` +
         inRoster.map((x) => `${x.p.name}（${LEAGUE_ZH[x.p.league] || ""}${x.role ? `・${x.role}` : ""}）`).join("、") + "。" },
    ...inRoster.filter((x) => x.status).map((x) => ({
      q: `${x.p.name}會參加${asiad.name}嗎?`, a: `${x.status}。${x.note || ""}`,
    })),
    ...outRoster.slice(0, 3).map((x) => ({
      q: `${x.p.name}為什麼沒有參加${asiad.name}?`, a: x.reason,
    })),
    { q: `${asiad.name}棒球什麼時候開打?`,
      a: `${asiad.sport}項目 ${mdZh(asiad.start)}開打` +
         (asiad.opening ? `,亞運已於 ${mdZh(asiad.opening)}開幕` : "") +
         (asiad.first_game ? `;中華隊${asiad.first_game}。` : "。") },
  ]);

  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">${esc(h1)}</span></nav>` +
    `<h1>${esc(h1)}</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    (asiad.roster_note ? `<p class="as-note-top">${esc(asiad.roster_note)}</p>` : "") +
    // 賽況:只列查證過的結果,`status_asof` 標到哪一天為止,免得讀者以為是即時的
    ((asiad.status || []).length
      ? `<section class="as-status"><h2>${asiad.concluded ? "賽事結果" : "賽況"}` +
        `${asiad.status_asof ? `（${asiad.concluded ? "賽事結束於" : "截至"} ${esc(mdZh(asiad.status_asof))}）` : ""}</h2>` +
        `<ul class="as-status-l">${asiad.status.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></section>`
      : "") +
    `<h2>入選名單（${inRoster.length} 位旅外球員）</h2>` +
    `<div class="ev-ps">${inRoster.map((x) => card(x, x.note)).join("")}</div>` +
    (outRoster.length
      ? `<h2>未能參賽的旅外球員（${outRoster.length} 位）</h2>` +
        `<div class="ev-ps">${outRoster.map((x) => card(x, x.reason)).join("")}</div>`
      : "") +
    `<section class="faq"><h2>常見問題</h2>` +
    faq.map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`).join("") +
    `</section>` +
    (asiad.event_id
      ? `<p class="faq-more">完整的名單異動歷程與出處:<a href="${BASE}news/${esc(asiad.event_id)}/">${esc(asiad.name)}中華隊名單 →</a></p>`
      : "") +
    `</article>`;

  const title = `${asiad.name}中華隊旅外球員名單｜${inRoster.length} 位旅外＋本季成績｜旅外球員情報站`;
  mkdirSync(resolve(DIST, path), { recursive: true });
  writeFileSync(resolve(DIST, path, "index.html"), renderPage(template, {
    title, description: clampDesc(lead, 155), canonical: `${SITE}${path}/`,
    bodyHtml: siteWrap(body), noJs: true,
    headExtra:
      ldScript({
        "@context": "https://schema.org", "@type": "ItemList", name: h1,
        numberOfItems: inRoster.length,
        itemListElement: inRoster.map((x, i) => ({
          "@type": "ListItem", position: i + 1,
          url: `${SITE}player/${x.p.slug}/`, name: x.p.name,
        })),
      }) +
      ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: h1, item: `${SITE}${path}/` },
        ],
      }) +
      ldScript({
        "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: faq.map((it) => ({
          "@type": "Question", name: it.q,
          acceptedAnswer: { "@type": "Answer", text: it.a },
        })),
      }),
  }));
  console.log(`國際賽名單頁:/${path}/(入選 ${inRoster.length}、未參賽 ${outRoster.length})`);
  return `${SITE}${path}/`;
}

// ---- /leaders/ 台灣旅外生涯紀錄排行榜 ----
// 有了 35 位歷代前輩之後這頁才有內容:郭泰源 117 勝 vs 王建民 68 勝這種比較,
// 中文網路上沒有第二處算得出來。現役與歷代同榜(現役標記出來),因為問「台灣旅外
// 最多勝是誰」的人要的是完整答案,不是只看退役的。
// 比率項目(防禦率/打擊率)必須設門檻,否則會被一場好投的人洗榜;門檻寫在頁面上。
function leaderBoards(levelKey, label) {
  const pool = [
    ...alumni.map((p) => ({ p, c: (p.career || {})[levelKey], active: false })),
    ...data.players.map((p) => ({ p, c: (p.career || {})[levelKey], active: true })),
  ].filter((x) => x.c);
  const outs = (ip) => {
    const [a, b] = String(ip || "0").split(".");
    return (parseInt(a, 10) || 0) * 3 + (parseInt(b, 10) || 0);
  };
  // **必須依守備位置分流**:同一個欄位在投打兩種紀錄裡意思相反 ——
  // 投手的 so 是奪三振、野手的 so 是被三振;投手的 hr 是被全壘打、h 是被安打。
  // 不分流的話柯賓·卡洛爾會用「被三振 572 次」登上奪三振榜。
  const board = (title, note, pick, fmt, who, filter) => {
    const rows = pool.filter((x) => (who === "pitcher") === (x.p.role === "pitcher"))
      .filter((x) => (filter ? filter(x.c) : true))
      .map((x) => ({ ...x, v: pick(x.c) }))
      .filter((x) => x.v !== null && x.v !== undefined && x.v !== "" && Number(x.v) > 0)
      .sort((a, b) => b.v - a.v)
      .slice(0, 10);
    if (rows.length < 3) return "";   // 湊不出三個人的榜沒有意義
    const li = rows.map((r, i) =>
      `<li><span class="lb-rank">${i + 1}</span>` +
      `<a href="${BASE}player/${r.p.slug}/">${esc(r.p.name)}</a>` +
      // 台裔(海外出生)要標出來,否則榜單會被讀成「台灣出生球員的紀錄」
      (r.p.heritage ? `<span class="al-tag">台裔</span>` : r.active ? `<span class="al-tag">現役</span>` : "") +
      `<span class="lb-val">${esc(fmt(r.v, r.c))}</span></li>`).join("");
    return `<div class="lb-board"><h3>${esc(title)}</h3>` +
      (note ? `<p class="lb-note">${esc(note)}</p>` : "") +
      `<ol class="lb-list">${li}</ol></div>`;
  };
  // WAR 只有大聯盟層級算得出來(日職一軍沒有這種公開指標),所以只在 MLB 榜出現
  const warBoards = levelKey !== "MLB" ? [] : [
    board("投手：生涯 WAR", "勝場貢獻值,由逐年 WAR 相加;越高代表對球隊的整體貢獻越大。",
      (c) => c.war, (v) => `WAR ${v}`, "pitcher"),
    board("野手：生涯 WAR", "勝場貢獻值,由逐年 WAR 相加。",
      (c) => c.war, (v) => `WAR ${v}`, "batter"),
  ];
  const boards = [
    board("投手：勝場", "", (c) => c.w, (v) => `${v} 勝`, "pitcher"),
    board("投手：奪三振", "", (c) => c.so, (v) => `${v} K`, "pitcher"),
    board("投手：投球局數", "", (c) => outs(c.ip), (v, c) => `${c.ip} 局`, "pitcher"),
    board("投手：防禦率（最低 200 局）", "投球局數未達 200 局者不列入,避免少數幾場好投洗榜。",
      (c) => (outs(c.ip) >= 600 ? 1000 - parseFloat(c.era || "99") : 0),
      (v, c) => `防禦率 ${c.era}`, "pitcher"),
    board("野手：全壘打", "", (c) => c.hr, (v) => `${v} 轟`, "batter"),
    board("野手：安打", "", (c) => c.h, (v) => `${v} 安`, "batter"),
    board("野手：打點", "", (c) => c.rbi, (v) => `${v} 打點`, "batter"),
    board("野手：打擊率（最低 500 打數）", "打數未達 500 者不列入。",
      (c) => (c.ab >= 500 ? parseFloat(c.avg || "0") : 0),
      (v, c) => `打擊率 ${c.avg}`, "batter"),
    ...warBoards,
  ].filter(Boolean);
  if (!boards.length) return "";
  return `<section class="lb-section"><h2>${esc(label)}生涯紀錄</h2>` +
    `<div class="lb-grid">${boards.join("")}</div></section>`;
}

if (alumni.length) {
  const topOf = (levelKey, pick) => {
    const pool = [...alumni, ...data.players].map((p) => ({ p, c: (p.career || {})[levelKey] })).filter((x) => x.c);
    return pool.map((x) => ({ ...x, v: pick(x.c) || 0 })).sort((a, b) => b.v - a.v)[0];
  };
  const mlbW = topOf("MLB", (c) => c.w);
  const npbW = topOf("一軍", (c) => c.w);
  const npbHr = topOf("一軍", (c) => c.hr);
  const faq = padFaq([
    mlbW && { q: "台灣球員大聯盟生涯最多勝是誰?",
      a: `${mlbW.p.name},大聯盟生涯 ${mlbW.c.g} 場、${mlbW.c.w}勝${mlbW.c.l}敗、防禦率 ${mlbW.c.era}。` },
    npbW && { q: "台灣球員日職生涯最多勝是誰?",
      a: `${npbW.p.name},日職一軍生涯 ${npbW.c.g} 場、${npbW.c.w}勝${npbW.c.l}敗、防禦率 ${npbW.c.era}。` },
    npbHr && { q: "台灣球員日職生涯最多全壘打是誰?",
      a: `${npbHr.p.name},日職一軍生涯 ${npbHr.c.g} 場、${npbHr.c.hr} 支全壘打、打擊率 ${npbHr.c.avg}。` },
  ].filter(Boolean));
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">生涯紀錄排行榜</span></nav>` +
    `<h1>台灣旅外生涯紀錄排行榜</h1>` +
    `<p class="pd-intro">歷代與現役台灣旅外球員的生涯累積數據排名,涵蓋美國職棒大聯盟與日本職棒一軍。` +
    `資料為各聯盟官方紀錄的生涯合計;小聯盟、二軍成績不計入。</p>` +
    leaderBoards("MLB", "大聯盟") +
    leaderBoards("一軍", "日職一軍") +
    `<section class="faq"><h2>常見問題</h2>` +
    faq.map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`).join("") +
    `</section>` +
    `<p class="faq-more">另見:<a href="${BASE}alumni/">歷代旅外球員</a>、<a href="${BASE}mlb/">台灣大聯盟球員一覽</a>、<a href="${BASE}npb/">台灣旅日球員一覽</a></p>` +
    `</article>`;
  writeFileSync(
    (mkdirSync(resolve(DIST, "leaders"), { recursive: true }), resolve(DIST, "leaders", "index.html")),
    renderPage(template, {
      title: `台灣旅外生涯紀錄排行榜｜大聯盟與日職勝場、全壘打、三振榜｜旅外球員情報站`,
      description: `台灣旅外球員的生涯累積排名:大聯盟與日職一軍的勝場、三振、全壘打、安打、打點榜,歷代與現役同榜。${faq[0] ? faq[0].a : ""}`,
      canonical: `${SITE}leaders/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra:
        ldScript({
          "@context": "https://schema.org", "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
            { "@type": "ListItem", position: 2, name: "生涯紀錄排行榜", item: `${SITE}leaders/` },
          ],
        }) +
        ldScript({
          "@context": "https://schema.org", "@type": "FAQPage",
          mainEntity: faq.map((it) => ({
            "@type": "Question", name: it.q,
            acceptedAnswer: { "@type": "Answer", text: it.a },
          })),
        }),
    })
  );
  indexUrls.push(`${SITE}leaders/`);
  console.log("生涯紀錄排行榜:1 頁");
}

// ---- /players/ 全部球員索引(含搜尋)----
// 74 個球員頁散在首頁、/alumni/、三個聯盟索引裡,沒有一頁能一次看完並快速找人。
// 這頁按羅馬拼音 A–Z 分組(BR 的作法),並附一個純 JS 的即時篩選 —— 這頁不掛
// React(在 main.jsx 的 STATIC_PAGES 裡),所以搜尋是頁內的一小段原生 script,
// 沒有 JS 時清單仍完整可瀏覽、可爬。
function playersIndexPage() {
  const rows = [
    ...data.players.map((p) => ({
      p, kind: "現役",
      meta: [LEAGUE_LABEL[p.league], LEVEL_LABEL[p.level] || p.level, p.org].filter(Boolean).join("・"),
    })),
    ...alumni.map((p) => ({
      p, kind: "歷代",
      meta: [p.league === "npb" ? "旅日" : "旅美",
             `${p.first_year}–${p.last_year}`].filter(Boolean).join("・"),
    })),
  ].sort((a, b) => a.p.slug.localeCompare(b.p.slug));

  const groups = new Map();
  for (const r of rows) {
    const letter = (r.p.slug[0] || "#").toUpperCase();
    if (!groups.has(letter)) groups.set(letter, []);
    groups.get(letter).push(r);
  }
  const letters = [...groups.keys()].sort();
  const jump = letters.map((l) => `<a href="#g-${l}">${l}</a>`).join("");
  const sections = letters.map((l) => {
    const li = groups.get(l).map(({ p, kind, meta }) =>
      `<li data-s="${esc((p.name + " " + (p.name_en || "") + " " + p.slug + " " + meta).toLowerCase())}">` +
      `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      `<span class="al-tag">${kind}</span>` +
      `<span class="al-line">${esc(meta)}</span></li>`).join("");
    return `<section class="pi-group" id="g-${l}"><h2>${l}</h2><ul class="al-list">${li}</ul></section>`;
  }).join("");

  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">球員索引</span></nav>` +
    `<h1>台灣旅外球員索引</h1>` +
    `<p class="pd-intro">現役 ${data.players.length} 位、歷代 ${alumni.length} 位,` +
    `共 ${rows.length} 位台灣旅外球員,依羅馬拼音排序。輸入中文名、英文名或球隊即可篩選。</p>` +
    `<input id="pi-q" class="pi-search" type="search" placeholder="搜尋球員（王建民、Wang、洋基…）" autocomplete="off" />` +
    `<p class="pi-jump">${jump}</p>` +
    `<p id="pi-empty" class="empty-note" hidden>找不到符合的球員。</p>` +
    sections +
    `</article>` +
    // 這頁不掛 React,篩選用原生 script;沒有 JS 時清單仍完整可用
    `<script>(function(){var q=document.getElementById("pi-q");if(!q)return;` +
    `var items=[].slice.call(document.querySelectorAll(".pi-group li"));` +
    `var groups=[].slice.call(document.querySelectorAll(".pi-group"));` +
    `var empty=document.getElementById("pi-empty");` +
    `q.addEventListener("input",function(){var v=q.value.trim().toLowerCase();var n=0;` +
    `items.forEach(function(li){var hit=!v||li.getAttribute("data-s").indexOf(v)>=0;li.hidden=!hit;if(hit)n++;});` +
    `groups.forEach(function(g){g.hidden=![].slice.call(g.querySelectorAll("li")).some(function(li){return !li.hidden;});});` +
    `empty.hidden=n>0;});})();</script>`;
  writeFileSync(
    (mkdirSync(resolve(DIST, "players"), { recursive: true }), resolve(DIST, "players", "index.html")),
    renderPage(template, {
      title: `台灣旅外球員索引｜現役與歷代共 ${rows.length} 位球員｜旅外球員情報站`,
      description: `台灣旅外棒球員完整索引:現役 ${data.players.length} 位、歷代 ${alumni.length} 位,依羅馬拼音排序,可搜尋姓名或球隊。`,
      canonical: `${SITE}players/`,
      bodyHtml: siteWrap(body),
      noJs: true,   // 篩選是頁內的內嵌 script,不需要 bundle
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: "球員索引", item: `${SITE}players/` },
        ],
      }),
    })
  );
  console.log(`球員索引:1 頁(${rows.length} 位、${letters.length} 個字母)`);
  return `${SITE}players/`;
}

indexUrls.push(playersIndexPage());

// ---- 最新消息 /news/ ----
// **站上自己寫的消息頁**,不是外站標題的清單。每一則的來源分三種:
//   ① MLB 官方異動紀錄(transactions.json)—— DFA、下放、升上大聯盟、傷兵進出
//   ② 本站逐場資料(game_logs)—— 出賽當天的數據與近況,由 src/lib/recap.js 算
//   ③ 前兩者都推不出來的事(亞運名單、合約談判、專訪)—— 只能引用媒體原標題並
//      註明出處,不改寫別人的內文
// 收斂規則見 recap.buildFeed:同一位球員同一天只要我們寫得出來,那天的媒體報導
// 就退成出處掛名。費爾柴德遭 DFA 那天有九家媒體,這裡是一則事實 + 九個出處。
const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];


// 首頁「焦點球星」。選人邏輯在 src/lib/spotlight.js(混合制:自動排序 + spotlight.json
// 的人工置頂/排除),這裡只負責算一次並畫靜態版。
// **算一次**很重要:靜態首頁的區塊與 writeFeedJson 寫給 SPA 的 spotlight 必須是同一份,
// 否則會變成「兩邊各算一次又走鐘」—— rail 當初就是為了這個理由才改成 build 時算好的。
// memo 刻意掛在函式自己身上,不用檔案層的 let —— 靜態首頁(homeBody)在檔案前段就會
// 呼叫它,而這一段在後段,用 let 會踩到 TDZ(`Cannot access '_spotlight' before
// initialization`)。函式宣告會提升,屬性是呼叫時才寫的,所以不管誰先呼叫都安全。
// 檔首那條「純資料常數放檔首避免 TDZ」的註解記的是同一個雷。
function homeSpotlight(limit = 4) {
  if (homeSpotlight._v) return homeSpotlight._v;
  try {
    const feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 30 });
    homeSpotlight._v = pickSpotlight({
      feed, players: data.players, events, config: spotlightCfg,
      today: (data.updated_at || new Date().toISOString()).slice(0, 10),
      limit, days: 21,
    });
  } catch (e) {
    console.warn(`焦點球星算不出來,略過該區塊:${e.message}`);
    homeSpotlight._v = [];
  }
  return homeSpotlight._v;
}

// 靜態首頁的焦點球星。預渲染版是給爬蟲與不跑 JS 的讀者看的,所以一樣要有實體內容
// 與內鏈,不能只留一個空殼讓 React 掛載後才填。
function homeSpotlightBlock() {
  const items = homeSpotlight();
  if (!items.length) return "";
  const KIND_ZH = { pin: "編輯精選", event: "本站整合報導", move: "官方異動", perf: "近期表現", news: "媒體報導" };
  return `<section class="home-sp"><h2>焦點球星</h2>` +
    `<p>依本站的事件摘要、官方異動與逐場表現自動排序,編輯另有置頂。括號內是這張卡的依據。</p><ul class="sp-l">` +
    items.map((x) => {
      const label = KIND_ZH[x.kind] || "";
      const head = x.href
        ? `<a href="${BASE}${x.href}">${esc(x.name)}</a>`
        : `<b>${esc(x.name)}</b>`;
      return `<li>${head}` +
        (x.meta ? `<span class="sp-m">${esc(x.meta)}</span>` : "") +
        `<span class="sp-w">${esc(x.why)}</span>` +
        (x.sub ? `<span class="sp-sub">${esc(x.sub)}</span>` : "") +
        `<span class="sp-src">${[x.date ? fmtDateZh(x.date) : "", label, x.src].filter(Boolean).map(esc).join("・")}</span>` +
        `</li>`;
    }).join("") +
    `</ul></section>`;
}

// 首頁的「最新消息」。內容與 /news/ 同一個 buildFeed,只取最新幾則。
function homeNewsBlock(n = 6) {
  let feed = [];
  try {
    feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 30 });
  } catch {
    return "";
  }
  const rows = [];
  for (const g of feed) {
    for (const e of g.entries) {
      if (rows.length >= n) break;
      const text = e.headline || (e.quote && e.quote.title) || "";
      if (!text) continue;
      rows.push(`<li><a href="${BASE}player/${e.player.slug}/">${esc(e.player.name)}</a>` +
        `<span class="hn-d">${esc(fmtDateZh(g.date))}</span>` +
        `<span class="hn-t">${esc(text)}</span></li>`);
    }
    if (rows.length >= n) break;
  }
  if (!rows.length) return "";
  return `<section><h2><a href="${BASE}news/">最新消息</a></h2><ul class="hn">${rows.join("")}</ul>` +
    `<p class="more"><a href="${BASE}news/">看全部消息 →</a>` +
    `<a class="more2" href="${BASE}weekly/">每週戰報 →</a></p></section>`;
}

function newsPage() {
  const feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 30 });
  if (!feed.length) {
    console.log("最新消息:沒有資料,跳過這頁");
    return null;
  }

  const entryHtml = (e) => {
    const p = e.player;
    const lg = LEAGUE_ZH[p.league] || "";
    const searchable = [e.headline, e.quote && e.quote.title, p.name, ...e.sources].filter(Boolean).join(" ");
    const own = !e.quote;

    // 自家寫的標題與引用別人的標題,版面上必須分得出來 —— 引用的用引號 + 「據…報導」
    const head = own
      ? `<p class="nw-hl">${esc(e.headline)}</p>`
      : `<p class="nw-hl nw-hl-q">「${esc(e.quote.title)}」</p>`;

    const srcBits = [];
    for (const f of e.facts) srcBits.push(`來源：${esc(f.src)}`);
    if (!own) {
      const first = e.quote.source || "媒體";
      srcBits.push(`據《${esc(first)}》報導` + (e.others ? `，另 ${e.others} 則同日報導` : ""));
    }

    if (!own && e.sources.length > 1) {
      srcBits.push(`出處：${esc(e.sources.slice(0, 6).join("、"))}`);
    }

    return (
      `<li class="nw-item${own ? "" : " nw-item-q"}" data-lg="${esc(lg)}" data-s="${esc(searchable.toLowerCase())}">` +
      head +
      (e.gameLine ? `<p class="nw-game">${e.badge ? `<span class="nw-badge">${esc(e.badge)}</span>` : ""}${esc(e.gameLine)}</p>` : "") +
      (e.seasonLine ? `<p class="nw-season">本季 ${esc(e.seasonLine)}</p>` : "") +
      (e.recentForm ? `<p class="nw-form">${esc(e.recentForm)}</p>` : "") +
      `<p class="nw-meta">${srcBits.join("・")}` +

      `</p>` +
      `<a class="nw-go" href="${BASE}player/${p.slug}/">看${esc(p.name)}的完整逐場紀錄與數據 →</a>` +
      `</li>`
    );
  };

  // 事件摘要:本站讀過各家報導後,用自己的話寫的事實 + 全部出處。
  // 排在當天最前面 —— 這是那一天最重要的事,而且是整合過的版本。
  const byId = new Map(data.players.map((p) => [String(p.id), p]));
  const eventHtml = (ev) => {
    const ps = (ev.players || []).map((id) => byId.get(String(id))).filter(Boolean);
    const lgs = [...new Set(ps.map((p) => LEAGUE_ZH[p.league] || ""))].filter(Boolean);
    const who = ps.map((p) =>
      `<a class="nw-who" href="${BASE}player/${p.slug}/">${esc(p.name)}</a>`).join("");
    // 出處只列媒體名,不連出去 —— 事實是本站寫的,讀者沒有理由被送到別的網站
    const src = (ev.sources || []).map((x) => esc(x.name)).join("、");
    const searchable = [ev.title, ...(ev.body || []), ...ps.map((p) => p.name)].join(" ").toLowerCase();
    return (
      `<li class="nw-item nw-item-ev" data-lg="${esc(lgs.join(" "))}" data-s="${esc(searchable)}">` +
      `<p class="nw-tag${ev.kind === "foreign" ? " nw-tag-f" : ""}">${ev.kind === "foreign" ? "外電整理" : "整合報導"}</p>` +
      `<p class="nw-hl">${esc(ev.title)}</p>` +
      (ev.updated && ev.updated > ev.date
        ? `<p class="nw-upd">更新於 ${esc(mdZh(ev.updated))}</p>` : "") +
      (ev.body || []).map((t) => `<p class="nw-body">${esc(t)}</p>`).join("") +
      (who ? `<p class="nw-whos">相關球員：${who}</p>` : "") +
      (ev.id ? `<p class="nw-go-wrap"><a class="nw-go" href="${BASE}news/${ev.id}/">完整內容與各家報導 →</a></p>` : "") +
      (src ? `<p class="nw-meta">${ev.kind === "foreign"
        ? "本則依下列外電報導的事實整理為中文，非翻譯，文字為本站撰寫："
        : "本則由本站綜合以下報導整理，事實陳述為本站撰寫："}${src}</p>` : "") +
      `</li>`
    );
  };

  const evByDate = new Map();
  for (const ev of events) {
    if (!evByDate.has(ev.date)) evByDate.set(ev.date, []);
    evByDate.get(ev.date).push(ev);
  }
  const dates = [...new Set([...feed.map((d) => d.date), ...evByDate.keys()])].sort().reverse();
  const entriesFor = (d) => (feed.find((x) => x.date === d) || { entries: [] }).entries;

  const sections = dates.map((date) => {
    const [, m, dd] = date.split("-");
    const wd = WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()];
    const evs = (evByDate.get(date) || []).map(eventHtml).join("");
    const rest = entriesFor(date).map(entryHtml).join("");
    if (!evs && !rest) return "";
    return `<section class="nw-day"><h2 id="d-${date}">${Number(m)}月${Number(dd)}日<span class="nw-wd">週${wd}</span></h2>` +
      `<ul class="nw-list">${evs}${rest}</ul></section>`;
  }).join("");

  const all = feed.flatMap((d) => d.entries);
  const ownCount = all.filter((e) => !e.quote).length + events.length;
  const playerCount = new Set([...all.map((e) => e.player.id),
    ...events.flatMap((ev) => ev.players || [])].map(String)).size;
  const chips = ["全部", "旅美", "旅日", "旅韓"].map((c, i) =>
    `<button type="button" class="nw-chip${i ? "" : " nw-chip-on"}" data-lg="${c}">${c}</button>`).join("");

  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">最新消息</span></nav>` +
    `<h1>台灣旅外球員最新消息</h1>` +
    `<p class="pd-intro">旅外台將近期的異動與出賽整理,共 ${all.length + events.length} 則、涵蓋 ${playerCount} 位球員。` +
    `其中 ${ownCount} 則由本站撰寫 —— 依 MLB 官方異動紀錄、逐場數據,以及綜合各家報導整理的事件摘要;` +
    `另 ${all.length + events.length - ownCount} 則僅引用媒體原標題並註明出處。</p>` +
    `<div class="nw-bar"><div class="nw-chips">${chips}</div>` +
    `<input id="nw-q" class="nw-search" type="search" placeholder="搜尋球員、媒體或關鍵字" autocomplete="off" /></div>` +
    `<p id="nw-empty" class="empty-note" hidden>找不到符合的消息。</p>` +
    sections +
    `<p class="nw-note">異動事實來自 MLB Stats API 官方異動紀錄;出賽數據與近況由本站逐場資料計算。` +
    `標示「據《…》報導」者為官方資料無法取得的消息,僅引用原標題並連回原始報導,著作權屬各該媒體所有。</p>` +
    `</article>` +
    `<script>(function(){var q=document.getElementById("nw-q"),empty=document.getElementById("nw-empty");` +
    `var items=[].slice.call(document.querySelectorAll(".nw-item"));` +
    `var days=[].slice.call(document.querySelectorAll(".nw-day"));` +
    `var chips=[].slice.call(document.querySelectorAll(".nw-chip"));var lg="全部";` +
    `function apply(){var v=(q.value||"").trim().toLowerCase(),n=0;` +
    `items.forEach(function(li){var okL=lg==="全部"||li.getAttribute("data-lg").indexOf(lg)>=0;` +
    `var okQ=!v||li.getAttribute("data-s").indexOf(v)>=0;var hit=okL&&okQ;li.hidden=!hit;if(hit)n++;});` +
    `days.forEach(function(d){d.hidden=![].slice.call(d.querySelectorAll(".nw-item")).some(function(li){return !li.hidden;});});` +
    `empty.hidden=n>0;}` +
    `chips.forEach(function(c){c.addEventListener("click",function(){lg=c.getAttribute("data-lg");` +
    `chips.forEach(function(x){x.className="nw-chip"+(x===c?" nw-chip-on":"");});apply();});});` +
    `q.addEventListener("input",apply);})();</script>`;

  mkdirSync(resolve(DIST, "news"), { recursive: true });
  writeFileSync(
    resolve(DIST, "news", "index.html"),
    renderPage(template, {
      title: `台灣旅外球員最新消息｜異動、傷兵與近況整理｜旅外球員情報站`,
      description: `台灣旅外棒球員近 30 天消息:大聯盟官方異動(指定讓渡、下放、升上大聯盟、` +
        `傷兵名單)與日職、韓職台將的出賽近況,共 ${all.length} 則、${playerCount} 位球員,每日更新。`,
      canonical: `${SITE}news/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "CollectionPage",
        name: "台灣旅外球員最新消息", url: `${SITE}news/`, inLanguage: "zh-TW",
        isPartOf: { "@type": "WebSite", name: "旅外球員情報站", url: SITE },
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: "最新消息", item: `${SITE}news/` },
        ],
      }),
    })
  );
  console.log(`最新消息:1 頁(${all.length + events.length} 則,本站撰寫 ${ownCount}(含整合報導 ${events.length})、引用 ${all.length + events.length - ownCount};${playerCount} 位球員、${dates.length} 天)`);
  return `${SITE}news/`;
}

// ---- 各家報導 /media/ ----
// 手上抓到的每一則報導都在這裡,依「日期 → 主角球員」分群,只列標題、媒體與連結。
// 與 /news/ 的分工:/news/ 是本站寫的事實(讀完就知道發生什麼事),/media/ 是
// 「這件事各家怎麼報」的索引(想看原文時有地方找)。
// **這裡不放內文摘要** —— 標題是識別用的、每則都連回原文,但摘要是人家的內文,
// 一次列兩百多則等於把別人的文章片段整頁搬過來。
function mediaPage() {
  const groups = groupMedia({ players: data.players, news, days: 45 });
  if (!groups.length) {
    console.log("各家報導:沒有資料,跳過這頁");
    return null;
  }
  // /news/ 已經替某些球員/日期寫好事實 —— 在這裡當每一群的開頭,讀者不必點出去
  // 就知道那天發生什麼事。
  const feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 45 });
  const factOf = new Map();
  for (const d of feed) {
    for (const e of d.entries) {
      if (e.headline) factOf.set(`${e.player.id}|${e.date}`, e.headline);
    }
  }
  const evOf = new Map();
  for (const ev of events) {
    for (const pid of ev.players || []) {
      for (let off = -3; off <= 3; off++) {
        const k = `${pid}|${new Date(new Date(`${ev.date}T00:00:00Z`).getTime() + off * 86400000).toISOString().slice(0, 10)}`;
        if (!factOf.has(k)) factOf.set(k, ev.title);
        if (ev.id && !evOf.has(k)) evOf.set(k, ev.id);
      }
    }
  }

  const total = groups.reduce((a, d) => a + d.groups.reduce((x, g) => x + g.items.length, 0), 0);
  const outlets = new Set();
  let foreign = 0;
  for (const d of groups) for (const g of d.groups) for (const it of g.items) {
    if (it.source) outlets.add(it.source);
    if (it.lang === "en") foreign++;
  }

  const groupHtml = (g) => {
    const p = g.player;
    const lg = LEAGUE_ZH[p.league] || "";
    const fact = factOf.get(`${p.id}|${g.date}`);
    // 標題與媒體名都只是文字 —— 全站不連往外部媒體
    const li = g.items.map((it) =>
      `<li><span class="md-t">${esc(it.title)}</span>` +
      `<span class="md-src">${esc(it.source || "來源不明")}${it.lang === "en" ? '<span class="md-en">外電</span>' : ""}</span></li>`
    ).join("");
    const searchable = [p.name, ...g.items.map((i) => `${i.title} ${i.source}`)].join(" ").toLowerCase();
    return (
      `<li class="md-group" data-lg="${esc(lg)}" data-s="${esc(searchable)}">` +
      `<p class="md-head"><a class="md-who" href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      `<span class="md-n">${g.items.length} 則</span></p>` +
      (fact
        ? (evOf.has(`${p.id}|${g.date}`)
            ? `<p class="md-fact"><a href="${BASE}news/${evOf.get(`${p.id}|${g.date}`)}/">${esc(fact)} →</a></p>`
            : `<p class="md-fact">${esc(fact)}</p>`)
        : "") +
      `<ul class="md-list">${li}</ul>` +
      `</li>`
    );
  };

  const sections = groups.map((day) => {
    const [, m, dd] = day.date.split("-");
    const wd = WEEKDAY[new Date(`${day.date}T00:00:00Z`).getUTCDay()];
    return `<section class="nw-day"><h2 id="d-${day.date}">${Number(m)}月${Number(dd)}日<span class="nw-wd">週${wd}</span></h2>` +
      `<ul class="md-groups">${day.groups.map(groupHtml).join("")}</ul></section>`;
  }).join("");

  const chips = ["全部", "旅美", "旅日", "旅韓"].map((c, i) =>
    `<button type="button" class="nw-chip${i ? "" : " nw-chip-on"}" data-lg="${c}">${c}</button>`).join("");

  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">各家報導</span></nav>` +
    `<h1>台灣旅外球員各家報導</h1>` +
    `<p class="pd-intro">近 ${groups.length} 天各家媒體對旅外台將的報導索引,共 ${total} 則、${outlets.size} 家媒體` +
    `（含外電 ${foreign} 則），依日期與球員分群，記錄哪些媒體報導了什麼。` +
    `每群開頭是本站整理的事實；本頁僅列標題與媒體名，不連往外部網站。` +
    `想看整理好的消息請到<a href="${BASE}news/">最新消息</a>。</p>` +
    `<div class="nw-bar"><div class="nw-chips">${chips}</div>` +
    `<input id="nw-q" class="nw-search" type="search" placeholder="搜尋球員、媒體或關鍵字" autocomplete="off" /></div>` +
    `<p id="nw-empty" class="empty-note" hidden>找不到符合的報導。</p>` +
    sections +
    `<p class="nw-note">本頁僅列出各媒體的報導標題與媒體名稱作為出處記錄，不提供外部連結；各則標題與內容著作權屬各該媒體所有。</p>` +
    `</article>` +
    `<script>(function(){var q=document.getElementById("nw-q"),empty=document.getElementById("nw-empty");` +
    `var items=[].slice.call(document.querySelectorAll(".md-group"));` +
    `var days=[].slice.call(document.querySelectorAll(".nw-day"));` +
    `var chips=[].slice.call(document.querySelectorAll(".nw-chip"));var lg="全部";` +
    `function apply(){var v=(q.value||"").trim().toLowerCase(),n=0;` +
    `items.forEach(function(li){var okL=lg==="全部"||li.getAttribute("data-lg").indexOf(lg)>=0;` +
    `var okQ=!v||li.getAttribute("data-s").indexOf(v)>=0;var hit=okL&&okQ;li.hidden=!hit;if(hit)n++;});` +
    `days.forEach(function(d){d.hidden=![].slice.call(d.querySelectorAll(".md-group")).some(function(li){return !li.hidden;});});` +
    `empty.hidden=n>0;}` +
    `chips.forEach(function(c){c.addEventListener("click",function(){lg=c.getAttribute("data-lg");` +
    `chips.forEach(function(x){x.className="nw-chip"+(x===c?" nw-chip-on":"");});apply();});});` +
    `q.addEventListener("input",apply);})();</script>`;

  mkdirSync(resolve(DIST, "media"), { recursive: true });
  writeFileSync(
    resolve(DIST, "media", "index.html"),
    renderPage(template, {
      title: `台灣旅外球員各家報導彙整｜${outlets.size} 家媒體 ${total} 則｜旅外球員情報站`,
      description: `台灣旅外棒球員近 ${groups.length} 天的媒體報導索引，共 ${total} 則、${outlets.size} 家媒體（含外電 ${foreign} 則），依日期與球員分群，每群附本站整理的事實。`,
      canonical: `${SITE}media/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "CollectionPage",
        name: "台灣旅外球員各家報導", url: `${SITE}media/`, inLanguage: "zh-TW",
        isPartOf: { "@type": "WebSite", name: "旅外球員情報站", url: SITE },
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: "各家報導", item: `${SITE}media/` },
        ],
      }),
    })
  );
  console.log(`各家報導:1 頁(${total} 則、${outlets.size} 家媒體、外電 ${foreign} 則、${groups.length} 天、${groups.reduce((a, d) => a + d.groups.length, 0)} 群)`);
  return `${SITE}media/`;
}

const mediaUrl = mediaPage();
if (mediaUrl) indexUrls.push(mediaUrl);

// ---- 每則消息的獨立頁 /news/{id}/ ----
// **一件事一頁,不是一篇報導一頁。** 一篇報導一頁的話,那個頁面的實質內容只有
// 「別人的標題 + 一個連往別人網站的連結」—— 274 個那種頁是薄頁/橋接頁,而站上
// 表現頁已經因為同樣理由把 164 頁設成 noindex,GSC 也顯示 308 頁裡只有 37 頁有
// 曝光,瓶頸是檢索預算不是頁數。
// 事件頁不一樣:實質內容是本站寫的事實 + 本站的數據 + 各家報導索引,是真的有東西
// 的頁面,而且數量跟著實際發生的事走。
function eventPages() {
  if (!events.length) return [];
  const byId = new Map(data.players.map((p) => [String(p.id), p]));
  const titleOf = new Map(news.map((n) => [n.url, n]));
  const urls = [];
  let skipped = 0;

  for (const ev of events) {
    if (!ev.id) continue;
    const ps = (ev.players || []).map((id) => byId.get(String(id))).filter(Boolean);
    const foreign = ev.kind === "foreign";

    // 相關球員:給的是本站的數據,不是連出去 —— 讀者在這一頁就看得到他現在打得如何
    const playerCards = ps.map((p) => {
      const form = recentForm(p);
      return `<a class="ev-p" href="${BASE}player/${p.slug}/">` +
        `<span class="ev-p-n">${esc(p.name)}</span>` +
        `<span class="ev-p-m">${esc([LEAGUE_ZH[p.league] || "", LEVEL_LABEL[p.level] || p.level, p.org].filter(Boolean).join("・"))}</span>` +
        `<span class="ev-p-s">${esc(seasonLine(p))}</span>` +
        (form ? `<span class="ev-p-f">${esc(form)}</span>` : "") +
        `</a>`;
    }).join("");

    const srcRows = (ev.sources || []).map((x) => {
      const hit = titleOf.get(x.url);
      return `<li><span class="md-t">${esc(hit ? hit.title : x.name)}</span>` +
        `<span class="md-src">${esc(x.name)}${hit && hit.lang === "en" ? '<span class="md-en">外電</span>' : ""}</span></li>`;
    }).join("");

    const [, m, dd] = ev.date.split("-");
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}news/">最新消息</a><span class="crumb-sep">›</span>` +
      `<span class="crumb-cur">${esc(ev.title)}</span></nav>` +
      `<p class="nw-tag${foreign ? " nw-tag-f" : ""}">${foreign ? "外電整理" : "整合報導"}</p>` +
      `<h1>${esc(ev.title)}</h1>` +
      `<p class="ev-date">${Number(m)} 月 ${Number(dd)} 日` +
        (ev.updated && ev.updated > ev.date ? `<span class="ev-upd">・更新於 ${esc(mdZh(ev.updated))}</span>` : "") +
        `</p>` +
      (ev.body || []).map((t) => `<p class="ev-body">${esc(t)}</p>`).join("") +
      (playerCards ? `<h2>相關球員</h2><div class="ev-ps">${playerCards}</div>` : "") +
      (srcRows
        ? `<h2>各家報導（${(ev.sources || []).length} 則）</h2>` +
          `<p class="ev-note">${foreign
            ? "本頁的事實陳述由本站依下列外電報導整理為中文，非翻譯；此處僅記錄出處，各則標題與內容著作權屬原媒體所有。"
            : "本頁的事實陳述由本站綜合下列報導撰寫；此處僅記錄出處，各則標題與內容著作權屬原媒體所有。"}</p>` +
          `<ul class="md-list">${srcRows}</ul>`
        : "") +
      `<p class="related-more"><a href="${BASE}news/">回到最新消息 →</a>` +
      `<a class="related-more2" href="${BASE}media/">看各家報導總覽 →</a></p>` +
      `</article>`;

    const desc = clampDesc((ev.body || [])[0] || ev.title, 150);
    // 只寫了一句的事件先不進索引 —— 站上的表現頁早就是這個規矩(164 頁 noindex),
    // 薄頁進索引只會稀釋本來就不夠用的檢索預算(GSC:308 頁只有 37 頁有曝光)。
    // 門檻 75 字是照實際分佈抓的:單段的存根是 36、64 字,寫成兩段的從 79 起跳。
    // 頁面仍然存在、仍可從 /news/ 點進去,補厚了下次 build 就會自動收錄。
    const thin = (ev.body || []).join("").length < 75;
    mkdirSync(resolve(DIST, "news", ev.id), { recursive: true });
    writeFileSync(
      resolve(DIST, "news", ev.id, "index.html"),
      renderPage(template, {
        title: `${ev.title}｜旅外球員情報站`,
        description: desc,
        canonical: `${SITE}news/${ev.id}/`,
        bodyHtml: siteWrap(body),
        noJs: true,
        headExtra: (thin ? `<meta name="robots" content="noindex,follow" />\n    ` : "") + ldScript({
          "@context": "https://schema.org", "@type": "Article",
          headline: ev.title, description: desc, inLanguage: "zh-TW",
          datePublished: ev.date, dateModified: ev.updated || ev.date,
          url: `${SITE}news/${ev.id}/`,
          author: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
          publisher: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
          about: ps.map((p) => ({ "@type": "Person", name: p.name, url: `${SITE}player/${p.slug}/` })),
        }) + ldScript({
          "@context": "https://schema.org", "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
            { "@type": "ListItem", position: 2, name: "最新消息", item: `${SITE}news/` },
            { "@type": "ListItem", position: 3, name: ev.title, item: `${SITE}news/${ev.id}/` },
          ],
        }),
      })
    );
    if (!thin) urls.push(`${SITE}news/${ev.id}/`);
    else skipped++;
  }
  console.log(`消息獨立頁:${urls.length + skipped} 頁(一件事一頁;收錄 ${urls.length}、內容過短 noindex ${skipped})`);
  return urls;
}

// scripts/events.json 是人工維護的原始檔,不在 public/ 底下;SPA 需要它才能在
// 球員頁顯示同一份「相關消息」,所以 build 時輸出一份精簡版到 dist/data/。
// (public/ 已由 vite 複製到 dist/,這裡直接補寫一個檔。)
mkdirSync(resolve(DIST, "data"), { recursive: true });
writeFileSync(
  resolve(DIST, "data", "events.json"),
  JSON.stringify({
    updated_at: data.updated_at,
    events: events.filter((e) => e.id).map((e) => ({
      id: e.id, date: e.date, title: e.title,
      players: (e.players || []).map(String),
      ...(e.kind ? { kind: e.kind } : {}),
      ...(e.updated ? { updated: e.updated } : {}),
    })),
  })
);
console.log(`事件索引:dist/data/events.json(${events.filter((e) => e.id).length} 則,供 SPA 球員頁使用)`);

// SPA 用的精簡消息檔。首頁原本為了側欄 10 則輪播就要下載整份 news.json ——
// 那個檔隨報導累積長到 222KB(gzip 65KB),而輪播只需要十幾筆已經整理好的字串。
// 這裡把 buildFeed 的結果攤平成輕量版,順便讓 SPA 與靜態頁的文字保證一致
// (原本兩邊各跑一次 buildFeed,是另一組會走鐘的重複邏輯)。
function writeFeedJson() {
  const feed = buildFeed({ players: data.players, transactions, moves: data.moves || [], news, events, days: 30 });
  const byId = new Map(data.players.map((p) => [String(p.id), p]));
  const rail = [];
  const quotes = [];
  for (const day of feed) {
    for (const e of day.entries) {
      const p = byId.get(String(e.player.id));
      if (!p) continue;
      rail.push({
        d: e.date, s: p.slug, lg: p.league,
        t: e.quote ? `「${e.quote.title}」` : e.headline,
        q: e.quote ? 1 : 0,
        n: e.recentForm || e.seasonLine || "",
        src: e.facts.length ? e.facts[0].src
          : e.quote ? `據《${e.quote.source || "媒體"}》報導`
          : "本站逐場紀錄",
      });
      if (e.quote) {
        quotes.push({ id: String(e.player.id), date: e.date, title: e.quote.title, source: e.quote.source || "" });
      }
    }
  }
  // 首頁「下一個旅外台將」用的精簡版尚未旅外名單(完整版只在 /prospects/ 靜態頁)
  const prosp = prospects && prospects.active
    ? {
        updated: prospects.updated || "",
        statuses: (prospects.statuses || []).map((g) => ({ key: g.key, label: g.label })),
        players: (prospects.players || []).map((x) => ({
          name: x.name, team: x.team, pos: x.pos, status: x.status || null,
          club: ((x.measured || []).find(([k]) => k === "簽約球團") || [])[1] || "",
          note: x.note || "",
        })),
      }
    : null;
  // 主站專文清單也掛在 feed.json 裡,SPA 首頁不必為一塊導流區塊再多一次 fetch,
  // 而且與靜態首頁讀的是同一份資料,文字保證一致(同 rail 的理由)。
  writeFileSync(resolve(DIST, "data", "feed.json"),
    JSON.stringify({ updated_at: data.updated_at, rail: rail.slice(0, 60), quotes, prospects: prosp,
      spotlight: homeSpotlight(), contracts: Object.keys(contracts.players || {}), articles: homeArticles }));
  const kb = statSync(resolve(DIST, "data", "feed.json")).size / 1024;
  console.log(`SPA 消息檔:dist/data/feed.json(${Math.min(rail.length, 60)} 則輪播 + ${quotes.length} 則引用` +
    ` + ${homeSpotlight().length} 張焦點球星 + ${homeArticles.length} 組主站專文,整份 ${kb.toFixed(0)} KB)`);
}
writeFeedJson();

const newsUrl = newsPage();
for (const u of eventPages()) indexUrls.push(u);
// asiadPage 用到 LEAGUE_ZH / mdZh,兩者都是後面才宣告的 const(TDZ),所以在這裡才呼叫
const asiadUrl = asiadPage();
if (asiadUrl) indexUrls.push(asiadUrl);

if (newsUrl) indexUrls.push(newsUrl);

// ---- 每週戰報 /weekly/ 與 /weekly/{YYYY-Www}/ ----
// 每一週一個獨立網址。資料**不從活檔即時算**,而是讀 public/data/weekly.json:
// news.json 只留 45 天、逐場紀錄每人只留 60 場,從活檔算的話同一個網址三個月後
// 會算出空白頁 —— 那正是 ~290 個「最新表現」頁變成 404 的原因。封存邏輯見
// scripts/build_weekly.mjs。
// 內容邊界與 /news/ 同一條:本站算得出來的出賽與異動 + 人工寫的事件摘要 +
// 推不出來的只記標題與媒體名。全站零外媒連結,這裡不開例外;也不做自動摘要
// (改寫別人的內文就是 Google 明講的 scaled content abuse)。
function weeklyPages() {
  let arch = null;
  try {
    arch = JSON.parse(readFileSync(resolve(ROOT, "public/data/weekly.json"), "utf-8"));
  } catch {
    console.log("每週戰報:還沒有 public/data/weekly.json,跳過(先跑 build_weekly.mjs)");
    return [];
  }
  // partial:逐場紀錄被 60 場上限截掉的週,場數會少算。頁面上的場數是事實陳述,
  // 算不準就不出頁 —— 資料仍留在 weekly.json 裡,日後要改決定看得到。
  const weeks = (arch.weeks || []).filter((w) => !w.partial);
  if (!weeks.length) return [];

  // 收錄門檻:事件摘要權重 3 —— 休賽季算得出來的出賽是 0,那幾週的價值全在人寫的
  // 事件上。沒過門檻的仍然出頁、仍可從索引點進去,只是 noindex,follow,與消息
  // 獨立頁、表現頁同一個規矩;補厚了下次 build 自動收錄。
  const score = (w) => w.counts.players + w.counts.moves + w.counts.events * 3;
  const INDEX_MIN = 10;

  const wkNo = (key) => Number(key.split("-W")[1]);
  const range = (w) => `${fmtDateZh(w.start)}–${fmtDateZh(w.end)}`;
  const lgOf = (x) => LEAGUE_ZH[x.lg] || "";

  const overview = (w) => {
    const by = new Map();
    for (const l of w.lines) by.set(lgOf(l), (by.get(lgOf(l)) || 0) + 1);
    const bits = [];
    if (w.counts.players) {
      bits.push(`${w.counts.players} 位球員出賽 ${w.counts.games} 場`);
      const seg = ["旅美", "旅日", "旅韓"].filter((k) => by.get(k)).map((k) => `${k} ${by.get(k)} 人`);
      if (seg.length > 1) bits.push(seg.join("、"));
    }
    if (w.counts.moves) bits.push(`異動 ${w.counts.moves} 則`);
    if (w.counts.events) bits.push(`整合報導 ${w.counts.events} 則`);
    if (w.counts.quotes) bits.push(`媒體報導 ${w.counts.quotes} 則`);
    return bits.join("、");
  };

  const playerHtml = (l) => {
    const meta = [LEAGUE_ZH[l.lg] || "", LEVEL_LABEL[l.lv] || l.lv, l.team].filter(Boolean).join("・");
    const games = l.games.map((g) =>
      `<li><span class="wk-g-d">${esc(fmtDateZh(g.d))}</span>` +
      (g.post ? `<span class="post-tag post-tag-sm">季後</span>` : "") +
      (g.badge ? `<span class="wk-badge">${esc(g.badge)}</span>` : "") +
      `<span class="wk-g-l">${esc(g.line)}</span>` +
      (g.opp ? `<span class="wk-g-o">${g.home ? "主" : "客"}場 對${esc(g.opp)}</span>` : "") +
      `</li>`).join("");
    return `<div class="wk-p">` +
      `<p class="wk-p-h"><a href="${BASE}player/${l.slug}/">${esc(l.name)}</a>` +
      `<span class="wk-p-m">${esc(meta)}</span></p>` +
      `<p class="wk-p-s">本週 ${esc(l.stat)}</p>` +
      `<ul class="wk-g">${games}</ul></div>`;
  };

  const eventHtml = (e) => {
    const who = (e.players || []).map((p) =>
      `<a class="nw-who" href="${BASE}player/${p.slug}/">${esc(p.name)}</a>`).join("");
    return `<li class="wk-ev">` +
      `<p class="nw-tag${e.kind === "foreign" ? " nw-tag-f" : ""}">${e.kind === "foreign" ? "外電整理" : "整合報導"}` +
      `<span class="wk-ev-d">${esc(fmtDateZh(e.d))}</span></p>` +
      `<p class="wk-ev-t">${esc(e.title)}</p>` +
      (e.body || []).slice(0, 2).map((t) => `<p class="wk-ev-b">${esc(t)}</p>`).join("") +
      (who ? `<p class="nw-whos">相關球員：${who}</p>` : "") +
      (e.id ? `<p class="nw-go-wrap"><a class="nw-go" href="${BASE}news/${e.id}/">完整內容與各家報導 →</a></p>` : "") +
      ((e.sources || []).length ? `<p class="wk-src">出處：${esc(e.sources.join("、"))}</p>` : "") +
      `</li>`;
  };

  const urls = [];
  let noidx = 0;

  weeks.forEach((w, i) => {
    const older = weeks[i + 1];
    const newer = weeks[i - 1];
    const indexable = score(w) >= INDEX_MIN;

    // 出賽依聯盟分段:讀者找的是「旅日台將這週打得怎樣」,混在一起看不出來
    const sections = ["旅美", "旅日", "旅韓"].map((k) => {
      const rows = w.lines.filter((l) => lgOf(l) === k);
      if (!rows.length) return "";
      return `<h3 class="wk-lg">${k}（${rows.length} 人）</h3>` + rows.map(playerHtml).join("");
    }).join("");

    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}weekly/">每週戰報</a><span class="crumb-sep">›</span>` +
      `<span class="crumb-cur">${esc(range(w))}</span></nav>` +
      `<h1>台灣旅外球員戰報｜${esc(range(w))}</h1>` +
      `<p class="pd-intro">${esc(w.start.slice(0, 4))} 年第 ${wkNo(w.week)} 週（${esc(w.start)} 至 ${esc(w.end)}）` +
      (overview(w) ? `：${esc(overview(w))}。` : "：本週沒有出賽紀錄。") + `</p>` +
      (w.events.length
        ? `<h2>本週整合報導</h2><ul class="wk-evs">${w.events.map(eventHtml).join("")}</ul>` : "") +
      (w.moves.length
        ? `<h2>本週異動</h2><ul class="wk-mv">${w.moves.map((m) =>
            `<li><span class="wk-g-d">${esc(fmtDateZh(m.d))}</span>` +
            `<a href="${BASE}player/${m.slug}/">${esc(m.name)}</a>` +
            `<span class="wk-mv-t">${esc(m.text)}</span>` +
            `<span class="wk-src">${esc(m.src)}</span></li>`).join("")}</ul>` : "") +
      (sections ? `<h2>本週出賽與數據</h2>${sections}` : "") +
      (w.quotes.length
        ? `<h2>本週各家報導（${w.quotes.length} 則）</h2>` +
          `<p class="wk-note">以下是官方資料與逐場紀錄都推不出來的消息，僅列媒體原標題與出處，` +
          `不轉載內文；著作權屬各該媒體所有。</p>` +
          `<ul class="wk-q">${w.quotes.slice(0, 60).map((q) =>
            `<li><span class="wk-q-d">${esc(fmtDateZh(q.d))}</span>` +
            `<a class="wk-q-n" href="${BASE}player/${q.slug}/">${esc(q.name)}</a>` +
            `<span class="wk-q-t">「${esc(q.title)}」</span>` +
            `<span class="wk-q-s">${esc(q.source ? `《${q.source}》` : "")}` +
            `${q.others ? `，另 ${q.others} 則同日報導` : ""}</span></li>`).join("")}</ul>` : "") +
      `<nav class="wk-nav">` +
      (older ? `<a class="wk-nav-p" href="${BASE}weekly/${older.week}/">← 上一週 ${esc(range(older))}</a>` : "") +
      (newer ? `<a class="wk-nav-n" href="${BASE}weekly/${newer.week}/">下一週 ${esc(range(newer))} →</a>` : "") +
      `</nav>` +
      `<p class="wk-foot">出賽數據由本站逐場紀錄計算（來源：MLB Stats API、npb.jp、KBO 官方）；` +
      `異動事實來自 MLB 官方異動紀錄，日職、韓職的一二軍升降由本站依出賽層級判定。` +
      `整合報導為本站讀過各家報導後自行撰寫的事實陳述，不是翻譯或改寫。` +
      `本頁${w.frozen ? "已於當週結束後封存" : "仍在更新"}，數字為當週結算值。</p>` +
      `<p class="related-more"><a href="${BASE}weekly/">看所有週次 →</a>` +
      `<a class="related-more2" href="${BASE}news/">看最新消息 →</a></p>` +
      `</article>`;

    const desc = `${w.start.slice(0, 4)} 年第 ${wkNo(w.week)} 週（${range(w)}）台灣旅外棒球員戰報：` +
      (overview(w) || "本週無出賽紀錄") + "；逐場數據、層級異動與各家報導彙整。";

    mkdirSync(resolve(DIST, "weekly", w.week), { recursive: true });
    writeFileSync(
      resolve(DIST, "weekly", w.week, "index.html"),
      renderPage(template, {
        title: `台灣旅外球員戰報 ${range(w)}｜` +
          `${w.counts.players ? `${w.counts.players} 人出賽 ${w.counts.games} 場` : "異動與消息彙整"}｜旅外球員情報站`,
        description: clampDesc(desc, 155),
        canonical: `${SITE}weekly/${w.week}/`,
        bodyHtml: siteWrap(body),
        noJs: true,
        headExtra: (indexable ? "" : `<meta name="robots" content="noindex,follow" />\n    `) + ldScript({
          "@context": "https://schema.org", "@type": "Article",
          headline: `台灣旅外球員戰報 ${range(w)}`,
          description: clampDesc(desc, 155), inLanguage: "zh-TW",
          datePublished: w.end, dateModified: w.built,
          url: `${SITE}weekly/${w.week}/`,
          author: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
          publisher: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
          about: w.lines.slice(0, 20).map((l) => ({
            "@type": "Person", name: l.name, url: `${SITE}player/${l.slug}/`,
          })),
        }) + ldScript({
          "@context": "https://schema.org", "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
            { "@type": "ListItem", position: 2, name: "每週戰報", item: `${SITE}weekly/` },
            { "@type": "ListItem", position: 3, name: range(w), item: `${SITE}weekly/${w.week}/` },
          ],
        }),
      })
    );
    if (indexable) urls.push([`${SITE}weekly/${w.week}/`, w.built]);
    else noidx++;
  });

  // 索引頁:依月份分段,一週一行
  const byMonth = new Map();
  for (const w of weeks) {
    const k = w.end.slice(0, 7);
    if (!byMonth.has(k)) byMonth.set(k, []);
    byMonth.get(k).push(w);
  }
  const monthHtml = [...byMonth.entries()].map(([k, ws]) => {
    const [y, m] = k.split("-");
    return `<h2 class="wk-m">${Number(y)} 年 ${Number(m)} 月</h2>` +
      `<ul class="wk-list">${ws.map((w) =>
        `<li><a class="wk-row" href="${BASE}weekly/${w.week}/">` +
        `<span class="wk-row-d">${esc(range(w))}</span>` +
        `<span class="wk-row-s">${esc(overview(w) || "無出賽紀錄")}</span></a></li>`).join("")}</ul>`;
  }).join("");

  const totG = weeks.reduce((a, w) => a + w.counts.games, 0);
  const idxBody =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">每週戰報</span></nav>` +
    `<h1>台灣旅外球員每週戰報</h1>` +
    `<p class="pd-intro">一週一篇，把台灣旅外球員那七天的出賽逐場、週累積數據、` +
    `層級異動與各家報導整理在同一頁，每一週各有獨立網址可以回頭查。` +
    `目前共 ${weeks.length} 週、${totG} 場出賽紀錄。</p>` +
    `<p class="wk-latest"><a class="wk-latest-a" href="${BASE}weekly/${weeks[0].week}/">` +
    `最新一週：${esc(range(weeks[0]))} →</a></p>` +
    monthHtml +
    `<p class="wk-foot">出賽數據由本站逐場紀錄計算（來源：MLB Stats API、npb.jp、KBO 官方），` +
    `每日自動更新；一週結束 ${arch.settle_days || 3} 天後封存，之後數字不再變動。` +
    `${arch.complete_from
      ? `逐場紀錄完整涵蓋 ${arch.complete_from} 之後的週次，更早的週因資料保留上限不足以結算，不另開頁。` : ""}</p>` +
    `<p class="related-more"><a href="${BASE}news/">看最新消息 →</a>` +
    `<a class="related-more2" href="${BASE}media/">看各家報導總覽 →</a></p>` +
    `</article>`;

  mkdirSync(resolve(DIST, "weekly"), { recursive: true });
  writeFileSync(
    resolve(DIST, "weekly", "index.html"),
    renderPage(template, {
      title: `台灣旅外球員每週戰報｜每週出賽、異動與數據彙整｜旅外球員情報站`,
      description: `台灣旅外棒球員每週戰報:每週出賽逐場、週累積數據、升降與異動,` +
        `以及各家報導彙整,共 ${weeks.length} 週、${totG} 場出賽紀錄,每週一篇獨立頁面。`,
      canonical: `${SITE}weekly/`,
      bodyHtml: siteWrap(idxBody),
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "CollectionPage",
        name: "台灣旅外球員每週戰報", url: `${SITE}weekly/`, inLanguage: "zh-TW",
        isPartOf: { "@type": "WebSite", name: "旅外球員情報站", url: SITE },
        hasPart: weeks.slice(0, 20).map((w) => ({
          "@type": "Article", headline: `台灣旅外球員戰報 ${range(w)}`,
          url: `${SITE}weekly/${w.week}/`, datePublished: w.end,
        })),
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: "每週戰報", item: `${SITE}weekly/` },
        ],
      }),
    })
  );
  console.log(`每週戰報:${weeks.length + 1} 頁(索引 1 + 週頁 ${weeks.length};收錄 ${urls.length}、` +
    `內容過薄 noindex ${noidx};另有 ${(arch.weeks || []).length - weeks.length} 週因逐場紀錄不完整未出頁)`);
  return [[`${SITE}weekly/`, weeks[0].built], ...urls];
}
const weeklyUrls = weeklyPages();

// ---- 球季總結頁的素材 ----
// scripts/season_review.json 指定哪些球員×年份要從「逐場紀錄頁」升級成「球季總結」
// (reviews 在檔案上方載入 —— 球員頁比這裡早渲染)。
// 刻意不全部自動產:162 個球季頁 Google 全部「已找到但未建立索引」(內容太薄),
// 再自動灌一批當季頁只會繼續稀釋檢索預算。有故事可講的球季才開一頁。
const reviewOf = (slug, year) => reviews.find((r) => r.slug === slug && String(r.year) === String(year));

// 台灣出生野手的大聯盟單季紀錄。**投手不能混進來** —— 投手的 hr/h 是被全壘打與
// 被安打,意思相反(/leaders/ 踩過這個坑,柯賓·卡洛爾差點以「被三振 572 次」登上
// 奪三振榜)。台裔(卡洛爾、費爾柴德)也要排除,否則這張表會被讀成「台灣出生球員
// 的紀錄」卻混了海外出生的人。
const RECORD_CATS = [
  ["hr", "全壘打"], ["h", "安打"], ["rbi", "打點"],
  ["r", "得分"], ["g", "出賽"], ["bb", "保送"], ["sb", "盜壘"],
];
function mlbBatterSeasons() {
  const out = [];
  const push = (p, year, st) => {
    if (!st || !st.ab || p.role === "pitcher" || p.heritage) return;
    out.push({ name: p.name, slug: p.slug, year: Number(year), st });
  };
  for (const p of data.players) {
    if ((p.season_stats || {}).MLB) push(p, season, p.season_stats.MLB);
    for (const [y, s] of Object.entries(p.prev_season || {})) if (s.MLB) push(p, y, s.MLB);
  }
  for (const p of alumni) {
    for (const [y, s] of Object.entries(p.prev_season || {})) if (s.MLB) push(p, y, s.MLB);
  }
  return out;
}
// 這位球員這一季在哪些項目是台灣球員的單季之最,以及原本的紀錄是誰
function recordsHeldBy(name, year, seasons) {
  const held = [];
  for (const [key, label] of RECORD_CATS) {
    const ranked = [...seasons].sort((a, b) => (b.st[key] || 0) - (a.st[key] || 0));
    const top = ranked[0];
    if (!top || top.name !== name || Number(top.year) !== Number(year)) continue;
    const prev = ranked.find((r) => r.name !== name || Number(r.year) !== Number(year));
    held.push({ label, value: top.st[key] || 0, prev });
  }
  return held;
}

// 球季總結頁的各段。全部由資料算出來,文案只有 season_review.json 裡人寫的導言與
// 關鍵時刻;紀錄比較、月份走勢、全壘打清單都是算的,不編造。
function reviewSections(p, year, rv, lv, st, byLevel) {
  const out = [];
  const isP = p.role === "pitcher";
  const games = (byLevel[lv] || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));

  // ── 創下的紀錄
  const held = isP || p.heritage ? [] : recordsHeldBy(p.name, year, mlbBatterSeasons());
  if (held.length) {
    // 原紀錄保持者要連過去 —— 這頁提到張育成九次卻一次都沒連他,
    // 而歷代球員頁正是休季期唯一還有搜尋需求的一批頁
    const rows = held.map((r) => {
      const key = RECORD_CATS.find((c) => c[1] === r.label)[0];
      const who = r.prev
        ? (r.prev.slug
            ? `<a href="${BASE}player/${r.prev.slug}/">${esc(r.prev.name)}</a>`
            : esc(r.prev.name)) + ` ${r.prev.year} 年 ${r.prev.st[key] || 0}`
        : "—";
      return `<tr><td>${esc(r.label)}</td><td class="num">${r.value}</td><td>${who}</td></tr>`;
    }).join("");
    out.push(
      `<h2>改寫的台灣球員紀錄（${held.length} 項）</h2>` +
      `<p class="rv-note">與歷代台灣出生球員的大聯盟單季成績比較。投手不列入(投手的安打、全壘打欄位是被打安打與被轟,意思相反);` +
      `海外出生的台裔球員另計,不混在同一張表。</p>` +
      `<div class="table-scroll"><table class="stat-table"><thead><tr>` +
      `<th>項目</th><th>${year} 年</th><th>原紀錄</th></tr></thead><tbody>${rows}</tbody></table></div>`
    );
  }

  // ── 最終成績(主層級 + 進階)
  // **投手要另一組欄位** —— 投手的 h/hr/so 是被安打、被全壘打、奪三振,
  // 跟野手同名但意思相反,照野手的欄位寫會變成「全壘打 10」這種假數字。
  if (st) {
    const adv = st.adv || {};
    const cells = (isP
      ? [["出賽", st.g], ["先發", st.gs], ["局數", st.ip], ["勝", st.w], ["敗", st.l],
         ["被安打", st.h], ["三振", st.so], ["四壞", st.bb], ["防禦率", st.era], ["WHIP", st.whip]]
      : [["出賽", st.g], ["打數", st.ab], ["安打", st.h], ["全壘打", st.hr], ["打點", st.rbi],
         ["得分", st.r], ["保送", st.bb], ["三振", st.so], ["打擊率", st.avg], ["OPS", st.ops]]
    ).filter(([, v]) => v != null);
    out.push(
      `<h2>${esc(LEVEL_LABEL[lv] || lv)}最終成績</h2>` +
      `<div class="table-scroll"><table class="stat-table"><thead><tr>` +
      cells.map(([k]) => `<th>${esc(k)}</th>`).join("") + `</tr></thead><tbody><tr>` +
      cells.map(([, v]) => `<td class="num">${esc(String(v))}</td>`).join("") + `</tr></tbody></table></div>` +
      ((isP ? (adv.fip != null || adv.eraMinus != null || adv.war != null)
            : (adv.wrcPlus != null || adv.war != null))
        ? `<p class="rv-adv">進階數據:` +
          (isP
            ? [adv.fip != null ? `FIP ${adv.fip}` : "",
               adv.eraMinus != null ? `ERA- ${adv.eraMinus}（100 為聯盟平均,越低越好）` : "",
               adv.war != null ? `WAR ${adv.war}` : ""]
            : [adv.wrcPlus != null ? `wRC+ ${adv.wrcPlus}（100 為聯盟平均）` : "",
               adv.woba != null ? `wOBA ${adv.woba}` : "",
               adv.war != null ? `WAR ${adv.war}` : ""]
          ).filter(Boolean).join("、") + `。</p>`
        : "")
    );
  }

  // ── 逐月走勢
  const ipOuts = (ip) => {
    const [w, f] = String(ip ?? "0").split(".");
    return (Number(w) || 0) * 3 + (Number(f) || 0);
  };
  const byMonth = new Map();
  for (const g of games) {
    const m = g.date.slice(0, 7);
    const a = byMonth.get(m) || { g: 0, ab: 0, h: 0, hr: 0, rbi: 0, outs: 0, so: 0, er: 0 };
    a.g++;
    if (isP) { a.outs += ipOuts(g.ip); a.so += g.so || 0; a.er += (g.er ?? g.r) || 0; }
    else { a.ab += g.ab || 0; a.h += g.h || 0; a.hr += g.hr || 0; a.rbi += g.rbi || 0; }
    byMonth.set(m, a);
  }
  if (byMonth.size > 1) {
    const head = isP
      ? ["月份", "出賽", "局數", "三振", "自責分", "防禦率"]
      : ["月份", "出賽", "打數", "安打", "轟", "打點", "打擊率"];
    const rows = [...byMonth.entries()].map(([m, a]) => {
      const cells = isP
        ? [a.g, `${Math.floor(a.outs / 3)}.${a.outs % 3}`, a.so, a.er,
           a.outs ? ((a.er * 27) / a.outs).toFixed(2) : "—"]
        : [a.g, a.ab, a.h, a.hr, a.rbi, a.ab ? (a.h / a.ab).toFixed(3).replace(/^0/, "") : "—"];
      return `<tr><td>${Number(m.slice(5))} 月</td>` +
        cells.map((c) => `<td class="num">${esc(String(c))}</td>`).join("") + `</tr>`;
    }).join("");
    out.push(
      `<h2>逐月走勢</h2>` +
      `<div class="table-scroll"><table class="stat-table"><thead><tr>` +
      head.map((h) => `<th>${h}</th>`).join("") +
      `</tr></thead><tbody>${rows}</tbody></table></div>`
    );
  }

  // ── 全壘打清單
  const hrs = isP ? [] : games.filter((g) => (g.hr || 0) > 0);
  if (hrs.length) {
    let n = 0;
    const li = hrs.map((g) => {
      const from = n + 1; n += g.hr;
      const label = g.hr > 1 ? `第 ${from}–${n} 號` : `第 ${n} 號`;
      return `<li><span class="rv-hr-n">${label}</span>` +
        `<span class="rv-hr-d">${esc(fmtDateZh(g.date))}</span>` +
        `<span class="rv-hr-o">${g.opponent ? `對${esc(g.opponent)}` : ""}</span></li>`;
    }).join("");
    out.push(`<h2>本季 ${n} 支全壘打</h2><ol class="rv-hrs">${li}</ol>`);
  }

  // ── 關鍵時刻(人寫的,對得上逐場資料)
  if ((rv.moments || []).length) {
    out.push(`<h2>關鍵時刻</h2><ul class="rv-moments">` +
      rv.moments.map((m) =>
        `<li><span class="rv-m-d">${esc(fmtDateZh(m.date))}</span>` +
        `<span class="rv-m-t">${esc(m.text)}</span></li>`).join("") + `</ul>`);
  }
  return out.join("");
}

function reviewFaq(p, year, rv, lv, st) {
  const isP = p.role === "pitcher";
  // 紀錄比較只對台灣出生的野手成立(投手另一套欄位、台裔另計),其餘回空陣列
  const held = isP || p.heritage ? [] : recordsHeldBy(p.name, year, mlbBatterSeasons());
  const out = [];
  if (st) {
    out.push({
      q: `${p.name} ${year} 球季成績如何?`,
      a: isP
        ? `${year} 球季在${LEVEL_LABEL[lv] || lv}出賽 ${st.g} 場（先發 ${st.gs ?? 0} 場）、` +
          `投 ${st.ip} 局,${st.w ?? 0} 勝 ${st.l ?? 0} 敗、防禦率 ${st.era}、${st.so} 次三振` +
          ((st.adv || {}).eraMinus != null ? `,ERA- ${st.adv.eraMinus}（100 為聯盟平均,越低越好）` : "") + "。"
        : `${year} 球季在${LEVEL_LABEL[lv] || lv}出賽 ${st.g} 場,打擊率 ${st.avg}、${st.hr} 支全壘打、` +
          `${st.rbi} 分打點、OPS ${st.ops}` +
          ((st.adv || {}).wrcPlus != null ? `,wRC+ ${st.adv.wrcPlus}（100 為聯盟平均）` : "") + "。",
    });
  }
  if (held.length) {
    const hr = held.find((h) => h.label === "全壘打");
    if (hr) {
      out.push({
        q: `台灣球員大聯盟單季最多全壘打是幾支?`,
        a: `${hr.value} 支,${p.name} ${year} 年寫下` +
           (hr.prev ? `,前一項紀錄是${hr.prev.name} ${hr.prev.year} 年的 ${hr.prev.st.hr} 支` : "") +
           "。此處只計台灣出生的野手,海外出生的台裔球員另計。",
      });
    }
    out.push({
      q: `${p.name} ${year} 年改寫了哪些台灣球員紀錄?`,
      a: `${held.length} 項台灣出生球員的大聯盟單季紀錄:` +
         held.map((h) => `${h.label} ${h.value}`).join("、") + "。",
    });
  }
  return padFaq(out);
}
const reviewFaqHtml = (p, year, rv, lv, st) => {
  const faq = reviewFaq(p, year, rv, lv, st);
  return faq.length
    ? `<section class="faq"><h2>常見問題</h2>` +
      faq.map((it) => `<h3 class="faq-q">${esc(it.q)}</h3><p class="faq-a">${esc(it.a)}</p>`).join("") +
      `</section>`
    : "";
};
const reviewFaqLd = (p, year, rv, lv, st) => {
  const faq = reviewFaq(p, year, rv, lv, st);
  return faq.length
    ? ldScript({
        "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: faq.map((it) => ({
          "@type": "Question", name: it.q,
          acceptedAnswer: { "@type": "Answer", text: it.a },
        })),
      })
    : "";
};

// ---- 球季逐場頁 /player/{slug}/{year}/ ----
// 往年的逐場資料存在 public/data/gamelogs/{slug}.json(見 fetch_gamelogs.py),
// 不放進 players.json —— 那是首頁每次載入都會下載的檔案。這裡在 build 時讀進來
// 產出靜態頁,爬蟲與 LLM 直接拿得到完整表格,不必等 JS。
// 只有旅美有:npb.jp 的舊球季頁沒有逐場資料。
function seasonLogPages() {
  const urls = [];
  const hotSeasonUrls = [];
  let thinSeason = 0;
  const all = [...data.players.map((p) => ({ p, alumni: false })),
               ...alumni.map((p) => ({ p, alumni: true }))];
  for (const { p, alumni: isAlumni } of all) {
    let store;
    try {
      store = JSON.parse(readFileSync(resolve(ROOT, `public/data/gamelogs/${p.slug}.json`), "utf-8"));
    } catch {
      continue;
    }
    const years = Object.keys(store).sort((a, b) => Number(b) - Number(a));
    for (const year of years) {
      const byLevel = store[year];
      // 當季的成績在 season_stats,不在 prev_season(那是往年的)
      const seasonStat = (String(year) === String(season)
        ? (p.season_stats || {})
        : (p.prev_season || {})[year]) || {};
      const isP = p.role === "pitcher";
      const blocks = Object.entries(byLevel).map(([level, games]) => {
        const st = seasonStat[level];
        const head = isP
          ? ["日期", "對手", "局", "安", "失", "自責", "K", "BB", "HR"]
          : ["日期", "對手", "打數", "安", "轟", "打點", "得", "盜", "BB"];
        const rows = games.map((g) => {
          const cells = isP
            ? [fmtDateZh(g.date), g.opponent || "", g.ip, g.h, g.r, g.er, g.so, g.bb, g.hr]
            : [fmtDateZh(g.date), g.opponent || "", g.ab, g.h, g.hr, g.rbi, g.r, g.sb, g.bb];
          return `<tr>${cells.map((c) => `<td>${esc(String(c ?? ""))}</td>`).join("")}</tr>`;
        }).join("");
        return `<h2>${esc(LEVEL_LABEL[level] || level)}（${games.length} 場${st ? `,${
          isP ? `${st.w}勝${st.l}敗、防禦率 ${st.era}` : `打擊率 ${st.avg}、${st.hr} 轟`}` : ""}）</h2>` +
          `<div class="table-scroll"><table class="stat-table rc-table"><thead><tr>` +
          head.map((h) => `<th>${h}</th>`).join("") + `</tr></thead><tbody>${rows}</tbody></table></div>`;
      }).join("");
      const mainLv = Object.keys(byLevel)[0];
      const st = seasonStat[mainLv];
      const core = st ? (isP ? `${st.g} 場 ${st.w}勝${st.l}敗、防禦率 ${st.era}`
                             : `${st.g} 場、打擊率 ${st.avg}、${st.hr} 轟`) : "";
      const nGames = Object.values(byLevel).reduce((a, g) => a + g.length, 0);
      const idx = years.indexOf(year);
      const nav = [
        idx > 0 ? `<a href="${BASE}player/${p.slug}/${years[idx - 1]}/">← ${years[idx - 1]} 球季</a>` : "",
        `<a href="${BASE}player/${p.slug}/">回 ${esc(p.name)} 完整生涯</a>`,
        idx < years.length - 1 ? `<a href="${BASE}player/${p.slug}/${years[idx + 1]}/">${years[idx + 1]} 球季 →</a>` : "",
      ].filter(Boolean).join("　·　");
      const rv = reviewOf(p.slug, year);
      const rvLv = rv ? (rv.level || mainLv) : null;
      const rvSt = rv ? seasonStat[rvLv] : null;
      const lead = rv
        ? rv.lead
        : `${p.name}${year} 球季的完整逐場出賽紀錄,共 ${nGames} 場` +
          (core ? `,該季${LEVEL_LABEL[mainLv] || mainLv}成績為 ${core}` : "") + "。";
      const h1 = rv ? `${p.name} ${year} 球季總結` : `${p.name} ${year} 逐場紀錄`;
      const extra = rv ? reviewSections(p, year, rv, rvLv, rvSt, byLevel) : "";
      const body =
        `<article class="pd">` +
        `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
        (isAlumni ? `<a href="${BASE}alumni/">歷代球員</a><span class="crumb-sep">›</span>` : "") +
        `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="crumb-sep">›</span>` +
        `<span class="crumb-cur">${year} 球季</span></nav>` +
        `<h1>${esc(h1)}</h1>` +
        `<p class="pd-intro">${esc(lead)}</p>` +
        extra +
        `<h2>逐場紀錄</h2>` +
        blocks +
        (rv ? reviewFaqHtml(p, year, rv, rvLv, rvSt) : "") +
        `<p class="faq-more">${nav}</p>` +
        `</article>`;
      const canonical = `${SITE}player/${p.slug}/${year}/`;
      // 球季頁分流(2026-10-04)。GSC 證實:同樣的頁從 sitemap-seasons 搬到
      // sitemap-core 加首頁內鏈,一天內就被索引 —— 那份 seasons 裡有 162 頁是
      // Google 拒收過的,整份被降權,新加的排不上隊。
      // 但**光搬 sitemap 救不了薄頁**:三份總結頁進得去是因為有 1,900 字實質內容。
      // 所以照內容分流:
      //   不到 800 字(27 頁,逐場中位 8 場)→ noindex、不進任何 sitemap。
      //     陳金鋒 2003 只有 1 場,那頁的資訊在他生涯頁上都有。
      //   現役球員的厚頁 → sitemap-core(有當下的搜尋需求)
      //   歷代球員的厚頁 → 留在 seasons(深長尾)
      // 刻意不把 138 頁整批倒進 core —— core 現在 53 筆全部有索引,一次灌進去
      // 萬一被判平庸,連 core 的信任一起賠掉。先放現役的 44 頁看結果。
      // 門檻量的是**文章本體**,不是整頁:頁首頁尾固定佔 313–320 字(實測),
      // 所以「整頁 800 字」等於「本體 480 字」。第一版直接拿 800 套在本體上,
      // 結果 noindex 了 74 頁而不是該有的 27 頁。
      const bodyChars = body.replace(/<[^>]+>/g, "").replace(/\s/g, "").length;
      const seasonThin = bodyChars < 480;
      const seasonHot = !seasonThin && !isAlumni;
      writeFileSync(
        (mkdirSync(resolve(DIST, "player", p.slug, year), { recursive: true }),
         resolve(DIST, "player", p.slug, year, "index.html")),
        renderPage(template, {
          title: rv
            ? `${p.name} ${year} 球季總結｜${rv.headline}｜旅外球員情報站`
            : `${p.name} ${year} 逐場紀錄｜${core || `${nGames} 場出賽`}｜旅外球員情報站`,
          description: clampDesc(lead, 155),
          canonical,
          bodyHtml: siteWrap(body),
          // 總結頁有自己的分享圖(make_season_og.py);沿用球員頁那張的話,
          // 分享出去跟他的球員頁長得一模一樣,看不出這頁在講什麼
          image: rv && rv.cover ? `og/season/${p.slug}-${year}.png` : `og/${p.slug}.png`,
          noJs: true,
          headExtra: (seasonThin ? `<meta name="robots" content="noindex,follow" />\n    ` : "") +
            (rv ? reviewFaqLd(p, year, rv, rvLv, rvSt) : "") + ldScript({
            "@context": "https://schema.org", "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
              { "@type": "ListItem", position: 2, name: p.name, item: `${SITE}player/${p.slug}/` },
              { "@type": "ListItem", position: 3, name: `${year} 球季`, item: canonical },
            ],
          }),
        })
      );
      const lastGame = Object.values(byLevel).flat().map((g) => g.date).sort().pop();
      if (seasonThin) thinSeason++;
      else if (seasonHot) hotSeasonUrls.push([canonical, lastGame || `${year}-12-31`]);
      else urls.push([canonical, lastGame || `${year}-12-31`]);
    }
  }
  const total = urls.length + hotSeasonUrls.length + thinSeason;
  if (total) console.log(`球季逐場頁:${total} 頁(現役進 core ${hotSeasonUrls.length}、`
    + `歷代留 seasons ${urls.length}、內容過短 noindex ${thinSeason})`);
  return { seasons: urls, core: hotSeasonUrls };
}

const { seasons: seasonUrls, core: seasonCoreUrls } = seasonLogPages();

/** 這位球員有沒有外部集結頁。**開頁、球探報告頁的連結、索引頁的連結三處必須
 *  共用這一個判斷** —— 2026-10-18 稽核站內連結時發現三處各寫一套條件,兩邊都錯:
 *  - 球探報告頁用「有 external 項 || Pipeline ≥1 年」→ 比開頁條件寬,只有一年
 *    Pipeline 的林振瑋、莊陳仲敖連結照給、頁卻沒開(2 處 404)
 *  - 索引頁用「有整理過的來源」→ 比開頁條件窄,靠 Pipeline ≥2 年開頁的李灝宇、
 *    林昱珉在索引頁上連不到自己的集結頁
 *  開頁門檻本身不變:光有自動抓來的評分表、沒有來源清單也沒有對照,實測只有
 *  490 字,那是站上一直避免的薄頁。 */
function hasExternalPage(p) {
  const src = externalSrc[p.slug];
  if (src && (src.sources || []).length) return true;
  return Object.keys(pipelineData[String(p.id)] || {}).length >= 2;
}

/** 一位球員「本站報告」的最新一份。reviewCallout 會把多份都列出來(按日期新的在前),
 *  但索引頁與外部集結頁只放一個連結 —— 用 find() 會拿到陣列裡的第一份,等於看順序決定
 *  連到哪一份。林昱珉 2026 年有 10 月、11 月兩份,就是在這裡踩到的。 */
function ownReport(slug) {
  return scouting.filter((x) => x.slug === slug)
    .sort((a, b) => ((a.date || "") < (b.date || "") ? 1 : -1))[0];
}

// 外部球探報告集結頁 /scouting/{slug}-external/
// **只記機構、排名、評分、日期與連結 —— 全是事實**,不轉載任何評語內文。
// 分數與排名是「第三方做了什麼評價」的事實陳述,評語是受著作權保護的表達;
// 要看評語就點連結到原站。頁面本身的原創價值在於:把散在各站的評價收在一起,
// 並與本站依聯盟分布自算的評分對照 —— 球探看工具、數據看結果,落差才是資訊。
function externalPages() {
  const urls = [];
  for (const p of data.players) {
    const src = externalSrc[p.slug];
    // pipeline.json 現在是 {球員: {年份: {...}}} —— 同一位球員可能有好幾年的評分,
    // 而「某年在名單上、隔年掉出去」本身就是資訊(李灝宇 2024/2025 有、2026 因為
    // 升上大聯盟畢業;莊陳仲敖 2025 有、2026 掉出名單)。
    const pipeYears = Object.entries(pipelineData[String(p.id)] || {})
      .sort((a, b) => Number(b[0]) - Number(a[0]));
    const pipe = pipeYears.length ? pipeYears[0][1] : null;
    const pipeYear = pipeYears.length ? pipeYears[0][0] : null;
    // **只有整理過來源的才開頁**。光有自動抓來的評分表、沒有來源清單也沒有對照,
    // 實測只有 490 字 —— 那正是站上一直避免的薄頁(表現頁 164 頁 noindex 就是
    // 同一個理由)。其他球員的 Pipeline 評分等有人整理來源時再開。
    if (!hasExternalPage(p)) continue;
    const own = ownReport(p.slug);
    // 對照表不該綁在「有沒有本站報告」上 —— grades.json 算得出來的都能比。
    // 有本站報告就用它指定的層級,否則取樣本最大的那個層級。
    const yrGrades = (gradesData[String(p.id)] || {})[String(season)] || {};
    const gdLevel = (own && yrGrades[own.level]) ? own.level
      : Object.keys(yrGrades).sort((a, b) =>
          parseFloat(String(yrGrades[b].sample)) - parseFloat(String(yrGrades[a].sample)))[0];
    const gd = gdLevel ? yrGrades[gdLevel] : null;

    // 逐年評分表:欄位取各年的聯集,某年沒有的項目留空
    const cols = [...new Set(pipeYears.flatMap(([, v]) => Object.keys(v.grades)))];
    const pipeBlock = pipe
      ? `<h2>${esc(pipe.org)} 的球探評分${pipeYears.length > 1 ? `（${pipeYears.length} 年）` : ""}</h2>` +
        `<div class="table-scroll"><table class="stat-table sc-g"><thead><tr><th>年份</th>` +
        cols.map((k) => `<th>${esc(k)}</th>`).join("") + `</tr></thead><tbody>` +
        pipeYears.map(([y, v]) =>
          `<tr><td>${esc(y)}</td>` +
          cols.map((k) => {
            const g = v.grades[k];
            return g == null ? `<td class="num">—</td>`
              : `<td class="num"><span class="g${g >= 60 ? " g-hi" : g <= 40 ? " g-lo" : ""}">${g}</span></td>`;
          }).join("") + `</tr>`).join("") +
        `</tbody></table></div>` +
        `<p class="sc-note">` +
        (Number(pipeYear) < season
          ? `他最後一次出現在 ${esc(pipeYear)} 年的名單上，${season} 年已不在其中` +
            `（升上大聯盟而畢業、或是掉出球團前 30 名，名單本身不說明是哪一種）。`
          : "") +
        `擷取於 ${esc(pipe.asof)}。` +
        `<a href="${esc(pipe.url)}" target="_blank" rel="noopener">看 ${esc(pipe.org)} 的完整評語 →</a></p>`
      : "";

    const compare = (gd && pipe)
      ? `<h2>與本站評分對照</h2>` +
        `<p class="sc-note">兩者量的不是同一件事:球探評分是<b>工具與未來潛力</b>(人看出來的),` +
        `本站評分是<b>這一季實際成績在聯盟裡的相對位置</b>(依分布算出來的)。落差本身才是資訊。</p>` +
        `<ul class="sc-watch">` +
        `<li>${esc(pipe.org)}（${esc(pipeYear)}）：` +
        Object.entries(pipe.grades).map(([k, v]) => `${esc(k)} ${v}`).join("、") + `</li>` +
        `<li>本站（${esc(LEVEL_LABEL[gdLevel] || gdLevel)}，樣本 ${esc(String(gd.sample))} ${esc(gd.unit)}）：` +
        Object.entries(gd.grades).map(([k, v]) => `${esc(k)} ${v}`).join("、") + `</li>` +
        `</ul>`
      : "";

    const list = ((src && src.sources) || []).map((x) => {
      const chips = [
        ...(x.rank ? [`<span class="x-g">${esc(x.rank)}</span>`] : []),
        ...Object.entries(x.grades || {}).map(([k, v]) =>
          `<span class="x-g"><b>${esc(String(v))}</b>${esc(k)}</span>`),
      ];
      return `<li class="sc-x"><a class="sc-x-h" href="${esc(x.url)}" target="_blank" rel="noopener">` +
        `${esc(x.org)}${x.title ? `｜${esc(x.title)}` : ""} →</a>` +
        (chips.length ? `<span class="sc-x-g">${chips.join("")}</span>` : "") +
        (x.note ? `<span class="sc-x-n">${esc(x.note)}</span>` : "") +
        (x.date ? `<span class="sc-asof">${esc(x.date)}</span>` : "") + `</li>`;
    }).join("");

    const h1 = `各家怎麼看${p.name}：外部球探報告與排名`;
    const desc = `${p.name}（${romanName(p)}）在各家球探機構的評分與排名彙整，` +
      `含 ${((src && src.sources) || []).length} 個來源與本站自算評分的對照。`;
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="crumb-sep">›</span>` +
      `<span class="crumb-cur">外部球探報告</span></nav>` +
      `<h1>${esc(h1)}</h1>` +
      (src && src.note ? `<p class="pd-intro">${esc(src.note)}</p>` : "") +
      `<p class="sc-note">本頁只彙整各家的<b>評分、排名與出處連結</b>，這些都是事實；` +
      `<b>不轉載任何一家的評語內文</b>——要看完整評語請點連結到原站。</p>` +
      pipeBlock + compare +
      (list ? `<h2>各家來源（${((src && src.sources) || []).length} 份）</h2><ul class="sc-xs">${list}</ul>` : "") +
      (own ? `<p class="faq-more"><a href="${BASE}scouting/${own.id}/">看本站自己的球探報告：${esc(own.title)} →</a></p>` : "") +
      `<p class="faq-more"><a href="${BASE}player/${p.slug}/">回 ${esc(p.name)} 的完整數據與逐場紀錄 →</a></p>` +
      `</article>`;

    mkdirSync(resolve(DIST, "scouting", `${p.slug}-external`), { recursive: true });
    writeFileSync(resolve(DIST, "scouting", `${p.slug}-external`, "index.html"), renderPage(template, {
      title: `${h1}｜旅外球員情報站`,
      description: clampDesc(desc, 155),
      canonical: `${SITE}scouting/${p.slug}-external/`,
      bodyHtml: siteWrap(body),
      image: `og/${p.slug}.png`,
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: p.name, item: `${SITE}player/${p.slug}/` },
          { "@type": "ListItem", position: 3, name: "外部球探報告", item: `${SITE}scouting/${p.slug}-external/` },
        ],
      }),
    }));
    urls.push(`${SITE}scouting/${p.slug}-external/`);
  }
  if (urls.length) console.log(`外部球探報告集結頁:${urls.length} 頁`);
  return urls;
}

// 打者的球探素材(fetch_batting_profile.py 抓的四個官方端點)。
// 這些是站上其他地方都沒有的東西:好球帶 13 區的冷熱、噴灑方向、預期數據、
// 對手餵什麼球 —— 球探報告沒有這些就只是成績表換個版面。
function profileBlock(p, level) {
  const d = ((profiles[String(p.id)] || {})[String(season)] || {})[level];
  if (!d) return "";
  const out = [];

  // ── 預期數據:實際 vs 預期,看運氣成分
  const st = (p.season_stats || {})[level] || {};
  // 官方的預期數據偶爾回傳全 0(鄭宗哲的 3A 就是 .000/.000/.097)。
  // 照樣渲染會變成「預期打擊率 .000」對著實際 .241,比沒有更糟。
  const expOk = d.expected && !(Number(d.expected.avg) === 0 && (st.h || 0) > 0);
  if (expOk) {
    // players.json 沒存 slg,由 OPS 減 OBP 還原 —— 少了這一列,實際與預期的
    // 長打落差就看不見(寫稿時差點把「xSLG 與實際一致」寫進報告)
    const slg = (st.ops != null && st.obp != null)
      ? (Number(st.ops) - Number(st.obp)).toFixed(3).replace(/^0/, "") : null;
    const fmt = (v) => v == null ? null : String(v).replace(/^0/, "");
    const rows = [["打擊率", fmt(st.avg), fmt(d.expected.avg)],
                  ["長打率", slg, fmt(d.expected.slg)],
                  ["wOBA", fmt((st.adv || {}).woba), fmt(d.expected.woba)]]
      .filter(([, a, b]) => a != null && b != null);
    if (rows.length) {
      out.push(`<h2>實際 vs 預期</h2>` +
        `<div class="table-scroll"><table class="stat-table"><thead><tr><th>項目</th>` +
        rows.map(([k]) => `<th>${esc(k)}</th>`).join("") + `</tr></thead><tbody>` +
        `<tr><td>實際</td>${rows.map(([, a]) => `<td class="num">${esc(String(a))}</td>`).join("")}</tr>` +
        `<tr><td>預期</td>${rows.map(([, , b]) => `<td class="num">${esc(String(b))}</td>`).join("")}</tr>` +
        `</tbody></table></div>` +
        `<p class="sc-note">預期數據(xStats)由擊球初速與仰角推算「照這種擊球品質應該有的成績」。` +
        `實際高於預期代表這一季的運氣偏好,低於預期則相反。</p>`);
    }
  }

  // ── 冷熱區:好球帶九格 + 外側四區
  if ((d.zones || []).length) {
    const z = Object.fromEntries(d.zones.map((x) => [x.z, x]));
    const cell = (k) => {
      const q = z[k];
      if (!q) return `<span class="hz hz-na"></span>`;
      const t = q.t === "hot" ? " hz-hot" : q.t === "cold" ? " hz-cold" : " hz-mid";
      return `<span class="hz${t}"><b>${esc(q.v)}</b></span>`;
    };
    out.push(`<h2>好球帶冷熱區</h2>` +
      `<div class="hz-wrap"><div class="hz-grid">` +
      ["01", "02", "03", "04", "05", "06", "07", "08", "09"].map(cell).join("") +
      `</div><div class="hz-out">` +
      ["11", "12", "13", "14"].map((k) =>
        `<span class="hz-o">${esc(({ "11": "外上左", "12": "外上右", "13": "外下左", "14": "外下右" })[k])}` +
        cell(k) + `</span>`).join("") +
      `</div></div>` +
      `<p class="sc-note">好球帶分為九格,外加四個外側區域,各格為該區的打擊率;` +
      `冷熱由 MLB 官方標示。數字來自 ${season} 年${esc(LEVEL_LABEL[level] || level)}。</p>`);
  }

  // ── 噴灑方向
  if (d.spray) {
    const names = { leftField: "左外野", leftCenterField: "左中", centerField: "中外野",
                    rightCenterField: "右中", rightField: "右外野" };
    const keys = Object.keys(names).filter((k) => d.spray[k] != null);
    if (keys.length) {
      const max = Math.max(...keys.map((k) => d.spray[k]));
      out.push(`<h2>擊球方向分布</h2><ul class="spray">` +
        keys.map((k) => `<li><span class="sp-n">${esc(names[k])}</span>` +
          `<span class="sp-b"><i style="width:${Math.round((d.spray[k] / max) * 100)}%"></i></span>` +
          `<span class="sp-v">${d.spray[k]}%</span></li>`).join("") + `</ul>`);
    }
  }

  // ── 對手餵什麼球
  if ((d.faced || []).length) {
    out.push(`<h2>面對的球種</h2><div class="table-scroll"><table class="stat-table"><thead><tr>` +
      `<th>球種</th>${d.faced.map((x) => `<th>${esc(x.type)}</th>`).join("")}</tr></thead><tbody>` +
      `<tr><td>比例</td>${d.faced.map((x) => `<td class="num">${x.pct}%</td>`).join("")}</tr>` +
      `<tr><td>均速</td>${d.faced.map((x) => `<td class="num">${x.mph ? x.mph + " mph" : "—"}</td>`).join("")}</tr>` +
      `</tbody></table></div><p class="sc-note">對手投給他的球種配比,看得出聯盟怎麼對付他。</p>`);
  }
  return out.join("");
}

// ---- 球探報告 /scouting/{id}/ ----
// **本站自己寫的**,不抓任何人的球探報告。評分由 fetch_grades.py 依該層級的聯盟
// 分布計算,頁面必須標明「非球探目測」—— 真正的球探評分是人看出來的未來潛力,
// 這裡算的是已發生成績的相對位置,兩件事不一樣。誠實標示反而是差異化:別人給
// 一個不知道怎麼來的數字,我們給算式、樣本數與常模人數。
function scoutingPages() {
  const urls = [];
  const byId = new Map(data.players.map((p) => [p.slug, p]));
  for (const rv of scouting) {
    const p = byId.get(rv.slug);
    if (!p || !rv.id) continue;
    const st = (p.season_stats || {})[rv.level] || {};
    const gd = ((gradesData[String(p.id)] || {})[String(rv.season)] || {})[rv.level];
    const isP = p.role === "pitcher";

    const gradeTable = gd
      ? `<h2>本站 20-80 評分</h2>` +
        `<div class="table-scroll"><table class="stat-table sc-g"><thead><tr>` +
        Object.keys(gd.grades).map((k) => `<th>${esc(k)}</th>`).join("") +
        `</tr></thead><tbody><tr>` +
        Object.values(gd.grades).map((v) =>
          `<td class="num"><span class="g${v >= 60 ? " g-hi" : v <= 40 ? " g-lo" : ""}">${v}</span></td>`).join("") +
        `</tr></tbody></table></div>` +
        `<p class="sc-note">50 為該層級聯盟平均,每 10 分為一個標準差,取 5 分級距。` +
        `常模為 ${esc(String(gd.n))} 位 ${esc(LEVEL_LABEL[rv.level] || rv.level)} 球員的 ${season} 年實際分布;` +
        `本人樣本 ${esc(String(gd.sample))} ${esc(gd.unit)}。` +
        `<b>這是依聯盟分布計算的相對位置,不是球探目測的未來潛力</b>,兩者不可互換。</p>`
      : "";

    const pitches = (p.bio && p.bio.pitches) || [];
    const arsenal = pitches.length
      ? `<h2>球路</h2><div class="table-scroll"><table class="stat-table"><thead><tr>` +
        `<th>球種</th>${pitches.map((x) => `<th>${esc(x.name)}</th>`).join("")}</tr></thead><tbody>` +
        `<tr><td>使用比例</td>${pitches.map((x) => `<td class="num">${x.pct}%</td>`).join("")}</tr>` +
        `<tr><td>平均球速</td>${pitches.map((x) => `<td class="num">${x.kmh ? x.kmh + " km/h" : "—"}</td>`).join("")}</tr>` +
        `</tbody></table></div>`
      : "";

    const line = isP
      ? `${st.g} 場（先發 ${st.gs ?? 0}）・${st.ip} 局・${st.w ?? 0}勝${st.l ?? 0}敗・防禦率 ${st.era}・${st.so} 次三振・WHIP ${st.whip}`
      : `${st.g} 場・打擊率 ${st.avg}・${st.hr} 轟・${st.rbi} 打點・OPS ${st.ops}`;

    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a><span class="crumb-sep">›</span>` +
      `<span class="crumb-cur">球探報告</span></nav>` +
      `<p class="nw-tag">本站球探報告</p>` +
      `<h1>${esc(p.name)} ${rv.season} 球探報告：${esc(rv.title)}</h1>` +
      `<p class="ev-date">${esc(fmtDateZh(rv.date))}` +
      `<span class="ev-upd">・${esc(LEVEL_LABEL[rv.level] || rv.level)}・${esc(line)}</span></p>` +
      `<p class="sc-verdict">${esc(rv.verdict)}</p>` +
      gradeTable + arsenal + profileBlock(p, rv.level) +
      `<h2>觀察</h2>` + (rv.body || []).map((t) => `<p class="ev-body">${esc(t)}</p>`).join("") +
      ((rv.watch || []).length
        ? `<h2>接下來看什麼</h2><ul class="sc-watch">` +
          rv.watch.map((t) => `<li>${esc(t)}</li>`).join("") + `</ul>` : "") +
      (hasExternalPage(p)
        ? `<p class="faq-more"><a href="${BASE}scouting/${p.slug}-external/">` +
          `各家怎麼看${esc(p.name)}:外部球探報告與排名彙整 →</a></p>`
        : "") +
      // 旅日球員:姊妹站有同一個人、不同角度的一份(那邊看 NPB 脈絡 —— 逐年、
      // 一二軍升降、同隊競爭;這邊看旅外脈絡 —— 合約、路徑、跟其他旅外球員比)。
      // 兩邊互連,讀者才知道還有另一半;不連的話就只是各寫各的。
      (rv.npb_report
        ? `<p class="faq-more"><a href="${NPB_SITE}/scouting/${esc(rv.npb_report)}/">` +
          `從日職角度看同一位球員:逐年成績與隊內處境(日本職棒情報站)→</a></p>`
        : "") +
      `<p class="faq-more"><a href="${BASE}player/${p.slug}/">回 ${esc(p.name)} 的完整數據與逐場紀錄 →</a></p>` +
      `</article>`;

    const desc = clampDesc(rv.verdict, 155);
    mkdirSync(resolve(DIST, "scouting", rv.id), { recursive: true });
    writeFileSync(resolve(DIST, "scouting", rv.id, "index.html"), renderPage(template, {
      // 標題吃 short(沒寫就用 title)。報告的標本來就長 —— 它要在頁面上把話講完 ——
      // 但 <title> 有截斷點,中文大約 30 出頭個字,塞進一句四十字的標只會被切掉後半。
      // 舊報告沒有 short,維持原樣;新的一律寫一個短的。
      title: `${p.name} ${rv.season} 球探報告｜${rv.short || rv.title}｜旅外球員情報站`,
      description: desc,
      canonical: `${SITE}scouting/${rv.id}/`,
      bodyHtml: siteWrap(body),
      // 報告有自己的分享圖(make_scouting_og.py,報告裡有 og 欄位才會產)就用它;
      // 沒有的話沿用球員頁那張 —— 與球季總結頁同一個判斷方式(見 seasonPages)。
      image: rv.og ? `og/scouting/${rv.id}.png` : `og/${p.slug}.png`,
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "Article",
        headline: `${p.name} ${rv.season} 球探報告：${rv.title}`,
        description: desc, inLanguage: "zh-TW",
        datePublished: rv.date, dateModified: rv.date,
        url: `${SITE}scouting/${rv.id}/`,
        author: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
        publisher: { "@type": "Organization", name: "旅外球員情報站", url: SITE },
        about: { "@type": "Person", name: p.name, url: `${SITE}player/${p.slug}/` },
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: p.name, item: `${SITE}player/${p.slug}/` },
          { "@type": "ListItem", position: 3, name: "球探報告", item: `${SITE}scouting/${rv.id}/` },
        ],
      }),
    }));
    urls.push(`${SITE}scouting/${rv.id}/`);
  }
  if (urls.length) console.log(`球探報告:${urls.length} 頁`);
  return urls;
}
for (const u of scoutingPages()) indexUrls.push(u);
for (const u of externalPages()) indexUrls.push(u);
const scIdx = scoutingIndex();
if (scIdx) indexUrls.push(scIdx);
const prIdx = prospectsPage();
if (prIdx) indexUrls.push(prIdx);
for (const u of teamPages()) indexUrls.push(u);
for (const u of contractPages()) indexUrls.push(u);
for (const u of intlPages()) indexUrls.push(u);
const postIdx = postseasonPage();
if (postIdx) indexUrls.push(postIdx);
const veloIdx = velocityPage();
if (veloIdx) indexUrls.push(veloIdx);
yearRedirect("standings", latestSeasonOf("standings.json"), "MLB 戰績排名");
yearRedirect("mlb-leaders", latestSeasonOf("mlb_leaders.json"), "MLB 排行榜");
yearRedirect("npb-standings", latestSeasonOf("npb_standings.json"), "日職戰績與排行");
indexUrls.push(dataHubPage(new Set(indexUrls)));
for (const u of mlbAwardsPages()) indexUrls.push(u);
for (const u of npbAwardsPages()) indexUrls.push(u);
// 歷年頁:每一季一個網址,各自 canonical、都進 sitemap
{
  const stTeamUrls = new Set(indexUrls);
  for (const [kind, fn] of [["standings", (d, y, l) => standingsPage(stTeamUrls, d, y, l)], ["mlb_leaders", mlbLeadersPage], ["npb_standings", npbStandingsPage]]) {
    const ys = archiveSeasons(kind);
    for (const y of ys) {
      const d = archiveData(kind, y);
      const u = d && fn(d, y, ys[0]);
      if (u) indexUrls.push(u);
    }
    if (ys.length) console.log(`歷年頁 ${kind}:${ys.join("、")}`);
  }
}

// ---- 球探報告索引 /scouting/ ----
// 類別做到十頁才發現沒有地方可以瀏覽。索引頁同時是這個類別的入口,
// 也讓每一頁都多一條來自高權重頁面的內鏈。
function scoutingIndex() {
  const byId = new Map(data.players.map((p) => [p.slug, p]));
  const slugs = [...new Set([...scouting.map((x) => x.slug), ...Object.keys(externalSrc)])]
    .filter((sl) => byId.has(sl) && !sl.startsWith("_"));
  if (!slugs.length) return null;
  const rows = slugs.map((sl) => {
    const p = byId.get(sl);
    const own = ownReport(sl);
    const ext = externalSrc[sl];
    const nSrc = ((ext && ext.sources) || []).length;
    const gd = Object.values((gradesData[String(p.id)] || {})[String(season)] || {})[0];
    return `<li class="sc-i">` +
      `<span class="sc-i-h"><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>` +
      `<span class="sc-i-m">${esc([LEAGUE_ZH[p.league] || "", LEVEL_LABEL[p.level] || p.level, p.org].filter(Boolean).join("・"))}</span></span>` +
      (gd ? `<span class="sc-i-g">本站評分 ` +
        Object.entries(gd.grades).map(([k, v]) => `${esc(k)} ${v}`).join("・") + `</span>` : "") +
      `<span class="sc-i-l">` +
      (own ? `<a href="${BASE}scouting/${own.id}/">本站球探報告：${esc(own.title)} →</a>` : "") +
      (hasExternalPage(p)
        ? `<a href="${BASE}scouting/${p.slug}-external/">各家評價彙整` +
          (nSrc ? `（${nSrc} 份來源）` : "") + ` →</a>` : "") +
      `</span></li>`;
  }).join("");
  const lead = `本站為 ${slugs.length} 位台灣旅外球員製作球探報告：評分由程式依該層級的聯盟分布計算，` +
    `觀察由人撰寫；另彙整各家機構對他們的評分與排名，一份來源一個連結。`;
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">球探報告</span></nav>` +
    `<h1>台灣旅外球員球探報告</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    `<p class="sc-note">本站評分是<b>依聯盟分布計算的相對位置</b>，不是球探目測的未來潛力，兩者不可互換；` +
    `外部評價只記錄<b>評分、排名與出處連結</b>這類事實，不轉載任何一家的評語內文。</p>` +
    `<ul class="sc-is">${rows}</ul>` +
    (prospects && prospects.active
      ? `<p class="faq-more"><a href="${BASE}prospects/">下一個旅外台將:旅外觀察名單 →</a></p>`
      : "") +
    // 旅日那一批在姊妹站有另一份,看的是 NPB 脈絡(逐年、一二軍升降、同隊競爭)。
    // 兩個索引頁互指,比只有球員頁層級的互連好找 —— 讀者多半是從索引頁開始翻的。
    (scouting.some((x) => x.npb_report)
      ? `<p class="faq-more"><a href="${NPB_SITE}/scouting/">` +
        `旅日球員的另一份報告:逐年成績與隊內處境(日本職棒情報站)→</a></p>`
      : "") +
    `</article>`;
  mkdirSync(resolve(DIST, "scouting"), { recursive: true });
  writeFileSync(resolve(DIST, "scouting", "index.html"), renderPage(template, {
    title: `台灣旅外球員球探報告｜${slugs.length} 位球員的評分與各家評價｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: `${SITE}scouting/`,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "ItemList",
      name: "台灣旅外球員球探報告", numberOfItems: slugs.length,
      itemListElement: slugs.map((sl, i) => ({
        "@type": "ListItem", position: i + 1, name: byId.get(sl).name,
        url: `${SITE}player/${sl}/`,
      })),
    }),
  }));
  console.log(`球探報告索引:/scouting/(${slugs.length} 位球員)`);
  return `${SITE}scouting/`;
}

// ---- 各球團台將 /team/{slug}/ + 索引 /teams/ ----
// 「道奇 台灣球員」「阪神 台灣選手」這種查詢:要一份歷代 + 現役都在的名單。
// 球團以「現在的名字」為準,改過名的併進同一頁(印地安人→守護者、南海→大榮→軟銀、
// 每日→羅德)。美日都有「巨人」,所以 key 帶聯盟。歷代小聯盟的隊名是分隊名,
// 對不回母隊,只算大聯盟(MLB)與日職一二軍的年份。

// 球團頁的「球隊概況」:當季戰績 + 歷年戰績(2016 起,archive/)+ 冠軍次數 + 隊史獎項得主
// 資料與 /standings/{年}/、/npb-standings/{年}/、/mlb-awards/、/npb-awards/ 同源。
function teamFacts(lg, aliases, full) {
  const read = (f) => { try { return JSON.parse(readFileSync(resolve(ROOT, `public/data/${f}`), "utf-8")); } catch { return null; } };
  const zhT = (JSON.parse(readFileSync(resolve(ROOT, "scripts/team_zh.json"), "utf-8"))["球隊"]) || {};
  const rows = [];
  let lead = "", hist = "", awardsHtml = "";
  const NPB_FR = { "南海": "軟銀", "大榮": "軟銀", "西鐵": "西武", "太平洋": "西武", "皇冠": "西武", "每日": "羅德", "大每": "羅德", "東京": "羅德",
    "東映": "日本火腿", "日拓": "日本火腿", "阪急": "歐力士", "國鐵": "養樂多", "產經": "養樂多", "原子": "養樂多", "大洋": "DeNA", "橫濱": "DeNA" };
  if (lg === "mlb") {
    const aw = read("mlb_awards.json");
    const ids = new Set(Object.entries(aw?.current_teams || {}).filter(([, n]) => aliases.includes(zhT[n])).map(([id]) => +id));
    const st = read("standings.json");
    for (const L of st?.leagues || []) for (const dv of L.divisions) dv.teams.forEach((t, i) => {
      if (!ids.has(t.id)) return;
      const rd = t.rd > 0 ? `+${t.rd}` : `${t.rd}`;
      rows.push([`${st.season} 年戰績`, `${t.w} 勝 ${t.l} 敗(勝率 ${t.pct}),${dv.name}第 ${i + 1} 名` + (i ? `,落後 ${t.gb} 場` : "") + `,得失分差 ${rd}` +
        ` <a href="${BASE}standings/${st.season}/">看 ${st.season} 戰績表 →</a>`]);
      lead = `${st.season} 年 ${t.w} 勝 ${t.l} 敗、${dv.name}第 ${i + 1} 名。`;
    });
    const wsY = new Map((aw?.years || []).filter((y) => y.ws && y.ws.champ).map((y) => [y.season, y.ws]));
    const won = [...wsY].filter(([, w]) => ids.has(w.champ_id)).map(([y]) => y);
    rows.push(["世界大賽冠軍", won.length ? `${won.length} 次,最近一次 ${Math.max(...won)} 年 <a href="https://clutchgtime.com/mlb-worldseries-mvp/">歷屆冠軍 →</a>` : `尚未奪冠 <a href="https://clutchgtime.com/mlb-worldseries-mvp/">歷屆冠軍 →</a>`]);
    // 歷年戰績(archive)
    const CL = { division: "分區冠軍", wildcard: "外卡", playoff: "季後賽" };
    const yr = archiveSeasons("standings").map((y) => {
      const d = archiveData("standings", y);
      for (const L of d?.leagues || []) for (const dv of L.divisions) {
        const i = dv.teams.findIndex((t) => ids.has(t.id));
        if (i >= 0) { const t = dv.teams[i]; return { y, t, rank: i + 1, div: dv.name }; }
      }
      return null;
    }).filter(Boolean);
    if (yr.length) hist = `<h2>歷年戰績(${yr[yr.length - 1].y}–${yr[0].y})</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th>勝</th><th>敗</th><th>勝率</th><th class="fg-name">分區名次</th><th class="fg-name">季後賽</th></tr></thead><tbody>` +
      yr.map(({ y, t, rank, div }) => `<tr${t.clinch ? ' class="st-in"' : ""}><td><a href="${BASE}standings/${y}/">${y}</a></td><td>${t.w}</td><td>${t.l}</td><td>${esc(t.pct)}</td><td class="fg-name">${esc(div)}第 ${rank} 名</td>` +
        `<td class="fg-name">${t.clinch ? CL[t.clinch] : "—"}${wsY.get(y) && ids.has(wsY.get(y).champ_id) ? " ・<b>世界大賽冠軍</b>" : ""}</td></tr>`).join("") +
      `</tbody></table></div><p class="sc-note">2020 年球季因疫情縮短為 60 場。季後賽欄為官方的晉級標記。</p>`;
    // 隊史獎項得主
    const AWN = { mvp: "MVP", cy: "賽揚獎", roy: "新人王" };
    const wins = [];
    for (const y of aw?.years || []) for (const [k, n] of Object.entries(AWN)) for (const lst of (y.awards?.[k] || [])) for (const p of lst || []) if (ids.has(p.team_id)) wins.push({ y: y.season, n, name: p.name });
    if (wins.length) {
      wins.sort((a, b) => b.y - a.y);
      awardsHtml = `<h2>隊史 MVP、賽揚獎、新人王得主</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name">獎項</th><th class="fg-name">球員</th></tr></thead><tbody>` +
        wins.map((w) => `<tr><td>${w.y}</td><td class="fg-name">${w.n}</td><td class="fg-name">${esc(w.name)}</td></tr>`).join("") +
        `</tbody></table></div><p class="sc-note">依官方得獎名單中的所屬球團(含改名、搬遷前的隊名時期)。各獎項歷屆得主:<a href="${BASE}mlb-awards/mvp/">MVP</a>、<a href="https://clutchgtime.com/cy-young-award/">賽揚獎</a>、<a href="${BASE}mlb-awards/rookie-of-the-year/">新人王</a>。</p>`;
    }
  } else if (lg === "npb") {
    const st = read("npb_standings.json");
    for (const L of st?.leagues || []) L.teams.forEach((t, i) => {
      if (t.team !== full) return;
      rows.push([`${st.season} 年戰績`, `${t.w} 勝 ${t.l} 敗 ${t.t} 和(勝率 ${t.pct}),${L.name}第 ${i + 1} 名` + (i ? `,落後 ${t.gb} 場` : "") +
        ` <a href="${BASE}npb-standings/${st.season}/">看 ${st.season} 戰績表 →</a>`]);
      lead = `${st.season} 年 ${t.w} 勝 ${t.l} 敗 ${t.t} 和、${L.name}第 ${i + 1} 名。`;
    });
    const aw = read("npb_awards.json");
    const jsY = new Map((aw?.years || []).filter((y) => y.js).map((y) => [y.season, y.js]));
    const mine = (t) => aliases.includes(NPB_FR[t] || t);
    const wonY = [...jsY].filter(([, j]) => mine(j.champ));
    const won = wonY.map(([y]) => y);
    const eras = [...new Set(wonY.map(([, j]) => j.champ).filter((c) => NPB_FR[c]))];
    rows.push(["日本一", won.length ? `${won.length} 次${eras.length ? `(含${eras.join("、")}時期)` : ""},最近一次 ${Math.max(...won)} 年 <a href="${BASE}npb-awards/japan-series/">歷屆日本一 →</a>` : `尚未拿過日本一 <a href="${BASE}npb-awards/japan-series/">歷屆日本一 →</a>`]);
    const yr = archiveSeasons("npb_standings").map((y) => {
      const d = archiveData("npb_standings", y);
      for (const L of d?.leagues || []) { const i = L.teams.findIndex((t) => t.team === full); if (i >= 0) return { y, t: L.teams[i], rank: i + 1, lgn: L.name }; }
      return null;
    }).filter(Boolean);
    if (yr.length) hist = `<h2>歷年戰績(${yr[yr.length - 1].y}–${yr[0].y})</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th>勝</th><th>敗</th><th>和</th><th>勝率</th><th class="fg-name">聯盟名次</th><th class="fg-name">日本大賽</th></tr></thead><tbody>` +
      yr.map(({ y, t, rank, lgn }) => { const j = jsY.get(y); const res = j && mine(j.champ) ? "<b>日本一</b>" : j && mine(j.runner) ? "亞軍" : "—";
        return `<tr${rank <= 3 ? ' class="st-in"' : ""}><td><a href="${BASE}npb-standings/${y}/">${y}</a></td><td>${t.w}</td><td>${t.l}</td><td>${t.t}</td><td>${esc(t.pct)}</td><td class="fg-name">${esc(lgn)}第 ${rank} 名</td><td class="fg-name">${res}</td></tr>`; }).join("") +
      `</tbody></table></div><p class="sc-note">前 3 名晉級高潮系列賽。2020 年球季因疫情縮短為 120 場。</p>`;
    const wins = [];
    for (const y of aw?.years || []) {
      const a = y.awards || {};
      for (const lgk of ["cl", "pl"]) for (const [k, n] of [["mvp", "MVP"], ["roy", "新人王"]]) for (const p of a[lgk]?.[k] || []) if (mine(p.team)) wins.push({ y: y.season, n, name: p.name });
      for (const p of a.sawamura || []) if (mine(p.team)) wins.push({ y: y.season, n: "澤村賞", name: p.name });
    }
    if (wins.length) {
      wins.sort((a, b) => b.y - a.y);
      awardsHtml = `<h2>隊史 MVP、新人王、澤村賞得主(2002 年起)</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name">獎項</th><th class="fg-name">球員</th></tr></thead><tbody>` +
        wins.map((w) => `<tr><td>${w.y}</td><td class="fg-name">${w.n}</td><td class="fg-name">${esc(w.name)}</td></tr>`).join("") +
        `</tbody></table></div><p class="sc-note">npb.jp 表彰頁收錄 2002 年起;球員名保留 npb.jp 原文。</p>`;
    }
  }
  if (!rows.length) return { html: "", lead: "", has: false };
  return {
    html: `<h2>球隊概況</h2><div class="table-scroll"><table class="fg-table"><tbody>` +
      rows.map(([k, v]) => `<tr><th class="fg-name">${esc(k)}</th><td class="fg-name st-tw">${v}</td></tr>`).join("") + `</tbody></table></div>`,
    hist, awardsHtml, lead, has: true,
  };
}

function teamPages() {
  const pages = [];
  const famOf = (p) => (p.league === "npb" ? "npb" : p.league === "kbo" ? "kbo" : "mlb");
  for (const [slug, lg, full, aliases] of TEAM_DEFS) {
    const has = (t) => (t || "").split("、").some((x) => aliases.includes(x));
    // 現役:目前所屬球團
    const cur = data.players.filter((p) => famOf(p) === lg && aliases.includes(p.org))
      .sort((a, b) => levelRankP(a) - levelRankP(b));
    // 歷代:在這個球團出賽過的年份(美職只算大聯盟層級)
    const levels = lg === "mlb" ? ["MLB"] : ["一軍", "二軍"];
    const alum = [];
    for (const p of alumni) {
      const yrs = Object.entries(p.prev_season || {})
        .filter(([, v]) => levels.some((lv) => v[lv] && has(v[lv].team)))
        .map(([y]) => Number(y)).sort((a, b) => a - b);
      if (yrs.length) alum.push({ p, yrs, farm: lg === "npb" && !Object.values(p.prev_season).some((v) => v["一軍"] && has(v["一軍"].team)) });
    }
    alum.sort((a, b) => a.yrs[0] - b.yrs[0]);
    // 沒有台將的球團:MLB、日職仍產生頁面(戰績與隊史),其他聯盟沒有資料就略過
    const facts = teamFacts(lg, aliases, full);
    const noTw = !cur.length && !alum.length;
    if (noTw && !facts.has) continue;
    // 不連續的年份分段寫(曹錦輝在道奇是 2007、2015–2016,寫成 2007–2016 會誤導)
    const span = (ys) => {
      const segs = [];
      for (const y of ys) {
        const last = segs[segs.length - 1];
        if (last && y === last[1] + 1) last[1] = y; else segs.push([y, y]);
      }
      return segs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join("、");
    };
    const curRows = cur.map((p) =>
      `<tr><td class="fg-name"><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a></td>` +
      `<td class="fg-lv">${esc(LEVEL_LABEL[p.level] || p.level)}</td><td class="fg-lv">${esc((p.bio || {}).pos_zh || (p.role === "pitcher" ? "投手" : "野手"))}</td>` +
      `<td class="fg-lv">${esc(p.status ? p.status_note || p.status : "現役")}</td></tr>`).join("");
    const alRows = alum.map(({ p, yrs, farm }) =>
      `<tr><td class="fg-name"><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a></td>` +
      `<td>${span(yrs)}</td><td class="fg-lv">${p.role === "pitcher" ? "投手" : "野手"}</td>` +
      `<td class="fg-lv">${farm ? "二軍" : lg === "mlb" ? "大聯盟" : "一軍"}</td></tr>`).join("");
    const lgZh = lg === "mlb" ? "旅美" : lg === "npb" ? "旅日" : "旅韓";
    const lead = noTw
      ? `本站追蹤的台灣球員中,目前沒有人效力${full},也沒有人曾在${lg === "mlb" ? "大聯盟層級" : "一軍"}為這支球隊出賽。這一頁整理球隊的歷年戰績、冠軍紀錄與隊史獎項得主。`
      : `${full}歷代與現役的台灣球員共 ${cur.length + alum.length} 位` +
        (cur.length ? `,目前有 ${cur.length} 位在隊(含小聯盟/二軍)` : "") +
        (alum.length ? `;歷代 ${alum.length} 位依初次出賽年份排列` : "") + "。點名字看完整生涯數據。";
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}teams/">各球團台將</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(full)}</span></nav>` +
      `<h1>${esc(full)}${noTw ? "｜歷年戰績與隊史" : "的台灣球員｜歷代與現役名單"}</h1>` +
      `<p class="pd-intro">${esc(lead)}${facts.lead ? `${esc(full)} ${esc(facts.lead)}` : ""}</p>` + facts.html +
      (cur.length ? `<h2>現役（${cur.length} 位）</h2><div class="table-scroll"><table class="fg-table"><thead><tr><th class="fg-name">球員</th><th class="fg-lv">層級</th><th class="fg-lv">位置</th><th class="fg-lv">狀態</th></tr></thead><tbody>${curRows}</tbody></table></div>` : "") +
      (alum.length ? `<h2>歷代（${alum.length} 位）</h2><div class="table-scroll"><table class="fg-table"><thead><tr><th class="fg-name">球員</th><th>在隊年份</th><th class="fg-lv">位置</th><th class="fg-lv">層級</th></tr></thead><tbody>${alRows}</tbody></table></div>` : "") +
      (facts.hist || "") + (facts.awardsHtml || "") +
      `<p class="sc-note">${lg === "mlb" ? "歷代的在隊年份只計大聯盟出賽(小聯盟分隊無法對回母隊)。" : "日職以球團現名歸併歷代前身(如南海、大榮併入軟銀)。"}資料來源:${lg === "npb" ? "日本職棒官方 npb.jp" : lg === "kbo" ? "KBO 官網(人工維護,核對日期與出處見球員頁)" : "MLB Stats API"}。</p>` +
      `<p class="faq-more"><a href="${BASE}teams/">看其他球團的台灣球員 →</a></p>` +
      `</article>`;
    mkdirSync(resolve(DIST, "team", slug), { recursive: true });
    writeFileSync(resolve(DIST, "team", slug, "index.html"), renderPage(template, {
      title: noTw ? `${full}戰績與隊史｜歷年戰績、${lg === "mlb" ? "世界大賽冠軍" : "日本一"}與獎項得主｜旅外球員情報站`
        : `${full}台灣球員名單｜歷代 ${alum.length} 位・現役 ${cur.length} 位｜旅外球員情報站`,
      description: clampDesc(noTw && facts.lead ? `${full} ${facts.lead}${lead}` : lead, 155),
      canonical: `${SITE}team/${slug}/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra: ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: "各球團台將", item: `${SITE}teams/` },
          { "@type": "ListItem", position: 3, name: full, item: `${SITE}team/${slug}/` },
        ],
      }),
    }));
    pages.push({ slug, lg, lgZh, full, n: cur.length + alum.length, cur: cur.length, noTw });
  }
  if (!pages.length) return [];
  // 索引 /teams/:依聯盟分組、人數多的在前
  const grp = (lg, label) => {
    const xs = pages.filter((x) => x.lg === lg).sort((a, b) => b.n - a.n);
    return xs.length ? `<h2>${label}</h2><ul class="tm-list">` + xs.map((x) =>
      `<li><a href="${BASE}team/${x.slug}/">${esc(x.full)}</a><span>${x.noTw ? "目前無台將" : `${x.n} 位${x.cur ? `(現役 ${x.cur})` : ""}`}</span></li>`).join("") + `</ul>` : "";
  };
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">各球團台將</span></nav>` +
    `<h1>各球團的台灣球員｜美日韓職棒歷代與現役</h1>` +
    `<p class="pd-intro">依球團整理曾經或目前效力的台灣球員,以及 MLB 30 隊、日職 12 隊的歷年戰績與隊史,共 ${pages.length} 支球團。</p>` +
    grp("mlb", "美國職棒") + grp("npb", "日本職棒") + grp("kbo", "韓國職棒") +
    `</article>`;
  mkdirSync(resolve(DIST, "teams"), { recursive: true });
  writeFileSync(resolve(DIST, "teams", "index.html"), renderPage(template, {
    title: `各球團的台灣球員｜美日韓職棒 ${pages.length} 支球團歷代與現役名單｜旅外球員情報站`,
    description: `依球團整理曾經或目前效力的台灣球員:道奇、洋基、阪神、西武…共 ${pages.length} 支美日韓職棒球團的歷代與現役名單。`,
    canonical: `${SITE}teams/`,
    bodyHtml: siteWrap(body),
    noJs: true,
  }));
  console.log(`各球團台將:${pages.length} 頁 + 索引 /teams/`);
  return [`${SITE}teams/`, ...pages.map((x) => `${SITE}team/${x.slug}/`)];
}

// ---- 薪水與合約 /player/{slug}/contract/ + 總覽 /contracts/ ----
// 對應「林安可日職薪水」「林安可入札金」「林安可簽約金」這類查詢。官方幾乎不公布金額,
// 所以頁面上每個數字都標性質(媒體報導/推估/未公開)與出處編號,不做換算、不補推論。

// 球場導覽:連到主站的看球攻略。只放在大聯盟與一軍層級 —— 小聯盟新人聯盟球場
// (ACL/FCL)沒有觀賽價值,二軍球場讀者也不會專程去。
// **文案要分得出兩件事**:連到他自己主場的寫「{名}的主場:{球場}看球攻略」,
// 主站還沒有那座球場時退到聯盟總覽,寫成「赴美看球的購票與行程」—— 不能讓讀者
// 以為那篇在講他的球場(主站目前 6 座 MLB 攻略剛好沒有一座是台將主場)。
function venueCallout(p) {
  if (!VENUE_LEVELS.has(p.level)) return "";
  // 連主站的寫法跟站內既有的「延伸閱讀」一致:不開新視窗、標明 The Clutch Time
  // (站尾那組才用 target="_blank")。
  const t = (venueGuides.teams || {})[`${p.league}:${p.org}`];
  if (t) {
    return `<p class="faq-more"><a href="${esc(t.url)}">` +
      `🏟️ ${esc(p.name)}的主場:${esc(t.venue)}看球攻略 —— 購票、交通與座位` +
      `(The Clutch Time) →</a>` +
      (t.alt ? `<a class="related-more2" href="${esc(t.alt.url)}">` +
        `🏟️ 第二主場:${esc(t.alt.venue)}看球攻略 →</a>` : "") + `</p>`;
  }
  const l = (venueGuides.leagues || {})[p.league];
  if (!l) return "";
  return `<p class="faq-more"><a href="${esc(l.url)}">` +
    `🏟️ ${esc(l.label)}(The Clutch Time) →</a></p>`;
}

// 球員頁上連到國際賽頁的一行。用詞要講清楚是經典賽,不要寫「國際賽成績」——
// 點進去只有經典賽的話,那個標題就是失準(跟合約頁標題承諾「轉隊費」卻只有 4 頁
// 真的有,是同一種錯)。
function intlCallout(p) {
  const r = intlById.get(String(p.id));
  const man = intlManualBySlug.get(p.slug) || [];
  // **只有手動賽事(十二強)的人也要出連結。** 2026-11-10 稽核抓到林安可、張奕的
  // 國際賽頁變成孤島 —— 他們沒有經典賽資料,原本這裡直接 return "",球員頁就不連,
  // 而他們又(正確地)被排除在經典賽總表之外,結果全站沒有任何頁面連到他們的國際賽頁。
  // 這個站驗證過:內鏈才會被爬,sitemap 不會。
  if (!r && !man.length) return "";
  if (!r) {
    const perf = man.reduce((a, x) => a + (x.pl.performances || []).length, 0);
    const played = man.filter((x) => x.pl.played);
    // **一個賽事才能寫那個賽事的戰績。** 原本不管幾項都取 man[0].result,收錄亞冠賽之後
    // 徐翔聖的連結變成「2026 亞運、2026 亞冠賽成績(中華隊銅牌、報導可查 2 場)」——
    // 銅牌是亞運的,亞冠賽還在打季軍戰,兩個名字後面接一個戰績會讓讀者以為兩個都是銅牌
    // (2026-11-14 抓到)。多項賽事就只報「報導可查幾場」,戰績留在各賽事自己的段落。
    const gist = !played.length
      ? "入選未參賽"
      : man.length === 1
        ? `中華隊${played[0].ev.result}${perf ? `、報導可查 ${perf} 場` : ""}`
        : perf ? `報導可查 ${perf} 場` : `${man.length} 項賽事`;
    return `<p class="faq-more"><a href="${BASE}player/${p.slug}/international/">`
      + `🏆 ${esc(p.name)}的 ${esc(man.map((x) => x.ev.short || x.ev.name).join("、"))}成績`
      + `（${esc(gist)}）→</a></p>`;
  }
  const b = r.bat_total || {};
  const q = r.pit_total || {};
  // 同樣的規矩:分母撐不起來就報原始數,不報率值
  const gist = b.ab
    ? `${r.g} 場${b.ab >= 10 && b.avg ? `、打擊率 ${b.avg}` : `、${b.h} 支安打`}${b.hr ? `、${b.hr} 轟` : ""}`
    : q.outs
      ? `${r.g} 場、${q.ip} 局${q.outs >= 9 && q.era ? `、防禦率 ${q.era}` : `、${q.so} 次三振`}`
      : `${r.g} 場`;
  const extra = man.length ? `＋${man.map((x) => x.ev.short || x.ev.name).join("、")}` : "";
  return `<p class="faq-more"><a href="${BASE}player/${p.slug}/international/">`
    + `🏆 ${esc(p.name)}的${man.length ? "國際賽" : "經典賽"}成績`
    + `（${esc(gist)}${esc(extra)}）→</a></p>`;
}

// 韓職數據的維護方式。**出處只寫媒體名與日期,不放外連** —— 站上 2026-09-10 的決定是
// 全站零外媒連結,例外只有球探集結頁、合約頁與手動登錄賽事那幾處;球員頁不在例外裡,
// 所以這裡用「媒體名(日期)+標題」讓讀者自己查得到,不開連結。
function kboSrcHtml(p) {
  if (p.league !== "kbo" || !kboSrc) return "";
  const srcs = kboSrc.sources.map((x) => `${x.org}（${x.date}）〈${x.title}〉`).join("、");
  return `<p class="sc-note">韓職（KBO）的數據是<b>人工維護</b>的，最後核對於 ${esc(kboSrc.asof)}`
    + `${kboSrc.note ? `。${esc(kboSrc.note)}` : "。"}`
    + `${srcs ? `核對出處：${esc(srcs)}。` : ""}`
    + `本站不自動抓取 KBO 官網 —— 該站 robots.txt 明文禁止未經事前許可的自動收集，`
    + `所以這一組數字不會每天自動更新，新球季要靠逐場報導人工補。</p>`;
}

function contractCallout(p) {
  const c = (contracts.players || {})[p.slug];
  if (!c) return "";
  // 括號裡只列這一頁真的有的項目 —— 轉隊費(入札金)只有中職旅外的人才有,
  // 高中畢業直接旅外或美職業餘簽約的人沒有這一項,寫上去等於承諾點進去看不到的東西。
  const kw = ["年薪", "簽約金",
    ...(c.deals.some((d) => d.items.some((it) => /轉隊費|入札金/.test(it.k))) ? ["轉隊費"] : [])].join("、");
  return `<p class="faq-more"><a href="${BASE}player/${p.slug}/contract/">💰 ${esc(p.name)}薪水與合約(${esc(kw)})→</a></p>`;
}

// FAQ 的答案:找第一個鍵名含關鍵字的項目;沒有就照實說未公開
function contractAnswer(c, kws) {
  for (const d of c.deals) for (const it of d.items)
    if (kws.some((k) => it.k.includes(k)))
      return { d, it };
  return null;
}
// 同一問題的所有說法(年薪常有「美元報導」與「日媒推定日圓」兩種),並列不取捨
function contractAnswers(c, kws) {
  const out = [];
  for (const d of c.deals) for (const it of d.items)
    // 「(制度)」是聯盟規定(亞援上限),不是這位球員本人的金額,不拿來回答
    if (kws.some((k) => it.k.includes(k)) && it.basis !== "unknown" && !it.k.includes("制度")) out.push({ d, it });
  return out;
}

// 國際賽(經典賽)頁。**獨立網址**,不是球員頁的一個段落 —— 這是使用者 2026-11-08
// 指定的:「國際賽和職業賽事要是不同的連結」。
//
// 獨立網址的代價是薄頁風險,所以沿用站上既有的閘門(表現頁 164 頁 noindex、合約頁、
// 消息獨立頁都是同一個規矩):內容量不足的仍然出頁、仍從球員頁連得到,
// 只是 noindex,follow 且不進 sitemap。門檻看 intlRich()(≥10 打數或 ≥3.0 局),
// **不看出賽場次** —— 場次對投手是壞代理,後援 2 場投 5.2 局比打者 3 場 10 打數內容多。
// 手動登錄的國際賽(目前只有 2024 十二強)。出處用上標編號連到頁尾清單 ——
// 跟合約頁同一套(那是站上「全站零外媒連結」的既有例外:手動登錄的事實需要可查證的出處)。
function manualSections() {
  const evs = intlManual.events || [];
  if (!evs.length) return "";
  return evs.map((ev) => {
    const sup = (src) => (src || []).map((i) => `<a class="ct-sup" href="#${ev.id}-src-${i + 1}">[${i + 1}]</a>`).join("");
    // 連到該球員的國際賽頁(那裡有這個賽事的逐筆表現),沒有 slug 才退回純文字
    const pRow = (x) =>
      `<tr><td class="fg-name">${x.slug ? `<a href="${BASE}player/${x.slug}/international/">${esc(x.name)}</a>` : esc(x.name)}</td>` +
      `<td class="fg-lv">${esc(x.org || "")}</td>` +
      `<td class="fg-lv">${x.played ? "參賽" : "未參賽"}</td>` +
      `<td>${esc(x.note || "")}${sup(x.src)}</td></tr>`;
    // 逐場的 note 原本整個不會印出來 —— 亞運「6 局提前結束」那種查證過的事實
    // 寫在資料裡卻沒有任何頁面看得到(2026-11-14 加亞冠賽時發現)。有 note 才多開一欄。
    const anyNote = ev.games.some((g) => g.note);
    const gRow = (g) =>
      `<tr><td class="fg-name">${esc(g.date)}</td><td class="fg-lv">${esc(g.stage)}</td>` +
      `<td class="fg-lv">${esc(g.opp)}</td><td class="ct-v">${esc(g.score || "—")}</td>` +
      // **還沒打的場次不能印「敗」。** win 沒有值代表賽程還在前面(亞冠賽 11/15 季軍戰),
      // 原本的 `g.win ? "勝" : "敗"` 會把未開打的場次寫成中華隊輸了。
      `<td class="ct-v">${g.win === true ? "勝" : g.win === false ? "敗" : "未開打"}${sup(g.src)}</td>` +
      `${anyNote ? `<td>${esc(g.note || "")}</td>` : ""}</tr>`;
    return `<h2>${esc(ev.name)}（${esc(ev.result)}）</h2>` +
      // MVP 不是每個賽事都有(亞運那屆就沒有收錄),空值時不要印出標籤 ——
      // 原本會變成「賽會最有價值球員。」這種半截句子。
      `<p>${esc(padZh(ev.headline))}。${esc(padZh(ev.record))}` +
      `${ev.mvp ? `；賽會最有價值球員${esc(ev.mvp)}` : ""}。` +
      `${esc(ev.venue)}。</p>` +
      // 賽事還在進行中的話要寫明資料截到哪一天 —— 不然讀者沒辦法分辨
      // 「1 勝 2 敗」是最終戰績還是打到一半的戰績。
      (ev.in_progress
        ? `<p class="sc-note"><b>這個賽事還在進行中</b>（資料截至 ${esc(ev.status_asof || "")}）：`
          + `${esc(padZh(ev.status || ""))}</p>`
        : "") +
      // 主辦方與資料限制寫在各賽事自己的 data_caveat —— 原本硬寫「世界棒壘球總會主辦」,
      // 亞運是亞洲奧林匹克理事會辦的,那句話套到亞運上就是錯的。
      `<p class="sc-note">${esc(ev.data_caveat || "")}</p>` +
      (ev.see_also
        ? `<p class="faq-more"><a href="${BASE}${String(ev.see_also.url).replace(/^\//, "")}">`
          + `${esc(ev.see_also.label)} →</a></p>`
        : "") +
      // 分兩組。**這個站追蹤的是旅外球員,但「當時旅外」和「現在旅外」是兩回事** ——
      // 冠軍戰的三名後援(張奕、陳冠宇、林凱威)當時全是中職,林安可也是,他們後來才旅外。
      // 混在一起列會讓讀者以為 2024 年中華隊有七位旅外,那是錯的(實際是三位,還有一位退出)。
      [["當時的旅外球員", true], ["當時效力中職、現在旅外", false]].map(([label, then]) => {
        const xs = ev.players.filter((x) => !!x.overseas_then === then);
        return xs.length
          ? `<h3>${label}（${xs.length} 位）</h3>` +
            `<div class="table-scroll"><table class="fg-table ct-table">` +
            `<thead><tr><th class="fg-name">球員</th><th class="fg-lv">當時所屬</th><th class="fg-lv">是否參賽</th><th>備註</th></tr></thead>` +
            `<tbody>${xs.map(pRow).join("")}</tbody></table></div>`
          : "";
      }).join("") +
      // 逐場表現。**標題必須寫「報導中可查到的」而不是「逐場數據」** —— 實測過,
      // 媒體賽後報導只寫當場焦點球員,不列每位球員的明細,所以這裡本來就不可能完整。
      // 把它叫做逐場數據就是對讀者失準(跟合約頁標題承諾「轉隊費」是同一種錯)。
      (ev.players.some((x) => (x.performances || []).length)
        ? `<h3>報導中可查到的表現</h3>` +
          `<p class="sc-note">官方逐場個人紀錄拿不到，這一節是從各家賽後報導裡能查到的部分，` +
          `每一筆附出處。<b>這不是完整逐場數據</b> —— 賽後報導通常只寫當場焦點球員，` +
          `沒被寫到的場次就是查不到，不是沒上場。也不自行換算防禦率或打擊率：` +
          `報導寫的「失分」不等於「自責分」，換算就是推論。</p>` +
          ev.players.filter((x) => (x.performances || []).length).map((x) =>
            `<h4>${x.slug ? `<a href="${BASE}player/${x.slug}/">${esc(x.name)}</a>` : esc(x.name)}</h4>` +
            `<ul class="ct-terms">` +
            x.performances.map((g) =>
              `<li><b>${esc(g.date)}　${esc(g.stage)}　對${esc(g.opp)}</b>：${esc(g.line)}` +
              `${g.note ? `（${esc(g.note)}）` : ""}${sup(g.src)}</li>`).join("") +
            `</ul>` +
            (x.perf_note ? `<p class="sc-note">${esc(x.perf_note)}</p>` : "")).join("")
        : "") +
      `<h3>中華隊賽程與賽果</h3>` +
      `<div class="table-scroll"><table class="fg-table ct-table">` +
      `<thead><tr><th class="fg-name">日期</th><th class="fg-lv">階段</th><th class="fg-lv">對手</th><th class="ct-v">比數</th><th class="ct-v">結果</th>${anyNote ? `<th>備註</th>` : ""}</tr></thead>` +
      `<tbody>${ev.games.map(gRow).join("")}</tbody></table></div>` +
      (ev.team_stats
        ? `<h3>中華隊團隊數據</h3>` +
          `<p class="sc-note">這一組是${esc(ev.team_stats.basis)}${sup(ev.team_stats.src)}，` +
          `不是官方原始資料，也不是個人數據的加總 —— 列出來是因為官方逐場個人資料拿不到，` +
          `團隊層級至少能看出這支球隊怎麼贏的。</p>` +
          `<div class="table-scroll"><table class="fg-table ct-table">` +
          `<thead><tr><th class="fg-name">項目</th><th>數據</th></tr></thead><tbody>` +
          [["打擊", ev.team_stats.bat], ["投球", ev.team_stats.pit], ["守備", ev.team_stats.fld]]
            .filter(([, o]) => o)
            .map(([lab, o]) =>
              `<tr><td class="fg-name">${esc(lab)}</td><td>` +
              Object.entries(o).map(([k, v]) => `${esc(k)} ${esc(String(v))}`).join("、") +
              `</td></tr>`).join("") +
          `</tbody></table></div>`
        : "") +
      (ev.awards && ev.awards.length
        ? `<p>賽會個人獎項：${esc(ev.awards.join("、"))}。${esc(ev.awards_note || "")}</p>`
        : "") +
      (ev["_涵蓋範圍"] ? `<p class="sc-note">${esc(ev["_涵蓋範圍"])}</p>` : "") +
      // 矛盾要給讀者看,不是藏在維護註記裡 —— 這頁的數字來自多個二手來源,
      // 讀者有權知道哪幾項各家說法不同。
      (ev["_矛盾記錄"] ? `<h3>來源不一致的地方</h3><p class="sc-note">${esc(ev["_矛盾記錄"])}</p>` : "") +
      `<h3>資料來源</h3><ol class="ct-src">` +
      ev.sources.map((x, i) =>
        `<li id="${ev.id}-src-${i + 1}">${esc(x.org)}（${esc(x.date || "")}）：` +
        `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` +
        `${x.basis ? `<span class="ct-prov">${esc(x.basis)}</span>` : ""}</li>`).join("") +
      `</ol>`;
  }).join("");
}

function intlPages() {
  const urls = [];
  if (!(intlData.players || []).length) return urls;
  const bySlug = new Map([...data.players, ...alumni].map((p) => [String(p.id), p]));
  const games = intlData.games || [];
  const hub = [];
  let noidx = 0;
  let made = 0;

  // 經典賽的「屆」用年份分;資格賽要分開標,它不是正賽
  const evLabel = (r) => [...new Set(r.games.map((g) => `${g.season} ${g.event}`))].sort();
  // **分母撐不起來就不要印率值。** 這是站上既有的規矩(src/lib/recap.js 的 thinSample,
  // 以及 audit_dist.py 的「摘要防禦率 > 25」檢查):倪福德只拿到 1 個出局數,
  // 算出來的防禦率是 54.00;鄭浩均 5 個出局數算出 43.20。那種數字不是「表現很差」,
  // 是「樣本太小,率值沒有意義」,寫出來會誤導。改成只報原始數(自責分/安打數)。
  const ERA_MIN_OUTS = 9;   // 3.0 局
  const AVG_MIN_AB = 10;
  const eraOk = (q) => !!(q && q.outs >= ERA_MIN_OUTS && q.era);
  const avgOk = (b) => !!(b && b.ab >= AVG_MIN_AB && b.avg);
  const eraTxt = (q) => (eraOk(q) ? q.era : "—");
  // note 本身就是完整敘述,直接用;只是取掉結尾句號免得和外層重複
  const esc0 = (t) => String(t).replace(/。$/, "");
  const avgTxt = (b) => (avgOk(b) ? b.avg : "—");

  // **走聯集,不只走經典賽。** 2026-11-10 把十二強接進逐球員頁時發現:林家正、林安可、
  // 張奕、陳冠宇四位有十二強資料但沒有經典賽資料,原本的迴圈只跑 intlData.players,
  // 他們就永遠拿不到頁面(而他們正是冠軍戰的主角)。
  const allPlayers = [...data.players, ...alumni];
  const wbcBySlug = new Map();
  for (const r of intlData.players) {
    const pp = bySlug.get(String(r.id));
    if (pp) wbcBySlug.set(pp.slug, r);
  }
  const slugs = [...new Set([...wbcBySlug.keys(), ...intlManualBySlug.keys()])];
  for (const slug of slugs) {
    const p = allPlayers.find((x) => x.slug === slug);
    if (!p) continue;                   // 名單上的本土球員站上沒有頁面,略過
    const n = p.name;
    const manual = intlManualBySlug.get(slug) || [];
    // 沒有經典賽資料的人用空殼,下面的經典賽區塊會自動略過
    const r = wbcBySlug.get(slug) || { id: null, games: [], g: 0 };
    const hasWbc = !!wbcBySlug.get(slug);
    // 夠不夠索引:經典賽的量,或手動賽事有 2 筆以上可查到的表現
    const manualPerf = manual.reduce((a, m) => a + (m.pl.performances || []).length, 0);
    // 手動賽事的收錄門檻要和經典賽的「看實際內容量」一致。只數筆數會不一致 ——
    // 王彥程單場先發 7 局(比經典賽的 3 局門檻還多)會因為只有一筆而被判薄頁。
    // 所以一筆紮實的表現(資料裡標 substantial,見 intl_manual.json 的 _收錄門檻)就夠,
    // 或兩筆以上片段式的也算。
    const manualSolid = manual.reduce((a, m) =>
      a + (m.pl.performances || []).filter((g) => g.substantial).length, 0);
    const rich = intlRich(wbcBySlug.get(slug)) || manualSolid >= 1 || manualPerf >= 2;
    const b = r.bat_total || null;
    const q = r.pit_total || null;
    const evs = hasWbc ? evLabel(r) : [];

    // 各屆累計
    const byEv = new Map();
    for (const g of r.games) {
      const k = `${g.season} ${g.event}`;
      const a = byEv.get(k) || { g: 0, ab: 0, h: 0, hr: 0, rbi: 0, bb: 0, outs: 0, so: 0, er: 0 };
      a.g += 1;
      if (g.bat) { a.ab += g.bat.ab; a.h += g.bat.h; a.hr += g.bat.hr; a.rbi += g.bat.rbi; a.bb += g.bat.bb; }
      if (g.pit) { a.outs += g.pit.outs; a.so += g.pit.so; a.er += g.pit.er; }
      byEv.set(k, a);
    }
    const isBat = !!(b && b.ab);
    const evHead = isBat
      ? `<thead><tr><th class="fg-name">賽事</th><th class="fg-lv">場</th><th class="ct-v">打數</th><th class="ct-v">安打</th><th class="ct-v">全壘打</th><th class="ct-v">打點</th><th class="ct-v">打擊率</th></tr></thead>`
      : `<thead><tr><th class="fg-name">賽事</th><th class="fg-lv">場</th><th class="ct-v">投球局數</th><th class="ct-v">三振</th><th class="ct-v">自責分</th><th class="ct-v">防禦率</th></tr></thead>`;
    const evRows = [...byEv.entries()].map(([k, a]) => isBat
      ? `<tr><td class="fg-name">${esc(k)}</td><td class="fg-lv">${a.g}</td><td class="ct-v">${a.ab}</td><td class="ct-v">${a.h}</td><td class="ct-v">${a.hr}</td><td class="ct-v">${a.rbi}</td><td class="ct-v">${a.ab ? `${(a.h / a.ab).toFixed(3)}`.replace(/^0/, "") : "—"}</td></tr>`
      : `<tr><td class="fg-name">${esc(k)}</td><td class="fg-lv">${a.g}</td><td class="ct-v">${Math.floor(a.outs / 3)}.${a.outs % 3}</td><td class="ct-v">${a.so}</td><td class="ct-v">${a.er}</td><td class="ct-v">${a.outs ? (a.er * 27 / a.outs).toFixed(2) : "—"}</td></tr>`).join("");

    // 逐場
    const gHead = isBat
      ? `<thead><tr><th class="fg-name">日期</th><th class="fg-lv">對手</th><th class="ct-v">打數</th><th class="ct-v">安打</th><th class="ct-v">全壘打</th><th class="ct-v">打點</th><th class="ct-v">保送</th></tr></thead>`
      : `<thead><tr><th class="fg-name">日期</th><th class="fg-lv">對手</th><th class="ct-v">投球局數</th><th class="ct-v">三振</th><th class="ct-v">被安打</th><th class="ct-v">自責分</th></tr></thead>`;
    const gRows = r.games.slice().sort((x, y) => (x.date < y.date ? -1 : 1)).map((g) => {
      const gm = games.find((z) => z.date === g.date);
      const sc = gm && gm.score ? `${gm.score}${gm.win ? " 勝" : gm.win === false ? " 敗" : ""}` : "";
      const opp = `${esc(g.opp)}${sc ? `<span class="pg-sc">（${esc(sc)}）</span>` : ""}`;
      return isBat && g.bat
        ? `<tr><td class="fg-name">${esc(g.date)}</td><td class="fg-lv">${opp}</td><td class="ct-v">${g.bat.ab}</td><td class="ct-v">${g.bat.h}</td><td class="ct-v">${g.bat.hr}</td><td class="ct-v">${g.bat.rbi}</td><td class="ct-v">${g.bat.bb}</td></tr>`
        : !isBat && g.pit
          ? `<tr><td class="fg-name">${esc(g.date)}</td><td class="fg-lv">${opp}</td><td class="ct-v">${Math.floor(g.pit.outs / 3)}.${g.pit.outs % 3}</td><td class="ct-v">${g.pit.so}</td><td class="ct-v">${g.pit.h}</td><td class="ct-v">${g.pit.er}</td></tr>`
          : `<tr><td class="fg-name">${esc(g.date)}</td><td class="fg-lv">${opp}</td><td class="ct-v" colspan="5">未留下紀錄</td></tr>`;
    }).join("");

    const lead = isBat
      ? `${n}在世界棒球經典賽系列出賽 ${r.g} 場，累計 ${b.ab} 個打數、${b.h} 支安打`
        + `${b.hr ? `、${b.hr} 轟` : ""}${b.rbi ? `、${b.rbi} 分打點` : ""}`
        + `${avgOk(b) ? `，打擊率 ${b.avg}` : ""}。`
        + `參賽屆數 ${evs.length} 屆（${evs.join("、")}）。`
      : q && q.outs
        ? `${n}在世界棒球經典賽系列出賽 ${r.g} 場，累計 ${q.ip} 局、${q.so} 次三振、自責分 ${q.er}`
          + `${eraOk(q) ? `，防禦率 ${q.era}` : "（投球局數太少，不列防禦率）"}。`
          + `參賽屆數 ${evs.length} 屆（${evs.join("、")}）。`
        : `${n}入選過經典賽中華隊並登錄 ${r.g} 場，但沒有留下打擊或投球紀錄。參賽屆數 ${evs.length} 屆（${evs.join("、")}）。`;

    // 手動登錄賽事(十二強)的摘要句。沒有經典賽資料的人,lead 就以這個為主。
    const manualLead = manual.map(({ ev, pl }) =>
      pl.played
        ? `${n}是${ev.name}中華隊成員（${ev.result}）` +
          `${pl.overseas_then ? "" : "，當時效力中職"}` +
          `${(pl.performances || []).length ? `，報導中可查到 ${pl.performances.length} 場表現` : ""}。`
        : `${n}${esc0(pl.note || `入選${ev.name}中華隊名單但未參賽`)}（${ev.name}，中華隊${ev.result}）。`
    ).join("");
    const leadAll = padZh((hasWbc ? lead : "") + manualLead);

    const faqs = padFaq([
      ...(hasWbc ? [[`${n}打過幾屆經典賽?`, `${evs.length} 屆：${evs.join("、")}。`]] : []),
      ...(!hasWbc ? [] : [isBat
        ? [`${n}經典賽的打擊成績是多少?`, `出賽 ${r.g} 場、${b.ab} 個打數、${b.h} 支安打、${b.hr} 轟、${b.rbi} 分打點`
            + `${avgOk(b) ? `，打擊率 ${b.avg}。` : "。打數太少，打擊率沒有參考價值，所以不列。"}`]
        : [`${n}經典賽的投球成績是多少?`, q && q.outs
          ? `出賽 ${r.g} 場、投 ${q.ip} 局、${q.so} 次三振、自責分 ${q.er}`
            + `${eraOk(q) ? `，防禦率 ${q.era}。` : "。投球局數太少，防禦率沒有參考價值，所以不列。"}`
          : `登錄 ${r.g} 場但沒有留下投球紀錄。`]]),
      ...manual.map(({ ev, pl }) => [
        padZh(`${n}在${ev.name}的表現如何?`),
        pl.played
          ? ((pl.performances || []).length
            ? pl.performances.map((g) => `${g.date} ${g.stage}對${g.opp}：${g.line}`).join("；") + "。"
              + "官方逐場個人紀錄拿不到，這些是各家報導裡能查到的部分，沒被寫到的場次是查不到，不是沒上場。"
            : `有出賽，但各家報導沒有寫出可引用的個人數據。`)
          : `${esc0(pl.note || "未參賽")}。`,
      ]),
      // 「還缺什麼」只能列站上真的沒有的賽事,所以走 UNCOVERED_EVENTS,不寫死賽事名 ——
      // 寫死的話收錄一項就會變成自己打自己(亞運 2026-11-13、亞冠賽 2026-11-14 各犯一次)。
      ...(UNCOVERED_EVENTS.length
        ? [[`這頁有${UNCOVERED_EVENTS.join("、")}的成績嗎?`,
            `沒有。${UNCOVERED_EVENTS.length > 1 ? "這些賽事" : "這個賽事"}沒有可以引用的官方逐場個人資料，`
            + `也還沒有逐筆查證的報導整理，所以不列，不用其他來源的數字湊。`]]
        : []),
    ]);

    // 頁名依「頁面真的有什麼」而定。三種:兩者都有、只有經典賽、只有十二強。
    // 這是合約頁「標題承諾轉隊費卻只有 4 頁真的有」那個教訓的延伸。
    const kind = hasWbc && manual.length ? "both" : hasWbc ? "wbc" : "manual";
    const pageName = kind === "both" ? "國際賽成績" : kind === "wbc" ? "經典賽成績" : `${manual[0].ev.short || manual[0].ev.name}成績`;
    const h1 = kind === "both"
      ? `${n}國際賽成績｜經典賽逐場數據與 ${manual.map((m) => m.ev.short || m.ev.name).join("、")}`
      : kind === "wbc"
        ? `${n}經典賽成績｜逐場數據與各屆累計`
        : `${n}的 ${manual.map((m) => m.ev.short || m.ev.name).join("、")}成績`;

    // 十二強區塊。逐場明細只有冠軍戰完整(維基冠軍賽條目引用官方記分板),
    // 其餘場次只有被記載的事件,所以標題寫「報導與紀錄中可查到的表現」。
    const manualHtml = manual.map(({ ev, pl }) => {
      // **這一頁沒有來源清單**(清單在 /international/),所以上標要連到那一頁的 anchor。
      // 原本和總覽頁共用同一段寫法,連的是本頁的 `#<賽事>-src-N` —— 那個 anchor 在
      // 球員頁上不存在,點了完全不動(2026-11-14 抓到;audit_dist.py 查站內連結與文案,
      // 不查頁內 anchor,所以一直沒被抓到)。
      const sup = (src) => (src || []).map((i) =>
        `<a class="ct-sup" href="${BASE}international/#${ev.id}-src-${i + 1}">[${i + 1}]</a>`).join("");
      const perf = pl.performances || [];
      return `<h2>${esc(ev.name)}（中華隊${esc(ev.result)}）</h2>` +
        `<p>${esc(pl.overseas_then ? `當時效力${pl.org}。` : `當時效力${pl.org}，是這個站後來才收錄的旅外球員。`)}` +
        `${esc(pl.note || "")}</p>` +
        (perf.length
          ? `<h3>報導與紀錄中可查到的表現</h3><ul class="ct-terms">` +
            perf.map((g) =>
              `<li><b>${esc(g.date)}　${esc(g.stage)}　對${esc(g.opp)}</b>：${esc(g.line)}` +
              `${g.note ? `（${esc(g.note)}）` : ""}${sup(g.src)}</li>`).join("") +
            `</ul>` +
            (pl.perf_note ? `<p class="sc-note">${esc(pl.perf_note)}</p>` : "")
          : `<p class="sc-note">${esc(pl.played ? "各家報導沒有寫出可引用的個人數據，所以不列。" : "未參賽。")}</p>`) +
        `<p class="sc-note">${esc(ev.data_caveat || "")}` +
        `上面是從各家報導與公開紀錄裡逐筆查證、附出處的部分，不是完整逐場數據 —— ` +
        `沒被寫到的場次是查不到，不是沒上場。` +
        `完整的賽程賽果與來源清單在` +
        `<a href="${BASE}international/">國際賽總覽</a>。</p>`;
    }).join("");

    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}player/${p.slug}/">${esc(n)}</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(pageName)}</span></nav>` +
      `<h1>${esc(h1)}</h1>` +
      `<p class="pd-intro">${esc(leadAll)}</p>` +
      (hasWbc
        ? `<h2>世界棒球經典賽</h2>` +
          `<p class="sc-note">這一節的數字取自大聯盟官方的經典賽逐場紀錄，未經任何推算。</p>` +
          `<h3>各屆累計</h3><div class="table-scroll"><table class="fg-table ct-table">${evHead}<tbody>${evRows}</tbody></table></div>` +
          `<h3>逐場成績</h3><div class="table-scroll"><table class="fg-table ct-table">${gHead}<tbody>${gRows}</tbody></table></div>`
        : "") +
      manualHtml +
      `<h2>常見問題</h2>` + faqs.map(([qq, aa]) => `<h3>${esc(qq)}</h3><p>${esc(aa)}</p>`).join("") +
      `<p class="faq-more"><a href="${BASE}player/${p.slug}/">看${esc(n)}的職業賽成績 →</a>　` +
      `<a href="${BASE}international/">其他台將的國際賽成績 →</a></p>` +
      `</article>`;

    mkdirSync(resolve(DIST, "player", p.slug, "international"), { recursive: true });
    writeFileSync(resolve(DIST, "player", p.slug, "international", "index.html"), renderPage(template, {
      // 標題不承諾頁面沒有的東西(合約頁「轉隊費」那個教訓):率值不可靠就寫場次
      // 「張奕2024 十二強成績」會黏在一起,而且後段再寫一次賽事名就重複了。
      // 只有手動賽事時,前段寫「{名}的{賽事}成績」,後段寫中華隊戰績與可查場數。
      // 只有經典賽時,頁名已經是「經典賽成績」,後段再寫「經典賽」就重複了;
      // 兩者都有時才需要標明這段屬於哪個賽事。
      title: (hasWbc
        ? `${n}的${pageName}｜${manual.length ? "經典賽 " : ""}${evs.length} 屆`
          + `${avgOk(b) ? `打擊率 ${b.avg}` : eraOk(q) ? `防禦率 ${q.era}` : `出賽 ${r.g} 場`}`
          + `${manual.length ? `、${manual.map((m) => `${m.ev.short || m.ev.name}${m.ev.result}`).join("、")}` : ""}`
        : `${n}的 ${manual.map((m) => m.ev.short || m.ev.name).join("、")}成績｜中華隊${manual[0].ev.result}`
          + `${manualPerf ? `、報導可查 ${manualPerf} 場` : "，入選未參賽"}`)
        + `｜旅外球員情報站`,
      description: clampDesc(leadAll, 155),
      canonical: `${SITE}player/${p.slug}/international/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra: (rich ? "" : `<meta name="robots" content="noindex,follow" />\n    `) + ldScript({
        "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: faqs.map(([qq, aa]) => ({ "@type": "Question", name: qq, acceptedAnswer: { "@type": "Answer", text: aa } })),
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: n, item: `${SITE}player/${p.slug}/` },
          { "@type": "ListItem", position: 3, name: pageName, item: `${SITE}player/${p.slug}/international/` },
        ],
      }),
    }));
    made++;
    if (rich) urls.push(`${SITE}player/${p.slug}/international/`); else noidx++;
    // **只有經典賽資料的人才進經典賽總表。** 否則林家正、張奕這些只有十二強的人
    // 會以 0 場、「未留下紀錄」出現在經典賽表裡 —— 那是錯的,他們沒打過經典賽,
    // 不是打過而沒紀錄。他們在十二強那一節已經列了。
    if (hasWbc) hub.push({
      slug: p.slug, n, g: r.g, evs: evs.length, isBat,
      alumni: !data.players.some((x) => x.slug === p.slug),
      stat: isBat ? `${b.ab} 打數 ${b.h} 安 ${b.hr} 轟` : q && q.outs ? `${q.ip} 局 ${q.so} K` : "未留下紀錄",
      rate: isBat ? avgTxt(b) : eraTxt(q),   // 不可靠時 avgTxt/eraTxt 回 "—"
    });
  }

  // ───── 總覽頁 ─────
  const gRow = (g) =>
    `<tr><td class="fg-name">${esc(g.date)}</td><td class="fg-lv">${esc(g.event)}</td>` +
    `<td class="fg-lv">${esc(g.home ? "主" : "客")}</td><td class="fg-lv">${esc(g.opp)}</td>` +
    `<td class="ct-v">${esc(g.score || "—")}</td><td class="ct-v">${g.win === true ? "勝" : g.win === false ? "敗" : "—"}</td></tr>`;
  const gameTbl = games.length
    ? `<div class="table-scroll"><table class="fg-table ct-table">` +
      `<thead><tr><th class="fg-name">日期</th><th class="fg-lv">賽事</th><th class="fg-lv">主客</th><th class="fg-lv">對手</th><th class="ct-v">比數</th><th class="ct-v">結果</th></tr></thead>` +
      `<tbody>${games.map(gRow).join("")}</tbody></table></div>`
    : "";
  const pRow = (h) =>
    `<tr><td class="fg-name"><a href="${BASE}player/${h.slug}/international/">${esc(h.n)}</a></td>` +
    `<td class="fg-lv">${h.g}</td><td class="fg-lv">${h.evs}</td>` +
    `<td class="ct-v">${esc(h.stat)}</td><td class="ct-v">${esc(h.rate)}</td></tr>`;
  const pHead = `<thead><tr><th class="fg-name">球員</th><th class="fg-lv">場</th><th class="fg-lv">屆</th><th class="ct-v">累計</th><th class="ct-v">打擊率／防禦率</th></tr></thead>`;
  const groups = [["現役旅外", false], ["歷代前輩", true]].map(([label, al]) => {
    const xs = hub.filter((h) => h.alumni === al).sort((x, y) => y.g - x.g || y.evs - x.evs);
    return xs.length
      ? `<h2>${label}（${xs.length} 位）</h2><div class="table-scroll"><table class="fg-table ct-table">${pHead}<tbody>${xs.map(pRow).join("")}</tbody></table></div>`
      : "";
  }).join("");
  const wins = games.filter((g) => g.win === true).length;
  // 標題與摘要要跟頁面真的有的東西一致。這頁除了經典賽逐場數據,還有手動登錄的
  // 2024 十二強那一節,所以可以稱「國際賽」;但**逐球員頁只有經典賽,標題就只能寫經典賽**
  // (合約頁標題承諾「轉隊費」卻只有 4 頁真的有,是同一種錯)。
  const manualNames = (intlManual.events || []).map((e) => e.short || e.name);
  // padZh:賽事名以年份開頭,「另有2024 十二強」會黏在一起(這一句同時是 meta description)。
  const idxLead = padZh(`整理台灣旅外球員的國際賽成績：世界棒球經典賽逐場數據共 ${hub.length} 位、`
    + `${games.length} 場（中華隊 ${wins} 勝 ${games.length - wins} 敗）`
    + `${manualNames.length ? `，另有${manualNames.join("、")}的賽程賽果與旅外球員` : ""}。`
    + `每位球員各有獨立頁面可看逐場數據。`);
  const idxBody =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">國際賽成績</span></nav>` +
    `<h1>台灣旅外球員國際賽成績總覽</h1>` +
    `<p class="pd-intro">${esc(idxLead)}</p>` +
    `<p class="sc-note">收錄範圍：世界棒球經典賽 2017、2023、2026 預賽與 2025 資格賽，` +
    `數字取自大聯盟官方的逐場紀錄，未經任何推算。` +
    // 手動登錄的賽事會一直增加,這段文案不能寫死賽事名與主辦單位
    // (加進亞運之後,原文還在說「亞運尚未收錄」)。
    `${manualNames.length
      ? `${manualNames.join("、")}各自另成一節，只有賽事層級的事實與報導中查得到的個別表現，每一項都附出處 —— `
        + `這些賽事沒有可以引用的官方逐場個人數據，所以不列個人累計，也不用其他來源的數字湊。`
      : ""}` +
    `${UNCOVERED_EVENTS.length ? `${UNCOVERED_EVENTS.join("、")}還沒有逐筆查證的整理，尚未收錄。` : ""}</p>` +
    groups +
    manualSections() +
    `<h2>中華隊歷屆經典賽賽果</h2>` + gameTbl +
    `<p class="sc-note">資料更新：${esc(intlData.updated || "")}。</p>` +
    `<p class="faq-more"><a href="${BASE}">回首頁看現役球員 →</a>　<a href="${BASE}alumni/">歷代前輩 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "international"), { recursive: true });
  writeFileSync(resolve(DIST, "international", "index.html"), renderPage(template, {
    // 手動登錄的賽事會一直加,標題不能跟著無限長(第 3 項進來就 53 個字,超過搜尋結果
    // 顯示得完的長度)。年份在標題裡拿掉 —— 「十二強、亞運、亞冠賽」這三個詞才是人在搜的,
    // 年份留在 h1、內文與各節標題裡(那裡才需要精確到是哪一屆)。
    title: `台灣旅外球員國際賽成績總覽｜經典賽逐場數據`
      + `${manualNames.length
        ? `、${[...new Set(manualNames.map((x) => x.replace(/^20\d\d\s*/, "")))].join("、")}`
        : ""}｜旅外球員情報站`,
    description: clampDesc(idxLead, 155),
    canonical: `${SITE}international/`,
    bodyHtml: siteWrap(idxBody),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
        { "@type": "ListItem", position: 2, name: "經典賽成績", item: `${SITE}international/` },
      ],
    }),
  }));
  urls.push(`${SITE}international/`);
  // hub 只含有經典賽資料的人(刻意的),所以不能拿它當總頁數 —— 用實際產生的頁數。
  console.log(`國際賽頁:${made} 頁(收錄 ${made - noidx}、內容量不足 noindex ${noidx})`
    + `;經典賽 ${hub.length} 位、手動登錄賽事 ${intlManualBySlug.size} 位 + 總覽頁`);
  return urls;
}

function contractPages() {
  const all = Object.entries(contracts.players || {});
  const bySlug = new Map([...data.players, ...alumni].map((p) => [p.slug, p]));
  const urls = [];
  const hub = [];
  let noidx = 0;
  for (const [slug, c] of all) {
    const p = bySlug.get(slug);
    if (!p) { console.warn(`  [合約] ${slug} 不在現役/歷代名單,略過`); continue; }
    const n = c.name || p.name;
    const sup = (src) => (src || []).map((i) => `<a class="ct-sup" href="#src-${i + 1}">[${i + 1}]</a>`).join("");
    const deals = c.deals.map((d) => {
      const rows = d.items.map((it) =>
        `<tr><td class="fg-name">${esc(it.k)}</td><td class="ct-v">${esc(it.v)}</td>` +
        `<td class="fg-lv"><span class="ct-basis ct-${esc(it.basis)}">${BASIS_ZH[it.basis] || ""}</span></td><td class="fg-lv">${sup(it.src)}</td></tr>`).join("");
      const meta = [d.team && `球團:${d.team}`, d.from && `原球隊:${d.from}`, d.signed && `簽約:${d.signed.replaceAll("-", "/")}`,
        d.number && `背號 ${d.number}`, d.route && `管道:${d.route}`].filter(Boolean).join("　");
      return `<h2>${esc(d.label)}</h2>` + (meta ? `<p class="ct-meta">${esc(meta)}</p>` : "") +
        `<div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th class="fg-name">項目</th><th class="ct-v">內容</th><th class="fg-lv">性質</th><th class="fg-lv">出處</th></tr></thead><tbody>${rows}</tbody></table></div>` +
        (d.note ? `<p class="sc-note">${esc(d.note)}</p>` : "");
    }).join("");
    // 逐年薪資:新的在上。同一年有多種說法(美元報導 vs 日媒推定)就各佔一列
    const yearly = [...(c.yearly || [])].sort((a, b) => b.year - a.year);
    const yearlyHtml = yearly.length
      ? `<h2>逐年薪資</h2><div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th>年份</th><th class="fg-lv">球隊</th><th class="ct-v">薪資</th><th class="fg-lv">性質</th><th class="fg-lv">出處</th></tr></thead><tbody>` +
        yearly.map((y) => `<tr><td>${y.year}</td><td class="fg-lv">${esc(y.team || "")}</td><td class="ct-v">${esc(y.v)}</td>` +
          `<td class="fg-lv"><span class="ct-basis ct-${esc(y.basis)}">${BASIS_ZH[y.basis] || ""}</span></td><td class="fg-lv">${sup(y.src)}</td></tr>`).join("") +
        `</tbody></table></div><p class="sc-note">每年季後續約(日職「契約更改」)的報導出來後逐年補上;只列報導明寫的年份與金額。</p>`
      : "";
    // 薄頁門檻:合約頁的價值就是金額。整頁沒有任何「有出處的數字」時(只剩育成合約、
    // 背號、登錄名這類非金額事實),對搜「{名}年薪」的人等於沒回答到 —— noindex,follow
    // 且不進 sitemap,但頁面仍存在、仍可從 /contracts/ 與球員頁點進去。11–12 月契約
    // 更改的報導補進來後,下次 build 自動收錄。門檻照既有分佈訂:站上最薄的十頁都是
    // 「1 個有出處的數字」(曹錦輝、鄭宗哲…),所以 1 就算夠,0 才擋。
    const thin = !(c.deals.some((d) => d.items.some((it) => it.basis !== "unknown" && /\d/.test(it.v)))
      || (c.yearly || []).some((y) => /\d/.test(y.v)));
    // 答案優先的摘要(GEO):最新一份合約的前幾項
    const d0 = c.deals[0];
    const lead = `${n} ${d0.label.replace(/^(\d{4})\s*/, "$1 年")}。依目前公開報導,` +
      d0.items.filter((it) => it.basis !== "unknown").map((it) => `${it.k}:${it.v}`).join(";") +
      (d0.items.some((it) => it.basis === "unknown") ? `;${d0.items.filter((it) => it.basis === "unknown").map((it) => it.k).join("、")}未公開` : "") + "。";
    const faqsRaw = [];
    const add = (q, kws, unknownA) => {
      const rs = contractAnswers(c, kws);
      faqsRaw.push({ q, a: rs.length
        ? rs.map((r) => `${r.d.label}${r.it.k === kws[0] ? "" : `的${r.it.k}`}:${r.it.v}(${BASIS_ZH[r.it.basis]})`).join(";") + "。"
        : unknownA });
    };
    // 年薪:有逐年表就用逐年表回答(王建民 2008 400 萬、2009 500 萬),否則用合約項目
    const ys = [...(c.yearly || [])].sort((a, b) => a.year - b.year);
    if (ys.length)
      // 年份與金額之間要用冒號分隔,不能只靠空白、也不能直接黏起來:
      // y.v 可能以數字開頭(「1500 萬日圓」)也可能以中文開頭(推定/單年/月薪/約),
      // 黏起來會造出「2026 年約 100 萬美元」—— 年約 在中文是「年度合約」,
      // 跟原意「2026 年,約 100 萬美元」是兩回事。
      faqsRaw.push({ q: `${n}年薪多少?`, a: ys.map((y) => `${y.year} 年:${y.v}(${BASIS_ZH[y.basis]})`).join(";") + "。" });
    else add(`${n}年薪多少?`, ["年薪"], `${n}的年薪目前沒有可靠的公開數字。`);
    // 其餘問題只在有相關項目時才列:美職業餘簽約沒有「合約年限」「轉隊費」可言,
    // 一律回答「沒有公開」只是雜訊
    const has = (kws) => c.deals.some((d) => d.items.some((it) => kws.some((k) => it.k.includes(k))));
    if (has(["年限"])) add(`${n}的合約是幾年?`, ["年限"], `${n}的合約年限沒有公開。`);
    add(`${n}簽約金多少?`, ["簽約金"], `${n}的簽約金沒有公開報導的數字。`);
    if (has(["轉隊費", "入札金"]))
      add(`${n}的轉隊費(入札金)是多少?`, ["轉隊費", "入札金"], `${n}的轉隊費(媒體也稱入札金)沒有公開金額。`);
    const faqs = padFaq(faqsRaw);
    const faqHtmlStr = `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("");
    // 標題與名詞說明列出的項目要跟頁面真的有的東西一致。原本一律寫「年薪、簽約金、
    // 轉隊費」,但 41 頁裡只有 4 頁真的有轉隊費(入札金)—— 那是新東家付給原中職球團
    // 的錢,高中畢業直接旅外、或美職業餘簽約的人根本沒有這一項。標題承諾頁面沒有的
    // 東西,對點進來的人是失準,對 Google 也像在堆關鍵字。「選擇權」同理(只有 1 頁有)。
    const hasFee = has(["轉隊費", "入札金"]);
    const kwTxt = ["年薪", "簽約金", ...(hasFee ? ["轉隊費"] : has(["年限"]) ? ["合約年限"] : [])].join("、");
    const terms =
      `<h2>名詞說明</h2><ul class="ct-terms">` +
      `<li><b>年薪</b>:球員每季的保障薪資。日本媒體報的「推定年俸」是記者推估,日職球團不公布正式金額。</li>` +
      `<li><b>簽約金</b>:簽約時一次給付、不屬於年薪的款項。</li>` +
      (hasFee ? `<li><b>轉隊費(入札金)</b>:新東家付給球員原中職球團的費用,不是付給球員;台灣媒體常稱「入札金」。</li>` : "") +
      (has(["選擇權"]) ? `<li><b>選擇權</b>:合約最後一年是否執行,由球團(或球員)決定,不是保障年。</li>` : "") +
      `</ul>`;
    const srcs = `<h2>資料來源</h2><ol class="ct-src">` + c.sources.map((s, i) =>
      `<li id="src-${i + 1}">${esc(s.org)}(${esc(s.date || "")}):<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join("") + `</ol>`;
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      `<a href="${BASE}player/${slug}/">${esc(n)}</a><span class="crumb-sep">›</span><span class="crumb-cur">薪水與合約</span></nav>` +
      `<h1>${esc(n)}薪水與合約｜${esc(kwTxt)}整理</h1>` +
      `<p class="pd-intro">${esc(lead)}</p>` +
      `<p class="sc-note">合約金額多數未經官方公布。下表每一項都標明是「媒體報導」或「媒體推估」,並附出處編號;同一項目若各家說法不同,會並列呈現。</p>` +
      yearlyHtml + deals + faqHtmlStr + terms + srcs +
      `<p class="faq-more"><a href="${BASE}player/${slug}/">看${esc(n)}的完整成績 →</a>　<a href="${BASE}contracts/">其他台將薪水與合約 →</a></p>` +
      `</article>`;
    mkdirSync(resolve(DIST, "player", slug, "contract"), { recursive: true });
    writeFileSync(resolve(DIST, "player", slug, "contract", "index.html"), renderPage(template, {
      title: `${n}薪水與合約｜${d0.team || ""}${kwTxt}｜旅外球員情報站`,
      description: clampDesc(lead, 155),
      canonical: `${SITE}player/${slug}/contract/`,
      bodyHtml: siteWrap(body),
      noJs: true,
      headExtra: (thin ? `<meta name="robots" content="noindex,follow" />\n    ` : "") + ldScript({
        "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
      }) + ldScript({
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
          { "@type": "ListItem", position: 2, name: n, item: `${SITE}player/${slug}/` },
          { "@type": "ListItem", position: 3, name: "薪水與合約", item: `${SITE}player/${slug}/contract/` },
        ],
      }),
    }));
    if (thin) noidx++; else urls.push(`${SITE}player/${slug}/contract/`);
    // 總覽表取「最新」一份合約裡的值(古林:2026 續約的推定年薪,不是 2025 的三年總和);
    // 鍵名不是剛好那個欄位(「前 3 年年薪總和」)就把鍵名帶上,免得被讀成單年
    const pick = (kws) => {
      for (const d of [...c.deals].reverse()) for (const it of d.items)
        if (kws.some((k) => it.k.includes(k)) && !it.k.includes("制度"))
          return ["合約年限", "年薪", "簽約金", "合約總值", "合約總額"].includes(it.k) ? it.v : `${it.k}:${it.v}`;
      return "—";
    };
    // 年薪優先取逐年表最新一年(同年多種說法取第一筆),沒有才取合約項目
    // 長約會列到未來年份(卡洛爾到 2030),「最新」取今年(含)以前
    const thisYear = Number(data.season) || new Date().getFullYear();
    const yl = [...(c.yearly || [])].filter((y) => y.year <= thisYear).sort((a, b) => b.year - a.year)[0];
    hub.push({
      slug, n, team: d0.team, lg: d0.league, alumni: !!p.alumni,
      bonus: pick(["簽約金"]),
      salary: yl ? `${yl.year}:${yl.v}` : pick(["年薪"]),
      total: pick(["保障總額", "合約總值", "合約總額", "金額總和"]),
    });
  }
  if (!hub.length) return urls;
  const row = (h) =>
    `<tr><td class="fg-name"><a href="${BASE}player/${h.slug}/contract/">${esc(h.n)}</a></td><td class="fg-lv">${esc(h.team || "")}</td>` +
    `<td class="ct-v">${esc(h.bonus)}</td><td class="ct-v">${esc(h.salary)}</td><td class="ct-v">${esc(h.total)}</td></tr>`;
  const head = `<thead><tr><th class="fg-name">球員</th><th class="fg-lv">球團</th><th class="ct-v">簽約金</th><th class="ct-v">年薪(最新)</th><th class="ct-v">合約總值</th></tr></thead>`;
  // 現役依聯盟分組,已退役/離隊的前輩另成一區(合約多為舊約,與現役比較沒有意義)
  const rows = [["mlb", "現役旅美", false], ["npb", "現役旅日", false], ["kbo", "現役旅韓", false], [null, "歷代前輩", true]].map(([lg, label, al]) => {
    const xs = hub.filter((h) => h.alumni === al && (lg === null || h.lg === lg));
    return xs.length ? `<h2>${label}(${xs.length} 位)</h2><div class="table-scroll"><table class="fg-table ct-table">${head}<tbody>${xs.map(row).join("")}</tbody></table></div>` : "";
  }).join("");
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">薪水與合約</span></nav>` +
    `<h1>台灣旅外球員薪水與合約總覽｜年薪、簽約金、轉隊費</h1>` +
    `<p class="pd-intro">整理台灣旅外球員加盟美日韓職棒的合約內容,共 ${hub.length} 位。金額多為媒體報導或推估,點名字可看每一項的性質與出處。</p>` +
    rows +
    `<p class="sc-note">資料更新:${esc(contracts.updated || "")}。查無可靠報導的項目一律寫「未公開」,不做推算。</p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "contracts"), { recursive: true });
  writeFileSync(resolve(DIST, "contracts", "index.html"), renderPage(template, {
    title: `台灣旅外球員薪水與合約總覽｜年薪、簽約金、轉隊費｜旅外球員情報站`,
    // 名單有 30 幾位,全部串進去會在摘要裡被攔腰切在某個人的名字中間
    // (實測切在「林」)。列到塞得下為止,其餘用「等 N 位」帶過。
    description: (() => {
      const names = hub.map((h) => h.n);
      const take = [];
      for (const n of names) {
        if (take.join("、").length + n.length > 60) break;
        take.push(n);
      }
      const rest = names.length - take.length;
      return clampDesc(`台灣旅外球員加盟美日韓職棒的合約整理:${take.join("、")}${
        rest > 0 ? `等 ${names.length} 位` : ""}的年薪、簽約金、轉隊費(入札金),每項附出處。`, 155);
    })(),
    canonical: `${SITE}contracts/`,
    bodyHtml: siteWrap(body),
    noJs: true,
  }));
  console.log(`薪水與合約:${urls.length + noidx} 頁 + 總覽 /contracts/` +
    (noidx ? `(其中 ${noidx} 頁查無任何有出處的金額 → noindex、不進 sitemap)` : ""));
  return [`${SITE}contracts/`, ...urls];
}

// ---- 台將季後賽表現 /postseason/ ----
// 季後賽只有九、十月有搜尋需求(「徐若熙 季後賽」「台將 季後賽」),資料本來就在
// game_logs(post=true、round=輪次),這頁把四個聯盟的季後賽出賽集中成一頁。
// 沒有任何台將出賽的聯盟照實寫「尚未出賽」,不推測誰會上場。
function postseasonPage() {
  const groups = [
    ["大聯盟季後賽", (p, g) => p.league === "mlb" || g.level === "MLB"],
    ["日本職棒季後賽(CS・日本大賽)", (p) => p.league === "npb"],
    ["韓國職棒季後賽", (p) => p.league === "kbo"],
    ["小聯盟季後賽", (p, g) => p.league === "milb" && g.level !== "MLB"],
  ];
  const fmt = (p, g) => {
    if (g.type === "pitching" || (p.role === "pitcher" && g.ip != null)) {
      const tag = [g.started && "先發", g.win && "勝投", g.loss && "敗投", g.save && "救援成功", g.hold && "中繼成功"].filter(Boolean).join("・");
      return `${g.ip} 局 ${g.h ?? 0} 安 ${g.er ?? g.r ?? 0} 責失 ${g.so ?? 0} K ${g.bb ?? 0} BB` + (tag ? `(${tag})` : "");
    }
    const ex = [g.hr && `${g.hr} 轟`, g.rbi && `${g.rbi} 打點`, g.r && `${g.r} 得分`, g.bb && `${g.bb} 保送`, g.sb && `${g.sb} 盜壘`, g.so && `${g.so} 三振`].filter(Boolean).join("・");
    return `${g.ab ?? 0} 打數 ${g.h ?? 0} 安` + (ex ? `(${ex})` : "");
  };
  const total = [];
  const sections = groups.map(([label, pick]) => {
    const rows = [];
    for (const p of data.players) {
      const gs = (p.game_logs || []).filter((g) => g.post && pick(p, g)).sort((a, b) => (a.date < b.date ? 1 : -1));
      if (!gs.length) continue;
      const st = postseasonStat({ ...p, game_logs: gs });
      const line = p.role === "pitcher"
        ? `${st.g} 場 ${st.w} 勝 ${st.l} 敗${st.sv ? ` ${st.sv} 救援` : ""}${st.hld ? ` ${st.hld} 中繼` : ""}、${st.ip} 局、防禦率 ${st.era}、${st.so} 次三振`
        : `${st.g} 場 ${st.ab} 打數 ${st.h} 安、打擊率 ${st.avg}、${st.hr} 轟 ${st.rbi} 打點`;
      rows.push({ p, gs, line, last: gs[0].date });
      total.push({ p, label });
    }
    rows.sort((a, b) => (a.last < b.last ? 1 : -1));
    const body = rows.length
      ? rows.map(({ p, gs, line }) =>
        `<h3><a href="${BASE}player/${p.slug}/">${esc(p.name)}</a> <span class="pd-en">${esc(p.org || "")}</span></h3>` +
        `<p class="ps-line"><b>季後賽合計</b>:${esc(line)}</p>` +
        `<div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th>日期</th><th class="fg-lv">輪次</th><th class="fg-lv">對手</th><th class="fg-name">成績</th><th class="fg-lv">影片</th></tr></thead><tbody>` +
        gs.map((g) =>
          `<tr><td>${esc(g.date.slice(5).replace("-", "/"))}</td>` +
          `<td class="fg-lv">${esc((g.round || "季後賽") + (g.round_g ? ` G${g.round_g}` : ""))}</td>` +
          `<td class="fg-lv">${esc(g.opponent || "")}</td><td class="fg-name">${esc(fmt(p, g))}</td>` +
          `<td class="fg-lv">${g.video && g.video.id ? `<a href="https://www.youtube.com/watch?v=${esc(g.video.id)}" target="_blank" rel="noopener">▶ 精華</a>` : ""}</td></tr>`).join("") +
        `</tbody></table></div>`).join("")
      : `<p class="sc-note">目前還沒有台將在這個季後賽出賽;出賽後於當日深夜或隔天清晨自動更新。</p>`;
    return { label, n: rows.length, html: `<h2>${esc(label)}(${rows.length} 位)</h2>` + body };
  });
  const season = data.season || new Date().getFullYear();
  const lead = total.length
    ? `${season} 年季後賽目前共 ${total.length} 位台將出賽:` +
      sections.filter((x) => x.n).map((x) => `${x.label.replace(/季後賽.*$/, "")} ${x.n} 位`).join("、") +
      `。下方依聯盟列出每位台將的季後賽合計與逐場成績(含輪次),每天深夜與清晨各更新一次。`
    : `${season} 年季後賽目前還沒有台將出賽,出賽後於當日深夜或隔天清晨自動更新。`;
  const faqs = padFaq([
    { q: `${season} 季後賽有哪些台灣球員出賽?`, a: total.length ? total.map((x) => `${x.p.name}(${x.label.replace(/季後賽.*$/, "")})`).join("、") + "。" : "目前還沒有。" },
    { q: "季後賽成績會算進球員的本季成績嗎?", a: "不會。各聯盟的本季成績只算例行賽,季後賽另外計算;本站球員頁也把季後賽另列一列。" },
  ]);
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">季後賽台將</span></nav>` +
    `<h1>${season} 台將季後賽表現｜大聯盟・日職・韓職・小聯盟</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    sections.map((x) => x.html).join("") +
    `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") +
    `<p class="sc-note">資料來源:MLB Stats API、npb.jp、KBO 官網(人工維護)。季後賽數字由逐場加總,與例行賽分開計算。</p>` +
    `<p class="faq-more"><a href="${BASE}latest/">最新表現 →</a>　<a href="${BASE}">每日戰報 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "postseason"), { recursive: true });
  writeFileSync(resolve(DIST, "postseason", "index.html"), renderPage(template, {
    title: `${season} 台將季後賽表現｜${total.length ? `${total.length} 位台將出賽・` : ""}大聯盟・日職 CS・韓職・小聯盟｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: `${SITE}postseason/`,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    }),
  }));
  console.log(`季後賽台將:${total.length} 人(${sections.map((x) => `${x.label.slice(0, 2)} ${x.n}`).join("、")})`);
  return `${SITE}postseason/`;
}

// ---- 台灣投手最快球速排行 /velocity/ ----
// 對應「台灣投手最快球速」「台灣最速投手」查詢。只收 bio_extra.json 裡有查證出處
// (velo_src)的現役旅外投手;最快球速是媒體報導的單一最高值(人工維護),
// 速球均速是追蹤系統的整季平均 —— 兩者來源不同,分兩張表,不混排。
function velocityPage() {
  const kmh = (v) => parseFloat(String(v || "").replace(/[^\d.].*$/, "")) || 0;
  const ctx = (v) => (String(v).match(/[((]([^))]+)[))]/) || [])[1] || "";
  const pit = data.players.filter((p) => p.role === "pitcher");
  const top = pit.filter((p) => (p.bio || {}).velo && p.bio.velo_src)
    .map((p) => ({ p, k: kmh(p.bio.velo), c: ctx(p.bio.velo), s: p.bio.velo_src }))
    .sort((a, b) => b.k - a.k || a.p.name.localeCompare(b.p.name, "zh-Hant"));
  if (top.length < 5) return null;
  const avg = pit.map((p) => ({ p, fb: fastballOf((p.bio || {}).pitches || []) }))
    .filter((x) => x.fb).sort((a, b) => b.fb.kmh - a.fb.kmh);
  // 同球速同名次(158 有好幾位)
  let rank = 0, prev = null;
  const topRows = top.map((x, i) => {
    if (x.k !== prev) { rank = i + 1; prev = x.k; }
    const lv = LEAGUE_ORG[x.p.league] || "";
    return `<tr><td>${rank}</td><td class="fg-name"><a href="${BASE}player/${x.p.slug}/">${esc(x.p.name)}</a></td>` +
      `<td class="ct-v"><b>${x.k} km/h</b></td><td class="fg-lv">${esc(x.c.replace(/台灣最速/, "").replace(/^[,、]|[,、]$/g, "") || "—")}</td>` +
      `<td class="fg-lv">${esc([lv, x.p.org].filter(Boolean).join(" "))}</td>` +
      `<td class="fg-lv"><a href="${esc(x.s.url)}" target="_blank" rel="noopener">${esc(x.s.org)} ${esc((x.s.date || "").slice(0, 7).replace("-", "/"))}</a></td></tr>`;
  }).join("");
  // 歷代前輩:另成一表,不跟現役混排名(年代不同、測速設備也不同)
  const old = alumni.filter((p) => p.role === "pitcher" && (p.bio || {}).velo && p.bio.velo_src)
    .map((p) => ({ p, k: kmh(p.bio.velo), c: ctx(p.bio.velo), s: p.bio.velo_src }))
    .sort((a, b) => b.k - a.k || a.p.name.localeCompare(b.p.name, "zh-Hant"));
  const oldRows = old.map((x) =>
    `<tr><td class="fg-name"><a href="${BASE}player/${x.p.slug}/">${esc(x.p.name)}</a></td>` +
    `<td class="ct-v"><b>${x.k} km/h</b></td><td class="fg-lv">${esc(x.c || "—")}</td>` +
    `<td class="fg-lv"><a href="${esc(x.s.url)}" target="_blank" rel="noopener">${esc(x.s.org)} ${esc((x.s.date || "").slice(0, 7).replace("-", "/"))}</a></td></tr>`).join("");
  const avgRows = avg.map((x, i) =>
    `<tr><td>${i + 1}</td><td class="fg-name"><a href="${BASE}player/${x.p.slug}/">${esc(x.p.name)}</a></td>` +
    `<td class="ct-v"><b>${x.fb.kmh} km/h</b></td><td class="fg-lv">${esc(x.fb.name)}</td>` +
    `<td class="fg-lv">${esc(x.p.bio.pitches_season ? `${x.p.bio.pitches_season} 年` : "")}</td></tr>`).join("");
  const t0 = top[0];
  const n158 = top.filter((x) => x.k >= 158).length;
  // 「史上最快」與舊紀錄的說法出自中央社 2024/5/26 對林振瑋的報導;
  // 換人居首時不沿用,免得把別人的報導內容套到新球員身上
  const lcw = t0.p.slug === "chen-wei-lin";
  const lead = `台灣現役旅外投手中,最快球速最高的是${t0.p.name}的 ${t0.k} 公里` +
    `(${t0.s.org} ${t0.s.date.replaceAll("-", "/")} 報導${lcw ? ",台灣投手史上最快" : ""})。` +
    `本頁共收錄 ${top.length} 位有媒體明確報導的投手,其中 ${n158} 位投出 158 公里以上。`;
  const faqs = padFaq([
    { q: "台灣投手最快球速是多少?", a: lcw
      ? `${t0.p.name}的 ${t0.k} 公里(101 英里),2024 年 5 月在美職小聯盟 1A 投出,超越曹錦輝、羅嘉仁、潘文輝等人的 161 公里紀錄(中央社報導)。`
      : `現役旅外投手中最快的是${t0.p.name}的 ${t0.k} 公里(${t0.s.org} ${t0.s.date.replaceAll("-", "/")} 報導)。` },
    { q: "台灣投手有誰投過 160 公里?", a: "現役:" + top.filter((x) => x.k >= 160).map((x) => `${x.p.name}(${x.k} 公里)`).join("、") +
      (old.some((x) => x.k >= 160) ? ";歷代前輩:" + old.filter((x) => x.k >= 160).map((x) => `${x.p.name}(${x.k} 公里)`).join("、") : "") + "。" },
    { q: "最快球速和速球均速有什麼不同?", a: "最快球速是單一一球的最高紀錄,來自媒體報導;速球均速是整季速球的平均,來自大聯盟追蹤系統,只有裝設追蹤設備的球場才有資料。均速更能代表投手的日常球威。" },
  ]);
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">投手最快球速排行</span></nav>` +
    `<h1>台灣投手最快球速排行｜旅外火球男 ${top.length} 人</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    `<h2>最快球速排行</h2>` +
    `<div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th>#</th><th class="fg-name">投手</th><th class="ct-v">最快球速</th><th class="fg-lv">場合</th><th class="fg-lv">目前所屬</th><th class="fg-lv">出處</th></tr></thead><tbody>${topRows}</tbody></table></div>` +
    `<p class="sc-note">只採用正式比賽或國際賽、且媒體明確報導的數字;熱身賽、練習、牛棚測速不算。「場合」為「—」表示在一軍/大聯盟比賽投出。最快球速是人工查證、會過時,請以出處日期判斷新舊。</p>` +
    (old.length ? `<h2>歷代前輩的最快球速</h2>` +
      `<div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th class="fg-name">投手</th><th class="ct-v">最快球速</th><th class="fg-lv">年份/場合</th><th class="fg-lv">出處</th></tr></thead><tbody>${oldRows}</tbody></table></div>` +
      `<p class="sc-note">已離開旅外體系的前輩另列,不與現役混排。只收有報導可查的數字;其他前輩的說法互相矛盾或只見概略描述,暫不列入。</p>` : "") +
    (avg.length ? `<h2>速球均速排行</h2>` +
      `<div class="table-scroll"><table class="fg-table ct-table"><thead><tr><th>#</th><th class="fg-name">投手</th><th class="ct-v">均速</th><th class="fg-lv">球種</th><th class="fg-lv">球季</th></tr></thead><tbody>${avgRows}</tbody></table></div>` +
      `<p class="sc-note">均速來自 MLB Stats API 的投球追蹤(主要球種為速球/伸卡/卡特者),只有裝設追蹤設備的球場有資料,日韓職與部分小聯盟投手因此不在表上。</p>` : "") +
    `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") +
    `<p class="faq-more"><a href="${BASE}players/">全部球員索引 →</a>　<a href="${BASE}contracts/">薪水與合約 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "velocity"), { recursive: true });
  writeFileSync(resolve(DIST, "velocity", "index.html"), renderPage(template, {
    title: `台灣投手最快球速排行｜${t0.p.name} ${t0.k} 公里・旅外火球男 ${top.length} 人｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: `${SITE}velocity/`,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    }) + ldScript({
      "@context": "https://schema.org", "@type": "ItemList", name: "台灣投手最快球速排行",
      itemListElement: top.map((x, i) => ({ "@type": "ListItem", position: i + 1, name: `${x.p.name} ${x.k} km/h`, url: `${SITE}player/${x.p.slug}/` })),
    }),
  }));
  console.log(`最快球速排行:${top.length} 人、均速 ${avg.length} 人`);
  return `${SITE}velocity/`;
}

// ---- 歷年頁(/standings/2026/、/mlb-leaders/2026/、/npb-standings/2026/)----
// 每季資料由抓取腳本另存 public/data/archive/{kind}_{年}.json。根網址(/standings/ 等)永遠是當季;
// 當季的年份頁 canonical 指回根網址(內容相同,不讓兩個網址互搶),季後換到新一季時,
// 舊年份頁才變成自己的 canonical、進 sitemap,成為固定的歷年存檔。
function archiveSeasons(kind) {
  try {
    return readdirSync(resolve(ROOT, "public/data/archive"))
      .map((f) => f.match(new RegExp(`^${kind}_(\\d{4})\\.json$`))).filter(Boolean).map((m) => +m[1]).sort((a, b) => b - a);
  } catch { return []; }
}
function archiveData(kind, y) {
  try { return JSON.parse(readFileSync(resolve(ROOT, `public/data/archive/${kind}_${y}.json`), "utf-8")); } catch { return null; }
}
function yearOut(dir, season) {
  return { path: `${dir}/${season}`, canonical: `${SITE}${dir}/${season}/`, own: true };
}
// 根網址(/standings/ 等)不再放內容,只轉址到最新一年。GitHub Pages 不能發 301,
// 用 meta refresh 0 秒 + canonical 指向目標(Google 視同永久轉址),不進 sitemap。
function yearRedirect(dir, season, label) {
  if (!season) return;
  const to = `${BASE}${dir}/${season}/`;
  mkdirSync(resolve(DIST, dir), { recursive: true });
  writeFileSync(resolve(DIST, dir, "index.html"),
    `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><title>${esc(label)}</title>` +
    `<link rel="canonical" href="${SITE}${dir}/${season}/">` +
    `<meta http-equiv="refresh" content="0; url=${to}"></head><body><p><a href="${to}">${esc(label)}</a></p></body></html>`);
}
function yearNav(dir, kind, cur, label) {
  const ys = archiveSeasons(kind);
  if (!ys.length) return "";
  return `<p class="faq-more">${esc(label)}:` + ys.map((y) => (y === cur ? `<b>${y}</b>` : `<a href="${BASE}${dir}/${y}/">${y}</a>`)).join("　") + `</p>`;
}

// ---- MLB 戰績排名 /standings/ ----
// 對應「美國職棒的名次表」「MLB 戰績」查詢(GSC:大聯盟薪資頁在這類查詢排第 2–3 名,但我們沒有戰績頁)。
// 資料:scripts/fetch_standings.py 每天從 MLB Stats API 抓的 public/data/standings.json。
// 本站的差異化:每隊列出整個體系(大聯盟+小聯盟)的現役台將,並連到各球團台將頁。
function standingsPage(teamUrls, stIn = null, yr = null, latest = null) {
  let st = stIn;
  if (!st) try { st = JSON.parse(readFileSync(resolve(ROOT, "public/data/standings.json"), "utf-8")); } catch { return null; }
  if (!st || !(st.leagues || []).length) return null;
  const zh = JSON.parse(readFileSync(resolve(ROOT, "scripts/team_zh.json"), "utf-8"))["球隊"] || {};
  const nameOf = (t) => zh[t.name_en] || t.name_en;
  const defOf = (short) => TEAM_DEFS.find(([, lg, , al]) => lg === "mlb" && al.includes(short));
  const twOf = (short) => data.players.filter((p) => (p.league === "mlb" || p.league === "milb") && p.org === short)
    .sort((a, b) => levelRankP(a) - levelRankP(b));
  const s = st.season;
  const out = yearOut("standings", s);
  // 過去球季不列「陣中台將」:名單是今天的,套在舊戰績上會錯
  const past = s !== (latest ?? s);
  const twH = past ? "" : `<th class="fg-lv">陣中台將</th>`;
  const CL = { division: "分區冠軍", wildcard: "外卡", playoff: "晉級季後賽" };
  const teamCell = (t) => {
    const short = nameOf(t);
    const d = defOf(short);
    const url = d && teamUrls.has(`${SITE}team/${d[0]}/`) ? `${BASE}team/${d[0]}/` : null;
    const label = url ? `<a href="${url}">${esc(short)}</a>` : esc(short);
    return label + (t.clinch ? ` <span class="st-cl st-${t.clinch}">${CL[t.clinch]}</span>` : "");
  };
  const twCell = (t) => twOf(nameOf(t)).map((p) =>
    `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a>${p.level && p.level !== "MLB" ? `<small>${esc(LEVEL_LABEL[p.level] || p.level)}</small>` : ""}`).join("、");
  const rd = (n) => (n > 0 ? `+${n}` : `${n ?? ""}`);
  const divTable = (dv) =>
    `<h3>${esc(dv.name)}</h3><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr>` +
    `<th>#</th><th class="fg-name">球隊</th><th>勝</th><th>敗</th><th>勝率</th><th>勝差</th><th>近10場</th><th class="fg-lv">連勝敗</th><th>得失分差</th><th>主場</th><th>客場</th>${twH}` +
    `</tr></thead><tbody>` +
    dv.teams.map((t, i) => `<tr${t.clinch ? ' class="st-in"' : ""}><td>${i + 1}</td><td class="fg-name">${teamCell(t)}</td><td>${t.w}</td><td>${t.l}</td>` +
      `<td><b>${esc(t.pct)}</b></td><td>${esc(t.gb)}</td><td>${esc(t.l10)}</td><td class="fg-lv">${esc(t.streak)}</td><td>${rd(t.rd)}</td>` +
      `<td>${esc(t.home)}</td><td>${esc(t.away)}</td>${past ? "" : `<td class="fg-lv st-tw">${twCell(t) || "—"}</td>`}</tr>`).join("") +
    `</tbody></table></div>`;
  const wcTable = (lg) =>
    `<h3>${esc(lg.name)}外卡排名</h3><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr>` +
    `<th>#</th><th class="fg-name">球隊</th><th>勝</th><th>敗</th><th>勝率</th><th>外卡勝差</th>${twH}</tr></thead><tbody>` +
    lg.wildcard.slice(0, 8).map((t) => `<tr${t.wc_rank <= 3 ? ' class="st-in"' : ""}><td>${t.wc_rank}</td><td class="fg-name">${teamCell(t)}</td>` +
      `<td>${t.w}</td><td>${t.l}</td><td><b>${esc(t.pct)}</b></td><td>${esc(t.wcgb)}</td>${past ? "" : `<td class="fg-lv st-tw">${twCell(t) || "—"}</td>`}</tr>`).join("") +
    `</tbody></table></div><p class="sc-note">每聯盟 3 個外卡名額:三位分區冠軍以外、戰績最好的 3 隊晉級。外卡勝差「+」表示領先最後一個晉級名額。</p>`;
  const all = st.leagues.flatMap((lg) => lg.divisions.flatMap((d) => d.teams.map((t) => ({ ...t, lg: lg.name }))));
  const best = [...all].sort((a, b) => b.w - a.w || a.l - b.l);
  const champs = st.leagues.map((lg) => ({ lg, d: lg.divisions.map((d) => d.teams.find((t) => t.clinch === "division") || d.teams[0]) }));
  const inPO = all.filter((t) => t.clinch);
  const twTeams = all.filter((t) => twOf(nameOf(t)).length).length;
  const status = st.final ? `${s} 年例行賽已經結束` : `${s} 年例行賽進行中(每天更新)`;
  const lead = `${status}。全聯盟戰績最好的是${nameOf(best[0])}(${best[0].w} 勝 ${best[0].l} 敗、勝率 ${best[0].pct})` +
    (best[1] ? `,其次是${nameOf(best[1])}(${best[1].w} 勝 ${best[1].l} 敗)` : "") + "。" +
    champs.map(({ lg, d }) => `${lg.name}分區${st.final ? "冠軍" : "領先"}:${d.map((t) => nameOf(t)).join("、")}`).join(";") + "。" +
    (past ? "下表依美聯、國聯六個分區排列。" : `下表依美聯、國聯六個分區排列,並列出每隊體系內的現役台將(${twTeams} 隊有台將)。`);
  const faqs = padFaq([
    { q: `${s} MLB 戰績最好的球隊是誰?`, a: `${nameOf(best[0])},${best[0].w} 勝 ${best[0].l} 敗(勝率 ${best[0].pct})。` },
    ...(inPO.length ? [{ q: `${s} MLB 季後賽有哪些球隊?`, a: st.leagues.map((lg) => `${lg.name}:` +
      all.filter((t) => t.lg === lg.name && t.clinch).sort((a, b) => b.w - a.w).map((t) => `${nameOf(t)}(${CL[t.clinch]})`).join("、")).join(";") + "。" }] : []),
    { q: "勝差是什麼意思?", a: "勝差(GB)是和分區第一名相差的場數:(第一名勝場 − 本隊勝場 + 本隊敗場 − 第一名敗場)÷ 2。外卡勝差則是和最後一個外卡晉級名額比較。" },
    { q: "MLB 季後賽怎麼晉級?", a: "美聯、國聯各 6 隊晉級:3 位分區冠軍加上 3 隊外卡。各聯盟戰績最好的兩位分區冠軍首輪輪空,其餘 4 隊打外卡系列賽。" },
  ]);
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">MLB 戰績排名</span></nav>` +
    `<h1>${s} MLB 戰績排名｜美聯・國聯分區與外卡排名</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` + yearNav("standings", "standings", s, "歷年戰績") +
    // 美聯與國聯之間放一個廣告(子站 slot_mid 單元):兩大段的自然分界,不夾在表格裡
    st.leagues.map((lg) => `<h2>${esc(lg.name)}</h2>` + lg.divisions.map(divTable).join("") + (lg.wildcard.length ? wcTable(lg) : ""))
      .join(adsConf.slot_mid ? adSlotHtml("standings", adsConf.slot_mid) : "") +
    `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") +
    `<p class="sc-note">資料來源:MLB Stats API(官方戰績,最後更新 ${esc((st.updated_at || "").slice(0, 10))})。${past ? "" : "「陣中台將」為目前在該球團體系(含小聯盟)的現役台灣球員;"}標示「分區冠軍/外卡」為官方的季後賽晉級標記。</p>` +
    `<p class="faq-more"><a href="${BASE}${yp("mlb-leaders", LY.ml)}">MLB 排行榜 →</a>　<a href="${BASE}${yp("npb-standings", LY.npb)}">日職戰績與排行 →</a>　<a href="${BASE}teams/">各球團台將 →</a>　<a href="${BASE}mlb/">台灣大聯盟球員 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, out.path), { recursive: true });
  writeFileSync(resolve(DIST, out.path, "index.html"), renderPage(template, {
    title: `${s} MLB 戰績排名｜美聯・國聯分區排名、外卡排名與陣中台將｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: out.canonical,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    }),
  }));
  console.log(`MLB 戰績排名:${s}${st.final ? "(已結束)" : ""}、${twTeams} 隊有台將`);
  return out.own ? `${SITE}${out.path}/` : null;
}

// ---- MLB 個人排行榜 /mlb-leaders/ ----
// 資料:scripts/fetch_mlb_leaders.py 每天從 MLB Stats API /stats/leaders 抓的 public/data/mlb_leaders.json。
// 跟 /leaders/(台灣旅外「生涯」紀錄)不同:這頁是當季全聯盟的官方排行。台將上榜會標出並連到球員頁。
function mlbLeadersPage(dIn = null, yr = null, latest = null) {
  let d = dIn;
  if (!d) try { d = JSON.parse(readFileSync(resolve(ROOT, "public/data/mlb_leaders.json"), "utf-8")); } catch { return null; }
  if (!d || !d.leaders || !(d.leaders.mlb || []).length) return null;
  const zh = JSON.parse(readFileSync(resolve(ROOT, "scripts/team_zh.json"), "utf-8"))["球隊"] || {};
  // 現役 + 歷代前輩(過去球季的排行榜會出現已離開的台將,例如陳偉殷)
  const tw = new Map([...alumni.filter((p) => p.league === "mlb" && p.id), ...data.players.filter((p) => p.league === "mlb" || p.league === "milb")].map((p) => [p.id, p]));
  const s = d.season;
  const out = yearOut("mlb-leaders", s);
  const who = (r) => {
    const p = tw.get(r.id);
    return p ? `<a href="${BASE}player/${p.slug}/">${esc(p.name)}</a> <span class="st-cl st-division">${p.heritage ? "台裔" : "台將"}</span>` : esc(r.name);
  };
  const catTable = (c) =>
    `<h3>${esc(c.name)}</h3><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr>` +
    `<th>#</th><th class="fg-name">球員</th><th>球隊</th><th>${esc(c.name)}</th></tr></thead><tbody>` +
    c.rows.map((r) => `<tr${tw.has(r.id) ? ' class="st-in"' : ""}><td>${r.rank ?? ""}</td><td class="fg-name">${who(r)}</td>` +
      `<td>${esc(zh[r.team] || r.team)}</td><td><b>${esc(r.value)}</b></td></tr>`).join("") +
    `</tbody></table></div>`;
  const cats = d.leaders.mlb;
  const top = (k) => cats.find((c) => c.key === k)?.rows || [];
  const names = (rows) => rows.filter((r) => r.rank === rows[0].rank).map((r) => `${r.name}(${zh[r.team] || r.team})`).join("、");
  const hr = top("homeRuns"), avg = top("battingAverage"), era = top("earnedRunAverage"), so = top("strikeouts");
  const status = d.final ? `${s} 年例行賽已經結束,以下是最終排行` : `${s} 年例行賽進行中,排行每天更新`;
  const lead = `${status}。全壘打王是${names(hr)},${hr[0]?.value} 轟;打擊率最高的是${names(avg)}(${avg[0]?.value});` +
    `防禦率最低的是${names(era)}(${era[0]?.value});三振最多的是${names(so)}(${so[0]?.value} 次)。下表分打擊 8 項、投手 5 項,各列前 10 名,並分全大聯盟、美聯、國聯。`;
  const twOn = [...new Set(Object.values(d.leaders).flat().flatMap((c) => c.rows).filter((r) => tw.has(r.id)).map((r) => tw.get(r.id)).map((p) => (p.heritage ? `${p.name}(台裔)` : p.name)))];
  const faqs = padFaq([
    { q: `${s} MLB 全壘打王是誰?`, a: `${names(hr)},${hr[0]?.value} 支全壘打。` },
    { q: `${s} MLB 打擊王是誰?`, a: `打擊率最高的是${names(avg)},${avg[0]?.value}。` },
    { q: "打擊率、防禦率排行為什麼少了某些球員?", a: "率類數據(打擊率、OPS、防禦率、WHIP)只列達到規定打席或規定投球局數的球員,這是 MLB 官方的排行規則:季末的規定打席為球隊排定場數 × 3.1(162 場即 502 個打席),規定投球局為排定場數 × 1(162 局);球季進行中則以球隊已賽場數計算。" },
    { q: "有台灣球員上榜嗎?", a: twOn.length ? `本季進入前 10 名的台灣/台裔球員:${twOn.join("、")}(表中以「台將」「台裔」標示)。` : "本季沒有台灣球員進入各項前 10 名。台將的個人成績可以看各球員頁。" },
  ]);
  const scopeBlock = (sc) => {
    const list = d.leaders[sc.key] || [];
    const grid = (g) => `<div class="lb-grid">` + list.filter((c) => c.group === g).map((c) => `<div>${catTable(c)}</div>`).join("") + `</div>`;
    return `<h2>${esc(sc.name)}打擊排行</h2>` + grid("hitting") + `<h2>${esc(sc.name)}投手排行</h2>` + grid("pitching");
  };
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">MLB 排行榜</span></nav>` +
    `<h1>${s} MLB 排行榜｜全壘打、打擊率、防禦率、三振個人排行</h1>` +
    `<p class="pd-intro">${esc(padZh(lead))}</p>` + yearNav("mlb-leaders", "mlb_leaders", s, "歷年排行榜") +
    `<p class="faq-more">跳到:` + d.scopes.map((sc) => `<a href="#lb-${sc.key}">${esc(sc.name)}</a>`).join("　") + `</p>` +
    d.scopes.map((sc) => `<section id="lb-${sc.key}">${scopeBlock(sc)}</section>`)
      .join(adsConf.slot_mid ? adSlotHtml("mlb-leaders", adsConf.slot_mid) : "") +
    `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") +
    `<p class="sc-note">資料來源:MLB Stats API 官方排行(抓取時間 ${esc((d.fetched_at || "").slice(0, 10))})。同數值並列同名次;球員名保留英文原名,台灣球員以中文名標示並連到球員頁。</p>` +
    `<p class="faq-more"><a href="${BASE}${yp("standings", LY.st)}">MLB 戰績排名 →</a>　<a href="${BASE}${yp("npb-standings", LY.npb)}">日職戰績與排行 →</a>　<a href="${BASE}leaders/">台灣旅外生涯紀錄排行榜 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, out.path), { recursive: true });
  writeFileSync(resolve(DIST, out.path, "index.html"), renderPage(template, {
    title: `${s} MLB 排行榜｜全壘打王、打擊王、防禦率、三振排行｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: out.canonical,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    }),
  }));
  console.log(`MLB 排行榜:${s}${d.final ? "(已結束)" : ""}、台將上榜 ${twOn.length} 人`);
  return out.own ? `${SITE}${out.path}/` : null;
}

// ---- 日職戰績與排行 /npb-standings/ ----
// 資料:scripts/fetch_npb_standings.py 每天從 npb.jp 抓的 public/data/npb_standings.json。
// 球員名照 npb.jp 原文(日文漢字/片假名),不自行翻譯(片假名外援沒有通用中文譯名)。
function npbStandingsPage(dIn = null, yr = null, latest = null) {
  let d = dIn;
  if (!d) try { d = JSON.parse(readFileSync(resolve(ROOT, "public/data/npb_standings.json"), "utf-8")); } catch { return null; }
  if (!d || !(d.leagues || []).length) return null;
  const s = d.season;
  const out = yearOut("npb-standings", s);
  let roster = {};
  try { roster = JSON.parse(readFileSync(resolve(ROOT, "scripts/npb_roster.json"), "utf-8")); } catch { /* 沒有名單就不標 */ }
  const kanji = new Map(Object.entries(roster).filter(([k]) => !k.startsWith("_")).flatMap(([, v]) => (Array.isArray(v) ? v : []))
    .map((r) => [String(r.kanji || "").replace(/\s/g, ""), r.name_zh]));
  const byName = new Map([...alumni.filter((p) => p.league === "npb"), ...data.players.filter((p) => p.league === "npb")].map((p) => [p.name, p]));
  // npb.jp 登錄名用日文新字體(呉念庭、黄…),比對前換回繁體;歷代前輩名單沒有 kanji 欄,直接用中文名比
  const JA_ZH = { "呉": "吳", "黄": "黃", "頼": "賴", "温": "溫", "陳": "陳", "鄭": "鄭", "楊": "楊", "郭": "郭" };
  const norm = (x) => String(x).replace(/[\s\u3000]/g, "").replace(/./g, (ch) => JA_ZH[ch] || ch);
  for (const p of byName.values()) if (!kanji.has(norm(p.name))) kanji.set(norm(p.name), p.name);
  const twOf = (name) => {
    const zhName = kanji.get(norm(name)) || kanji.get(String(name).replace(/\s/g, ""));
    return zhName ? { zh: zhName, p: byName.get(zhName) } : null;
  };
  const who = (r) => {
    const t = twOf(r.name);
    if (!t) return esc(r.name);
    return (t.p ? `<a href="${BASE}player/${t.p.slug}/">${esc(t.zh)}</a>` : esc(t.zh)) + ` <span class="st-cl st-division">台將</span>`;
  };
  const rec = (x) => String(x || "").replace(/\((\d+)\)/, "-$1");
  const stTable = (lg) =>
    `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr>` +
    `<th>#</th><th class="fg-name">球隊</th><th>出賽</th><th>勝</th><th>敗</th><th>和</th><th>勝率</th><th>勝差</th><th>主場</th><th>客場</th>` +
    `</tr></thead><tbody>` +
    lg.teams.map((t, i) => `<tr${i < 3 ? ' class="st-in"' : ""}><td>${i + 1}</td><td class="fg-name">${esc(t.team)}</td><td>${t.g}</td><td>${t.w}</td><td>${t.l}</td><td>${t.t}</td>` +
      `<td><b>${esc(t.pct)}</b></td><td>${esc(t.gb)}</td><td>${esc(rec(t.home))}</td><td>${esc(rec(t.away))}</td></tr>`).join("") +
    `</tbody></table></div><p class="sc-note">前 3 名晉級季後賽高潮系列賽(Climax Series)。主客場戰績格式為「勝-敗-和」。</p>`;
  const catTable = (c) =>
    `<h4>${esc(c.name)}</h4><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr>` +
    `<th>#</th><th class="fg-name">球員</th><th>球隊</th><th>${esc(c.name)}</th></tr></thead><tbody>` +
    c.rows.map((r) => `<tr${twOf(r.name) ? ' class="st-in"' : ""}><td>${r.rank ?? ""}</td><td class="fg-name">${who(r)}</td><td>${esc(r.team)}</td><td><b>${esc(r.value)}</b></td></tr>`).join("") +
    `</tbody></table></div>`;
  const first = d.leagues.map((lg) => `${lg.name}第一是${lg.teams[0].team}(${lg.teams[0].w} 勝 ${lg.teams[0].l} 敗 ${lg.teams[0].t} 和)`).join(",");
  const status = d.final ? `${s} 年日職例行賽已經結束` : `${s} 年日職例行賽進行中(每天更新)`;
  const lead = `${status}。${first}。下表是央聯、洋聯戰績,以及打擊 6 項、投手 5 項個人排行前 10 名,台灣球員上榜會特別標示。`;
  const lbOf = (lg, k) => lg.leaders.find((c) => c.key === k)?.rows || [];
  const kingOf = (lg, k) => { const rows = lbOf(lg, k); return rows.filter((r) => r.rank === rows[0]?.rank).map((r) => `${r.name}(${r.team})`).join("、"); };
  const twOn = [...new Set(d.leagues.flatMap((lg) => lg.leaders.flatMap((c) => c.rows)).map((r) => twOf(r.name)?.zh).filter(Boolean))];
  const faqs = padFaq([
    { q: `${s} 日職戰績第一是哪一隊?`, a: d.leagues.map((lg) => `${lg.name}:${lg.teams[0].team}`).join(";") + "。" },
    { q: `${s} 日職全壘打王是誰?`, a: d.leagues.map((lg) => `${lg.name}:${kingOf(lg, "hr")},${lbOf(lg, "hr")[0]?.value} 轟`).join(";") + "。" },
    { q: "日職的勝率怎麼算?和局算不算?", a: "日職勝率 = 勝場 ÷(勝場 + 敗場),和局不列入計算。所以和局多的球隊,勝場數少一點也可能排在前面。" },
    { q: "日職季後賽怎麼打?", a: "央聯、洋聯各自的前 3 名打高潮系列賽(Climax Series):第 2、3 名先打第一階段,勝隊再挑戰第 1 名(第 1 名帶 1 勝優勢),兩聯盟勝隊進日本大賽。" },
    { q: "有台灣球員上榜嗎?", a: twOn.length ? `本季進入前 10 名的台將:${twOn.join("、")}(表中以「台將」標示)。` : "本季沒有台灣球員進入各項前 10 名,台將個人成績可以看台灣旅日球員頁。" },
  ]);
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">日職戰績與排行</span></nav>` +
    `<h1>${s} 日本職棒戰績排名｜央聯・洋聯戰績與個人排行</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` + yearNav("npb-standings", "npb_standings", s, "歷年戰績") +
    d.leagues.map((lg) => `<h2>${esc(lg.name)}戰績</h2>` + stTable(lg)).join("") +
    (adsConf.slot_mid ? adSlotHtml("npb-standings", adsConf.slot_mid) : "") +
    d.leagues.map((lg) => `<h2>${esc(lg.name)}個人排行</h2>` +
      `<h3>打擊</h3><div class="lb-grid">` + lg.leaders.filter((c) => c.group === "batting").map((c) => `<div>${catTable(c)}</div>`).join("") + `</div>` +
      `<h3>投手</h3><div class="lb-grid">` + lg.leaders.filter((c) => c.group === "pitching").map((c) => `<div>${catTable(c)}</div>`).join("") + `</div>`).join("") +
    `<h2>常見問題</h2>` + faqs.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") +
    `<p class="sc-note">資料來源:日本野球機構 npb.jp 官方成績(抓取時間 ${esc((d.fetched_at || "").slice(0, 10))})。打擊率、上壘率、防禦率只列達規定打席/投球局者;球員名保留 npb.jp 原文,台灣球員以中文名標示。中繼成功點(HP)= 中繼成功 + 中繼勝投。</p>` +
    `<p class="faq-more"><a href="${BASE}npb/">台灣旅日球員 →</a>　<a href="${BASE}${yp("standings", LY.st)}">MLB 戰績排名 →</a>　<a href="${BASE}${yp("mlb-leaders", LY.ml)}">MLB 排行榜 →</a></p>` +
    // 這一頁只放兩聯盟的戰績與各榜前十;想看榜上那些人自己整季打成怎樣,在姊妹站
    (NPB_SITE ? `<p class="faq-more"><a href="${NPB_SITE}/leaders/">📊 各項個人排行完整前十與選手個人頁(日本職棒情報站) →</a>` +
      `<a class="related-more2" href="${NPB_SITE}/">12 球團 1083 位選手的一軍、二軍成績 →</a></p>` : "") +
    `</article>`;
  mkdirSync(resolve(DIST, out.path), { recursive: true });
  writeFileSync(resolve(DIST, out.path, "index.html"), renderPage(template, {
    title: `${s} 日本職棒戰績排名｜央聯・洋聯戰績、全壘打王與個人排行｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: out.canonical,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    }),
  }));
  console.log(`日職戰績:${s}${d.final ? "(已結束)" : ""}、台將上榜 ${twOn.length} 人`);
  return out.own ? `${SITE}${out.path}/` : null;
}

// ---- MLB 歷屆世界大賽冠軍與獎項 /mlb-awards/ ----
// 資料:scripts/fetch_mlb_awards.py(MLB Stats API 官方得獎名單 + 世界大賽系列賽結果)。
// 隊名用「當年」的隊名;沒有通用中譯的舊隊名(Brooklyn Dodgers 等)寫成「現在的中文隊名(當年英文名)」,
// 球團 id 不變所以對得上,不自行音譯。世界大賽 MVP 主站已有專文(/mlb-worldseries-mvp/),這裡不重做、只連過去。
function mlbAwardsPages() {
  let d;
  try { d = JSON.parse(readFileSync(resolve(ROOT, "public/data/mlb_awards.json"), "utf-8")); } catch { return []; }
  if (!d || !(d.years || []).length) return [];
  const zh = JSON.parse(readFileSync(resolve(ROOT, "scripts/team_zh.json"), "utf-8"))["球隊"] || {};
  const cur = d.current_teams || {};
  const teamZh = (name, id) => zh[name] || (cur[id] && zh[cur[id]] ? `${zh[cur[id]]}(${name})` : name);
  const tw = new Map([...alumni.filter((p) => p.league === "mlb" && p.id), ...data.players.filter((p) => p.league === "mlb" || p.league === "milb")].map((p) => [p.id, p]));
  const who = (p) => {
    const t = tw.get(p.id);
    return t ? `<a href="${BASE}player/${t.slug}/">${esc(t.name)}</a> <span class="st-cl st-division">${t.heritage ? "台裔" : "台將"}</span>` : esc(p.name);
  };
  const years = [...d.years].sort((a, b) => b.season - a.season);
  const wsYears = years.filter((y) => y.ws && y.ws.champ);
  const latestWs = wsYears[0];
  const AW = [
    { key: "mvp", slug: "mvp", name: "MVP(最有價值球員)", short: "MVP", since: 1931,
      note: "本表為美國棒球記者協會(BBWAA)票選的 MVP,1931 年起頒發。" },
    { key: "cy", slug: "cy-young", name: "賽揚獎", short: "賽揚獎", since: 1967,
      note: "賽揚獎 1956 年設立,1956–1966 年兩聯盟合頒一座,1967 年起美聯、國聯各頒一座;本表列 1967 年起的分聯盟得主。" },
    { key: "roy", slug: "rookie-of-the-year", name: "新人王", short: "新人王", since: 1949,
      note: "新人王 1947 年設立,1947–1948 年兩聯盟合頒一座,1949 年起美聯、國聯各頒一座;本表列 1949 年起的分聯盟得主。" },
  ];
  const latestAw = (k) => years.find((y) => y.awards && y.awards[k]);
  const cell = (lst) => (lst || []).map((p) => `${who(p)}<small>${esc(teamZh(p.team, p.team_id))}</small>`).join("<br>") || "—";
  const plain = (lst) => (lst || []).map((p) => `${p.name}(${teamZh(p.team, p.team_id)})`).join("、");
  const champCount = new Map();
  for (const y of wsYears) {
    const c = champCount.get(y.ws.champ_id) || { n: 0, yrs: [], id: y.ws.champ_id };
    c.n++; c.yrs.push(y.season); champCount.set(y.ws.champ_id, c);
  }
  const ranking = [...champCount.values()].sort((a, b) => b.n - a.n || Math.max(...b.yrs) - Math.max(...a.yrs));
  const curZh = (id) => zh[cur[id]] || cur[id] || String(id);
  const urls = [];
  // main:主站已有同主題文章時傳 [網址, 標題] —— 這頁改 noindex、不進 sitemap,頁首導向主站,避免兩站互搶同一組查詢
  const write = (path, title, desc, h1, crumb, inner, faqs, main = null) => {
    const fq = padFaq(faqs);
    if (main) inner = `<p class="faq-more">完整解析請看主站:<a href="${main[0]}">${esc(main[1])} →</a></p>` + inner;
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      (path === "mlb-awards" ? `<span class="crumb-cur">MLB 歷屆冠軍與獎項</span>` :
        `<a href="${BASE}mlb-awards/">MLB 歷屆冠軍與獎項</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(crumb)}</span>`) + `</nav>` +
      `<h1>${esc(h1)}</h1>` + inner +
      (fq.length ? `<h2>常見問題</h2>` + fq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") : "") +
      `<p class="sc-note">資料來源:MLB Stats API(官方得獎名單與世界大賽系列賽結果,抓取時間 ${esc((d.fetched_at || "").slice(0, 10))})。隊名為當年隊名;沒有通用中文譯名的舊隊名,以「現在的中文隊名(當年英文隊名)」標示。</p>` +
      `<p class="faq-more"><a href="${BASE}mlb-awards/world-series/">歷屆世界大賽冠軍</a>　<a href="${BASE}mlb-awards/mvp/">歷屆 MVP</a>　<a href="${BASE}mlb-awards/cy-young/">歷屆賽揚獎</a>　<a href="${BASE}mlb-awards/rookie-of-the-year/">歷屆新人王</a>　<a href="https://clutchgtime.com/mlb-worldseries-mvp/">歷屆世界大賽 MVP</a>　<a href="${BASE}${yp("standings", LY.st)}">MLB 戰績排名</a></p>` +
      `</article>`;
    mkdirSync(resolve(DIST, path), { recursive: true });
    writeFileSync(resolve(DIST, path, "index.html"), renderPage(template, {
      title: `${title}｜旅外球員情報站`, description: clampDesc(padZh(desc), 155), canonical: `${SITE}${path}/`,
      bodyHtml: siteWrap(body), noJs: true,
      headExtra: (fq.length ? ldScript({ "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: fq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }) : "") +
        (main ? `\n    <meta name="robots" content="noindex,follow" />` : ""),
    }));
    if (!main) urls.push(`${SITE}${path}/`);
  };

  // 世界大賽冠軍
  const wsLead = `世界大賽 1903 年開打,至 ${latestWs.season} 年共舉辦 ${wsYears.length} 屆(1904 年未舉辦、1994 年因罷工停辦)。` +
    `${latestWs.season} 年冠軍是${teamZh(latestWs.ws.champ, latestWs.ws.champ_id)},以 ${latestWs.ws.result} 擊敗${teamZh(latestWs.ws.runner, latestWs.ws.runner_id)}。` +
    `奪冠最多的是${curZh(ranking[0].id)}(${ranking[0].n} 次),其次是${curZh(ranking[1].id)}(${ranking[1].n} 次)。`;
  const wsTable = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name">冠軍</th><th>系列賽</th><th class="fg-name">亞軍</th></tr></thead><tbody>` +
    years.map((y) => y.ws && y.ws.champ
      ? `<tr><td>${y.season}</td><td class="fg-name"><b>${esc(teamZh(y.ws.champ, y.ws.champ_id))}</b></td><td>${esc(y.ws.result)}</td><td class="fg-name">${esc(teamZh(y.ws.runner, y.ws.runner_id))}</td></tr>`
      : (y.season === 1904 || y.season === 1994) ? `<tr><td>${y.season}</td><td class="fg-name" colspan="3">${y.season === 1994 ? "因球員罷工停辦" : "未舉辦"}</td></tr>` : "").join("") +
    `</tbody></table></div><p class="sc-note">系列賽為冠軍隊勝-敗(-和);1903、1919–1921 年為九戰五勝制,其餘為七戰四勝制。</p>`;
  const rankTable = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>#</th><th class="fg-name">球隊</th><th>冠軍次數</th><th class="fg-name">最近一次</th></tr></thead><tbody>` +
    ranking.map((c, i) => `<tr><td>${i + 1}</td><td class="fg-name">${esc(curZh(c.id))}</td><td><b>${c.n}</b></td><td class="fg-name">${Math.max(...c.yrs)}</td></tr>`).join("") +
    `</tbody></table></div><p class="sc-note">以球團計算(含搬遷、改名前的冠軍,例如道奇含布魯克林時期、運動家含費城時期)。</p>`;
  const neverWon = Object.keys(cur).map(Number).filter((id) => !champCount.has(id)).map(curZh);
  write("mlb-awards/world-series", `MLB 世界大賽歷屆冠軍一覽(1903–${latestWs.season})｜各隊奪冠次數排行`, wsLead,
    `MLB 世界大賽歷屆冠軍一覽(1903–${latestWs.season})`, "歷屆世界大賽冠軍",
    `<p class="pd-intro">${esc(padZh(wsLead))}</p><h2>各隊奪冠次數</h2>` + rankTable + `<h2>歷屆冠軍與亞軍</h2>` + wsTable,
    [
      { q: `${latestWs.season} 年世界大賽冠軍是誰?`, a: `${teamZh(latestWs.ws.champ, latestWs.ws.champ_id)},系列賽 ${latestWs.ws.result} 擊敗${teamZh(latestWs.ws.runner, latestWs.ws.runner_id)}。` },
      { q: "哪一隊拿過最多次世界大賽冠軍?", a: `${curZh(ranking[0].id)},共 ${ranking[0].n} 次,最近一次是 ${Math.max(...ranking[0].yrs)} 年。` },
      ...(neverWon.length ? [{ q: "有哪些球隊從沒拿過世界大賽冠軍?", a: `截至 ${latestWs.season} 年:${neverWon.join("、")}。` }] : []),
      { q: "哪幾年沒有世界大賽?", a: "1904 年(國聯冠軍紐約巨人拒絕出賽)與 1994 年(球員罷工,季後賽取消)。" },
    ], ["https://clutchgtime.com/mlb-worldseries-mvp/", "MLB 世界大賽賽程與歷屆冠軍、MVP 全紀錄"]);

  // MVP / 賽揚 / 新人王
  for (const a of AW) {
    const ly = latestAw(a.key);
    const rows = years.filter((y) => y.awards && y.awards[a.key] && y.season >= a.since);
    const lead = `${ly.season} 年 ${a.short}:美聯是${plain(ly.awards[a.key][0])},國聯是${plain(ly.awards[a.key][1])}。下表列出 ${a.since} 年以來美聯、國聯歷屆得主與所屬球隊。`;
    const multi = new Map();
    for (const y of rows) for (const lst of y.awards[a.key]) for (const p of lst || []) {
      const m = multi.get(p.id) || { p, n: 0, yrs: [] }; m.n++; m.yrs.push(y.season); multi.set(p.id, m);
    }
    const tops = [...multi.values()].filter((m) => m.n >= 2).sort((x, y) => y.n - x.n || x.yrs[0] - y.yrs[0]);
    const table = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name st-tw">美國聯盟</th><th class="fg-name st-tw">國家聯盟</th></tr></thead><tbody>` +
      rows.map((y) => `<tr><td>${y.season}</td><td class="fg-name st-tw">${cell(y.awards[a.key][0])}</td><td class="fg-name st-tw">${cell(y.awards[a.key][1])}</td></tr>`).join("") +
      `</tbody></table></div>`;
    const multiTable = a.key === "roy" || !tops.length ? "" :
      `<h2>多次獲獎球員</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th class="fg-name">球員</th><th>次數</th><th class="fg-name st-tw">年份</th></tr></thead><tbody>` +
      tops.map((m) => `<tr><td class="fg-name">${who(m.p)}</td><td><b>${m.n}</b></td><td class="fg-name st-tw">${m.yrs.sort((x, y) => x - y).join("、")}</td></tr>`).join("") +
      `</tbody></table></div>`;
    const twWin = rows.flatMap((y) => y.awards[a.key].flatMap((l) => (l || []).filter((p) => tw.has(p.id)).map((p) => `${tw.get(p.id).name}(${y.season})`)));
    write(`mlb-awards/${a.slug}`, `MLB ${a.short}歷屆得主一覽(${a.since}–${ly.season})｜美聯・國聯`, lead,
      `MLB ${a.name}歷屆得主一覽(${a.since}–${ly.season})`, `歷屆${a.short}`,
      `<p class="pd-intro">${esc(padZh(lead))}</p>` + multiTable + `<h2>歷屆得主</h2>` + table + `<p class="sc-note">${esc(a.note)}同年有兩人並列者一併列出。</p>`,
      [
        { q: `${ly.season} 年 MLB ${a.short}是誰?`, a: `美聯:${plain(ly.awards[a.key][0])};國聯:${plain(ly.awards[a.key][1])}。` },
        ...(tops.length && a.key !== "roy" ? [{ q: `誰拿過最多次 ${a.short}?`, a: `${tops[0].p.name},共 ${tops[0].n} 次(${tops[0].yrs.join("、")})。` }] : []),
        { q: `有台灣球員拿過 ${a.short} 嗎?`, a: twWin.length ? `台裔/台灣球員得主:${twWin.join("、")}。` : `截至 ${ly.season} 年,還沒有台灣球員拿過 MLB ${a.short}。` },
      ], a.key === "cy" ? ["https://clutchgtime.com/cy-young-award/", "MLB 賽揚獎完整解析:歷史、評選標準與歷屆傳奇投手"] : null);
  }

  // 總覽頁
  const ly = latestAw("mvp");
  const sum = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th class="fg-name">獎項</th><th class="fg-name st-tw">美國聯盟</th><th class="fg-name st-tw">國家聯盟</th></tr></thead><tbody>` +
    AW.map((a) => { const y = latestAw(a.key); return `<tr><td class="fg-name"><a href="${BASE}mlb-awards/${a.slug}/">${esc(a.short)}</a></td><td class="fg-name st-tw">${cell(y.awards[a.key][0])}</td><td class="fg-name st-tw">${cell(y.awards[a.key][1])}</td></tr>`; }).join("") +
    `</tbody></table></div>`;
  const hubLead = `${latestWs.season} 年世界大賽冠軍是${teamZh(latestWs.ws.champ, latestWs.ws.champ_id)}。${ly.season} 年 MVP:美聯${plain(ly.awards.mvp[0])}、國聯${plain(ly.awards.mvp[1])}。這裡整理 MLB 世界大賽歷屆冠軍,以及 MVP、賽揚獎、新人王的歷屆得主。`;
  write("mlb-awards", `MLB 歷屆冠軍與獎項｜世界大賽冠軍、MVP、賽揚獎、新人王一覽`, hubLead,
    `MLB 歷屆冠軍與獎項一覽`, "",
    `<p class="pd-intro">${esc(padZh(hubLead))}</p>` +
    `<h2>${latestWs.season} 年世界大賽</h2><p>冠軍:<b>${esc(teamZh(latestWs.ws.champ, latestWs.ws.champ_id))}</b>(系列賽 ${esc(latestWs.ws.result)} 擊敗${esc(teamZh(latestWs.ws.runner, latestWs.ws.runner_id))})。<a href="${BASE}mlb-awards/world-series/">看歷屆世界大賽冠軍 →</a></p>` +
    `<h2>${ly.season} 年個人獎項</h2>` + sum +
    `<h2>各隊世界大賽奪冠次數(前 10)</h2>` + rankTable.replace(/<tbody>[\s\S]*<\/tbody>/, `<tbody>` + ranking.slice(0, 10).map((c, i) => `<tr><td>${i + 1}</td><td class="fg-name">${esc(curZh(c.id))}</td><td><b>${c.n}</b></td><td class="fg-name">${Math.max(...c.yrs)}</td></tr>`).join("") + `</tbody>`),
    []);
  console.log(`MLB 歷屆獎項:${urls.length} 頁(世界大賽 ${wsYears.length} 屆)`);
  return urls;
}

// ---- 日職歷屆日本一與獎項 /npb-awards/ ----
// 資料:scripts/fetch_npb_awards.py(npb.jp 官方:日本大賽 1950–、表彰 2002–)。
// 奪冠次數以「球團」合計(南海→大榮→軟銀算同一球團),與 npb.jp「○度目の日本一」的算法一致;
// 隊名欄照當年隊名。球員名保留 npb.jp 原文(日文漢字/片假名),不自行翻譯。
function npbAwardsPages() {
  let d;
  try { d = JSON.parse(readFileSync(resolve(ROOT, "public/data/npb_awards.json"), "utf-8")); } catch { return []; }
  if (!d || !(d.years || []).length) return [];
  // 當年隊名 → 現在的球團(松竹 1953 年與大洋合併後消滅,單獨列)
  const FR = { "南海": "軟銀", "大榮": "軟銀", "西鐵": "西武", "太平洋": "西武", "皇冠": "西武", "每日": "羅德", "大每": "羅德", "東京": "羅德",
    "東映": "日本火腿", "日拓": "日本火腿", "阪急": "歐力士", "國鐵": "養樂多", "產經": "養樂多", "原子": "養樂多", "大洋": "DeNA", "橫濱": "DeNA" };
  const fr = (t) => FR[t] || t;
  const years = [...d.years].sort((a, b) => b.season - a.season);
  const js = years.filter((y) => y.js);
  const last = js[0];
  const cnt = new Map();
  for (const y of js) {
    const k = fr(y.js.champ);
    const c = cnt.get(k) || { team: k, n: 0, yrs: [], eras: new Map() };
    c.n++; c.yrs.push(y.season); c.eras.set(y.js.champ, (c.eras.get(y.js.champ) || 0) + 1); cnt.set(k, c);
  }
  const ranking = [...cnt.values()].sort((a, b) => b.n - a.n || Math.max(...b.yrs) - Math.max(...a.yrs));
  const eraNote = (c) => (c.eras.size > 1 ? [...c.eras].map(([t, n]) => `${t} ${n}`).join("、") : "");
  const aw = years.filter((y) => y.awards && y.season >= 2002);
  const awLast = (k) => aw.find((y) => (k === "sawamura" ? y.awards.sawamura : y.awards.cl && y.awards.cl[k]));
  const pl = (lst) => (lst && lst.length ? lst.map((p) => `${p.name}(${p.team})`).join("、") : "從缺");
  const cell = (lst) => (lst && lst.length ? lst.map((p) => `${esc(p.name)}<small>${esc(p.team)}</small>`).join("<br>") : "從缺");
  const urls = [];
  // main:主站已有同主題文章時傳 [網址, 標題] —— 這頁改 noindex、不進 sitemap,頁首導向主站,避免兩站互搶同一組查詢
  const write = (path, title, desc, h1, crumb, inner, faqs, main = null) => {
    const fq = padFaq(faqs);
    if (main) inner = `<p class="faq-more">完整解析請看主站:<a href="${main[0]}">${esc(main[1])} →</a></p>` + inner;
    const body =
      `<article class="pd">` +
      `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
      (path === "npb-awards" ? `<span class="crumb-cur">日職歷屆冠軍與獎項</span>` :
        `<a href="${BASE}npb-awards/">日職歷屆冠軍與獎項</a><span class="crumb-sep">›</span><span class="crumb-cur">${esc(crumb)}</span>`) + `</nav>` +
      `<h1>${esc(h1)}</h1>` + inner +
      (fq.length ? `<h2>常見問題</h2>` + fq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("") : "") +
      `<p class="sc-note">資料來源:日本野球機構 npb.jp(日本大賽歷屆結果、各年度表彰選手,抓取時間 ${esc((d.fetched_at || "").slice(0, 10))})。npb.jp 的表彰頁收錄 2002 年起,個人獎項因此從 2002 年列起。球員名保留 npb.jp 原文。</p>` +
      `<p class="faq-more"><a href="${BASE}npb-awards/japan-series/">歷屆日本一</a>　<a href="${BASE}npb-awards/mvp/">歷屆 MVP</a>　<a href="${BASE}npb-awards/rookie-of-the-year/">歷屆新人王</a>　<a href="${BASE}npb-awards/sawamura/">歷屆澤村賞</a>　<a href="${BASE}${yp("npb-standings", LY.npb)}">日職戰績與排行</a>　<a href="${BASE}mlb-awards/">MLB 歷屆冠軍與獎項</a></p>` +
      `</article>`;
    mkdirSync(resolve(DIST, path), { recursive: true });
    writeFileSync(resolve(DIST, path, "index.html"), renderPage(template, {
      title: `${title}｜旅外球員情報站`, description: clampDesc(padZh(desc), 155), canonical: `${SITE}${path}/`,
      bodyHtml: siteWrap(body), noJs: true,
      headExtra: (fq.length ? ldScript({ "@context": "https://schema.org", "@type": "FAQPage",
        mainEntity: fq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }) : "") +
        (main ? `\n    <meta name="robots" content="noindex,follow" />` : ""),
    }));
    if (!main) urls.push(`${SITE}${path}/`);
  };
  const rankRows = (list) => list.map((c, i) => `<tr><td>${i + 1}</td><td class="fg-name">${esc(c.team)}</td><td><b>${c.n}</b></td><td class="fg-name">${Math.max(...c.yrs)}</td><td class="fg-name st-tw">${esc(eraNote(c)) || "—"}</td></tr>`).join("");
  const rankTable = (list) => `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>#</th><th class="fg-name">球團</th><th>日本一次數</th><th class="fg-name">最近一次</th><th class="fg-name st-tw">各時期隊名</th></tr></thead><tbody>${rankRows(list)}</tbody></table></div>`;

  // 日本一
  const jsLead = `日本大賽(日本シリーズ)1950 年開打,至 ${last.season} 年共 ${js.length} 屆。${last.season} 年由${last.js.champ}以 ${last.js.result} 擊敗${last.js.runner}拿下日本一。` +
    `以球團合計,日本一最多的是${ranking[0].team}(${ranking[0].n} 次),其次是${ranking[1].team}(${ranking[1].n} 次)。`;
  const jsTable = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name">日本一</th><th>系列賽</th><th class="fg-name">亞軍</th></tr></thead><tbody>` +
    js.map((y) => `<tr><td>${y.season}</td><td class="fg-name"><b>${esc(y.js.champ)}</b></td><td>${esc(y.js.result)}</td><td class="fg-name">${esc(y.js.runner)}</td></tr>`).join("") +
    `</tbody></table></div><p class="sc-note">系列賽為冠軍隊勝-敗(-和)。隊名為當年隊名。</p>`;
  write("npb-awards/japan-series", `日本大賽歷屆冠軍(日本一)一覽(1950–${last.season})｜各球團奪冠次數`, jsLead,
    `日本大賽歷屆冠軍(日本一)一覽(1950–${last.season})`, "歷屆日本一",
    `<p class="pd-intro">${esc(padZh(jsLead))}</p><h2>各球團日本一次數</h2>` + rankTable(ranking) +
    `<p class="sc-note">以球團合計:軟銀含南海、大榮時期,西武含西鐵、太平洋、皇冠時期,羅德含每日、大每、東京時期,日本火腿含東映、日拓時期,歐力士含阪急時期,養樂多含國鐵、產經、原子時期,DeNA 含大洋、橫濱時期。</p>` +
    `<h2>歷屆日本一與亞軍</h2>` + jsTable,
    [
      { q: `${last.season} 年日本一是哪一隊?`, a: `${last.js.champ},日本大賽 ${last.js.result} 擊敗${last.js.runner}。` },
      { q: "哪一隊拿過最多次日本一?", a: `${ranking[0].team},共 ${ranking[0].n} 次,最近一次是 ${Math.max(...ranking[0].yrs)} 年。` },
      { q: "日本大賽是怎麼打的?", a: "央聯、洋聯各自的高潮系列賽(Climax Series)勝隊進入日本大賽,七戰四勝制。" },
    ]);

  // 個人獎項(MVP、新人王:兩聯盟;澤村賞:不分聯盟)
  for (const a of [
    { key: "mvp", slug: "mvp", name: "MVP(最優秀選手)", short: "MVP" },
    { key: "roy", slug: "rookie-of-the-year", name: "新人王(最優秀新人)", short: "新人王" },
  ]) {
    const ly = awLast(a.key);
    const rows = aw.filter((y) => y.awards.cl || y.awards.pl);
    const lead = `${ly.season} 年日職${a.short}:央聯是${pl(ly.awards.cl?.[a.key])},洋聯是${pl(ly.awards.pl?.[a.key])}。下表列出 2002 年以來央聯、洋聯歷屆得主。`;
    const m = new Map();
    for (const y of rows) for (const lg of ["cl", "pl"]) for (const p of y.awards[lg]?.[a.key] || []) {
      const x = m.get(p.name) || { name: p.name, n: 0, yrs: [] }; x.n++; x.yrs.push(y.season); m.set(p.name, x);
    }
    const tops = [...m.values()].filter((x) => x.n >= 2).sort((x, y) => y.n - x.n || Math.min(...x.yrs) - Math.min(...y.yrs));
    const multi = a.key === "mvp" && tops.length ? `<h2>多次獲獎球員(2002 年起)</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th class="fg-name">球員</th><th>次數</th><th class="fg-name st-tw">年份</th></tr></thead><tbody>` +
      tops.map((x) => `<tr><td class="fg-name">${esc(x.name)}</td><td><b>${x.n}</b></td><td class="fg-name st-tw">${x.yrs.sort((p, q) => p - q).join("、")}</td></tr>`).join("") + `</tbody></table></div>` : "";
    const table = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name st-tw">中央聯盟</th><th class="fg-name st-tw">太平洋聯盟</th></tr></thead><tbody>` +
      rows.map((y) => `<tr><td>${y.season}</td><td class="fg-name st-tw">${cell(y.awards.cl?.[a.key])}</td><td class="fg-name st-tw">${cell(y.awards.pl?.[a.key])}</td></tr>`).join("") + `</tbody></table></div>`;
    write(`npb-awards/${a.slug}`, `日職${a.short}歷屆得主一覽(2002–${ly.season})｜央聯・洋聯`, lead,
      `日本職棒${a.name}歷屆得主(2002–${ly.season})`, `歷屆${a.short}`,
      `<p class="pd-intro">${esc(padZh(lead))}</p>` + multi + `<h2>歷屆得主</h2>` + table,
      [
        { q: `${ly.season} 年日職${a.short}是誰?`, a: `央聯:${pl(ly.awards.cl?.[a.key])};洋聯:${pl(ly.awards.pl?.[a.key])}。` },
        ...(a.key === "mvp" && tops.length ? [{ q: "2002 年以來誰拿過最多次日職 MVP?", a: `${tops[0].name},共 ${tops[0].n} 次(${tops[0].yrs.join("、")})。` }] : []),
      ]);
  }
  // 澤村賞
  const sw = aw.filter((y) => y.awards.sawamura);
  const swLast = sw[0];
  const vac = sw.filter((y) => !y.awards.sawamura.length).map((y) => y.season).sort((a, b) => a - b);
  const swM = new Map();
  for (const y of sw) for (const p of y.awards.sawamura) { const x = swM.get(p.name) || { name: p.name, n: 0, yrs: [] }; x.n++; x.yrs.push(y.season); swM.set(p.name, x); }
  const swTops = [...swM.values()].filter((x) => x.n >= 2).sort((x, y) => y.n - x.n || Math.min(...x.yrs) - Math.min(...y.yrs));
  const swLead = `澤村賞(沢村栄治賞)是日職頒給年度最佳先發投手的獎項,不分聯盟。${swLast.season} 年得主是${pl(swLast.awards.sawamura)}。` +
    (vac.length ? `2002 年以來有 ${vac.length} 年從缺(${vac.join("、")})。` : "");
  write("npb-awards/sawamura", `澤村賞歷屆得主一覽(2002–${swLast.season})｜日職最佳先發投手`, swLead,
    `澤村賞歷屆得主一覽(2002–${swLast.season})`, "歷屆澤村賞",
    `<p class="pd-intro">${esc(padZh(swLead))}</p>` +
    (swTops.length ? `<h2>多次獲獎投手(2002 年起)</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th class="fg-name">投手</th><th>次數</th><th class="fg-name st-tw">年份</th></tr></thead><tbody>` +
      swTops.map((x) => `<tr><td class="fg-name">${esc(x.name)}</td><td><b>${x.n}</b></td><td class="fg-name st-tw">${x.yrs.sort((p, q) => p - q).join("、")}</td></tr>`).join("") + `</tbody></table></div>` : "") +
    `<h2>歷屆得主</h2><div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th>年份</th><th class="fg-name st-tw">得主</th></tr></thead><tbody>` +
    sw.map((y) => `<tr><td>${y.season}</td><td class="fg-name st-tw">${cell(y.awards.sawamura)}</td></tr>`).join("") + `</tbody></table></div>` +
    `<p class="sc-note">同年兩人並列者一併列出(例如 2003 年)。</p>`,
    [
      { q: `${swLast.season} 年澤村賞是誰?`, a: `${pl(swLast.awards.sawamura)}。` },
      ...(swTops.length ? [{ q: "2002 年以來誰拿過最多次澤村賞?", a: `${swTops[0].name},共 ${swTops[0].n} 次(${swTops[0].yrs.join("、")})。` }] : []),
      ...(vac.length ? [{ q: "澤村賞為什麼有些年從缺?", a: `澤村賞由選考委員會評選,沒有投手達到標準時可以從缺;2002 年以來從缺的年份是 ${vac.join("、")}。` }] : []),
    ], ["https://clutchgtime.com/npb-sawamura-sho/", "澤村賞是什麼?評選標準、歷史得主與含金量"]);
  // 總覽
  const ly = awLast("mvp");
  const sum = `<div class="table-scroll"><table class="fg-table ct-table st-table"><thead><tr><th class="fg-name">獎項</th><th class="fg-name st-tw">中央聯盟</th><th class="fg-name st-tw">太平洋聯盟</th></tr></thead><tbody>` +
    [["mvp", "MVP", "mvp"], ["roy", "新人王", "rookie-of-the-year"]].map(([k, n, s]) => { const y = awLast(k); return `<tr><td class="fg-name"><a href="${BASE}npb-awards/${s}/">${n}</a></td><td class="fg-name st-tw">${cell(y.awards.cl?.[k])}</td><td class="fg-name st-tw">${cell(y.awards.pl?.[k])}</td></tr>`; }).join("") +
    `<tr><td class="fg-name"><a href="${BASE}npb-awards/sawamura/">澤村賞</a></td><td class="fg-name st-tw" colspan="2">${cell(swLast.awards.sawamura)}</td></tr></tbody></table></div>`;
  const hubLead = `${last.season} 年日本一是${last.js.champ}。${ly.season} 年 MVP:央聯${pl(ly.awards.cl?.mvp)}、洋聯${pl(ly.awards.pl?.mvp)}。這裡整理日職歷屆日本一,以及 MVP、新人王、澤村賞的歷屆得主。`;
  write("npb-awards", "日職歷屆冠軍與獎項｜日本一、MVP、新人王、澤村賞一覽", hubLead, "日本職棒歷屆冠軍與獎項一覽", "",
    `<p class="pd-intro">${esc(padZh(hubLead))}</p>` +
    `<h2>${last.season} 年日本大賽</h2><p>日本一:<b>${esc(last.js.champ)}</b>(系列賽 ${esc(last.js.result)} 擊敗${esc(last.js.runner)})。<a href="${BASE}npb-awards/japan-series/">看歷屆日本一 →</a></p>` +
    `<h2>${ly.season} 年個人獎項</h2>` + sum + `<h2>各球團日本一次數</h2>` + rankTable(ranking), []);
  console.log(`日職歷屆獎項:${urls.length} 頁(日本大賽 ${js.length} 屆)`);
  return urls;
}

// ---- 數據總覽 /data/ ----
// 全站數據頁的入口:戰績、個人排行、歷屆紀錄、球隊、台將數據,以及主站的新手村。
// 球隊區塊直接列 MLB 30 隊、日職 12 隊的最新戰績並連到球團頁 —— 內鏈集中在這一頁。
function dataHubPage(teamUrls) {
  const read = (f) => { try { return JSON.parse(readFileSync(resolve(ROOT, `public/data/${f}`), "utf-8")); } catch { return null; } };
  const zh = JSON.parse(readFileSync(resolve(ROOT, "scripts/team_zh.json"), "utf-8"))["球隊"] || {};
  const st = read("standings.json"), ns = read("npb_standings.json");
  const teamLink = (lg, test, label) => {
    const d = TEAM_DEFS.find(([, l, full, al]) => l === lg && test(full, al));
    return d && teamUrls.has(`${SITE}team/${d[0]}/`) ? `<a href="${BASE}team/${d[0]}/">${esc(label)}</a>` : esc(label);
  };
  const yearLinks = (dir, kind) => archiveSeasons(kind).map((y) => `<a href="${BASE}${dir}/${y}/">${y}</a>`).join("　");
  const li = (items) => `<ul class="tm-list">` + items.map(([u, t, d]) => `<li><a href="${u}">${esc(t)}</a><span>${esc(d || "")}</span></li>`).join("") + `</ul>`;
  const mlbTeams = (st?.leagues || []).map((L) => `<h3>${esc(L.name)}</h3>` + L.divisions.map((dv) =>
    `<p><b>${esc(dv.name)}</b>:` + dv.teams.map((t) => `${teamLink("mlb", (f, al) => al.includes(zh[t.name_en]), zh[t.name_en] || t.name_en)}(${t.w}-${t.l})`).join("、") + `</p>`).join("")).join("");
  const npbTeams = (ns?.leagues || []).map((L) => `<p><b>${esc(L.name)}</b>:` + L.teams.map((t) => `${teamLink("npb", (f) => f === t.team, t.team)}(${t.w}-${t.l}-${t.t})`).join("、") + `</p>`).join("");
  const M = "https://clutchgtime.com/";
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span><span class="crumb-cur">數據總覽</span></nav>` +
    `<h1>棒球數據總覽｜MLB、日職戰績、排行榜、歷屆紀錄與球隊</h1>` +
    `<p class="pd-intro">本站所有數據頁的入口:MLB 與日職的戰績、個人排行、歷屆冠軍與獎項、各球隊歷年戰績,以及台灣旅外球員的成績與紀錄。資料來自 MLB Stats API 與日本職棒官方 npb.jp,每天自動更新。</p>` +
    `<h2>戰績排名</h2>` +
    li([[`${BASE}${yp("standings", LY.st)}`, "MLB 戰績排名", "美聯、國聯分區與外卡"], [`${BASE}${yp("npb-standings", LY.npb)}`, "日職戰績與排行", "央聯、洋聯戰績與個人排行"]]) +
    `<p class="sc-note">MLB 歷年戰績:${yearLinks("standings", "standings")}<br>日職歷年戰績:${yearLinks("npb-standings", "npb_standings")}</p>` +
    `<h2>個人排行榜</h2>` +
    li([[`${BASE}${yp("mlb-leaders", LY.ml)}`, "MLB 排行榜", "全壘打、打擊率、防禦率、三振等 13 項"], [`${BASE}${yp("npb-standings", LY.npb)}`, "日職個人排行", "打擊 6 項、投手 5 項"]]) +
    `<p class="sc-note">MLB 歷年排行榜:${yearLinks("mlb-leaders", "mlb_leaders")}</p>` +
    `<h2>歷屆冠軍與獎項</h2>` +
    li([[`${BASE}mlb-awards/`, "MLB 歷屆冠軍與獎項", "總覽"], [`${M}mlb-worldseries-mvp/`, "MLB 世界大賽歷屆冠軍、MVP", "1903 年起"], [`${BASE}mlb-awards/mvp/`, "MLB 歷屆 MVP", "1931 年起"],
      [`${M}cy-young-award/`, "MLB 賽揚獎", "歷屆得主"], [`${BASE}mlb-awards/rookie-of-the-year/`, "MLB 歷屆新人王", "1949 年起"],
      [`${BASE}npb-awards/`, "日職歷屆冠軍與獎項", "總覽"], [`${BASE}npb-awards/japan-series/`, "日職歷屆日本一", "1950 年起"], [`${BASE}npb-awards/mvp/`, "日職歷屆 MVP", "2002 年起"],
      [`${BASE}npb-awards/rookie-of-the-year/`, "日職歷屆新人王", "2002 年起"], [`${M}npb-sawamura-sho/`, "澤村賞", "歷屆得主"]]) +
    `<h2>球隊:最新戰績與隊史</h2>` +
    `<p class="sc-note">點隊名看球隊的歷年戰績、冠軍紀錄、隊史獎項得主與台灣球員。<a href="${BASE}teams/">所有球團 →</a></p>` +
    `<h3>MLB(${esc(String(st?.season || ""))})</h3>` + mlbTeams +
    `<h3>日職(${esc(String(ns?.season || ""))})</h3>` + npbTeams +
    `<h2>台灣旅外球員數據</h2>` +
    li([[`${BASE}players/`, "全部球員索引", ""], [`${BASE}latest/`, "最新表現", ""], [`${BASE}leaders/`, "生涯紀錄排行榜", ""], [`${BASE}milestones/`, "下一個里程碑", ""],
      [`${BASE}velocity/`, "投手最快球速排行", ""], [`${BASE}contracts/`, "薪水與合約", ""], [`${BASE}international/`, "國際賽成績", ""], [`${BASE}postseason/`, "季後賽台將", ""], [`${BASE}alumni/`, "歷代旅外球員", ""]]) +
    `<h2>看不懂數據?</h2>` +
    li([[`${M}baseball-guide/`, "棒球新手村", "數據與規則入門"], [`${M}baseball-glossary/`, "棒球名詞速查表", "縮寫與一句話解釋"], [`${M}mlb-guide/`, "美職新手村", ""], [`${M}npb-guide/`, "日職新手村", ""]]) +
    `</article>`;
  mkdirSync(resolve(DIST, "data"), { recursive: true });
  writeFileSync(resolve(DIST, "data", "index.html"), renderPage(template, {
    title: "棒球數據總覽｜MLB、日職戰績、排行榜、歷屆冠軍與球隊戰績｜旅外球員情報站",
    description: "MLB 與日職的戰績排名、個人排行榜、歷屆冠軍與獎項、30 支大聯盟球隊與 12 支日職球隊的歷年戰績,以及台灣旅外球員數據,一頁找到所有數據頁。",
    canonical: `${SITE}data/`,
    bodyHtml: siteWrap(body),
    noJs: true,
  }));
  console.log("數據總覽 /data/");
  return `${SITE}data/`;
}

// ---- 尚未旅外的球探關注名單 /prospects/ ----
// 與 /scouting/ 的分工:那邊是已經在美日韓體系內、有聯盟成績可以算評分的人,
// 這邊是還在高中/大學/業餘階段的。**這裡沒有 20-80 評分** —— 他們沒有聯盟成績
// 可以當常模,也沒有任何機構的公開評分(MLB 官方的國際新秀榜實測 32 位全是
// 中南美洲、台灣 0 位)。只記可查證的事實:學校、守備位置、公開測得的數據、出處。
// 不寫任何對未來的預測 —— 那會變成我們在幫業餘球員背書。
function prospectsPage() {
  if (!prospects || !prospects.active || !(prospects.players || []).length) return null;
  const card = (x) =>
    `<li class="pr-x">` +
    `<span class="pr-h"><b>${esc(x.name)}</b>` +
    // 位置不明時 pos 是「—」,不要讓它變成「大溪高中・—」
    `<span class="pr-m">${esc([x.team, x.pos].filter((v) => v && v !== "—").join("・"))}</span></span>` +
    ((x.measured || []).length
      ? `<span class="pr-g">` + x.measured.map(([k, v]) =>
          // 這裡是「標籤在前、值在後」(簽約球團 匹茲堡海盜),與球探評分的
          // 「值在前」相反 —— 那邊是數字,這邊是文字,順序反了會讀不順
          `<span class="x-g x-t">${esc(k)}<b>${esc(v)}</b></span>`).join("") + `</span>`
      : "") +
    (x.note ? `<span class="pr-n">${esc(x.note)}</span>` : "") +
    // 再度旅外的人本來就有自己的頁(林凱威在歷代名單裡),連過去 —— 讀者看完
    // 「他要再出去」接著會想看他上次在小聯盟打成什麼樣,而這個站唯一驗證有效的
    // 收錄手段就是內鏈(2026-10 的對照實驗:只放 sitemap 不會被爬)。
    // 落點分析:**本站自己的判斷,不是報導**。所以單獨一個區塊、標題直接寫明,
    // 絕不能混在上面的事實欄位裡 —— 這一頁的信用來自「只寫查得到的事實」,
    // 判斷與事實長得一樣就毀了那個信用。每一筆都要附依據與「會改變結論的變數」。
    (x.predict ? `<div class="pr-pd">` +
      // asof 一定要露出來 —— 落點分析過期得比事實快(日職補強期在 11–12 月),
      // 讀者要看得到這個判斷是哪一天做的,否則舊判斷會被當成現況。
      `<p class="pr-pd-t">落點分析<span>本站判斷，非報導</span>` +
      (x.predict.asof ? `<span class="pr-pd-d">判斷於 ${esc(x.predict.asof)}</span>` : "") +
      `</p>` +
      `<p class="pr-pd-v">${esc(x.predict.verdict)}</p>` +
      `<ul class="pr-pd-l">` + (x.predict.ranked || []).map((r) =>
        `<li><span class="pr-pd-w">${esc(r.where)}</span>` +
        `<span class="pr-pd-o">${esc(r.odds)}</span>` +
        `<span class="pr-pd-y">${esc(r.why)}</span></li>`).join("") + `</ul>` +
      ((x.predict.watch || []).length
        ? `<p class="pr-pd-h">會改變這個判斷的變數</p><ul class="pr-pd-k">` +
          x.predict.watch.map((w) => `<li>${esc(w)}</li>`).join("") + `</ul>` : "") +
      (x.predict.basis ? `<p class="pr-pd-b">${esc(x.predict.basis)}</p>` : "") +
      `</div>` : "") +
    (x.slug ? `<span class="pr-go"><a href="${BASE}player/${esc(x.slug)}/">` +
      `看${esc(x.name)}的旅外生涯數據 →</a></span>` : "") +
    `<span class="pr-s">` + (x.sources || []).map((sr) =>
      `<a href="${esc(sr.url)}" target="_blank" rel="noopener">${esc(sr.org)}｜${esc(sr.title)} →</a>`).join("") +
    `</span></li>`;
  // 依狀態分組 —— 已簽約、洽談中、受關注是三件不同的事,混在一張清單裡會讓讀者
  // 以為被球探看過就等於要去了
  const groups = (prospects.statuses || [{ key: null, label: "" }]).map((g) => {
    const list = prospects.players.filter((x) => (x.status || null) === g.key);
    if (!list.length) return "";
    return `<h2>${esc(g.label)}（${list.length} 位）</h2>` +
      (g.note ? `<p class="sc-note">${esc(g.note)}</p>` : "") +
      `<ul class="pr-xs">${list.map(card).join("")}</ul>`;
  }).join("");
  // 導言原本寫「被球探點名」「只記錄學校、守備位置」—— 那是名單只有高中/業餘球員時的
  // 寫法。2026-10-28 收進已行使旅外權利的中職球員(曾峻岳)之後就不準了:他有完整的
  // 職業成績,也不是「被點名」而是自己提出申請。改成涵蓋兩種人,但「不評分、不預測」
  // 這條界線照舊 —— 那才是這一頁真正的規矩。
  const lead = `尚未在美日韓職棒出賽、但已出現在公開報導中的台灣球員,目前收錄 ` +
    `${prospects.players.length} 位:包含已簽約尚未出賽、已依規章行使旅外權利(含首度與再度旅外),` +
    `以及在球探活動或國際賽中被點名的人。本頁只記錄可查證的事實 —— 學校或所屬球隊、` +
    `守備位置、公開測得的數據與簽約條件,每一筆都附出處。` +
    `已行使旅外權利的職業球員另附「落點分析」,那是本站的判斷而非報導,` +
    `會與事實分開標示並寫出依據;高中與業餘球員一律不給評分、不寫前景預測。`;
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<a href="${BASE}scouting/">球探報告</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">尚未旅外</span></nav>` +
    `<h1>下一個旅外台將｜旅外觀察名單</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    (prospects.intro ? `<p class="sc-note">${esc(prospects.intro)}</p>` : "") +
    groups +
    `<p class="sc-note">本站<b>不為這些球員打分數</b>:20-80 評分需要同層級的聯盟分布當常模,` +
    `而他們還沒有職業聯盟成績;MLB 官方的國際新秀評分名單裡目前也沒有台灣球員。` +
    `等他們簽約、累積出成績,就會移到<a href="${BASE}scouting/">球探報告</a>那邊。</p>` +
    `<p class="faq-more"><a href="${BASE}scouting/">看已旅外球員的球探報告 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "prospects"), { recursive: true });
  writeFileSync(resolve(DIST, "prospects", "index.html"), renderPage(template, {
    title: `下一個旅外台將｜旅外觀察名單 ${prospects.players.length} 位｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: `${SITE}prospects/`,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
        { "@type": "ListItem", position: 2, name: "球探報告", item: `${SITE}scouting/` },
        { "@type": "ListItem", position: 3, name: "尚未旅外", item: `${SITE}prospects/` },
      ],
    }),
  }));
  console.log(`尚未旅外名單:/prospects/(${prospects.players.length} 位)`);
  return `${SITE}prospects/`;
}

// ---- 里程碑 /milestones/ ----
// 站上的歷代資料庫一直只拿來「回顧」,這裡第一次拿來做「前瞻」:每位現役球員
// 距離下一個生涯里程碑還差多少,以及達成後會是史上第幾位台灣球員。
// 需要 35 位歷代前輩的完整生涯資料當分母 —— 這是別處算不出來的部分。
// **投打欄位同名但意思相反**(投手的 h/hr/so 是被安打、被轟、奪三振),所以
// 兩邊各一組門檻,絕不共用。(/leaders/ 當年就是在這裡出過錯。)
const MS_PIT = [
  ["w", "勝投", [10, 25, 50, 100]],
  ["so", "奪三振", [100, 250, 500, 1000]],
  ["sv", "救援成功", [10, 25, 50, 100]],
  ["hld", "中繼成功", [50, 100, 150, 200]],
  ["g", "出賽", [100, 250, 500]],
];

function milestonesPage() {
  const all = [...data.players.map((p) => ({ p, active: true })),
               ...alumni.map((p) => ({ p, active: false }))];
  // 達成者人數只計台灣出生(與站上其他紀錄表一致;台裔另計)
  const reached = (lv, key, mark, isP) => all.filter(({ p }) => {
    if (p.heritage || (p.role === "pitcher") !== isP) return false;
    const c = (p.career || {})[lv];
    return c && Number(c[key] || 0) >= mark;
  }).map(({ p }) => p.name);

  const rows = [];
  for (const { p } of all.filter((x) => x.active)) {
    if (p.heritage) continue;              // 台裔的紀錄另計,不混進同一張表
    const isP = p.role === "pitcher";
    for (const [lv, lvZh] of MS_LEVELS) {
      const c = (p.career || {})[lv];
      if (!c) continue;
      for (const [key, label, marks] of (isP ? MS_PIT : MS_BAT)) {
        const cur = Number(c[key] || 0);
        if (!cur) continue;
        const next = marks.find((m) => cur < m);
        if (next == null) continue;
        const gap = next - cur;
        if (gap > next * 0.5) continue;    // 差一半以上就不算「接近」,列了只是雜訊
        const done = reached(lv, key, next, isP);
        rows.push({ p, lv, lvZh, label, cur, next, gap, done });
      }
    }
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.gap - b.gap);
  // 「再 2 次救援」與「再 230 次三振」不該並列在同一個標題下。用「大約一季之內
  // 追得到」當分界:差距在門檻一成以內、或絕對值 15 以內,算即將達成。
  const near = rows.filter((r) => r.gap <= Math.max(15, r.next * 0.1));
  const far = rows.filter((r) => !near.includes(r));

  const li = (list, showLv) => list.map((r) =>
    `<li class="ms"><span class="ms-h">` +
    `<a href="${BASE}player/${r.p.slug}/">${esc(r.p.name)}</a>` +
    (showLv ? `<span class="ms-lv">${esc(r.lvZh)}</span>` : "") + `</span>` +
    `<span class="ms-b"><b>${r.gap}</b> ${esc(r.label)}後達成生涯 ${r.next} ${esc(r.label)}` +
    `<span class="ms-cur">（目前 ${r.cur}）</span></span>` +
    `<span class="ms-ctx">${r.done.length
      ? `達成後將是史上第 ${r.done.length + 1} 位；目前已達成：${esc(r.done.join("、"))}`
      : `目前沒有台灣出生球員在${esc(r.lvZh)}達成這個數字`}</span></li>`).join("");

  const MS_GROUP = [["MLB", "美職（大聯盟）"], ["一軍", "日職（一軍）"], ["韓職一軍", "韓職（一軍）"]];
  const msSections = (list, title) => {
    if (!list.length) return "";
    const gs = MS_GROUP.map(([lv, label]) => [label, list.filter((r) => r.lv === lv)])
      .filter(([, l]) => l.length);
    // 只有一個聯盟有項目時不必再分一層,直接列
    const inner = gs.length > 1
      ? gs.map(([label, l]) => `<h3>${esc(label)}（${l.length} 項）</h3>` +
          `<ol class="ms-list">${li(l, false)}</ol>`).join("")
      : `<ol class="ms-list">${li(list, true)}</ol>`;
    return `<h2>${esc(title)}（${list.length} 項）</h2>${inner}`;
  };
  const lead = `每位現役台灣旅外球員距離下一個生涯里程碑還差多少，依接近程度排序、再依聯盟分組。` +
    `達成者人數以台灣出生球員計算（台裔球員的紀錄另計），分母是本站收錄的 ${alumni.length} 位歷代前輩與 ${data.players.length} 位現役球員的完整生涯資料。`;
  const body =
    `<article class="pd">` +
    `<nav class="crumb" aria-label="breadcrumb"><a href="${BASE}">首頁</a><span class="crumb-sep">›</span>` +
    `<span class="crumb-cur">生涯里程碑</span></nav>` +
    `<h1>台灣旅外球員的下一個里程碑</h1>` +
    `<p class="pd-intro">${esc(lead)}</p>` +
    `<p class="sc-note">「即將達成」是差距在門檻一成以內、或 15 以內的項目；` +
    `差距超過門檻一半的完全不列；` +
    `投手與野手的門檻分開計算，不共用欄位。</p>` +
    // 急迫度當第一層、聯盟當第二層。反過來(聯盟在上)會把最接近達成的項目埋進
    // 分類裡,而「還差 2 次救援」正是這頁的重點。組內分聯盟之後,每列開頭那個
    // 層級標籤就是贅字,只在沒分組時才顯示。
    msSections(near, "即將達成") +
    msSections(far, "追蹤中") +
    `<p class="faq-more"><a href="${BASE}leaders/">看台灣旅外生涯紀錄排行榜 →</a></p>` +
    `</article>`;
  mkdirSync(resolve(DIST, "milestones"), { recursive: true });
  writeFileSync(resolve(DIST, "milestones", "index.html"), renderPage(template, {
    title: `台灣旅外球員的下一個里程碑｜${near.length} 項即將達成｜旅外球員情報站`,
    description: clampDesc(lead, 155),
    canonical: `${SITE}milestones/`,
    bodyHtml: siteWrap(body),
    noJs: true,
    headExtra: ldScript({
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "首頁", item: SITE },
        { "@type": "ListItem", position: 2, name: "生涯里程碑", item: `${SITE}milestones/` },
      ],
    }),
  }));
  console.log(`生涯里程碑:/milestones/(即將達成 ${near.length}、追蹤中 ${far.length})`);
  return `${SITE}milestones/`;
}

const msIdx = milestonesPage();
if (msIdx) indexUrls.push(msIdx);

// ---- sitemap:拆成分類索引 ----
// 原本 308 個網址混在同一個檔裡,GSC 只會給一個總涵蓋率,看不出是哪一類卡住。
// 拆開之後可以分別看到「球員頁索引了幾成」「球季頁索引了幾成」——
// 目前已知表現頁是 Discovered–currently not indexed、歷代與球季頁 Google 還沒發現,
// 拆開才追蹤得到後續變化。
const lastmod = (data.updated_at || new Date().toISOString()).slice(0, 10);
if (!alumniLastmod) alumniLastmod = lastmod;
// lastmod 要誠實。原本 308 個網址一律寫今天,包括 1981 年的球季頁 —— 每天都宣稱
// 全站更新,爬蟲會學到這個 lastmod 沒有資訊量而忽略它,反而更難把有限的檢索預算
// 導到真正變動的頁。改成:每天更新的頁(球員/首頁/索引)用資料時間,歷史頁用該場
// 或該季的日期。
const urlsetXml = (urls) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map((u) => {
    const lm = typeof u === "string" ? lastmod : u[1];
    const loc = typeof u === "string" ? u : u[0];
    return `  <url><loc>${loc}</loc><lastmod>${lm}</lastmod></url>`;
  }).join("\n") +
  `\n</urlset>\n`;

const groups = [
  // core:首頁與各索引頁,最該優先被檢索
  // 球季總結頁搬進 core:它們在 sitemap-seasons 裡五天還沒被爬,而那份 sitemap
  // 有 162 頁是 Google 拒絕過的薄頁,新加的排不上隊。core 這份 23 筆全部收錄、
  // 每兩天就被下載一次 —— 同樣的頁放進去,/asiad/ 一週就進索引了。
  // 三份球季總結頁原本單獨加進來,現在它們也在 seasonCoreUrls 裡(現役+厚頁),
  // 會重複出現 —— 去重後再寫入
  ["sitemap-core.xml", [...new Map([SITE, `${SITE}latest/`, ...indexUrls,
    ...reviews.map((r) => `${SITE}player/${r.slug}/${r.year}/`),
    ...seasonCoreUrls].map((u) => [String(Array.isArray(u) ? u[0] : u), u])).values()]],
  ["sitemap-players.xml", [...playerUrls, ...alumniUrls]],
  // 已經放進 core 的別重複出現在兩份 sitemap 裡
  ["sitemap-seasons.xml", seasonUrls.filter((u) =>
    !reviews.some((r) => String(u[0] || u).includes(`player/${r.slug}/${r.year}/`)))],
  // 每週戰報自己一份:放進 core 會混進一份本來 100% 收錄的 sitemap,之後要看
  // 這批頁自己的收錄率就分不出來了。薄的週已經先擋在 noindex(不會進這份)。
  ["sitemap-weekly.xml", weeklyUrls],
  ["sitemap-performance.xml", perfSitemapUrls],
].filter(([, u]) => u.length);

for (const [name, urls] of groups) writeFileSync(resolve(DIST, name), urlsetXml(urls));
writeFileSync(
  resolve(DIST, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  groups.map(([name]) => `  <sitemap><loc>${SITE}${name}</loc><lastmod>${lastmod}</lastmod></sitemap>`).join("\n") +
  `\n</sitemapindex>\n`
);
console.log("sitemap:" + groups.map(([n, u]) => `${n.replace("sitemap-", "").replace(".xml", "")} ${u.length}`).join("、"));

// ---- llms.txt ----
// 給 AI 答案引擎(ChatGPT / Perplexity / Claude / AI Overviews)的站點導覽:
// 用一頁講清楚這站有什麼、資料從哪來、哪些頁最值得引用。內容由資料生成,
// 人數與年份會跟著每日更新,不會變成過期的手寫檔。
const alumniSorted = [...alumni].sort((a, b) => (a.first_year || 0) - (b.first_year || 0));
const notable = alumniSorted.filter((p) => ((p.career || {}).MLB || {}).g >= 100 || ((p.career || {})["一軍"] || {}).g >= 300);
const llms = [
  `# 旅外球員情報站（players.clutchgtime.com）`,
  ``,
  `> 台灣旅外棒球員的數據庫與每日戰報。收錄 ${data.players.length} 位現役球員（旅美 MLB／小聯盟、旅日 NPB、旅韓 KBO）的逐場出賽與 ${season} 球季累積數據，` +
  `以及 ${alumni.length} 位歷代前輩的完整生涯逐年成績，最早回溯至 ${alumniSorted.length ? alumniSorted[0].first_year : season} 年。`,
  ``,
  `資料來源：MLB Stats API（官方）、npb.jp（日本野球機構官方）、koreabaseball.com（KBO 官方；本站不自動抓取，韓職數據為人工維護）。`,
  `每日台灣時間清晨自動更新，季後賽期間（10、11 月）另於當日深夜加跑一次；每頁的數字皆由來源資料直接生成，不含人工推估。`,
  `所屬球隊、對手隊名為中文化後的譯名；查無通用中文譯名者保留英文原名。`,
  ``,
  `## 主要頁面`,
  `- [首頁：全站球員索引](${SITE}): 現役與歷代球員的完整清單`,
  `- [歷代旅外球員](${SITE}alumni/): ${alumni.length} 位已退役／離開美日韓職棒的台灣球員生涯數據`,
  `- [最新表現](${SITE}latest/): 近三週的亮點表現（開轟・勝投・救援・優質先發），含精華影片`,
  ...(news.length
    ? [`- [最新消息](${SITE}news/): 台灣媒體對旅外球員的近期報導彙整（標題與出處，連回原媒體）`]
    : []),
  ``,
  `## 代表性球員頁（含完整生涯逐年數據）`,
  // 跨聯盟的人兩段都要寫。原本只取 MLB(沒有才取一軍),於是陳偉殷寫成
  // 「2005–2021，大聯盟生涯 219 場」—— 年份含了日職那七年,數字卻只有大聯盟,
  // 日職一軍 133 場 37 勝完全沒提。這份是餵給 AI 讀的,半個生涯比沒有更糟。
  // 網頁版已經分聯盟列(alumniLeagueSections),這裡跟上。
  ...notable.map((p) => {
    const seg = (st) => (p.role === "pitcher"
      ? `${st.g} 場、${st.w}勝${st.l}敗、防禦率 ${st.era}`
      : `${st.g} 場、打擊率 ${st.avg}、${st.hr} 轟`);
    const parts = [["MLB", "大聯盟"], ["一軍", "日職一軍"], ["韓職一軍", "韓職一軍"]]
      .filter(([k]) => (p.career || {})[k])
      .map(([k, zh]) => `${zh}生涯 ${seg(p.career[k])}`);
    return `- [${p.name}](${SITE}player/${p.slug}/): ${p.first_year}–${p.last_year}，${parts.join("；")}`;
  }),
  ``,
  `## 現役球員頁`,
  ...data.players.map((p) => `- [${p.name}](${SITE}player/${p.slug}/): ${LEAGUE_LABEL[p.league]}${LEVEL_LABEL[p.level] || p.level}・${p.org}`),
  ``,
].join("\n");
writeFileSync(resolve(DIST, "llms.txt"), llms);
console.log(`llms.txt:${notable.length} 位代表球員 + ${data.players.length} 位現役`);

// ---- robots.txt ----
writeFileSync(
  resolve(DIST, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`
);

console.log(`AdSense:網站層級程式碼 ${adSiteTag ? "已放(每頁 <head>)" : "未放"};` +
  (adsOn
    ? `手動版位 mode=${adScope.mode}、${adSlugs.length} 頁${adSlugs.length && adSlugs.length <= 30 ? `(${adSlugs.join("、")})` : ""}`
    : `手動版位未啟用(slot 留空或 enabled=false)`));
// meta description 量測的實際生效名單。印出來才查得到「名單上有、但那頁其實沒換」
// (換上去會把近況句擠掉的就放棄)。沒有這一行的話,量測會把沒改的頁算進實驗組。
if (descExpSet.size) {
  console.log(`meta 摘要量測:名單 ${descExpSet.size} 頁,實際換成 ${descExpOn.size} 頁`
    + (descExpSkip.size ? `,放棄 ${descExpSkip.size} 頁(會擠掉近況句):${[...descExpSkip].join("、")}` : ""));
  console.log(`  生效名單:${[...descExpOn].join("、")}`);
}
console.log(`預渲染完成:${count} 個球員頁(其中 ${playerEmpty} 頁尚無數據與消息 → noindex)` +
  ` + 首頁 + sitemap(${groups.reduce((a, [, u]) => a + u.length, 0)} 筆) + robots.txt`);
