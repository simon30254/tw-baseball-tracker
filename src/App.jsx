import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ---- 首頁重畫的止血帶 ----------------------------------------------------
// 2026-12-07 量到的問題:首頁側欄那個「今日」面板只有 29 個節點,展開一下卻要 33ms,
// 跟切換聯盟(50ms)同一個量級 —— 因為 App 一改 state,整棵樹就全部重畫一遍。
// 桌機 33ms 還感覺不太出來,中階手機 CPU 約慢 4-6 倍,那就是每點一下卡 130-200ms。
//
// 這些元件各自只吃自己那幾個 prop:NextWave 只吃 prospects、FeedWall 只吃 rail 與
// 聯盟、RosterLadder 不在乎你翻到哪一天。包上 memo 之後,改日期或開合側欄就不會再
// 連它們一起重畫。
//
// **memo 只有在 props 真的沒變時才有用**,所以這組改動一定要配合兩件事,缺一就白做:
//   1. 傳下去的 callback 要 useCallback(goPlayer/goPerf 那幾個)
//   2. 傳下去的物件不能在 render 當場 new 出來(ctArts、slugById、hide 那個 Set)
// 之後新增首頁區塊時,如果它不吃日期/最愛,記得一起加進這裡。
const StartsPreview = React.memo(StartsPreviewBase);
const MovesFeed = React.memo(MovesFeedBase);
const RosterLadder = React.memo(RosterLadderBase);
const Spotlight = React.memo(SpotlightBase);
const NextWave = React.memo(NextWaveBase);
const ClutchArticles = React.memo(ClutchArticlesBase);
const HomeArticles = React.memo(HomeArticlesBase);
const FeedWall = React.memo(FeedWallBase);
const DailyTable = React.memo(DailyTableBase);

import { alumniHighlightText, alumniTeams, fastballOf, metricFaq, postseasonStat, recentForm, romanName, seasonPhase } from "./lib/recap.js";
import adsConf from "../scripts/adsense.json";

// ---- 廣告版位(React 頁面用)----
// 首頁與 /latest/ 由 React 重畫,預渲染放進 HTML 的 .adbox 會被洗掉,所以這兩頁的版位
// 要在元件裡做。行為與 prerender.mjs 的 adLoaderScript 一致:捲到 300px 內才載入、
// 依頁高 × density 挑標準尺寸、push 前先撐好高度(不造成 CLS)、5 秒沒出廣告就收起來;
// adsbygoogle.js 全站只載一次。
const ADS_ON = !!(adsConf.enabled && adsConf.client);
const AD_SIZES = [[336, 280], [300, 250], [200, 200], [180, 150], [320, 100]];
let adsState = 0;
const adsQueue = [];
function loadAds(cb) {
  if (adsState === 2) { cb(); return; }
  adsQueue.push(cb);
  if (adsState) return;
  adsState = 1;
  const s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${adsConf.client}`;
  s.onload = () => { adsState = 2; adsQueue.splice(0).forEach((f) => f()); };
  document.head.appendChild(s);
}
function AdSlot({ slot = adsConf.slot_mid }) {
  const box = useRef(null);
  const ins = useRef(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const b = box.current, el = ins.current;
    if (!ADS_ON || !slot || !b || !el || !("IntersectionObserver" in window)) return undefined;
    let done = false, timer;
    const io = new IntersectionObserver((es) => {
      es.forEach((e) => {
        if (!e.isIntersecting || done) return;
        done = true;
        io.disconnect();
        const avail = b.clientWidth || 320;
        const target = document.documentElement.scrollHeight * (Number(adsConf.density) || 0.1);
        let pick = AD_SIZES[AD_SIZES.length - 1];
        for (const sz of AD_SIZES) { if (sz[0] <= avail && sz[1] <= target) { pick = sz; break; } }
        if (pick[0] > avail) pick = [320, 100];
        el.style.width = `${pick[0]}px`;
        el.style.height = `${pick[1]}px`;
        b.style.minHeight = `${pick[1] + 20}px`;
        loadAds(() => { (window.adsbygoogle = window.adsbygoogle || []).push({}); });
        timer = setTimeout(() => { if (!el.querySelector("iframe")) setHidden(true); }, 5000);
      });
    }, { rootMargin: "300px" });
    io.observe(b);
    return () => { io.disconnect(); clearTimeout(timer); };
  }, [slot]);
  if (!ADS_ON || !slot || hidden) return null;
  return (
    <div className="adbox" ref={box}>
      <span className="adbox-label">贊助廣告</span>
      <ins ref={ins} className="adsbygoogle" style={{ display: "inline-block" }} data-ad-client={adsConf.client} data-ad-slot={slot} />
    </div>
  );
}


const LEVEL_LABEL = {
  MLB: "MLB", AAA: "3A", AA: "2A", "High-A": "高階1A", A: "1A", Rookie: "新人",
  一軍: "一軍", 二軍: "二軍",
};
const LEVEL_CLASS = {
  MLB: "MLB", AAA: "AAA", AA: "AA", "High-A": "HighA", A: "A", Rookie: "Rookie",
  一軍: "ichigun", 二軍: "nigun",
};
const LEAGUE_CHIPS = ["全部", "旅美", "旅日", "旅韓"];
const LEVEL_CHIPS_BY_LEAGUE = {
  旅美: ["全部", "MLB", "AAA", "AA", "A級以下"],
  旅日: ["全部", "一軍", "二軍"],
  旅韓: ["全部", "一軍", "二軍"],
};
const ROLE_CHIPS = ["全部", "投手", "野手"];

const LEAGUE_OF = { npb: "旅日", kbo: "旅韓" };
const playerLeague = (p) => LEAGUE_OF[p.league] || "旅美";
const levelClass = (level) => LEVEL_CLASS[level] || "other";

// 全站統一層級排序:大聯盟 > 日職一軍 > 韓職一軍 > 3A > 2A > 日/韓二軍 > 高階1A > 1A > 新人聯盟
function rankLevel(leagueZh, level) {
  if (level === "MLB") return 0;
  if (level === "一軍") return leagueZh === "旅日" ? 1 : 2;
  if (level === "AAA") return 3;
  if (level === "AA") return 4;
  if (level === "二軍") return 5;
  if (level === "High-A") return 6;
  if (level === "A") return 7;
  if (level === "Rookie") return 8;
  return 9;
}
const levelRank = (p) => rankLevel(playerLeague(p), p.level);

// 層級分組(下拉選單用):區分日/韓一軍、二軍
const LEVEL_TIERS = [
  { key: "MLB", label: "大聯盟" },
  { key: "npb1", label: "日職一軍" },
  { key: "kbo1", label: "韓職一軍" },
  { key: "AAA", label: "3A" },
  { key: "AA", label: "2A" },
  { key: "npb2", label: "日職二軍" },
  { key: "kbo2", label: "韓職二軍" },
  { key: "High-A", label: "高階1A" },
  { key: "A", label: "1A" },
  { key: "Rookie", label: "新人聯盟" },
];
function tierKey(p) {
  const lv = p.level;
  if (lv === "一軍") return playerLeague(p) === "旅日" ? "npb1" : "kbo1";
  if (lv === "二軍") return playerLeague(p) === "旅日" ? "npb2" : "kbo2";
  return lv;
}

function gapDays(player, latestISO) {
  const logs = player.game_logs;
  if (!logs || !logs.length || !latestISO) return Infinity;
  return Math.round(
    (new Date(latestISO + "T00:00:00") - new Date(logs[0].date + "T00:00:00")) / 86400000
  );
}

function fmtDate(iso) {
  const [y, m, d] = iso.split("-");
  return `${Number(m)}月${Number(d)}日`;
}

function weekday(iso) {
  return "週" + "日一二三四五六"[new Date(iso + "T00:00:00").getDay()];
}

function pitchLine(g) {
  const parts = [`${g.ip}局`, `${g.h}安`, `失${g.r}分`, `${g.so}K`];
  if (g.bb > 0) parts.push(`${g.bb}BB`);
  if (g.hr > 0) parts.push(`被${g.hr}轟`);
  return parts.join("　");
}

function hitLine(g) {
  const parts = [`${g.ab}打數${g.h}安`];
  if (g.hr > 0) parts.push(`${g.hr}轟`);
  if (g.rbi > 0) parts.push(`${g.rbi}打點`);
  if (g.r > 0) parts.push(`得${g.r}分`);
  if (g.bb > 0) parts.push(`${g.bb}保送`);
  if (g.sb > 0) parts.push(`${g.sb}盜`);
  return parts.join("　");
}

function decisionBadge(g) {
  if (g.type === "pitching") {
    if (g.win) return { text: "勝投", cls: "badge-win" };
    if (g.save) return { text: "救援", cls: "badge-win" };
    if (g.hold) return { text: "中繼", cls: "badge-win" };
    if (g.loss) return { text: "敗投", cls: "badge-loss" };
    return g.started ? { text: "先發", cls: "badge-start" } : { text: "後援", cls: "badge-relief" };
  }
  if (g.hr > 0) return { text: "開轟", cls: "badge-win" };
  return { text: "出賽", cls: "badge-relief" };
}

// 季後賽場次的標籤。累積數據只算例行賽,逐場若不標出來,季後賽那幾場看起來就像例行賽。
// prerender.mjs 有等效的 postTag(),兩份要同步。
function PostTag({ g }) {
  return g && g.post ? <span className="post-tag">季後賽</span> : null;
}

// 今日亮點:好表現才回 true(用於卡片高亮)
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

function matchLevel(chip, level) {
  if (chip === "全部") return true;
  if (chip === "A級以下") return ["High-A", "A", "Rookie"].includes(level);
  return level === chip;
}

function Sparkline({ player }) {
  const games = (player.game_logs || []).slice(0, 10).reverse(); // 舊→新
  if (games.length < 2) return null;
  const isP = player.role === "pitcher";
  const bars = games.map((g) => {
    if (isP) {
      const er = g.er ?? g.r;
      if (g.win || g.save || (g.started && parseFloat(g.ip) >= 6 && er <= 2)) return { cls: "spk-good", h: 100 };
      if (g.loss || er >= 4) return { cls: "spk-bad", h: 45 };
      return { cls: "spk-mid", h: 70 };
    }
    if (g.hr > 0) return { cls: "spk-good", h: 100 };
    if (g.h >= 2) return { cls: "spk-good", h: 82 };
    if (g.h === 1) return { cls: "spk-mid", h: 58 };
    return { cls: "spk-bad", h: 32 };
  });
  return (
    <div className="spark">
      <span className="spark-label">近況（舊→新）</span>
      <div className="spark-bars">
        {bars.map((b, i) => (
          <span key={i} className={`spk ${b.cls}`} style={{ height: `${b.h}%` }} />
        ))}
      </div>
    </div>
  );
}

// 球種與均速(prerender 的 arsenalHtml 是等效實作,兩份要同步)
function ArsenalTable({ pitches, season, title }) {
  const ps = (pitches || []).filter((x) => x.pct >= 1);
  if (!ps.length) return null;
  return (
    <div className="prev-season">
      <p className="prev-season-t">{title || `球種與均速${season ? `(${season} 年)` : ""}`}</p>
      <div className="table-scroll">
        <table className="stat-table ars-table">
          <thead><tr><th>球種</th><th>使用率</th><th>均速</th></tr></thead>
          <tbody>
            {ps.map((x) => (
              <tr key={x.code || x.name}><td>{x.name}</td><td>{x.pct}%</td><td>{x.kmh ? `${x.kmh} km/h` : "—"}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="table-note">MLB Stats API 逐球追蹤資料(只有裝設追蹤設備的球場有);均速以球數加權。最快球速另列於個人資料。</p>
    </div>
  );
}

// 歷代投手逐年:每年一列,速球均速 + 主要球種(prerender 的 alumniArsenalHtml 同步)
function AlumniArsenal({ arsenal }) {
  const years = Object.keys(arsenal || {}).sort((a, b) => b - a);
  if (!years.length) return null;
  return (
    <div className="prev-season">
      <p className="prev-season-t">逐年球種與均速</p>
      <div className="table-scroll">
        <table className="stat-table ars-table">
          <thead><tr><th>年份</th><th>速球均速</th><th>主要球種(使用率・均速)</th></tr></thead>
          <tbody>
            {years.map((y) => {
              const ps = arsenal[y];
              const fb = fastballOf(ps);
              return (
                <tr key={y}>
                  <td>{y}</td>
                  <td>{fb ? `${fb.kmh} km/h` : "—"}</td>
                  <td className="ars-list">{ps.filter((x) => x.pct >= 5).slice(0, 4).map((x) => `${x.name} ${x.pct}%・${x.kmh ?? "—"}`).join("、")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="table-note">2008 年起有逐球追蹤的球季(大聯盟與有追蹤設備的小聯盟球場);均速單位 km/h。</p>
    </div>
  );
}

function Bio({ player }) {
  const b = player.bio || {};
  const parts = [];
  if (b.age) parts.push(`${b.age}歲`);
  if (b.pos_zh) parts.push(b.pos_zh);
  if (b.throws && b.bats) parts.push(`${b.throws}投${b.bats}打`);
  else if (b.bats) parts.push(`${b.bats}打`);
  if (b.ht && b.wt) parts.push(`${b.ht}cm / ${b.wt}kg`);
  const fb = fastballOf(b.pitches || []);
  if (!parts.length && !b.velo && !b.debut && !fb) return null;
  return (
    <div className="bio">
      {parts.length > 0 && <p className="bio-line">{parts.join("・")}</p>}
      {b.velo && (
        <p className="bio-velo">
          最快球速 <b>{b.velo}</b>
          {b.velo_src && (
            <span className="bio-velo-n">
              (出處:
              <a href={b.velo_src.url} target="_blank" rel="noopener noreferrer">
                {b.velo_src.org} {(b.velo_src.date || "").replaceAll("-", "/")}
              </a>
              )
            </span>
          )}
        </p>
      )}
      {fb && (
        // 均速與最快球速分開標:均速來自追蹤資料,最快球速是人工維護(來源不同不可混為一談)
        <p className="bio-velo">
          速球均速 <b>{fb.kmh} km/h</b>
          <span className="bio-velo-n">({fb.name}{b.pitches_season ? `・${b.pitches_season} 年` : ""})</span>
        </p>
      )}
      {b.debut && (
        <p className="bio-milestone">
          🎖 大聯盟初登場 <b>{b.debut.replaceAll("-", "/")}</b>
        </p>
      )}
    </div>
  );
}

function StatTableJsx({ levels, isP, post }) {
  // 與 prerender.mjs 的 statTable 同步:有中繼成功就把「救援」欄併顯成「救援/中繼」。
  const hldN = (s) => ((s || {}).hld == null ? null : Number(s.hld) || 0);
  const anyHld = isP && (levels.some(([, s]) => hldN(s) > 0) || hldN(post) > 0);
  const svCell = (s) => (anyHld ? `${s.sv ?? 0}/${hldN(s) ?? "—"}` : s.sv);
  return (
    <div className="table-scroll">
      <table className="stat-table">
        <thead>
          <tr>
            <th>層級</th>
            {isP ? (
              <><th>出賽</th><th>勝敗</th><th>{anyHld ? "救援/中繼" : "救援"}</th><th>局數</th><th>被安</th><th>保送</th><th>K</th><th>ERA</th><th>WHIP</th></>
            ) : (
              <><th>出賽</th><th>打數</th><th>安打</th><th>轟</th><th>打點</th><th>得分</th><th>盜</th><th>保送</th><th>K</th><th>打率</th><th>OPS</th></>
            )}
          </tr>
        </thead>
        <tbody>
          {levels.map(([lv, s]) => (
            <tr key={lv}>
              <td>{LEVEL_LABEL[lv] || lv}</td>
              {isP ? (
                <><td>{s.g}</td><td>{s.w}-{s.l}</td><td>{svCell(s)}</td><td>{s.ip}</td><td>{s.h ?? "—"}</td><td>{s.bb}</td><td>{s.so}</td><td>{s.era}</td><td>{s.whip}</td></>
              ) : (
                <><td>{s.g}</td><td>{s.ab}</td><td>{s.h}</td><td>{s.hr}</td><td>{s.rbi}</td><td>{s.r ?? "—"}</td><td>{s.sb}</td><td>{s.bb ?? "—"}</td><td>{s.so ?? "—"}</td><td>{s.avg}</td><td>{s.ops}</td></>
              )}
            </tr>
          ))}
          {post && (
            <tr className="row-post">
              <td>季後賽<span className="row-post-lv">{post.levels.map((l) => LEVEL_LABEL[l] || l).join("/")}</span></td>
              {isP ? (
                <><td>{post.g}</td><td>{post.w}-{post.l}</td><td>{svCell(post)}</td><td>{post.ip}</td><td>{post.h}</td><td>{post.bb}</td><td>{post.so}</td><td>{post.era}</td><td>{post.whip}</td></>
              ) : (
                <><td>{post.g}</td><td>{post.ab}</td><td>{post.h}</td><td>{post.hr}</td><td>{post.rbi}</td><td>{post.r}</td><td>{post.sb}</td><td>{post.bb}</td><td>{post.so}</td><td>{post.avg}</td><td>{post.ops}</td></>
              )}
            </tr>
          )}
        </tbody>
      </table>
      {post && (
        <p className="table-note">
          上方各層級為例行賽成績;季後賽由逐場加總,另列一列。
          <a href={`${import.meta.env.BASE_URL}postseason/`}>看所有台將季後賽表現 →</a>
        </p>
      )}
    </div>
  );
}

// 進階數據一行(prerender 有等效實作,兩份要同步)。只有大聯盟層級有。
function AdvLine({ stat, isPitcher, label, note }) {
  const a = (stat || {}).adv;
  if (!a && !label) return null;
  const body = label
    ? label
    : (isPitcher
        ? [a.fip != null && `FIP ${a.fip}`, a.xfip != null && `xFIP ${a.xfip}`,
           a.eraMinus != null && `ERA- ${a.eraMinus}`, a.war != null && `WAR ${a.war}`]
        : [a.woba != null && `wOBA ${String(a.woba).replace(/^0/, "")}`,
           a.wrcPlus != null && `wRC+ ${a.wrcPlus}`, a.war != null && `WAR ${a.war}`]
      ).filter(Boolean).join("・");
  if (!body) return null;
  return (
    <p className="adv-line">
      <span className="adv-t">{note ? "生涯 WAR" : "進階數據"}</span>
      {body}
      <span className="adv-note">
        {note || (isPitcher ? "ERA-／FIP- 以 100 為聯盟平均,越低越好" : "wRC+ 以 100 為聯盟平均")}
      </span>
    </p>
  );
}

// 分項數據表(prerender 有等效實作,兩份要同步)。投手的 avg 是被打擊率、
// 野手是自己的打擊率,欄名跟著換。
const SPLIT_COLS = [["vl", "對左"], ["vr", "對右"], ["h", "主場"], ["a", "客場"]];

function SplitsTable({ player, season }) {
  const ml = mainLevelOf(player);
  const sp = ml && ml.s.splits;
  if (!sp) return null;
  const isP = player.role === "pitcher";
  const rows = isP
    ? [["防禦率", "era"], ["被打擊率", "avg"], ["WHIP", "whip"], ["投球局數", "ip"],
       ["奪三振", "so"], ["被全壘打", "hr"]]
    : [["打擊率", "avg"], ["OPS", "ops"], ["打數", "ab"], ["全壘打", "hr"], ["三振", "so"]];
  const cols = SPLIT_COLS.filter(([code]) => sp[code]);
  if (!cols.length) return null;
  const shown = rows.filter(([, key]) => cols.some(([code]) => sp[code][key] != null && sp[code][key] !== ""));
  if (!shown.length) return null;
  return (
    <div className="prev-season">
      <p className="prev-season-t">{season} 分項數據（{LEVEL_LABEL[ml.level] || ml.level}）</p>
      <div className="table-scroll">
        <table className="stat-table split-table">
          <thead>
            <tr>
              <th>對戰／場地</th>
              {cols.map(([code, label]) => (
                <th key={code}>{label}{label.startsWith("對") ? (isP ? "打" : "投") : ""}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(([label, key]) => (
              <tr key={key}>
                <td>{label}</td>
                {cols.map(([code]) => <td key={code}>{sp[code][key] ?? "—"}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// 生涯逐年一張表(prerender.mjs 的 careerYearTable 是等效實作,兩份要同步)。
// 原本每個球季各一張只有一列的小表、每張都重複表頭,右側大片空白,看起來像
// 沒有內容也無法跨年比較。改成年份當列、生涯合計放最後。
function CareerYearTable({ player: p, season }) {
  // 與 prerender.mjs 的 careerYearTable 同步:本季在 season_stats,不在 prev_season,
  // 原本整張表就缺當季那一列(而「生涯」列是含當季的)。歷代球員沒有 season_stats,
  // 所以 /alumni/ 那邊不傳 season 也不會有差。
  const cur = p.season_stats || {};
  const hist = Object.keys(cur).length && season
    ? { ...(p.prev_season || {}), [season]: cur } : (p.prev_season || {});
  const years = Object.keys(hist).sort((a, b) => Number(b) - Number(a));
  const career = Object.entries(p.career || {});
  if (!years.length && !career.length) return null;
  const isP = p.role === "pitcher";
  const head = isP
    ? ["年份", "球隊", "層級", "出賽", "勝敗", "救援", "局數", "被安", "保送", "K", "ERA", "WHIP"]
    : ["年份", "球隊", "層級", "出賽", "打數", "安打", "轟", "打點", "得分", "盜", "保送", "K", "打率", "OPS"];
  const cells = (st) => isP
    ? [st.g, `${st.w}-${st.l}`, st.sv, st.ip, st.h ?? "—", st.bb, st.so, st.era || "—", st.whip || "—"]
    : [st.g, st.ab, st.h, st.hr, st.rbi, st.r ?? "—", st.sb, st.bb ?? "—", st.so ?? "—", st.avg || "—", st.ops || "—"];
  const rows = [];
  years.forEach((y) => {
    Object.entries(hist[y] || {}).forEach(([lv, st], i) => {
      rows.push(
        <tr key={`${y}-${lv}`}>
          {/* 同一年多個層級時年份只寫第一列,視覺上才看得出是同一年 */}
          <td>{i === 0 ? y : ""}</td>
          {/* 小聯盟長隊名會被 CSS 截斷,補 title 讓滑過看得到完整名稱。
              隊名尾端的層級要去掉 —— 右邊就是層級欄,否則變成「費城人 高階1A｜高階1A」 */}
          <td title={stripLevel(st.team, LEVEL_LABEL[lv] || lv)}>
            {stripLevel(st.team, LEVEL_LABEL[lv] || lv) || "—"}</td>
          <td>{LEVEL_LABEL[lv] || lv}</td>
          {cells(st).map((c, j) => <td key={j}>{c}</td>)}
        </tr>
      );
    });
  });
  return (
    <div className="prev-season">
      <p className="prev-season-t">生涯逐年數據</p>
      <div className="table-scroll">
        <table className="stat-table yr-table">
          <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {rows}
            {career.map(([lv, st], i) => (
              <tr className="yr-total" key={`c-${lv}`}>
                <td>{i === 0 ? "生涯" : ""}</td><td>—</td><td>{LEVEL_LABEL[lv] || lv}</td>
                {cells(st).map((c, j) => <td key={j}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeasonTable({ player, season: seasonProp }) {
  const SEASON_FOR_SPLITS = seasonProp || new Date().getFullYear();
  const levels = Object.entries(player.season_stats || {});
  if (!levels.length) return <p className="empty-note">本季尚無累積數據</p>;
  const isP = player.role === "pitcher";
  const hist = player.prev_season || {};
  const years = Object.keys(hist).sort((a, b) => Number(b) - Number(a));
  const careerLevels = Object.entries(player.career || {});
  return (
    <>
      <StatTableJsx levels={levels} isP={isP} post={postseasonStat(player)} />
      <AdvLine stat={(player.season_stats || {}).MLB} isPitcher={isP} />
      <SplitsTable player={player} season={SEASON_FOR_SPLITS} />
      <CareerYearTable player={player} season={SEASON_FOR_SPLITS} />
    </>
  );
}

function RecentGames({ player }) {
  const games = (player.game_logs || []).slice(0, 10);
  if (!games.length) return null;
  const isP = player.role === "pitcher";
  const head = isP
    ? ["日期", "對手", "局", "安", "失", "K", "BB", "HR"]
    : ["日期", "對手", "打數", "安", "轟", "打點", "得", "盜", "BB"];
  return (
    <div className="recent">
      <p className="recent-title">最近出賽</p>
      <div className="table-scroll">
        <table className="stat-table rc-table">
          <thead>
            <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {games.map((g, i) => {
              const date = g.date.slice(5).replace("-", "/");
              const opp = oppWithLevel(g);
              const d = g.post ? <>{date}<span className="post-tag post-tag-sm">季後</span></> : date;
              const cells = isP
                ? [d, opp, g.ip, g.h, g.r, g.so, g.bb, g.hr]
                : [d, opp, g.ab, g.h, g.hr, g.rbi, g.r, g.sb, g.bb];
              return (
                <tr key={i}>
                  {cells.map((c, j) => (
                    <td key={j} className={j === 1 ? "rc-opp" : undefined}>{c}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// 可點擊的球員名 → 球員個人頁(stopPropagation 以免觸發外層卡片/展開)
function PlayerLink({ slug, name, onView, className = "", children }) {
  if (!slug) return <span className={className}>{children || name}</span>;
  return (
    <a
      className={`plink ${className}`}
      href={`${import.meta.env.BASE_URL}player/${slug}/`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onView(slug); }}
    >
      {children || name}
    </a>
  );
}

function PlayerCard({ player, game, latestDate, fav, onFav, onView }) {
  const go = () => player.slug && onView(player.slug);
  const played = Boolean(game);
  const hot = played && isHot(game);
  const injured = player.status === "傷兵";
  // 休賽季的身分狀態(自由球員、讓渡中)跟傷兵一樣要蓋過「未出賽」——
  // 這種時候「未出賽」不是資訊,他現在是什麼身分才是。
  const flagged = Boolean(player.status);
  const cold = !flagged && !played && gapDays(player, latestDate) > 21;
  // 徽章只放短的身分名稱;傷兵沿用既有的「60日IL」這種短註記,
  // 休賽季身分的細節(日期)字太長,留給一覽表那一欄。
  const badge = flagged
    ? { text: injured ? player.status_note || "傷兵" : player.status, cls: injured ? "badge-il" : "badge-st" }
    : played
    ? decisionBadge(game)
    : cold
    ? { text: "長期未出賽", cls: "badge-cold" }
    : { text: "未出賽", cls: "badge-idle" };
  return (
    <div
      className={`card clickable-card level-${levelClass(player.level)} ${played ? "" : "card-idle"} ${injured ? "card-il" : ""} ${hot ? "card-hot" : ""} ${fav ? "card-fav" : ""}`}
      role="link"
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => { if (e.key === "Enter") go(); }}
    >
      <div className="card-top">
        <div className="card-head">
          <div className="card-id">
            <span className="card-name">{player.name}</span>
            {injured && <span className="il-dot" title="傷兵名單">🏥</span>}
            <span className="card-meta">
              {[LEVEL_LABEL[player.level] || player.level, player.org, player.position]
                .filter(Boolean)
                .join("・")}
            </span>
            {player.heritage && <span className="heritage-chip">🇹🇼 台裔</span>}
            {player.accolades?.badge && <span className="acc-chip">⭐ {player.accolades.badge}</span>}
          </div>
        </div>
        <div className="card-right">
          <button
            className={`fav-btn ${fav ? "fav-on" : ""}`}
            onClick={(e) => { e.stopPropagation(); onFav(); }}
            aria-label={fav ? "取消最愛" : "加入最愛"}
            title={fav ? "取消最愛" : "加入最愛"}
          >
            {fav ? "★" : "☆"}
          </button>
          <span className={`badge ${badge.cls}`}>{badge.text}</span>
        </div>
      </div>
      {player.slug && <span className="card-permalink">個人頁 →</span>}
      {player.next_start && (
        <p className="card-next">
          ⚾ {twTime(player.next_start.game_time)} 先發 {player.next_start.home ? "vs" : "@"} {player.next_start.opp}
        </p>
      )}
      {played && (
        <p className="card-line mono">
          {hot && <span className="hot-mark">🔥</span>}
          <PostTag g={game} />
          {game.type === "pitching" ? pitchLine(game) : hitLine(game)}
        </p>
      )}
    </div>
  );
}

// ---- 數據榜(累積數據) ----
const PITCH_COLS = [
  { key: "g", label: "出賽" },
  { key: "wl", label: "勝敗", nosort: true },
  { key: "ip", label: "局數" },
  { key: "era", label: "ERA", asc: true },
  { key: "so", label: "K" },
  { key: "bb", label: "保送" },
  { key: "whip", label: "WHIP", asc: true },
];
const BAT_COLS = [
  { key: "g", label: "出賽" },
  { key: "ab", label: "打數" },
  { key: "h", label: "安打" },
  { key: "hr", label: "HR" },
  { key: "rbi", label: "打點" },
  { key: "r", label: "得分" },
  { key: "bb", label: "保送" },
  { key: "so", label: "K" },
  { key: "avg", label: "打率" },
  { key: "ops", label: "OPS" },
];
const PITCH_ADV_COLS = [
  { key: "ip", label: "局數" },
  { key: "k9", label: "K/9" },
  { key: "bb9", label: "BB/9" },
  { key: "kbb", label: "K/BB" },
  { key: "h9", label: "H/9" },
  { key: "hr9", label: "HR/9", asc: true },
  { key: "whipA", label: "WHIP", asc: true },
  { key: "fip", label: "FIP", asc: true },
];
const BAT_ADV_COLS = [
  { key: "ab", label: "打數" },
  { key: "slg", label: "SLG" },
  { key: "iso", label: "ISO" },
  { key: "babip", label: "BABIP" },
  { key: "kpct", label: "K%", asc: true },
  { key: "bbpct", label: "BB%" },
  { key: "ops", label: "OPS" },
];

const toNum = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : -Infinity;
};

// 進階數據計算
const ipToFloat = (ip) => {
  const [w, f] = String(ip).split(".");
  return (parseInt(w) || 0) + (f ? parseInt(f) / 3 : 0);
};
const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : undefined);
const f2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : undefined);
const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3).replace(/^0\./, ".") : undefined);

function advPitch(s) {
  const ip = ipToFloat(s.ip);
  const p9 = (v) => (ip > 0 ? (v / ip) * 9 : NaN);
  const hr = s.hr || 0;
  return {
    k9: f1(p9(s.so)),
    bb9: f1(p9(s.bb)),
    kbb: s.bb > 0 ? f1(s.so / s.bb) : s.so > 0 ? "∞" : undefined,
    h9: f1(p9(s.h)),
    hr9: f2(p9(hr)),
    whipA: ip > 0 ? f2((s.h + s.bb) / ip) : s.whip || undefined,
    kpct: s.tbf > 0 ? f1((s.so / s.tbf) * 100) : undefined,
    bbpct: s.tbf > 0 ? f1((s.bb / s.tbf) * 100) : undefined,
    fip: ip > 0 ? f2((13 * hr + 3 * s.bb - 2 * s.so) / ip + 3.1) : undefined,
  };
}
function advBat(s) {
  const ops = parseFloat(s.ops);
  const obp = parseFloat(s.obp);
  const avg = parseFloat(s.avg);
  const slg = Number.isFinite(parseFloat(s.slg))
    ? parseFloat(s.slg)
    : Number.isFinite(ops) && Number.isFinite(obp)
    ? ops - obp
    : NaN;
  const iso = Number.isFinite(slg) && Number.isFinite(avg) ? slg - avg : NaN;
  const bDen = s.ab - s.so - s.hr;
  const babip = bDen > 0 ? (s.h - s.hr) / bDen : NaN;
  return {
    slg: f3(slg),
    iso: f3(iso),
    babip: f3(babip),
    kpct: s.pa > 0 ? f1((s.so / s.pa) * 100) : undefined,
    bbpct: s.pa > 0 ? f1((s.bb / s.pa) * 100) : undefined,
  };
}

// 層級高低排序:數字越小層級越高(大聯盟 > 3A > 2A > 高階1A > 1A > 新人;一軍 > 二軍)
const LEVEL_COL = { key: "level", asc: true };

// 選出要顯示的層級:指定層級→該層;A級以下/全部→出賽最多的層
function pickLevel(ss, levelChip) {
  ss = ss || {};
  const keys = Object.keys(ss);
  if (!keys.length) return null;
  const mostGames = (cands) =>
    cands.reduce((a, b) => ((ss[b].g || 0) > (ss[a].g || 0) ? b : a));
  if (levelChip === "全部") return { level: mostGames(keys), s: ss[mostGames(keys)] };
  if (levelChip === "A級以下") {
    const c = ["High-A", "A", "Rookie"].filter((k) => ss[k]);
    return c.length ? { level: mostGames(c), s: ss[mostGames(c)] } : null;
  }
  return ss[levelChip] ? { level: levelChip, s: ss[levelChip] } : null;
}

function LeaderTable({ title, cols, rows, volumeKey, initialSort, onView }) {
  const [sort, setSort] = useState(initialSort);
  const onSort = (c) => {
    if (c.nosort) return;
    setSort((s) =>
      s.key === c.key
        ? { key: c.key, dir: s.dir === "desc" ? "asc" : "desc" }
        : { key: c.key, dir: c.asc ? "asc" : "desc" }
    );
  };
  const arrow = (key) => (sort.key === key ? (sort.dir === "asc" ? " ↑" : " ↓") : "");
  const sorted = [...rows].sort((a, b) => {
    if (sort.key === "level") {
      const ra = rankLevel(playerLeague(a.p), a.sl.level);
      const rb = rankLevel(playerLeague(b.p), b.sl.level);
      if (ra !== rb) return sort.dir === "asc" ? ra - rb : rb - ra;
      return toNum(b.sl.s[volumeKey]) - toNum(a.sl.s[volumeKey]); // 同層級以出賽量排
    }
    const va = toNum(a.sl.s[sort.key]);
    const vb = toNum(b.sl.s[sort.key]);
    if (va === vb) return toNum(b.sl.s[volumeKey]) - toNum(a.sl.s[volumeKey]);
    return sort.dir === "asc" ? va - vb : vb - va;
  });
  return (
    <div className="board">
      <p className="board-title">{title}</p>
      <div className="table-scroll">
        <table className="stat-table board-table">
          <thead>
            <tr>
              <th className="col-name">球員</th>
              <th
                className={`th-click ${sort.key === "level" ? "th-sort" : ""}`}
                onClick={() => onSort(LEVEL_COL)}
              >
                層級{arrow("level")}
              </th>
              {cols.map((c) => (
                <th
                  key={c.key}
                  onClick={() => onSort(c)}
                  className={`${c.nosort ? "" : "th-click"} ${sort.key === c.key ? "th-sort" : ""}`}
                >
                  {c.label}
                  {arrow(c.key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ p, sl }) => (
              <tr key={p.id}>
                <td className="col-name">
                  <PlayerLink slug={p.slug} name={p.name} onView={onView} />
                  {p.status === "傷兵" && <span className="il-dot">🏥</span>}
                </td>
                <td>{LEVEL_LABEL[sl.level] || sl.level}</td>
                {cols.map((c) => (
                  <td key={c.key}>{c.key === "wl" ? `${sl.s.w}-${sl.s.l}` : sl.s[c.key] ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const STAT_MODES = ["基本", "進階"];

function StatsBoard({ players, leagueChip, levelChip, roleChip, season, onView }) {
  const [statMode, setStatMode] = useState("基本");
  const [year, setYear] = useState(season);
  const adv = statMode === "進階";
  const histYears = [...new Set(players.flatMap((p) => Object.keys(p.prev_season || {})))]
    .map(Number)
    .sort((a, b) => b - a);
  const hasCareer = players.some((p) => p.career && Object.keys(p.career).length);
  const yearOptions = [season, ...histYears, ...(hasCareer ? ["career"] : [])];
  const statsFor = (p) =>
    year === season
      ? p.season_stats
      : year === "career"
      ? p.career || {}
      : (p.prev_season && p.prev_season[String(year)]) || {};
  const withStats = players
    .filter((p) => leagueChip === "全部" || playerLeague(p) === leagueChip)
    .map((p) => {
      const sl = pickLevel(statsFor(p), levelChip);
      if (sl) {
        const extra = adv ? (p.role === "pitcher" ? advPitch(sl.s) : advBat(sl.s)) : {};
        return { p, sl: { level: sl.level, s: { ...sl.s, ...extra } } };
      }
      return { p, sl };
    })
    .filter((x) => x.sl);
  const pitchers = withStats.filter((x) => x.p.role === "pitcher");
  const batters = withStats.filter((x) => x.p.role === "batter");
  const showP = roleChip !== "野手";
  const showB = roleChip !== "投手";
  const empty = (!showP || !pitchers.length) && (!showB || !batters.length);
  // 旅美(多層級)預設依層級排:大聯盟 > 3A > 2A …;其他聯盟預設依出賽量排
  const initSort = (vol) =>
    leagueChip === "旅美" ? { key: "level", dir: "asc" } : { key: vol, dir: "desc" };
  const boardKey = `${leagueChip}-${levelChip}-${statMode}-${year}`;
  return (
    <section className="boards">
      <div className="board-head">
        <p className="board-season">
          {year === season ? `${season} 球季累積・截至今日` : year === "career" ? "生涯合計" : `${year} 賽季累積（回追）`}
        </p>
        <div className="board-controls">
          {yearOptions.length > 1 && (
            <select
              className="latest-sel year-sel"
              value={year}
              onChange={(e) => setYear(e.target.value === "career" ? "career" : Number(e.target.value))}
              aria-label="年份"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>{y === "career" ? "生涯合計" : `${y} 年`}</option>
              ))}
            </select>
          )}
          <div className="statmode">
            {STAT_MODES.map((m) => (
              <button
                key={m}
                className={`statmode-btn ${statMode === m ? "statmode-on" : ""}`}
                onClick={() => setStatMode(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>
      {showP && pitchers.length > 0 && (
        <LeaderTable
          key={`p-${boardKey}`}
          title="投手榜"
          cols={adv ? PITCH_ADV_COLS : PITCH_COLS}
          rows={pitchers}
          volumeKey="ip"
          initialSort={initSort("ip")}
          onView={onView}
        />
      )}
      {showB && batters.length > 0 && (
        <LeaderTable
          key={`b-${boardKey}`}
          title="野手榜"
          cols={adv ? BAT_ADV_COLS : BAT_COLS}
          rows={batters}
          volumeKey="ab"
          initialSort={initSort("ab")}
          onView={onView}
        />
      )}
      {adv && <p className="board-note">FIP 用固定常數 3.10 近似;KBO 打者數為估算。wOBA/wRC+/Statcast 因缺乏各聯盟統一基準,暫不提供。</p>}
      {empty && <p className="empty-note">沒有符合篩選條件的累積數據</p>}
    </section>
  );
}

function twTime(iso) {
  try {
    return new Intl.DateTimeFormat("zh-TW", {
      timeZone: "Asia/Taipei", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

function StartsPreviewBase({ players, leagueChip, onView }) {
  const list = players
    .filter((p) => p.next_start && (leagueChip === "全部" || playerLeague(p) === leagueChip))
    .sort((a, b) => (a.next_start.game_time < b.next_start.game_time ? -1 : 1));
  if (!list.length) return null;
  return (
    <div className="starts">
      <p className="starts-title">⚾ 先發預告（台灣時間）</p>
      {list.map((p) => (
        <div className="start-row" key={p.id}>
          <span className="start-time">{twTime(p.next_start.game_time)}</span>
          <PlayerLink slug={p.slug} name={p.name} onView={onView} className="start-name" />
          <span className="start-vs">
            {p.next_start.home ? "vs" : "@"} {p.next_start.opp}
          </span>
        </div>
      ))}
    </div>
  );
}

const MOVE_ICON = { promote: "↑", demote: "↓", il: "🏥", return: "↩" };
function moveLeague(lg) {
  return lg === "npb" ? "旅日" : lg === "kbo" ? "旅韓" : "旅美";
}

function MovesFeedBase({ moves, leagueChip, slugById, onView }) {
  const list = (moves || []).filter((m) => leagueChip === "全部" || moveLeague(m.league) === leagueChip);
  if (!list.length) return null;
  return (
    <div className="moves">
      <p className="moves-title">近期異動</p>
      {list.slice(0, 8).map((m, i) => (
        <div className="move-row" key={i}>
          <span className="move-date">{m.date.slice(5).replace("-", "/")}</span>
          <span className={`move-tag move-${m.type}`}>{MOVE_ICON[m.type] || "・"}</span>
          <PlayerLink slug={slugById && slugById[m.id]} name={m.name} onView={onView} className="move-name" />
          <span className="move-text">{m.text}</span>
        </div>
      ))}
    </div>
  );
}

// 英文/羅馬名:旅美 name_en 本就是英文;旅日/旅韓為中文,改用 slug 還原(與 prerender.mjs 一致)
// 球員相關內容(報導 + 延伸問答);球員頁用
// ---- 球員頁「最新動態」----
// 把三種素材合成一條時間軸:異動(升降級/傷兵)、亮點出賽、clutchgtime 相關報導。
// 視窗沿用「最新表現」的作法 —— 從**最新一筆動態**往回算 days 天,不是從今天算。
// 從今天算的話,長期未出賽、傷兵或球季已結束的球員會整區空白,反而最需要交代
// 近況的人沒東西看;每筆都標日期,所以不會誤導成「這是這幾天發生的」。
// prerender.mjs 有一份等效實作,改這裡記得同步。
function buildTimeline(player, days = 30, max = 10) {
  const items = [];
  (player.moves || []).forEach((m) =>
    items.push({ date: m.date, kind: "move", moveType: m.type, text: m.text })
  );
  // 亮點出賽 + 「最近一場」。最近一場即使表現平平也一定收 —— 少了它,
  // 一個叫「最新動態」的區塊會漏掉球員最新的消息(如王彥程 9/3 的先發),
  // 看起來就像壞掉。
  const logs = player.game_logs || [];
  const newest = logs.reduce((a, g) => (!a || g.date > a.date ? g : a), null);
  logs.forEach((g) => {
    if (isHot(g) || g === newest) items.push({ date: g.date, kind: "game", game: g });
  });
  ((player.content || {}).articles || []).forEach((a) => {
    if (a.date) items.push({ date: a.date, kind: "article", article: a });
  });
  if (!items.length) return [];
  // 同一天多筆:異動 → 出賽 → 報導(異動是當天最「大」的消息)
  const rank = (it) => (it.kind === "move" ? 0 : it.kind === "game" ? 1 : 2);
  items.sort((a, b) => (a.date === b.date ? rank(a) - rank(b) : a.date < b.date ? 1 : -1));
  const cut = new Date(items[0].date + "T00:00:00").getTime() - days * 86400000;
  return items.filter((it) => new Date(it.date + "T00:00:00").getTime() >= cut).slice(0, max);
}

function Timeline({ player, items, onViewPerf }) {
  if (!items.length) return null;
  return (
    <section className="tl">
      <h2 className="tl-title">📌 最新動態</h2>
      <ol className="tl-list">
        {items.map((it, i) => {
          const d = <span className="tl-date">{it.date.slice(5).replace("-", "/")}</span>;
          if (it.kind === "move")
            return (
              <li className={`tl-item tl-move-${it.moveType}`} key={i}>
                {d}
                <span className="tl-body">
                  <span className="tl-icon">{MOVE_ICON[it.moveType] || "・"}</span>
                  <span className="tl-line">{it.text}</span>
                </span>
              </li>
            );
          if (it.kind === "game") {
            const b = decisionBadge(it.game);
            return (
              <li className="tl-item" key={i}>
                {d}
                <a
                  className="tl-body tl-link"
                  href={`${import.meta.env.BASE_URL}performance/${player.slug}/${it.game.date}/`}
                  onClick={(e) => {
                    e.preventDefault();
                    onViewPerf(player.slug, it.game.date);
                  }}
                >
                  <span className={`badge ${b.cls}`}>{b.text}</span>
                  <PostTag g={it.game} />
                  <span className="tl-line">{perfLine(it.game)}</span>
                  {it.game.opponent && <span className="tl-opp">對{it.game.opponent}</span>}
                  {it.game.video && <span className="tl-video" title="有精華影片">▶</span>}
                </a>
              </li>
            );
          }
          return (
            <li className="tl-item" key={i}>
              {d}
              <a className="tl-body tl-link" href={it.article.url} target="_blank" rel="noopener noreferrer">
                <span className="tl-icon">📰</span>
                <span className="tl-line">{it.article.title}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// 球員頁的「近況」。內容由本站資料寫成:近況由 src/lib/recap.js 從 game_logs 算、
// 異動來自 MLB 官方紀錄;官方推不出來的才引用媒體原標題並註明出處。
// prerender.mjs 的 recapHtml 是等效實作(共用同一支 recap.js),改這裡要一起看。
const RECAP_MAX = 4;

function PlayerRecap({ player, transactions, quotes, events }) {
  const form = recentForm(player);
  const txs = useMemo(
    () => (transactions || []).filter((t) => String(t.id) === String(player.id) && t.big).slice(0, RECAP_MAX),
    [transactions, player.id]
  );
  const qs = useMemo(
    () => (quotes || []).filter((q) => String(q.id) === String(player.id)).slice(0, RECAP_MAX),
    [quotes, player.id]
  );
  // 相關消息:prerender 的 recapHtml 是等效實作(兩邊吃同一份 dist/data/events.json)
  const evs = useMemo(
    () => (events || [])
      .filter((e) => (e.players || []).some((x) => String(x) === String(player.id)))
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 4),
    [events, player.id]
  );
  if (!form && !txs.length && !qs.length && !evs.length) return null;
  const md = (d) => `${Number(d.split("-")[1])}/${Number(d.split("-")[2])}`;
  return (
    <section className="related">
      <div className="related-block">
        <h2 className="related-title">📋 {player.name}的近況</h2>
        {form && <p className="rc-form">{form}</p>}
        {txs.length > 0 && (
          <>
            <ul className="rc-list">
              {txs.map((t, i) => (
                <li key={i}>
                  <span className="rc-d">{md(t.date)}</span>
                  <span className="rc-t">{t.text || t.official}</span>
                </li>
              ))}
            </ul>
            <p className="rc-src">異動來源：MLB 官方異動紀錄</p>
          </>
        )}
        {qs.length > 0 && (
          <>
            <p className="rc-sub">其他消息（本站資料無法取得，引用媒體報導）</p>
            <ul className="rc-list rc-list-q">
              {qs.map((q, i) => (
                <li key={i}>
                  <span className="rc-d">{md(q.date)}</span>
                  <span className="rc-t">
                    「{q.title}」
                    {/* 只記出處,不連出去 —— 全站不導連到外部媒體 */}
                    <span className="rc-attr">據《{q.source || "媒體"}》報導</span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {evs.length > 0 && (
          <>
            <p className="rc-sub">相關消息</p>
            <ul className="rc-list rc-list-ev">
              {evs.map((e) => (
                <li key={e.id}>
                  <span className="rc-d">{md(e.date)}</span>
                  <a className="rc-t rc-ev" href={`${import.meta.env.BASE_URL}news/${e.id}/`}>
                    {e.title}
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="related-more">
          <a href={`${import.meta.env.BASE_URL}news/`}>看全部旅外球員消息 →</a>
        </p>
      </div>
    </section>
  );
}

// hideUrls:已經在「最新動態」列過的報導不再重複(這裡只留較舊的那些)
function RelatedContent({ player, hideUrls }) {
  const c = player.content || {};
  const articles = (c.articles || []).filter((a) => !(hideUrls && hideUrls.has(a.url)));
  const qa = c.qa || [];
  if (!articles.length && !qa.length) return null;
  return (
    <section className="related">
      {articles.length > 0 && (
        <div className="related-block">
          <h2 className="related-title">📰 相關報導</h2>
          <ul className="related-list">
            {articles.map((a, i) => (
              <li key={i}>
                <a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>
                {a.date && <span className="related-date">{a.date.slice(5).replace("-", "/")}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {qa.length > 0 && (
        <div className="related-block">
          <h2 className="related-title">❓ 延伸問答</h2>
          <ul className="related-list">
            {qa.map((q, i) => (
              <li key={i}>
                <a href={q.url} target="_blank" rel="noopener noreferrer">{q.q}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// 首頁側欄的最新消息輪播。播的是**站上自己寫的消息**(src/lib/recap.js 的 buildFeed,
// 與 /news/ 靜態頁同一份),點下去進站內球員頁,不再把讀者送到外站看別人的標題。
// 官方資料推不出來、只能引用媒體的那幾則會加引號並註明出處。
function newsRailItems(rail, players, leagueChip, limit) {
  const lgOf = (lg) => (lg === "npb" ? "旅日" : lg === "kbo" ? "旅韓" : "旅美");
  return (rail || [])
    .filter((r) => leagueChip === "全部" || lgOf(r.lg) === leagueChip)
    .slice(0, limit);
}

// 使用者要求「減少動態效果」時,Chrome 會**直接忽略** scrollTo 的 behavior:"smooth"
// (捲動完全不發生,不是變成瞬移)。輪播的箭頭與圓點就會像壞掉一樣按了沒反應 ——
// 而開這個設定的正是最需要它還能用的人。所以自動輪播照樣關掉,但手動切換改用
// 瞬間捲動。
const wantsReducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function NewsRail({ rail, leagueChip, onPlayer }) {
  const items = useMemo(() => newsRailItems(rail, null, leagueChip, 10), [rail, leagueChip]);
  const [at, setAt] = useState(0);
  const trackRef = useRef(null);
  const [paused, setPaused] = useState(false);
  // 程式捲動(輪播/按鈕)期間忽略 onScroll。不擋的話 smooth 捲動途中的中間位置會被
  // 四捨五入成上一格 → setAt 回上一格 → effect 又 scrollTo → 互相拉扯,首頁整個卡住
  // (實測 CDP 對首頁 evaluate 45 秒逾時,沒有輪播的球員頁正常)。
  const progScroll = useRef(false);
  const settleT = useRef(null);

  // 篩選換了之後清單會變短,停在超出範圍的那一格會變成空白,所以回到第一則。
  // 捲動位置要一起歸零而不是只改 at:清單長度一樣時(旅日 10 則 → 全部 10 則)
  // at 本來就是 0、下面那個 effect 不會重跑,而 scroll-snap 會自己把軌道
  // 重新吸附到某一格 —— 結果計數器寫 1/10、畫面停在第 5 則。
  useEffect(() => {
    setAt(0);
    const el = trackRef.current;
    if (el) el.scrollLeft = 0;
  }, [leagueChip, items.length]);

  // 自動輪播。使用者把游標放上去、或用鍵盤 focus 在裡面時停住,不然會讀到一半跳走;
  // 系統設定「減少動態效果」時完全不自動換頁。
  useEffect(() => {
    if (paused || items.length < 2) return;
    if (wantsReducedMotion()) return;
    const t = setInterval(() => setAt((i) => (i + 1) % items.length), 6000);
    return () => clearInterval(t);
  }, [paused, items.length]);

  // 捲到指定那一格。用 scrollTo 而不是改 transform,這樣手指滑動也能用同一套版型。
  // deps 要含 items.length:切換聯盟時 at 本來就可能已經是 0,只看 at 的話 effect
  // 不會重跑,結果計數器顯示 1/6、畫面卻還停在上一份清單捲到的那一格。
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const left = at * el.clientWidth;
    if (Math.abs(el.scrollLeft - left) < 2) return;
    progScroll.current = true;
    el.scrollTo({ left, behavior: wantsReducedMotion() ? "auto" : "smooth" });
    clearTimeout(settleT.current);
    settleT.current = setTimeout(() => { progScroll.current = false; }, 700);
  }, [at, items.length]);
  useEffect(() => () => clearTimeout(settleT.current), []);

  if (!items.length) return null;
  const go = (d) => setAt((i) => (i + d + items.length) % items.length);

  return (
    <div
      className="newsrail"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div className="rail-head">
        <p className="rail-title">📰 最新消息</p>
        {items.length > 1 && (
          <div className="rail-nav">
            <button type="button" className="rail-arrow" onClick={() => go(-1)} aria-label="上一則">‹</button>
            <span className="rail-count">{at + 1}/{items.length}</span>
            <button type="button" className="rail-arrow" onClick={() => go(1)} aria-label="下一則">›</button>
          </div>
        )}
      </div>

      <div
        className="rail-track"
        ref={trackRef}
        // 自動輪播中的內容不該一直打斷螢幕閱讀器;使用者按方向鍵時才是他自己要換
        aria-live="off"
        onScroll={(e) => {
          if (progScroll.current) return;
          // 使用者手指滑動:等捲動停下來再對齊計數器,不在途中逐格改
          const el = e.currentTarget;
          clearTimeout(settleT.current);
          settleT.current = setTimeout(() => {
            const i = Math.round(el.scrollLeft / (el.clientWidth || 1));
            if (i >= 0 && i < items.length) setAt((cur) => (cur === i ? cur : i));
          }, 120);
        }}
      >
        {items.map((a, i) => (
          // 連的是站內球員頁 —— 消息內容本來就寫在站上,沒有理由把讀者送出去
          <a
            className="rail-slide"
            href={`${import.meta.env.BASE_URL}player/${a.s}/`}
            key={`${a.s}|${a.d}|${i}`}
            tabIndex={i === at ? 0 : -1}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
              e.preventDefault();
              onPlayer(a.s);
            }}
          >
            <span className={`news-t ${a.q ? "news-t-q" : ""}`}>{a.t}</span>
            {a.n && <span className="rail-note">{a.n}</span>}
            <span className="news-m">
              <span className="rail-src">{a.src}</span>
              {a.d && `・${a.d.slice(5).replace("-", "/")}`}
            </span>
          </a>
        ))}
      </div>

      <div className="rail-dots">
        {items.map((_, i) => (
          <button
            type="button"
            key={i}
            className={`rail-dot ${i === at ? "rail-dot-on" : ""}`}
            aria-label={`第 ${i + 1} 則`}
            aria-current={i === at}
            onClick={() => setAt(i)}
          />
        ))}
      </div>

      <a className="rail-more" href={`${import.meta.env.BASE_URL}news/`}>
        全部消息 →
      </a>
    </div>
  );
}

// 從網址判斷是否為球員個人頁:/player/{slug}/(含 GitHub Pages 子路徑 base)
// ---- 歷代球員(alumni)----
// 已離開大聯盟體系的前輩,只有季級資料。資料放在獨立的 alumni.json,
// 只有真的走到歷代頁才載入 —— 51KB 不該讓每個看今日戰報的人都付。
// /latest/ 有自己的靜態頁與網址,但 view 預設是 report —— 掛載後會把最新表現
// 換成每日戰報(標題還停在「最新表現」)。初始 view 改由路徑決定。
function viewFromPath() {
  return /\/latest\/?$/.test(window.location.pathname) ? "latest" : "report";
}

function isAlumniPath() {
  return /\/alumni\/?$/.test(window.location.pathname);
}

// 歷代球員的答案優先摘要與問答(prerender.mjs 有等效實作,兩份要同步)。
// 全由資料算出,不做主觀評價 —— 所以問的是「單季最多勝的一年」這種事實。
// 主舞台:旅美看大聯盟、旅日看一軍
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

function alumniSummaryText(p) {
  const m = alumniMain(p);
  if (!m) return "";
  const { c, where } = m;
  return p.role === "pitcher"
    ? `${p.name}${alumniSpan(p)}在${where}出賽 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、${c.so} 次三振、防禦率 ${c.era}、WHIP ${c.whip}。`
    : `${p.name}${alumniSpan(p)}在${where}出賽 ${c.g} 場、打擊率 ${c.avg}、${c.hr} 轟、${c.rbi} 打點、OPS ${c.ops}。`;
}

function alumniFaqFor(p) {
  const items = [];
  const where = (alumniMain(p) || {}).where || "大聯盟";
  const lv = (alumniMain(p) || {}).level || "MLB";
  const sum = alumniSummaryText(p);
  if (sum) items.push({ q: `${p.name} ${where} 生涯成績如何?`, a: sum });
  const teams = [...new Set(Object.values(p.prev_season || {})
    .flatMap((byLevel) => ((byLevel[lv] || {}).team || "").split("、").filter(Boolean)))];
  if (teams.length) items.push({ q: `${p.name} 在${where}效力過哪些球隊?`, a: `${p.name} ${where}時期效力過 ${teams.join("、")}。` });
  const b = p.bio || {};
  if (b.debut) items.push({ q: `${p.name} 何時完成大聯盟初登場?`, a: `${p.name} 於 ${b.debut.replaceAll("-", "/")} 完成大聯盟初登場。` });
  else if (p.first_year && p.league === "npb") items.push({ q: `${p.name} 哪一年開始在日本職棒出賽?`, a: `${p.name} 自 ${p.first_year} 年起在日本職棒出賽,最後一個球季為 ${p.last_year} 年。` });
  const isP = p.role === "pitcher";
  const pick = (metric) => {
    let best = null;
    for (const [yr, byLevel] of Object.entries(p.prev_season || {})) {
      const s = byLevel[lv];
      if (!s) continue;
      const key = metric(s);
      const tie = isP ? -parseFloat(s.era || "99") : parseFloat(s.avg || "0");
      if (!best || key > best.key || (key === best.key && tie > best.tie)) best = { yr, s, key, tie };
    }
    return best;
  };
  // 生涯 0 勝 / 0 轟的人問「單季最多」會得到 0,改問出賽最多的一季
  const main = pick(isP ? ((s) => s.w) : ((s) => s.hr));
  const best = main && main.key > 0 ? { ...main, by: isP ? "win" : "hr" }
    : (pick((s) => s.g) ? { ...pick((s) => s.g), by: "g" } : null);
  if (best) {
    const s = best.s;
    items.push({
      q: best.by === "win" ? `${p.name} ${where}單季最多勝是哪一年?`
        : best.by === "hr" ? `${p.name} ${where}單季最多全壘打是哪一年?`
        : `${p.name} 在${where}出賽最多的一季是哪一年?`,
      a: isP
        ? `${best.yr} 年,該季出賽 ${s.g} 場、${s.w}勝${s.l}敗、${s.ip} 局、防禦率 ${s.era}。`
        : `${best.yr} 年,該季出賽 ${s.g} 場、打擊率 ${s.avg}、${s.hr} 轟、${s.rbi} 打點。`,
    });
  }
  return items;
}

// 歷代球員的介紹段落。靜態頁本來就有,SPA 版漏了 —— 掛載後那段就消失。
// (prerender.mjs 的 alumniIntro 是等效實作。)
function alumniIntroText(p) {
  const b = p.bio || {};
  const m = alumniMain(p);
  const isNpb = p.league === "npb";
  const en = p.name_en && p.name_en !== p.name ? `（${p.name_en}）` : "";
  let s = `${p.name}${en}是台灣${isNpb ? "旅日" : "旅美"}${p.role === "pitcher" ? "投手" : "野手"}`;
  const span = alumniSpan(p).trim();
  // 與 prerender 同步:只有區間才加「間」,單季寫「2014 年效力」
  const teams = m ? alumniTeams(p, m.level) : [];
  if (span) s += `，${span}${span.includes("–") ? "間" : ""}效力${isNpb ? "日本職棒" : "大聯盟"}${teams.length ? `（${teams.join("、")}）` : ""}`;
  if (b.debut) s += `，${b.debut.replaceAll("-", "/")} 完成大聯盟初登場`;
  s += "。";
  if (m) {
    const c = m.c;
    s += p.role === "pitcher"
      ? `${m.where}生涯出賽 ${c.g} 場、${c.w}勝${c.l}敗、${c.ip} 局、${c.so} 次三振、防禦率 ${c.era}。`
      : `${m.where}生涯出賽 ${c.g} 場、打擊率 ${c.avg}、${c.hr} 轟、${c.rbi} 打點。`;
    s += alumniHighlightText(p, m.level);
  }
  for (const [lvKey, label] of [["一軍", "旅日期間在日職一軍"], ["韓職一軍", "旅韓期間在韓職一軍"]]) {
    const other = (p.career || {})[lvKey];
    if (isNpb || !other) continue;
    s += p.role === "pitcher"
      ? `${label}出賽 ${other.g} 場、${other.w}勝${other.l}敗、${other.ip} 局、防禦率 ${other.era}。`
      : `${label}出賽 ${other.g} 場、打擊率 ${other.avg}、${other.hr} 轟。`;
  }
  return s;
}

function AlumniDetail({ player: p, alumni, updatedAt, contractSlugs = [], onView, onBack, onNav, onIndex }) {
  const b = p.bio || {};
  const span = alumniSpan(p).trim().replace(" 年", "");
  // 與 prerender 的歷代頁同步:層級要用 alumniMain 算出來的,不能寫死「其餘就大聯盟」
  // —— 只打到新人聯盟的黃佳安會掛著「歷代旅外球員・大聯盟」。
  const where = (alumniMain(p) || {}).where || (p.league === "npb" ? "日職" : "美職");
  const sub = [b.pos_zh, b.throws && b.bats ? `${b.throws}投${b.bats}打` : null,
               b.ht && b.wt ? `${b.ht}cm / ${b.wt}kg` : null,
               b.birth ? `${b.birth.replaceAll("-", "/")} 生` : null].filter(Boolean);
  const years = Object.keys(p.prev_season || {}).sort((a, c) => Number(c) - Number(a));
  const careerLevels = Object.entries(p.career || {});
  useEffect(() => {
    const prev = document.title;
    document.title = `${p.name}${p.name_en !== p.name ? ` ${p.name_en}` : ""}｜生涯數據・${where}成績｜旅外球員情報站`;
    return () => { document.title = prev; };
  }, [p]);
  return (
    <div className="site">
      <SiteHeader onBrand={onBack} onNav={onNav} />
      <div className="wrap page">
        <nav className="crumb" aria-label="breadcrumb">
          <a href={import.meta.env.BASE_URL} onClick={(e) => { e.preventDefault(); onBack(); }}>首頁</a>
          <span className="crumb-sep">›</span>
          <a href={`${import.meta.env.BASE_URL}alumni/`} onClick={(e) => { e.preventDefault(); onIndex(); }}>歷代球員</a>
          <span className="crumb-sep">›</span>
          <span className="crumb-cur">{p.name}</span>
        </nav>
        <header className="pd-head">
          <h1>{p.name}{p.name_en !== p.name && <span className="pd-en"> {p.name_en}</span>}</h1>
        </header>
        <p className="pd-heritage">🏅 歷代旅外球員{span ? `・${where} ${span}` : ""}</p>
        {sub.length > 0 && <p className="pd-bio">{sub.join("・")}</p>}
        <p className="pd-intro">{alumniIntroText(p)}</p>
        {alumniSummaryText(p) && (
          <p className="pd-summary"><b>生涯戰績</b>：{alumniSummaryText(p)}</p>
        )}
        <div className="card">
          <div className="card-detail">
            {contractSlugs.includes(p.slug) && (
              <p className="faq-more">
                <a href={`${import.meta.env.BASE_URL}player/${p.slug}/contract/`}>💰 {p.name}薪水與合約(簽約金、年薪)→</a>
              </p>
            )}
            <CareerYearTable player={p} />
            {p.role === "pitcher" && <AlumniArsenal arsenal={p.arsenal} />}
          </div>
        </div>
        <CareerHighlights player={p} />
        <AlumniFaq player={p} />
        <section className="morep">
          <h2 className="related-title">其他歷代旅外球員</h2>
          <nav className="morep-list">
            {alumni.filter((x) => x.slug !== p.slug).slice(0, 8).map((x) => (
              <a key={x.slug} href={`${import.meta.env.BASE_URL}player/${x.slug}/`}
                 onClick={(e) => { e.preventDefault(); onView(x.slug); }}>{x.name}</a>
            ))}
          </nav>
        </section>
      </div>
      <SiteFooter updatedAt={updatedAt} />
    </div>
  );
}

// 生涯亮點(prerender.mjs 的 careerHighlights 是等效實作,兩份要同步)。
// 全部由資料算出,不編造 —— 受傷、轉隊原因那類需要外部來源的敘事一律不寫。
function careerHighlights(p) {
  const m = alumniMain(p);
  if (!m) return [];
  const c = m.c, isP = p.role === "pitcher", lv = m.level, out = [];
  const years = Object.keys(p.prev_season || {}).filter((y) => (p.prev_season[y] || {})[lv]).sort();
  const teams = [...new Set(Object.values(p.prev_season || {})
    .flatMap((by) => ((by[lv] || {}).team || "").split("、")).filter(Boolean))];
  if (years.length) {
    // 與 prerender 的 careerHighlights 同步:只有一季就不要寫「橫跨 1 個球季」
    let t = years.length === 1
      ? `${m.where}生涯只有 ${years[0]} 年一個球季`
      : `${m.where}生涯橫跨 ${years.length} 個球季（${years[0]}–${years[years.length - 1]}）`;
    if (teams.length > 1) t += `，效力過 ${teams.length} 支球隊：${teams.join("、")}`;
    else if (teams.length === 1) t += `，生涯僅效力${teams[0]}`;
    out.push(t + "。");
  }
  const marks = isP
    ? [["w", 100, "勝"], ["so", 1000, "次三振"], ["sv", 100, "次救援成功"], ["hld", 100, "次中繼成功"]]
    : [["hr", 100, "支全壘打"], ["h", 1000, "支安打"], ["rbi", 500, "分打點"]];
  const hit = marks.filter(([k, n]) => (c[k] || 0) >= n).map(([k, n, u]) => `${n} ${u}（生涯 ${c[k]}）`);
  if (hit.length) out.push(`達成${m.where}生涯 ${hit.join("、")}。`);
  const key = isP ? "w" : "hr", floor = isP ? 10 : 15;
  for (let i = 0; i < years.length - 1; i++) {
    const a = years[i], b = years[i + 1];
    if (Number(b) - Number(a) !== 1) continue;
    const va = (p.prev_season[a][lv] || {})[key], vb = (p.prev_season[b][lv] || {})[key];
    if (va != null && va === vb && va >= floor) {
      out.push(`${a}、${b} 連兩季${isP ? `拿下 ${va} 勝` : `擊出 ${va} 支全壘打`}。`);
      break;
    }
  }
  const others = [["一軍", "日職一軍"], ["韓職一軍", "韓職一軍"]]
    .filter(([k]) => k !== lv && (p.career || {})[k]);
  if (others.length) {
    out.push(`除了${m.where}之外，也有${others.map(([, l]) => l).join("、")}的出賽紀錄，是少數橫跨多國職棒的台灣球員。`);
  }
  return out.slice(0, 4);
}

function CareerHighlights({ player }) {
  const items = careerHighlights(player);
  if (!items.length) return null;
  return (
    <section className="hl">
      <h2 className="related-title">生涯亮點</h2>
      <ul className="hl-list">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
      <p className="hl-note">以上皆由官方逐年紀錄計算，不含未經查證的敘述。</p>
    </section>
  );
}

function AlumniFaq({ player }) {
  const items = alumniFaqFor(player);
  if (!items.length) return null;
  // 這些前輩在 clutchgtime 沒有專屬文章(查過),連該聯盟的總表 pillar。
  // 要看球員的聯盟 —— 旅日前輩連到「台灣旅美球員全整理」是錯的。
  const hub = TCT_HUB[player.league === "npb" ? "旅日" : "旅美"];
  return (
    <section className="faq">
      <h2 className="faq-title">常見問題</h2>
      {items.map((it, i) => (
        <div className="faq-item" key={i}>
          <p className="faq-q">{it.q}</p>
          <p className="faq-a">{it.a}</p>
        </div>
      ))}
      {hub && (
        <p className="faq-more">
          延伸閱讀:<a href={hub.url} target="_blank" rel="noopener noreferrer">The Clutch Time —《{hub.title}》</a>
        </p>
      )}
    </section>
  );
}

function AlumniIndex({ alumni, updatedAt, onView, onBack, onNav }) {
  const rows = [...alumni].sort((a, b) => (a.first_year || 0) - (b.first_year || 0));
  useEffect(() => {
    const prev = document.title;
    document.title = "歷代旅外球員｜台灣大聯盟球員生涯數據總覽｜旅外球員情報站";
    return () => { document.title = prev; };
  }, []);
  return (
    <div className="site">
      <SiteHeader onBrand={onBack} onNav={onNav} />
      <div className="wrap page">
        <nav className="crumb" aria-label="breadcrumb">
          <a href={import.meta.env.BASE_URL} onClick={(e) => { e.preventDefault(); onBack(); }}>首頁</a>
          <span className="crumb-sep">›</span>
          <span className="crumb-cur">歷代球員</span>
        </nav>
        <h1 className="pd-h1">歷代旅外球員</h1>
        <p className="latest-lead">
          已退役或離開美日職棒體系的 {rows.length} 位台灣前輩(含只打到小聯盟、日職二軍者),依初登場年份排序。
          點進去看完整生涯逐年數據。
        </p>
        <ol className="al-list">
          {rows.map((p) => {
            const m = alumniMain(p);
            const c = m && m.c;
            // 小聯盟/日職二軍的成績要標層級,否則會被當成大聯盟數字讀(prerender 同步)
            const lvTag = m && m.level !== "MLB" && m.level !== "一軍" ? `${m.where}・` : "";
            const line = !c ? "" : lvTag + (p.role === "pitcher"
              ? `${c.g} 場・${c.w}勝${c.l}敗・防禦率 ${c.era}`
              : `${c.g} 場・打擊率 ${c.avg}・${c.hr} 轟`);
            return (
              <li key={p.slug}>
                <a href={`${import.meta.env.BASE_URL}player/${p.slug}/`}
                   onClick={(e) => { e.preventDefault(); onView(p.slug); }}>{p.name}</a>
                <span className="al-tag">{p.league === "npb" ? "旅日" : p.npb_seasons ? "旅美・旅日" : "旅美"}</span>
                <span className="al-yr">{p.first_year ? `${p.first_year}–${p.last_year}` : ""}</span>
                <span className="al-line">{line}</span>
              </li>
            );
          })}
        </ol>
      </div>
      <SiteFooter updatedAt={updatedAt} />
    </div>
  );
}

function slugFromPath() {
  const m = window.location.pathname.match(/\/player\/([^/]+)\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
}

// 出賽最多的主層 → 當季戰績摘要 / FAQ(與 prerender.mjs 同邏輯,須同步)
function mainLevelOf(p) {
  const ss = p.season_stats || {};
  const keys = Object.keys(ss);
  if (!keys.length) return null;
  const lv = keys.reduce((a, b) => ((ss[b].g || 0) > (ss[a].g || 0) ? b : a));
  return { level: lv, s: ss[lv] };
}
function seasonSummaryText(p, season) {
  const ml = mainLevelOf(p);
  if (!ml) return null;
  const s = ml.s;
  const lv = LEVEL_LABEL[ml.level] || ml.level;
  let parts;
  if (p.role === "pitcher") {
    parts = [`${s.g} 場`, `${s.w}勝${s.l}敗`];
    if (s.sv > 0) parts.push(`${s.sv} 救援`);
    if (s.hld > 0) parts.push(`${s.hld} 中繼`);
    parts.push(`${s.ip} 局`, `${s.so} 次三振`);
    // 空值不要印(NPB 資料源沒有 WHIP,照印會變成結尾一句「WHIP 。」)
    if (s.era) parts.push(`防禦率 ${s.era}`);
    if (s.whip) parts.push(`WHIP ${s.whip}`);
  } else {
    parts = [`${s.g} 場`];
    if (s.avg) parts.push(`打擊率 ${s.avg}`);
    if (s.hr) parts.push(`${s.hr} 轟`);
    if (s.rbi) parts.push(`${s.rbi} 打點`);
    if (s.ops) parts.push(`OPS ${s.ops}`);
  }
  return `${season} 球季在${lv}出賽 ${parts.join("、")}。`;
}
// 戰績摘要後面接的「最新表現」一句話。全部由 game_log 生成,不編造。
// 只用在球員頁的戰績摘要;FAQ 的「球季成績如何」問的是累積,維持原樣不動。
// prerender.mjs 有一份等效實作,改這裡記得同步。
function latestGameText(p) {
  const logs = p.game_logs || [];
  const g = logs.reduce((a, x) => (!a || x.date > a.date ? x : a), null);
  if (!g) return null;
  const ml = mainLevelOf(p);
  // 最近一場若不在主要層級(如大聯盟球員被下放打 3A),標出來才不會誤導
  const lvNote = ml && g.level && g.level !== ml.level ? `在${LEVEL_LABEL[g.level] || g.level}` : "";
  const opp = g.opponent ? `對${g.opponent}` : "";
  const d = fmtDate(g.date) + (g.post ? "的季後賽" : "");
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

function faqFor(p, season) {
  const items = [];
  const sum = seasonSummaryText(p, season);
  if (sum) items.push({ q: `${p.name} ${season} 球季成績如何?`, a: sum });
  items.push({
    q: `${p.name} 目前效力哪一隊?`,
    a: `${p.name} 目前效力於 ${p.org}（${playerLeague(p)}${LEVEL_LABEL[p.level] || p.level}）。`,
  });
  const b = p.bio || {};
  if (b.velo && p.role === "pitcher")
    items.push({ q: `${p.name} 最快球速多少?`, a: `${p.name} 最快球速為 ${b.velo}。` });
  if (b.debut)
    items.push({
      q: `${p.name} 何時在大聯盟初登場?`,
      a: `${p.name} 於 ${b.debut.replaceAll("-", "/")} 完成 MLB 初登場。`,
    });
  // 指標型問題,與 prerender 共用 recap.metricFaq(見該處說明)
  items.push(...metricFaq(p, season, romanName(p)));
  return items;
}
function newestArticle(player) {
  const arts = (player.content && player.content.articles) || [];
  if (!arts.length) return null;
  return arts.slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
}
const TCT_HUB = {
  旅美: { url: "https://clutchgtime.com/taiwan-mlb-players/", title: "台灣旅美球員全整理" },
  旅日: { url: "https://clutchgtime.com/npb-taiwan-players/", title: "台灣旅日球員全整理" },
  旅韓: { url: "https://clutchgtime.com/kbo-to-mlb-stars/", title: "韓職 KBO 焦點" },
};
function FAQ({ player, season }) {
  const items = faqFor(player, season);
  if (!items.length) return null;
  const na = newestArticle(player);
  const a = na ? { url: na.url, title: na.title } : TCT_HUB[playerLeague(player)];
  return (
    <section className="faq">
      <h2 className="faq-title">常見問題</h2>
      {items.map((it, i) => (
        <div className="faq-item" key={i}>
          <h3 className="faq-q">{it.q}</h3>
          <p className="faq-a">{it.a}</p>
        </div>
      ))}
      {a && (
        <p className="faq-more">
          延伸閱讀:
          <a href={a.url} target="_blank" rel="noopener noreferrer">
            The Clutch Time —《{a.title}》
          </a>
        </p>
      )}
    </section>
  );
}

// 同聯盟其他球員(內鏈,與 prerender.mjs 同邏輯)
function relatedPlayers(p, all, n = 6) {
  const lg = playerLeague(p);
  const group = all
    .filter((x) => x.slug && playerLeague(x) === lg)
    .sort((a, b) => levelRank(a) - levelRank(b) || a.slug.localeCompare(b.slug));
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
      .filter((x) => x.slug && x.id !== p.id && !picked.includes(x) && playerLeague(x) !== lg)
      .sort((a, b) => levelRank(a) - levelRank(b));
    picked = picked.concat(extra.slice(0, n - picked.length));
  }
  return picked;
}
function MorePlayers({ player, players, onView }) {
  const rel = relatedPlayers(player, players, 6);
  if (!rel.length) return null;
  return (
    <section className="morep">
      <h2 className="morep-title">其他旅外球員</h2>
      <nav className="morep-list">
        {rel.map((x) => (
          <a
            key={x.id}
            href={`${import.meta.env.BASE_URL}player/${x.slug}/`}
            onClick={(e) => {
              e.preventDefault();
              onView(x.slug);
            }}
          >
            {x.name}
            <span>{(LEVEL_LABEL[x.level] || x.level) + "・" + x.org}</span>
          </a>
        ))}
      </nav>
    </section>
  );
}

function PlayerDetail({ player, season, players, transactions, quotes, events, updatedAt, contractSlugs = [], onView, onViewPerf, onBack, onNav }) {
  const timeline = buildTimeline(player);
  const timelineUrls = new Set(timeline.filter((it) => it.kind === "article").map((it) => it.article.url));
  useEffect(() => {
    const prev = document.title;
    // 與 prerender 的 playerTitle 對齊(那邊另外會依 clutchgtime 是否有專文分流,
    // SPA 這裡不做分流,因為分頁標題不影響搜尋結果)
    const ml = mainLevelOf(player);
    const core = ml ? (player.role === "pitcher"
      ? `${ml.s.g} 場 ${ml.s.w}勝${ml.s.l}敗、防禦率 ${ml.s.era}`
      : `${ml.s.g} 場、打擊率 ${ml.s.avg}、${ml.s.hr} 轟`) : "";
    document.title = core
      ? `${player.name} ${season} 成績｜${core}｜旅外球員情報站`
      : `${player.name} ${season} 成績｜旅外球員情報站`;
    return () => {
      document.title = prev;
    };
  }, [player]);
  return (
    <div className="site">
      <SiteHeader onBrand={onBack} onNav={onNav} />
      <div className="wrap page">
        <nav className="crumb" aria-label="breadcrumb">
          <a
            href={import.meta.env.BASE_URL}
            onClick={(e) => {
              e.preventDefault();
              onBack();
            }}
          >
            首頁
          </a>
          <span className="crumb-sep">›</span>
          <span className="crumb-cur">{player.name}</span>
        </nav>
        <header className="pd-head">
          <h1>
            {player.name} <span className="pd-en">{romanName(player)}</span>
          </h1>
        </header>
        {player.heritage && <p className="pd-heritage">🇹🇼 台裔球員 · 具台灣血統</p>}
        {seasonSummaryText(player, season) && (
          <p className="pd-summary">
            <b>戰績摘要</b>：{seasonSummaryText(player, season)}
            {latestGameText(player) && <span className="pd-latest">{latestGameText(player)}</span>}
          </p>
        )}
        <div className={`card level-${levelClass(player.level)}`}>
          <div className="card-detail">
            <Bio player={player} />
            <Sparkline player={player} />
            <SeasonTable player={player} season={season} />
            {player.role === "pitcher" && <ArsenalTable pitches={(player.bio || {}).pitches} season={(player.bio || {}).pitches_season} />}
            <RecentGames player={player} />
          </div>
        </div>
        {contractSlugs.includes(player.slug) && (
          // 合約頁是純靜態頁(prerender 產生,不掛 React),用一般連結整頁換過去
          <p className="faq-more">
            <a href={`${import.meta.env.BASE_URL}player/${player.slug}/contract/`}>💰 {player.name}薪水與合約(年薪、簽約金、轉隊費)→</a>
          </p>
        )}
        <Timeline player={player} items={timeline} onViewPerf={onViewPerf} />
        <PlayerRecap player={player} transactions={transactions} quotes={quotes} events={events} />
        <RelatedContent player={player} hideUrls={timelineUrls} />
        <FAQ player={player} season={season} />
        <MorePlayers player={player} players={players} onView={onView} />
      </div>
      <SiteFooter updatedAt={updatedAt} />
    </div>
  );
}

// 網站頁尾(prerender.mjs 的 footerHtml 是等效實作,兩份要同步)。
// 原本 App.jsx 裡有五份各寫各的頁尾,靜態頁則完全沒有頁尾。
// 這是全站唯一每頁都出現的位置,所以放索引頁連結傳遞權重。
const FOOTER_COLS = [
  ["球員", [
    ["players/", "全部球員索引"], ["alumni/", "歷代旅外球員"], ["teams/", "各球團台將"], ["contracts/", "薪水與合約"], ["velocity/", "投手最快球速排行"], ["standings/", "MLB 戰績排名"], ["mlb/", "台灣大聯盟球員"],
    ["npb/", "台灣旅日球員"], ["kbo/", "台灣旅韓球員"],
  ]],
  ["數據", [["", "每日戰報"], ["news/", "最新消息"], ["weekly/", "每週戰報"], ["media/", "各家報導"],
            ["latest/", "最新表現"], ["leaders/", "生涯紀錄排行榜"]]],
];
// 姊妹站「日本職棒情報站」。**要跟 scripts/prerender.mjs 的 NPB_SITE 一起改** ——
// 兩邊都是空字串時全站不輸出這條連結(那個網域目前還沒上線)。
const NPB_SITE = "https://npb.clutchgtime.com";
const FOOTER_EXT = [
  ...(NPB_SITE ? [[`${NPB_SITE}/`, "日本職棒情報站:NPB 12 球團成績"]] : []),
  ["https://clutchgtime.com/taiwan-mlb-players/", "台灣旅美球員全整理"],
  ["https://clutchgtime.com/npb-taiwan-players/", "台灣旅日球員全整理"],
  ["https://clutchgtime.com/kbo-to-mlb-stars/", "韓職 KBO 焦點"],
];

function SiteFooter({ updatedAt }) {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="ft-grid">
          {FOOTER_COLS.map(([title, links]) => (
            <div className="ft-col" key={title}>
              <h3>{title}</h3>
              <ul>
                {links.map(([path, text]) => (
                  <li key={text}><a href={`${import.meta.env.BASE_URL}${path}`}>{text}</a></li>
                ))}
              </ul>
            </div>
          ))}
          <div className="ft-col">
            <h3>延伸閱讀</h3>
            <ul>
              {FOOTER_EXT.map(([href, text]) => (
                <li key={text}>
                  <a href={href} target="_blank" rel="noopener noreferrer">{text}</a>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="ft-note">
          資料來源:MLB Stats API、npb.jp（日本野球機構）、koreabaseball.com（KBO）官方公開資料,
          每日台灣時間清晨自動更新;季後賽期間(10、11 月)另於當日深夜加跑一次。
          數據僅供參考,以各聯盟官方紀錄為準。
        </p>
        <p className="ft-copy">
          {updatedAt ? `資料更新於 ${String(updatedAt).slice(0, 16).replace("T", " ")}・` : ""}
          © {new Date().getFullYear()} 旅外球員情報站
        </p>
      </div>
    </footer>
  );
}

// 網站頁首列(logo + 導覽);view 為選填,球員頁不顯示分頁高亮
// 原本的 8 個導覽項不變,部分項目掛子選單(prerender.mjs 的 topbarHtml 是等效實作,兩份要同步)。
// 項目第三個元素 = 真實網址:/news/、/media/ 等是預渲染的純靜態頁(不掛 React),
// 沒有對應的 SPA view —— 用 <button> 走 onNav 的話,只要哪個呼叫端忘了接
// goView,view 會被設成不存在的值、整頁變空白。有網址的一律用真的 <a>。
// 第四個元素 = 子選單;子選單第一項就是項目本身(手機點一下是展開,要有路回本頁)。
// 對手隊名裡的層級與列首的層級標籤重複時去掉後者 —— 小聯盟附屬球團的隊名是
// 「母隊 層級」(team_zh.json),層級必須在資料裡(否則「對老虎」會跟大聯盟母隊搞混),
// 但逐場表列首已經印了 [2A],兩個併起來會變成「[2A] 老虎 2A」。
// prerender.mjs 有同一支 oppWithLevel,兩層要一致。
// 隊名尾端的層級與同列的層級欄位重複時去掉 —— 小聯盟附屬球團的隊名是「母隊 層級」
// (team_zh.json),層級必須在資料裡,但表格另有一欄層級。prerender.mjs 有同一支。
function stripLevel(name, lv) {
  const t = String(name || "");
  return lv && t.endsWith(` ${lv}`) ? t.slice(0, -(String(lv).length + 1)) : t;
}

function oppWithLevel(g) {
  const lv = g.level ? (LEVEL_LABEL[g.level] || g.level) : "";
  return (lv ? `[${lv}] ` : "") + stripLevel(g.opponent, lv);
}

const NAV = [
  ["report", "每日戰報"],
  ["news", "最新消息", "news/", [
    ["news", "最新消息", "news/"],
    ["weekly", "每週戰報", "weekly/"],
  ]],
  ["media", "各家報導", "media/"],
  ["latest", "最新表現", null, [
    ["latest", "最新表現"],
    ["postseason", "季後賽台將", "postseason/"],
    ["standings", "MLB 戰績排名", "standings/"],
  ]],
  ["stats", "累積數據", null, [
    ["stats", "累積數據"],
    ["leaders", "生涯紀錄排行榜", "leaders/"],
    ["milestones", "下一個里程碑", "milestones/"],
    ["players", "全部球員索引", "players/"],
  ]],
  ["scouting", "球探報告", "scouting/", [
    ["scouting", "球探報告", "scouting/"],
    ["prospects", "旅外觀察名單", "prospects/"],
  ]],
  ["honors", "評比", null, [
    ["honors", "評比與新秀排名"],
    ["velocity", "投手最快球速排行", "velocity/"],
  ]],
  ["alumni", "歷代球員", null, [
    ["alumni", "歷代球員"],
    ["mlb", "台灣大聯盟球員", "mlb/"],
    ["npb", "台灣旅日球員", "npb/"],
    ["kbo", "台灣旅韓球員", "kbo/"],
    ["teams", "各球團台將", "teams/"],
    ["contracts", "薪水與合約", "contracts/"],
  ]],
];

// 有滑鼠的裝置:滑過展開、點項目名稱照舊換頁;觸控裝置:點一下展開
const canHover = () => typeof window !== "undefined" && window.matchMedia && window.matchMedia("(hover: hover)").matches;

function NavLink({ item, view, onNav, onPick, cls, onClick }) {
  const [v, label, href] = item;
  if (href)
    return (
      <a className={cls} href={`${import.meta.env.BASE_URL}${href}`} onClick={onClick}>
        {label}
      </a>
    );
  return (
    <button
      className={`${cls} ${view === v ? "topnav-on" : ""}`}
      onClick={(e) => {
        if (onClick) {
          onClick(e);
          if (e.defaultPrevented) return;
        }
        onPick && onPick();
        onNav(v);
      }}
    >
      {label}
    </button>
  );
}

function SiteHeader({ view, onNav, onBrand }) {
  const [open, setOpen] = useState(null); // { key, top, left }
  const navRef = useRef(null);
  // 點選單外面、按 Esc 收起。手機選單是 fixed 定位:導覽列或頁面捲動時重算座標
  // (點按時瀏覽器可能自動把導覽列捲到按鈕位置,不能一捲就收)
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    const onDoc = (e) => navRef.current && !navRef.current.contains(e.target) && close();
    const onKey = (e) => e.key === "Escape" && close();
    const nav = navRef.current;
    const replace = () => {
      const b = nav && nav.querySelector(".nav-dd.open > .nav-dd-btn");
      if (!b) return;
      const c = coords(b);
      setOpen((o) => (o && (o.top !== c.top || o.left !== c.left) ? { ...o, ...c } : o));
    };
    document.addEventListener("click", onDoc);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", replace, { passive: true });
    window.addEventListener("resize", replace);
    nav && nav.addEventListener("scroll", replace, { passive: true });
    return () => {
      document.removeEventListener("click", onDoc);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", replace);
      window.removeEventListener("resize", replace);
      nav && nav.removeEventListener("scroll", replace);
    };
  }, [open]);
  const coords = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.bottom + 2), left: Math.round(Math.max(8, Math.min(r.left, window.innerWidth - 200))) };
  };
  const toggle = (key, el) => {
    if (open && open.key === key) return setOpen(null);
    setOpen({ key, ...coords(el) });
  };
  // 有滑鼠但視窗很窄(手機版版型)時,滑過展開的選單也是 fixed 定位,要先算座標
  const placeOnHover = (e) => {
    const { top, left } = coords(e.currentTarget.firstChild);
    e.currentTarget.lastChild.style.setProperty("--dd-top", `${top}px`);
    e.currentTarget.lastChild.style.setProperty("--dd-left", `${left}px`);
  };
  return (
    <header className="topbar">
      <div className="topbar-in wrap">
        <a
          className="brand"
          href={import.meta.env.BASE_URL}
          onClick={(e) => {
            e.preventDefault();
            onBrand ? onBrand() : onNav && onNav("report");
          }}
        >
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="26" height="34" />
          旅外球員情報站<span className="brand-sub">台灣旅外棒球員即時數據</span>
        </a>
        {onNav && (
          <nav className="topnav" aria-label="主導覽" ref={navRef}>
            {NAV.map((item) => {
              const [key, , , sub] = item;
              if (!sub) return <NavLink key={key} item={item} view={view} onNav={onNav} cls="topnav-btn" />;
              const isOpen = open && open.key === key;
              const inGroup = sub.some(([v]) => v === view);
              return (
                <div key={key} className={`nav-dd ${isOpen ? "open" : ""}`} onMouseEnter={placeOnHover}>
                  <NavLink
                    item={item}
                    view={inGroup ? key : view}
                    onNav={onNav}
                    cls="topnav-btn nav-dd-btn"
                    onClick={(e) => {
                      if (canHover()) return; // 桌機:照舊換頁
                      e.preventDefault();
                      toggle(key, e.currentTarget);
                    }}
                  />
                  <div
                    className="nav-menu"
                    style={isOpen ? { "--dd-top": `${open.top}px`, "--dd-left": `${open.left}px` } : undefined}
                  >
                    {sub.map((it) => (
                      <NavLink key={it[0] + it[1]} item={it} view={view} onNav={onNav} onPick={() => setOpen(null)} cls="nav-menu-item" />
                    ))}
                  </div>
                </div>
              );
            })}
          </nav>
        )}
      </div>
    </header>
  );
}

function HonorsView({ players, leagueChip, onView }) {
  const list = players
    .filter((p) => p.accolades)
    .filter((p) => leagueChip === "全部" || playerLeague(p) === leagueChip);
  if (!list.length) return <p className="empty-note">此聯盟目前無評比資料</p>;
  return (
    <section className="honors">
      <p className="board-season">新秀排名・榮譽・入選(人工維護,持續更新)</p>
      {list.map((p) => (
        <div className="honor-card" key={p.id}>
          <div className="honor-head">
            <PlayerLink slug={p.slug} name={p.name} onView={onView} className="honor-name" />
            <span className="honor-meta">
              {[LEVEL_LABEL[p.level] || p.level, p.org].filter(Boolean).join("・")}
            </span>
          </div>
          <ul className="honor-list">
            {p.accolades.list.map((it, i) => {
              const yr = typeof it === "object" ? it.y : "";
              const txt = typeof it === "object" ? it.t : it;
              return (
                <li key={i}>
                  {yr && <span className="honor-yr">{yr}</span>}
                  {txt}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

// ---- 最新表現(亮點)相關 ----
// 一場亮點表現的一句話結果(徽章 + 數據)
function perfLine(g) {
  return g.type === "pitching" ? pitchLine(g) : hitLine(g);
}
// YouTube 精華搜尋連結(Phase A 影片來源;有 g.video 時改為站內嵌入)
function ytSearch(p, g) {
  const q = `${p.name} ${g.date.slice(0, 4)} 精華`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}
// 從網址判斷是否為表現頁:/performance/{slug}/{YYYY-MM-DD}/
function perfFromPath() {
  const m = window.location.pathname.match(/\/performance\/([^/]+)\/(\d{4}-\d{2}-\d{2})\/?$/);
  return m ? { slug: decodeURIComponent(m[1]), date: m[2] } : null;
}
// 蒐集跨球員的近期亮點表現(給總覽頁與 sitemap)
function collectHighlights(players, leagueChip, days = 21) {
  const items = [];
  players
    .filter((p) => leagueChip === "全部" || playerLeague(p) === leagueChip)
    .forEach((p) =>
      (p.game_logs || []).forEach((g) => {
        if (isHot(g)) items.push({ p, g });
      })
    );
  items.sort((a, b) =>
    a.g.date !== b.g.date ? (a.g.date < b.g.date ? 1 : -1) : levelRank(a.p) - levelRank(b.p)
  );
  const cut = items.length ? items[0].g.date : "";
  const cutDate = cut ? new Date(cut + "T00:00:00").getTime() - days * 86400000 : 0;
  return items.filter((it) => new Date(it.g.date + "T00:00:00").getTime() >= cutDate);
}

function PerfVideo({ player, game }) {
  const v = game.video; // Phase B: { id, title }
  if (v && v.id) {
    return (
      <div className="perf-video">
        <div className="perf-video-frame">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${v.id}`}
            title={v.title || `${player.name} 精華`}
            loading="lazy"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
        {v.title && <p className="perf-video-cap">{v.title}</p>}
      </div>
    );
  }
  return (
    <a className="perf-video-search" href={ytSearch(player, game)} target="_blank" rel="noopener noreferrer">
      ▶ 在 YouTube 搜尋「{player.name} 精華」
    </a>
  );
}

function PerformanceDetail({ player, game, season, players, updatedAt, onViewPerf, onPlayer, onBack, onLatest, onNav }) {
  const b = decisionBadge(game);
  const dstr = `${fmtDate(game.date)}（${weekday(game.date)}）`;
  useEffect(() => {
    const prev = document.title;
    document.title = `${player.name} ${dstr} ${game.post ? "季後賽" : ""}${b.text}｜${perfLine(game)}｜旅外球員情報站`;
    return () => { document.title = prev; };
  }, [player, game]);
  const lg = playerLeague(player);
  const arts = (player.content && player.content.articles) || [];
  const hub = TCT_HUB[lg];
  const others = (player.game_logs || []).filter((g) => g !== game && isHot(g)).slice(0, 6);
  const oppLevel = oppWithLevel(game);
  return (
    <div className="site">
      <SiteHeader onBrand={onBack} onNav={onNav} />
      <div className="wrap page">
        <nav className="crumb" aria-label="breadcrumb">
          <a href={import.meta.env.BASE_URL} onClick={(e) => { e.preventDefault(); onBack(); }}>首頁</a>
          <span className="crumb-sep">›</span>
          <a href={`${import.meta.env.BASE_URL}player/${player.slug}/`} onClick={(e) => { e.preventDefault(); onPlayer(player.slug); }}>{player.name}</a>
          <span className="crumb-sep">›</span>
          <span className="crumb-cur">{fmtDate(game.date)}表現</span>
        </nav>

        <div className={`perf-hero level-${levelClass(player.level)}`}>
          <div className="perf-hero-top">
            <span className={`badge ${b.cls}`}>{b.text}</span>
            <PostTag g={game} />
            <span className="perf-date">{dstr}</span>
          </div>
          <h1 className="perf-h1">
            <PlayerLink slug={player.slug} name={player.name} onView={onPlayer} className="perf-h1-link" />
            <span className="perf-h1-sub"> {fmtDate(game.date)} {b.text}</span>
          </h1>
          <p className="perf-opp">對戰 {oppLevel}{game.is_home === true ? "（主場）" : game.is_home === false ? "（客場）" : ""}</p>
          <p className="perf-stat">{perfLine(game)}</p>
        </div>

        <section className="perf-sec">
          <h2 className="perf-sec-t">🎬 比賽影片</h2>
          <PerfVideo player={player} game={game} />
        </section>

        <section className="perf-sec">
          <h2 className="perf-sec-t">📰 消息來源</h2>
          {arts.length > 0 ? (
            <ul className="related-list">
              {arts.map((a, i) => (
                <li key={i}>
                  <a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>
                  {a.date && <span className="related-date">{a.date.slice(5).replace("-", "/")}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="perf-muted">暫無站內收錄的相關報導。</p>
          )}
          {hub && (
            <p className="faq-more">延伸閱讀:<a href={hub.url} target="_blank" rel="noopener noreferrer">The Clutch Time —《{hub.title}》</a></p>
          )}
        </section>

        <section className="perf-sec">
          <h2 className="perf-sec-t">關於 {player.name}</h2>
          {seasonSummaryText(player, season) && <p className="perf-about">{seasonSummaryText(player, season)}</p>}
          <button className="perf-btn" onClick={() => onPlayer(player.slug)}>看 {player.name} 完整數據與近況 →</button>
        </section>

        {others.length > 0 && (
          <section className="perf-sec">
            <h2 className="perf-sec-t">{player.name} 其他亮點</h2>
            <div className="perf-more-grid">
              {others.map((g, i) => {
                const bb = decisionBadge(g);
                return (
                  <button className="perf-mini" key={i} onClick={() => onViewPerf(player.slug, g.date)}>
                    <span className={`badge ${bb.cls}`}>{bb.text}</span>
                    <PostTag g={g} />
                    <span className="perf-mini-d">{fmtDate(g.date)}</span>
                    <span className="perf-mini-l">{perfLine(g)}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <p className="perf-back"><button className="perf-btn ghost" onClick={onLatest}>← 看更多最新表現</button></p>
      </div>
      <SiteFooter updatedAt={updatedAt} />
    </div>
  );
}

function LatestView({ players, leagueChip, levelFilter, setLevelFilter, onViewPerf, onView }) {
  const all = collectHighlights(players, leagueChip, 21);
  const phase = seasonPhase(players);
  // 下拉只列出「目前有亮點」的層級;若目前選的層級已無資料則視同全部
  const present = LEVEL_TIERS.filter((t) => all.some(({ p }) => tierKey(p) === t.key));
  const eff = present.some((t) => t.key === levelFilter) ? levelFilter : "全部";
  const items = eff === "全部" ? all : all.filter(({ p }) => tierKey(p) === eff);
  // 依日期分組
  const groups = [];
  let cur = null;
  items.forEach((it) => {
    if (!cur || cur.date !== it.g.date) { cur = { date: it.g.date, list: [] }; groups.push(cur); }
    cur.list.push(it);
  });
  return (
    <section className="latest">
      <div className="latest-bar">
        <label className="latest-sel-label" htmlFor="latest-level">層級</label>
        <select
          id="latest-level"
          className="latest-sel"
          value={eff}
          onChange={(e) => setLevelFilter(e.target.value)}
        >
          <option value="全部">全部層級</option>
          {present.map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </select>
      </div>
      <p className="latest-lead">🔥 {phase.over ? `${(phase.last || "").slice(0, 4)} 球季最後三週` : "近三週"}旅外台將的亮點表現(開轟・勝投・救援・優質先發・多安打),點進看數據、消息與影片。</p>
      {!items.length && <p className="empty-note">此層級近期暫無亮點表現</p>}
      {groups.map((grp, gi) => (
        <React.Fragment key={grp.date}>
        {gi === 2 && <AdSlot />}
        <div className="latest-day">
          <h2 className="latest-date">{fmtDate(grp.date)}<span className="latest-wd">{weekday(grp.date)}</span></h2>
          <div className="latest-grid">
            {grp.list.map(({ p, g }, i) => {
              const b = decisionBadge(g);
              return (
                <div className={`perf-card level-${levelClass(p.level)}`} key={i}>
                  <div className="perf-card-top">
                    <PlayerLink slug={p.slug} name={p.name} onView={onView} className="perf-card-name" />
                    <span className={`badge ${b.cls}`}>{b.text}</span>
                    <PostTag g={g} />
                  </div>
                  <button className="perf-card-body" onClick={() => onViewPerf(p.slug, g.date)}>
                    <span className="perf-card-meta">{(g.level ? `${LEVEL_LABEL[g.level] || g.level}・` : "")}{playerLeague(p)}</span>
                    <span className="perf-card-line">{perfLine(g)}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        </React.Fragment>
      ))}
    </section>
  );
}

// 首頁「最新亮點」預覽(秀最新幾張表現卡,連到 /latest 與各表現頁)
function LatestPreview({ players, leagueChip, levelFilter, setLevelFilter, onViewPerf, onView, onMore }) {
  const all = collectHighlights(players, leagueChip, 21);
  if (!all.length) return null;
  const present = LEVEL_TIERS.filter((t) => all.some(({ p }) => tierKey(p) === t.key));
  const eff = present.some((t) => t.key === levelFilter) ? levelFilter : "全部";
  const items = (eff === "全部" ? all : all.filter(({ p }) => tierKey(p) === eff)).slice(0, 6);
  return (
    <section className="lp">
      <div className="lp-head">
        <h2 className="lp-title">🔥 最新亮點</h2>
        <div className="lp-head-right">
          <select className="latest-sel lp-sel" value={eff} onChange={(e) => setLevelFilter(e.target.value)} aria-label="層級篩選">
            <option value="全部">全部層級</option>
            {present.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </select>
          <button className="lp-more" onClick={onMore}>看全部 →</button>
        </div>
      </div>
      <div className="lp-grid">
        {items.map(({ p, g }, i) => {
          const b = decisionBadge(g);
          return (
            <div className={`perf-card level-${levelClass(p.level)}`} key={i}>
              <div className="perf-card-top">
                <PlayerLink slug={p.slug} name={p.name} onView={onView} className="perf-card-name" />
                <span className={`badge ${b.cls}`}>{b.text}</span>
                <PostTag g={g} />
              </div>
              <button className="perf-card-body" onClick={() => onViewPerf(p.slug, g.date)}>
                <span className="perf-card-meta">{fmtDate(g.date)}・{(g.level ? `${LEVEL_LABEL[g.level] || g.level}・` : "")}{playerLeague(p)}</span>
                <span className="perf-card-line">{perfLine(g)}</span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// 各分頁的 H1(report 與 prerender 靜態首頁的 H1 同字串)
// ---- 首頁:A 台將現況總覽 + B 最新動態牆 + 精簡戰報 ----
// 讀者最常搜「旅美球員」「大聯盟台灣選手」——要的是「現在有哪些台將、各在哪一層」,
// 而且一年有半年休季,所以主角區放一年四季都成立的現況,不放會空掉的「本週最佳」。
const lvTxt = (p, lv) => `${playerLeague(p)}・${LEVEL_LABEL[lv] || lv}`;

// ---- 手機版的部分收合 ------------------------------------------------------
// 2026-12-08:手機版首頁量起來 7891px = 9.3 個手機屏,而且 2.7 屏是純名單
// (階梯 43 人 + 觀察名單 19 人),讀者要滑過它們才碰得到每日戰報。
// **只收 React 這一份,不動 prerender 的靜態首頁** —— 爬蟲看到的仍是完整的
// 43 個球員連結與 117 個歷代連結(那是站內最強的內部連結,見 prerender 的註解),
// 收合只發生在「人用瀏覽器看」的那一份。
// 桌機不收:那邊本來就排得下,收了反而多一次點擊。
const NARROW = "(max-width: 759px)";
function useNarrow() {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia(NARROW).matches : false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(NARROW);
    const on = (e) => setNarrow(e.matches);
    mq.addEventListener("change", on);
    setNarrow(mq.matches);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

const LADDER = [
  { key: "MLB", label: "大聯盟", lg: "旅美" },
  { key: "AAA", label: "3A", lg: "旅美" },
  { key: "AA", label: "2A", lg: "旅美" },
  { key: "High-A", label: "高階1A", lg: "旅美" },
  { key: "A", label: "1A", lg: "旅美" },
  { key: "Rookie", label: "新人聯盟", lg: "旅美" },
  { key: "npb1", label: "日職一軍", lg: "旅日" },
  { key: "npb2", label: "日職二軍", lg: "旅日" },
  { key: "kbo1", label: "韓職一軍", lg: "旅韓" },
  { key: "kbo2", label: "韓職二軍", lg: "旅韓" },
];
const LADDER_CLASS = { npb1: "ichigun", npb2: "nigun", kbo1: "ichigun", kbo2: "nigun" };

// 手機上預設展開的層級:大聯盟與日/韓職一軍。
// 這條線不是隨便畫的 —— 條狀圖與人數本來就是這個區塊的重點,而 3A 以下、二軍那
// 三十幾個名字對多數讀者是通訊錄而不是資訊,要找人有 /players/ 索引頁。
const LADDER_OPEN = new Set(["MLB", "npb1", "kbo1"]);

function RosterLadderBase({ players, leagueChip, latestDate, seasonOver, moves, onView }) {
  const narrow = useNarrow();
  const [opened, setOpened] = useState(() => new Set());
  const pool = leagueChip === "全部" ? players : players.filter((p) => playerLeague(p) === leagueChip);
  const byTier = {};
  pool.forEach((p) => (byTier[tierKey(p)] = byTier[tierKey(p)] || []).push(p));
  const rows = LADDER.filter((t) => byTier[t.key]?.length);
  const max = Math.max(1, ...rows.map((t) => byTier[t.key].length));
  const counts = { 旅美: 0, 旅日: 0, 旅韓: 0 };
  pool.forEach((p) => (counts[playerLeague(p)] += 1));
  const lastMove = (moves || []).find((m) => leagueChip === "全部" || moveLeague(m.league) === leagueChip);
  return (
    <section className="ladder" aria-label="台將現況總覽">
      <div className="ladder-head">
        <h2 className="ladder-t">台將現況總覽</h2>
        <span className="ladder-sum">
          共 <b>{pool.length}</b> 人
          {leagueChip === "全部" && <>　旅美 <b>{counts.旅美}</b>・旅日 <b>{counts.旅日}</b>・旅韓 <b>{counts.旅韓}</b></>}
        </span>
      </div>
      <ol className="ladder-list">
        {rows.map((t) => {
          const ps = [...byTier[t.key]].sort((a, b) => (a.status === "傷兵") - (b.status === "傷兵"));
          const foldable = narrow && !LADDER_OPEN.has(t.key);
          const show = !foldable || opened.has(t.key);
          const toggle = () => setOpened((prev) => {
            const n = new Set(prev);
            n.has(t.key) ? n.delete(t.key) : n.add(t.key);
            return n;
          });
          return (
            <li key={t.key} className={`ladder-row level-${LADDER_CLASS[t.key] || levelClass(t.key)}${foldable ? " ladder-fold" : ""}`}>
              {foldable ? (
                <button type="button" className="ladder-lv ladder-lvbtn" onClick={toggle} aria-expanded={show}>
                  {t.label}<span className="ladder-chev" aria-hidden="true">{show ? "▾" : "▸"}</span>
                </button>
              ) : <span className="ladder-lv">{t.label}</span>}
              <span className="ladder-bar" aria-hidden="true"><i style={{ width: `${(ps.length / max) * 100}%` }} /></span>
              <span className="ladder-n">{ps.length}</span>
              <span className="ladder-names" hidden={!show}>
                {ps.map((p) => {
                  const today = !seasonOver && (p.game_logs || [])[0]?.date === latestDate;
                  return (
                    <span key={p.id} className="ladder-p">
                      <PlayerLink slug={p.slug} name={p.name} onView={onView} />
                      {today && <span className="ladder-dot" title="最新比賽日有出賽" />}
                      {p.status === "傷兵" && <span className="ladder-il" title={p.status_note || "傷兵名單"}>🏥</span>}
                    </span>
                  );
                })}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="ladder-foot">
        {seasonOver ? "休季中・層級為球季最後所在位置" : "● 綠點 = 最新比賽日有出賽"}
        {lastMove && <>　最近異動:{lastMove.date.slice(5).replace("-", "/")} {lastMove.name} {lastMove.text.replace(lastMove.name, "").trim()}</>}
      </p>
    </section>
  );
}

// 下一個旅外台將:尚未旅外名單(/prospects/)的首頁版。10–1 月是簽約季,休季最有話題的就是
// 「誰會出去」。只列事實(學校/位置/簽約球團),不打分數 —— 與 /prospects/ 同一個原則。
// 首頁「焦點球星」。**選人與文案完全不在這裡算** —— prerender.mjs 在 build 時用
// src/lib/spotlight.js 算好、寫進 dist/data/feed.json,這支只負責畫。
// 理由跟 rail 一樣:同一套邏輯寫兩份,早晚會在靜態頁與 SPA 之間走鐘(writeFeedJson
// 的註解記過那次)。要改選人規則請改 spotlight.js;要換人請改 scripts/spotlight.json。
const SP_KIND = {
  pin: { t: "編輯精選", c: "sp-k-pin" },
  event: { t: "本站整合報導", c: "sp-k-ev" },
  move: { t: "官方異動", c: "sp-k-mv" },
  perf: { t: "近期表現", c: "sp-k-pf" },
  news: { t: "媒體報導", c: "sp-k-nw" },
};
function SpotlightBase({ items, leagueChip, onPlayer, onPerf }) {
  const lgOf = (lg) => (lg === "npb" ? "旅日" : lg === "kbo" ? "旅韓" : "旅美");
  // 聯盟篩選跟著首頁的 chips 走(同 FeedWall)。沒標聯盟的置頂卡一律留著 ——
  // 那是編輯刻意放上來的,不該被篩選悄悄吃掉。
  const list = (items || []).filter((x) => leagueChip === "全部" || !x.lg || lgOf(x.lg) === leagueChip);
  if (!list.length) return null;
  const base = import.meta.env.BASE_URL;
  return (
    <section className="spotlight" aria-label="焦點球星">
      <div className="sec-head">
        <h2 className="sec-t">焦點球星</h2>
        <span className="sec-note">有消息或表現突出的人</span>
      </div>
      <ul className="sp-cards">
        {list.map((x, i) => {
          const k = SP_KIND[x.kind] || SP_KIND.news;
          const inApp = x.href && (x.href.startsWith("player/") || x.href.startsWith("performance/"));
          return (
            <li className={`sp-card ${k.c}`} key={`${x.slug || x.name}|${i}`}>
              <a
                className="sp-hit"
                href={x.href ? `${base}${x.href}` : `${base}player/${x.slug}/`}
                onClick={(e) => {
                  if (!inApp || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
                  e.preventDefault();
                  if (x.href.startsWith("performance/")) {
                    const [, slug, date] = x.href.split("/");
                    onPerf(slug, date);
                  } else onPlayer(x.slug);
                }}
              >
                <span className="sp-top">
                  <span className="sp-kind">{k.t}</span>
                  {x.date && <span className="sp-date">{x.date.slice(5).replace("-", "/")}</span>}
                </span>
                <span className="sp-name">{x.name}</span>
                {x.meta && <span className="sp-meta">{x.meta}</span>}
                <span className="sp-why">{x.why}</span>
                {x.sub && <span className="sp-sub">{x.sub}</span>}
                {x.src && <span className="sp-src">{x.src}</span>}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function NextWaveBase({ prospects }) {
  // hooks 一律放在提前 return 之前。2026-12-08 這裡犯了第二次同樣的錯(第一次在 App
  // 的 slugById/ctArts):把 useNarrow/useState 寫在 `if (!prospects) return null` 後面,
  // React 丟 error #310、整頁空白。這個檔案裡只要看到 early return,就要先確認它上面
  // 沒有任何 hook 被它跳過。
  const narrow = useNarrow();
  const [open, setOpen] = useState(() => new Set());
  const groups = (prospects && prospects.players ? (prospects.statuses || []) : []).map((g) => ({
    ...g, list: prospects.players.filter((x) => x.status === g.key),
  })).filter((g) => g.list.length);
  if (!groups.length) return null;
  // 首頁空間窄,標題用短版。**新增狀態時這裡要跟著加** —— 漏了會 fallback 到
  // 完整 label,排版會被撐開(fa 的完整 label 是「已行使旅外權利」)。
  const SHORT = { signed: "已簽約", fa: "已申請旅外", talking: "洽談中", scouted: "旅外潛力新星" };
  return (
    <section className="nextwave" aria-label="下一個旅外台將">
      <div className="sec-head">
        <h2 className="sec-t">下一個旅外台將</h2>
        <a className="sec-more" href={`${import.meta.env.BASE_URL}prospects/`}>完整名單與報導出處 →</a>
      </div>
      <div className="nw-groups">
        {groups.map((g) => (
          <div className={`nw-group nw-${g.key}`} key={g.key}>
            {narrow ? (
              <button type="button" className="nw-g-t nw-g-btn" aria-expanded={open.has(g.key)}
                onClick={() => setOpen((p) => { const n = new Set(p); n.has(g.key) ? n.delete(g.key) : n.add(g.key); return n; })}>
                {SHORT[g.key] || g.label}
                <span>{g.list.length}<i className="nw-chev" aria-hidden="true">{open.has(g.key) ? "▾" : "▸"}</i></span>
              </button>
            ) : <p className="nw-g-t">{SHORT[g.key] || g.label}<span>{g.list.length}</span></p>}
            <ul className="nw-list" hidden={narrow && !open.has(g.key)}>
              {g.list.map((x) => (
                <li key={x.name}>
                  <b>{x.name}</b>
                  <span className="nw-m">{[x.team, x.pos].filter((v) => v && v !== "—").join("・")}</span>
                  {x.club && <span className="nw-club">→ {x.club}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

// 側欄的 clutchgtime 深度專文:各球員頁已掛的專文(fetch_articles 自動抓)彙整成
// 最新幾篇,把讀者帶回主站。同一篇可能掛在多位球員下,以網址去重。
// 算清單與畫清單拆開,是因為首頁下方的 HomeArticles 要拿這份清單再去重一次 ——
// 同一頁的側欄與下方區塊出現同一篇連結,看起來像壞掉。
function clutchArticleList(players, leagueChip, limit = 4) {
  const seen = new Map();
  players
    .filter((p) => leagueChip === "全部" || playerLeague(p) === leagueChip)
    .forEach((p) => ((p.content || {}).articles || []).forEach((a) => {
      if (a.url && !seen.has(a.url)) seen.set(a.url, { ...a, who: p.name });
    }));
  return [...seen.values()].sort((a, b) => ((a.date || "") < (b.date || "") ? 1 : -1)).slice(0, limit);
}

function ClutchArticlesBase({ list }) {
  if (!list.length) return null;
  return (
    <div className="ct-arts">
      <p className="ct-arts-t">📝 The Clutch Times 深度專文</p>
      <ul>
        {list.map((a) => (
          <li key={a.url}>
            <a href={a.url} target="_blank" rel="noopener">{a.title}</a>
            <span className="ct-arts-m">{a.who}{a.date ? `・${a.date.slice(5).replace("-", "/")}` : ""}</span>
          </li>
        ))}
      </ul>
      <a className="ct-arts-more" href="https://clutchgtime.com/" target="_blank" rel="noopener">前往 clutchgtime.com →</a>
    </div>
  );
}

// 首頁下方「主站深度內容」。資料來自 feed.json 的 articles(prerender 由
// public/data/home_articles.json 帶進來),與預渲染首頁的 homeArticlesBlock() 是同一份,
// class 與文案要跟著一致 —— 兩邊長不一樣的話,React 掛載瞬間會看到版面跳動。
// 唯一刻意的差別是 hide:側欄已經列過的網址這裡不再出現(靜態首頁沒有側欄,
// 所以那邊不去重,那一組會多幾篇)。
function HomeArticlesBase({ groups, hide }) {
  const narrow = useNarrow();
  const [openAll, setOpenAll] = useState(false);
  const gs = (groups || [])
    .map((g) => ({ ...g, items: (g.items || []).filter((a) => !hide || !hide.has(a.url)) }))
    .filter((g) => g.items.length);
  if (!gs.length) return null;
  return (
    <section className="home-arts">
      <h2>延伸閱讀：The Clutch Time 棒球專文</h2>
      <p className="ha-intro">
        這個站只做每日數據與逐場紀錄。球員的故事、規則與數據怎麼看、赴美赴日看球怎麼排,都寫在主站{" "}
        <a href="https://clutchgtime.com/" target="_blank" rel="noopener">clutchgtime.com</a>。
      </p>
      <div className="ha-grid">
        {/* 手機收合用 hidden,不用 slice —— slice 會把後面幾組整個從 DOM 拿掉,
            而 Google 是用算繪後的 DOM 看頁面(而且是手機版爬蟲),等於把導向主站的
            外連在手機上砍掉四分之三。hidden 只是不顯示,連結還在。 */}
        {gs.map((g, gi) => (
          <div className="ha-g" key={g.key || g.label} hidden={narrow && !openAll && gi > 0}>
            <h3>{g.label}</h3>
            <ul>
              {g.items.map((a) => (
                <li key={a.url}>
                  <a href={a.url} target="_blank" rel="noopener">{a.title}</a>
                </li>
              ))}
            </ul>
            {g.more && (
              <p className="ha-more">
                {/* 文字用分類自己的名稱,不用組名 —— 跨國那組連過去是「運動旅遊・看球攻略」 */}
                <a href={g.more} target="_blank" rel="noopener">更多：{g.more_label || g.label} →</a>
              </p>
            )}
          </div>
        ))}
      </div>
      {narrow && !openAll && gs.length > 1 && (
        <button type="button" className="ha-expand" onClick={() => setOpenAll(true)}>
          展開其餘 {gs.length - 1} 類專文 ▾
        </button>
      )}
    </section>
  );
}

// B 最新動態牆:prerender 算好的 feed(升降、單場、新聞)改成依日期排的清單,取代側欄輪播
function FeedWallBase({ rail, leagueChip, onPlayer, limit = 12 }) {
  const items = newsRailItems(rail, null, leagueChip, limit);
  if (!items.length) return null;
  let lastDate = null;
  return (
    <section className="feedwall" aria-label="最新動態">
      <div className="sec-head">
        <h2 className="sec-t">最新動態</h2>
        <a className="sec-more" href={`${import.meta.env.BASE_URL}news/`}>全部消息 →</a>
      </div>
      <ol className="fw-list">
        {items.map((a, i) => {
          const showDate = a.d !== lastDate;
          lastDate = a.d;
          return (
            <li key={`${a.s}|${a.d}|${i}`} className={`fw-item ${showDate ? "fw-newday" : ""}`}>
              <span className="fw-date">{showDate ? a.d.slice(5).replace("-", "/") : ""}</span>
              <a
                className="fw-body"
                href={`${import.meta.env.BASE_URL}player/${a.s}/`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
                  e.preventDefault();
                  onPlayer(a.s);
                }}
              >
                <span className={`fw-t ${a.q ? "fw-t-q" : ""}`}>{a.t}</span>
                {a.n && <span className="fw-n">{a.n}</span>}
                <span className="fw-src">{a.src}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// 每日戰報:只列當天有出賽的人,一人一列(原本 39 張卡片連沒出賽的也列)
function DailyTableBase({ rows, favorites, onView, onViewPerf }) {
  const played = rows.filter((r) => r.game);
  if (!played.length) return <p className="empty-note">這天沒有符合篩選條件的台將出賽</p>;
  return (
    <div className="table-scroll">
      <table className="fg-table daily-table">
        <thead>
          <tr><th className="fg-name">球員</th><th className="fg-lv">層級・球隊</th><th className="fg-opp">對手</th><th className="fg-line">成績</th><th>結果</th></tr>
        </thead>
        <tbody>
          {played.map(({ player: p, game: g }) => {
            const b = decisionBadge(g);
            return (
              <tr key={p.id} className={isHot(g) ? "fg-hot" : undefined}>
                <td className="fg-name">
                  {favorites.has(p.id) && <span className="fg-fav" title="我的最愛">★</span>}
                  <PlayerLink slug={p.slug} name={p.name} onView={onView} />
                </td>
                <td className="fg-lv">{lvTxt(p, g.level || p.level)}・{p.org}</td>
                <td className="fg-opp">{g.opponent || "—"}</td>
                <td className="fg-line">
                  <a
                    href={`${import.meta.env.BASE_URL}performance/${p.slug}/${g.date}/`}
                    onClick={(e) => { e.preventDefault(); onViewPerf(p.slug, g.date); }}
                  >{g.type === "pitching" ? pitchLine(g) : hitLine(g)}</a>
                </td>
                <td className="fg-res"><span className={`badge ${b.cls}`}>{b.text}</span><PostTag g={g} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const VIEW_H1 = {
  report: "台灣旅外球員數據｜旅美・旅日・旅韓即時戰報",
  latest: "最新表現・旅外台將亮點",
  stats: "旅外球員累積數據",
  honors: "旅外球員評比與榮譽",
};

export default function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [dateIdx, setDateIdx] = useState(0);
  const [leagueChip, setLeagueChip] = useState("全部");
  const [levelChip, setLevelChip] = useState("全部");
  const [roleChip, setRoleChip] = useState("全部");
  const [view, setView] = useState(viewFromPath); // report | latest | stats | map | honors
  const [latestLevel, setLatestLevel] = useState("全部");
  const [playerSlug, setPlayerSlug] = useState(() => slugFromPath());
  const [perf, setPerf] = useState(() => perfFromPath());
  const [alumniView, setAlumniView] = useState(() => isAlumniPath());
  const [alumni, setAlumni] = useState(null);   // null=未載入,[]=載過但沒有
  const [rail, setRail] = useState([]);        // 側欄輪播(build 時由 prerender 算好)
  const [spotlight, setSpotlight] = useState([]);  // 首頁焦點球星(同上,build 時算好)
  const [quotes, setQuotes] = useState([]);    // 官方推不出來、只能引用的消息
  const [prospects, setProspects] = useState(null); // 首頁「下一個旅外台將」(feed.json 帶的精簡版)
  const [contractSlugs, setContractSlugs] = useState([]); // 有合約頁的球員(feed.json)
  const [siteArts, setSiteArts] = useState([]); // 首頁下方主站專文(feed.json 帶的分組清單)
  const [txs, setTxs] = useState([]);          // MLB 官方異動(transactions.json)
  const [events, setEvents] = useState([]);    // 事件摘要索引(build 時由 prerender 產出)
  const [favorites, setFavorites] = useState(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("tw_favs") || "[]"));
    } catch {
      return new Set();
    }
  });
  const toggleFav = (id) =>
    setFavorites((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      try {
        localStorage.setItem("tw_favs", JSON.stringify([...next]));
      } catch {}
      return next;
    });
  const [todayOpen, setTodayOpen] = useState(() => {
    try {
      return localStorage.getItem("tw_today") !== "0";
    } catch {
      return true;
    }
  });
  const toggleToday = useCallback(() =>
    setTodayOpen((v) => {
      try {
        localStorage.setItem("tw_today", v ? "0" : "1");
      } catch {}
      return !v;
    }), []);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}data/players.json`)
      .then((r) => r.json())
      .then(setData)
      .catch(() => setError(true));
  }, []);

  // 消息是加值內容,抓不到就讓側欄少一塊,不該讓整個戰報掛掉
  useEffect(() => {
    for (const [file, set] of [["transactions.json", setTxs], ["events.json", setEvents]]) {
      fetch(`${import.meta.env.BASE_URL}data/${file}`)
        .then((r) => (r.ok ? r.json() : {}))
        .then((j) => set(j.items || j.events || []))
        .catch(() => set([]));
    }
    // feed.json 是 prerender 算好的精簡版(14KB),取代原本整份 news.json(222KB);
    // 文字也因此與靜態頁保證一致,不再兩邊各跑一次 buildFeed。
    fetch(`${import.meta.env.BASE_URL}data/feed.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((j) => { setRail(j.rail || []); setQuotes(j.quotes || []); setProspects(j.prospects || null); setContractSlugs(j.contracts || []); setSiteArts(j.articles || []); setSpotlight(j.spotlight || []); })
      .catch(() => { setRail([]); setQuotes([]); setProspects(null); setSiteArts([]); });
  }, []);


  // 瀏覽器上/下一頁時同步球員個人頁狀態
  useEffect(() => {
    const onPop = () => { setPlayerSlug(slugFromPath()); setPerf(perfFromPath()); setAlumniView(isAlumniPath()); setView(viewFromPath()); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const goPlayer = useCallback((slug) => {
    window.history.pushState({}, "", `${import.meta.env.BASE_URL}player/${slug}/`);
    setPerf(null);
    setAlumniView(false);
    setPlayerSlug(slug);
    window.scrollTo(0, 0);
  }, []);
  const goAlumni = useCallback(() => {
    window.history.pushState({}, "", `${import.meta.env.BASE_URL}alumni/`);
    setPerf(null);
    setPlayerSlug(null);
    setAlumniView(true);
    window.scrollTo(0, 0);
  }, []);
  const goPerf = useCallback((slug, date) => {
    window.history.pushState({}, "", `${import.meta.env.BASE_URL}performance/${slug}/${date}/`);
    setPlayerSlug(null);
    setPerf({ slug, date });
    window.scrollTo(0, 0);
  }, []);
  const goHome = useCallback(() => {
    window.history.pushState({}, "", import.meta.env.BASE_URL);
    setPerf(null);
    setPlayerSlug(null);
    setAlumniView(false);
  }, []);
  const goView = useCallback((v) => {
    if (v === "alumni") return goAlumni();
    // /news/ 是預渲染的純靜態頁(不掛 React),沒有對應的 SPA view,直接換頁
    if (v === "news" || v === "media") { window.location.href = `${import.meta.env.BASE_URL}${v}/`; return; }
    goHome();
    setView(v);
  }, [goAlumni, goHome]);
  const goLatest = useCallback(() => goView("latest"), [goView]);

  // alumni.json 只在真的需要時載入(索引頁,或 slug 不在現役名單 → 可能是前輩)
  const needAlumni = alumniView || (playerSlug && data && !data.players.some((x) => x.slug === playerSlug));
  useEffect(() => {
    if (!needAlumni || alumni !== null) return;
    let alive = true;
    fetch(`${import.meta.env.BASE_URL}data/alumni.json`)
      .then((r) => (r.ok ? r.json() : { players: [] }))
      .then((j) => alive && setAlumni(j.players || []))
      .catch(() => alive && setAlumni([]));
    return () => { alive = false; };
  }, [needAlumni, alumni]);

  const dates = useMemo(() => {
    if (!data) return [];
    const set = new Set();
    data.players.forEach((p) => p.game_logs.forEach((g) => set.add(g.date)));
    return [...set].sort().reverse();
  }, [data]);

  const currentDate = dates[dateIdx];
  // 休季時「今日」是假的 —— 預設選的是資料裡最後一個比賽日,不是今天。
  // data 在首次 render 時還是 null(非同步載入),這裡不能直接讀 .players
  const phase = seasonPhase(data ? data.players : []);

  const rows = useMemo(() => {
    if (!data || !currentDate) return [];
    return data.players
      .filter((p) => leagueChip === "全部" || playerLeague(p) === leagueChip)
      .filter((p) => matchLevel(levelChip, p.level))
      .filter((p) =>
        roleChip === "全部" ? true : roleChip === "投手" ? p.role === "pitcher" : p.role === "batter"
      )
      .map((p) => ({ player: p, game: p.game_logs.find((g) => g.date === currentDate) || null }))
      .sort((a, b) => {
        const fa = favorites.has(a.player.id);
        const fb = favorites.has(b.player.id);
        if (fa !== fb) return fa ? -1 : 1; // 最愛置頂
        const lr = levelRank(a.player) - levelRank(b.player);
        if (lr !== 0) return lr; // 依層級(大聯盟>日一軍>韓一軍>3A>2A>二軍>1A>新人)
        if (Boolean(b.game) !== Boolean(a.game)) return b.game ? 1 : -1; // 同層級:今日有出賽者優先
        if (a.game && b.game) {
          const sa = a.game.type === "pitching" && a.game.started ? 1 : 0;
          const sb = b.game.type === "pitching" && b.game.started ? 1 : 0;
          if (sa !== sb) return sb - sa;
        }
        return 0;
      });
  }, [data, currentDate, leagueChip, levelChip, roleChip, favorites]);

  // 下面這三個是為了讓子元件的 React.memo 真的擋得住而抽出來的:
  // 每次 render 都重建一個新物件/新 Set 的話,props 永遠「變了」,memo 等於沒加。
  // **位置很重要**:hook 必須在所有提前 return 之前。2026-12-07 第一版把它們留在
  // 原地(早退之後),上線前就炸了 React error #310(hooks 數量前後不一致)——
  // 所以 data 可能還是 null,要用 ?. 擋。
  const slugById = useMemo(() => {
    const m = {};
    (data?.players || []).forEach((p) => { m[p.id] = p.slug; });
    return m;
  }, [data]);
  // 側欄的深度專文清單:首頁下方的主站專文區塊要拿它去重
  const ctArts = useMemo(
    () => (data ? clutchArticleList(data.players, leagueChip) : []),
    [data, leagueChip]);
  const ctHidden = useMemo(() => new Set(ctArts.map((x) => x.url)), [ctArts]);

  if (error)
    return <div className="wrap"><p className="empty-note">資料載入失敗,請稍後再試。</p></div>;
  if (!data)
    return <div className="wrap"><p className="empty-note">載入中…</p></div>;

  if (perf) {
    const p = data.players.find((x) => x.slug === perf.slug);
    const g = p && (p.game_logs || []).find((x) => x.date === perf.date);
    if (p && g)
      return (
        <PerformanceDetail
          player={p}
          game={g}
          season={data.season}
          players={data.players}
          updatedAt={data.updated_at}
          onViewPerf={goPerf}
          onPlayer={goPlayer}
          onBack={goHome}
          onLatest={goLatest}
          onNav={goView}
        />
      );
    // 找不到對應表現 → 回球員頁或首頁
    if (p) { setPerf(null); setPlayerSlug(p.slug); }
  }

  if (alumniView) {
    if (alumni === null) return <div className="site"><div className="wrap page"><p className="empty-note">載入歷代球員資料…</p></div></div>;
    return <AlumniIndex alumni={alumni} updatedAt={data.updated_at} onView={goPlayer} onBack={goHome} onNav={goView} />;
  }

  if (playerSlug) {
    const p = data.players.find((x) => x.slug === playerSlug);
    if (!p) {
      // 現役名單沒有 → 可能是歷代球員(alumni.json 另外載)
      if (alumni === null) return <div className="site"><div className="wrap page"><p className="empty-note">載入中…</p></div></div>;
      const al = alumni.find((x) => x.slug === playerSlug);
      if (al)
        return <AlumniDetail player={al} alumni={alumni} updatedAt={data.updated_at} contractSlugs={contractSlugs} onView={goPlayer} onBack={goHome} onNav={goView} onIndex={goAlumni} />;
    }
    if (p)
      return (
        <PlayerDetail
          player={p}
          season={data.season}
          transactions={txs}
          quotes={quotes}
          events={events}
          players={data.players}
          updatedAt={data.updated_at}
          contractSlugs={contractSlugs}
          onView={goPlayer}
          onViewPerf={goPerf}
          onBack={goHome}
          onNav={goView}
        />
      );
    // 找不到對應球員(舊連結/錯字)→ 回首頁
  }

  const playedRows = rows.filter((r) => r.game);
  const playedCount = playedRows.length;
  const namesWhere = (fn) => playedRows.filter((r) => fn(r.game)).map((r) => r.player);
  const homers = namesWhere((g) => g.type === "hitting" && g.hr > 0);
  const wins = namesWhere((g) => g.win);
  const saves = namesWhere((g) => g.save);
  const nameLinks = (arr) =>
    arr.map((p, i) => (
      <React.Fragment key={p.id}>
        {i > 0 && "、"}
        <PlayerLink slug={p.slug} name={p.name} onView={goPlayer} />
      </React.Fragment>
    ));
  const byLeague = { 旅美: 0, 旅日: 0, 旅韓: 0 };
  playedRows.forEach((r) => (byLeague[playerLeague(r.player)] += 1));
  const inLeague = (lg) => leagueChip === "全部" || lg === leagueChip;
  const hlCount = homers.length + wins.length + saves.length;
  const movesCount = (data.moves || []).filter((m) => inLeague(moveLeague(m.league))).length;
  const teaser = [
    hlCount > 0 && `🔥${hlCount}`,
    movesCount > 0 && `↕${movesCount}`,
  ].filter(Boolean).join("　");

  const todayPanel = (
    <div className="today">
      <button className="today-toggle" onClick={toggleToday} aria-expanded={todayOpen}>
        <span className="today-h">{phase.over ? "最後比賽日" : "今日"}</span>
        {!todayOpen && teaser && <span className="today-teaser">{teaser}</span>}
        <span className="today-chev">{todayOpen ? "▾" : "▸"}</span>
      </button>
      {todayOpen && (leagueChip === "全部" || homers.length + wins.length + saves.length > 0 || playedCount === 0) && (
        <div className="daysum">
          {leagueChip === "全部" && (
            <span className="daysum-lg">🇺🇸 {byLeague.旅美}　🇯🇵 {byLeague.旅日}　🇰🇷 {byLeague.旅韓}</span>
          )}
          {playedCount === 0 ? (
            <span className="daysum-empty">{phase.over ? "該日無台將出賽" : "本日暫無台將出賽"}</span>
          ) : (
            (homers.length > 0 || wins.length > 0 || saves.length > 0) && (
              <span className="daysum-tags">
                {homers.length > 0 && <span className="dtag dtag-hr">🔥 {nameLinks(homers)}</span>}
                {wins.length > 0 && <span className="dtag dtag-w">✅ 勝 {nameLinks(wins)}</span>}
                {saves.length > 0 && <span className="dtag dtag-sv">🧤 {nameLinks(saves)}</span>}
              </span>
            )
          )}
        </div>
      )}
      {todayOpen && <MovesFeed moves={data.moves} leagueChip={leagueChip} slugById={slugById} onView={goPlayer} />}
    </div>
  );


  return (
    <div className="site">
      {/* alumni 有自己的網址與狀態,不能只 setView(那個 view 沒有對應畫面,會變空白);
          news/media 已經是真連結,不會走到這裡 */}
      <SiteHeader view={view} onNav={(v) => (v === "alumni" ? goAlumni() : setView(v))} />
      <div className="wrap page">

      {/* 每個 view 都要有自己的 H1。原本只有球員頁/表現頁/歷代頁有,首頁與
          累積數據/地圖/評比連一個標題都沒有 —— React 一掛載就把預渲染的 H1
          洗掉,會執行 JS 的爬蟲看到的首頁等於沒有 H1。
          report 的字串刻意與 prerender 的靜態首頁 H1 一致。 */}
      <h1 className="view-h1">{VIEW_H1[view] || VIEW_H1.report}</h1>

      <div className="chips" role="group" aria-label="聯盟篩選">
        {LEAGUE_CHIPS.map((c) => (
          <button
            key={c}
            className={`chip ${leagueChip === c ? "chip-on" : ""}`}
            onClick={() => {
              setLeagueChip(c);
              setLevelChip("全部");
            }}
          >
            {c}
          </button>
        ))}
      </div>
      {view !== "report" && (
        <>
      {view !== "honors" && view !== "latest" && LEVEL_CHIPS_BY_LEAGUE[leagueChip] && (
            <div className="chips" role="group" aria-label="層級篩選">
              {LEVEL_CHIPS_BY_LEAGUE[leagueChip].map((c) => (
                <button key={c} className={`chip ${levelChip === c ? "chip-on" : ""}`} onClick={() => setLevelChip(c)}>
                  {c === "AAA" ? "3A" : c === "AA" ? "2A" : c}
                </button>
              ))}
            </div>
          )}
          {view !== "honors" && view !== "latest" && (
            <div className="chips" role="group" aria-label="位置篩選">
              {ROLE_CHIPS.map((c) => (
                <button key={c} className={`chip ${roleChip === c ? "chip-on" : ""}`} onClick={() => setRoleChip(c)}>
                  {c}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {view === "latest" && (
        <LatestView players={data.players} leagueChip={leagueChip} levelFilter={latestLevel} setLevelFilter={setLatestLevel} onViewPerf={goPerf} onView={goPlayer} />
      )}

      {view === "report" && (
        <>
          <RosterLadder
            players={data.players}
            leagueChip={leagueChip}
            latestDate={dates[0]}
            seasonOver={phase.over}
            moves={data.moves}
            onView={goPlayer}
          />
          <Spotlight items={spotlight} leagueChip={leagueChip} onPlayer={goPlayer} onPerf={goPerf} />
          <NextWave prospects={prospects} />
          <div className="report-grid">
            <section className="main-col">
              <StartsPreview players={data.players} leagueChip={leagueChip} onView={goPlayer} />
              <div className="sec-head">
                <h2 className="sec-t">每日戰報</h2>
                <nav className="datebar datebar-inline" aria-label="日期切換">
                  <button
                    className="date-arrow"
                    onClick={() => setDateIdx((i) => Math.min(i + 1, dates.length - 1))}
                    disabled={dateIdx >= dates.length - 1}
                    aria-label="前一天"
                  >‹</button>
                  <div className="date-label">
                    <span className="date-main">{currentDate ? fmtDate(currentDate) : "—"}</span>
                    <span className="date-sub">{currentDate ? `${weekday(currentDate)}・${playedCount} 人出賽` : ""}</span>
                  </div>
                  <button
                    className="date-arrow"
                    onClick={() => setDateIdx((i) => Math.max(i - 1, 0))}
                    disabled={dateIdx === 0}
                    aria-label="後一天"
                  >›</button>
                </nav>
              </div>
              <details className="more-filters">
                <summary>更多篩選{levelChip !== "全部" || roleChip !== "全部" ? `（${[levelChip, roleChip].filter((x) => x !== "全部").join("・")}）` : ""}</summary>
                {LEVEL_CHIPS_BY_LEAGUE[leagueChip] && (
                  <div className="chips" role="group" aria-label="層級篩選">
                    {LEVEL_CHIPS_BY_LEAGUE[leagueChip].map((c) => (
                      <button key={c} className={`chip ${levelChip === c ? "chip-on" : ""}`} onClick={() => setLevelChip(c)}>
                        {c === "AAA" ? "3A" : c === "AA" ? "2A" : c}
                      </button>
                    ))}
                  </div>
                )}
                <div className="chips" role="group" aria-label="位置篩選">
                  {ROLE_CHIPS.map((c) => (
                    <button key={c} className={`chip ${roleChip === c ? "chip-on" : ""}`} onClick={() => setRoleChip(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              </details>
              <DailyTable rows={rows} favorites={favorites} onView={goPlayer} onViewPerf={goPerf} />
              <p className="fg-more">
                <a href={`${import.meta.env.BASE_URL}`} onClick={(e) => { e.preventDefault(); goView("stats"); window.scrollTo(0, 0); }}>
                  查看全部 {data.players.length} 位旅外球員的累積數據 →
                </a>
              </p>
              {/* 每日戰報表格之後、動態牆之前:主要數據看完的自然分界 */}
              <AdSlot />
              <FeedWall rail={rail} leagueChip={leagueChip} onPlayer={goPlayer} />
            </section>
            <aside className="side-col">
              {todayPanel}
              <ClutchArticles list={ctArts} />
            </aside>
          </div>
          {/* 主站專文放在首頁最下面:首頁的主角是本站的數據,導流區塊不該擠在資料前面。
              靜態版是 prerender.mjs 的 homeArticlesBlock(),兩邊文案要一致。 */}
          <HomeArticles groups={siteArts} hide={ctHidden} />
        </>
      )}
      {view === "stats" && (
        <StatsBoard
          players={data.players}
          leagueChip={leagueChip}
          levelChip={levelChip}
          roleChip={roleChip}
          season={data.season}
          onView={goPlayer}
        />
      )}
      {view === "honors" && <HonorsView players={data.players} leagueChip={leagueChip} onView={goPlayer} />}

      </div>
      <SiteFooter updatedAt={data.updated_at} />
    </div>
  );
}
