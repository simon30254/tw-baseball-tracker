/**
 * 首頁「焦點球星」的選人邏輯。
 * ============================================================================
 * 要解決的問題:首頁原本有「最新動態」(純文字新聞列表)與「每日戰報」(當天出賽表格),
 * 但沒有一個區塊回答「現在最該看誰」—— 表現好的人藏在表格某一列,有消息的人藏在
 * 文字列表某一行,讀者得自己把兩邊對起來。
 *
 * **選人是混合制**:自動排序 + 人工置頂(scripts/spotlight.json)。理由:
 *  ① 純自動在休賽季會空掉。12 月全站只有一位在冬盟出賽的球員,逐場資料整季不動,
 *    「表現好」沒有素材 —— 但消息面(入札、封館、換約)正好是最熱的時候,所以評分
 *    必須同時吃表現與消息,兩者都算分,哪邊有料就讓哪邊浮上來。
 *  ② 純自動會選出你不想放的人。一則順帶提到名字的報導就能讓人上榜,而你沒有蓋掉
 *    它的辦法。所以留 pin/mute 兩個人工開關。
 *  ③ 純人工會過期。這個站已經有一堆要人維護的檔案,再加一個每天要改的只會爛掉 ——
 *    所以 pin **一律要帶 until 日期**,過期就自動掉出去、讓自動名單補上來。
 *    這條規矩跟 npb_roster.json 的「註記一定要帶日期」是同一個教訓。
 *
 * **理由那一行絕不自動寫成文章**。每張卡的 why 只有三種來源,全部是既有事實:
 *  - 表現 → gameLine() 算出來的本站逐場數據(「2 局・1 安・失 0 分・3K」)
 *  - 異動 → 官方異動紀錄或本站層級判定的原句
 *  - 媒體 → 直接把標題放進引號並標出處,與 rail 現行做法一致
 * 不把幾則報導「整合」成一句自己的話 —— 那就是 draft_events.py 開頭警告的
 * scaled content abuse。要寫成敘述,就去 events.json 由人寫。
 *
 * 這支只做純計算,不碰檔案。prerender.mjs 在 build 時呼叫一次、把結果寫進
 * dist/data/feed.json,SPA 只負責畫 —— 與 rail 同一條路,避免兩邊各算一次又走鐘
 * (writeFeedJson 的註解記過那次)。
 */
import { gameBadge, gameLine, ipToOuts } from "./recap.js";

const DAY = 86400000;
const dnum = (d) => Date.parse(`${d}T00:00:00Z`);

/** 一場比賽值多少分。與 App 的 isHot() 不同:isHot 是「要不要標亮點」的是非題,
 *  這裡要的是排序用的高低,所以同樣是亮點也得分出輕重(開轟 > 三安打)。 */
export function gameScore(g) {
  if (!g) return 0;
  let s = 0;
  if (g.type === "pitching") {
    const outs = ipToOuts(g.ip);
    const er = g.er ?? g.r ?? 0;
    if (g.win) s += 3.5;
    if (g.save) s += 3;
    if (g.hold) s += 2;
    if (g.started && outs >= 18 && er <= 3) s += 3;     // 優質先發
    if ((g.so ?? 0) >= 7) s += 2;
    else if ((g.so ?? 0) >= 5) s += 1;
    if (outs >= 3 && er === 0) s += 1.5;                // 無失分
    if (g.loss) s -= 1;
    // 中繼投手的下限。台灣旅日投手幾乎全是中繼,投一局拿不到勝敗也不是救援,
    // 但一局三振三人無失分就是完美的一局 —— 不給分的話旅日整季上不了榜。
    if (!g.started && outs >= 3 && er === 0 && (g.so ?? 0) >= 2) s += 1;
  } else {
    s += (g.hr ?? 0) * 2.5;
    if ((g.h ?? 0) >= 3) s += 2;
    else if ((g.h ?? 0) >= 2) s += 1;
    if ((g.rbi ?? 0) >= 3) s += 1.5;
    else if ((g.rbi ?? 0) >= 2) s += 0.7;
    if ((g.sb ?? 0) >= 1) s += 0.6;
  }
  return Math.max(0, s);
}

/** 官方異動 > 本站推定。官方那句有日期、有簽名;本站判定是我們自己從出賽層級推的。 */
function factScore(facts) {
  if (!facts || !facts.length) return 0;
  return facts.some((f) => /官方/.test(f.src || "")) ? 6 : 4;
}

/**
 * @param {object}   o
 * @param {Array}    o.feed       buildFeed() 的回傳(依日期分群)
 * @param {Array}    o.players    players.json 的 players
 * @param {object}   o.config     scripts/spotlight.json 的內容({ pin, mute })
 * @param {Array}    o.events     scripts/events.json 的 events(本站自己寫的事件摘要)
 * @param {string}   o.today      YYYY-MM-DD,用來判斷 pin 是否過期與計算時間衰減
 * @param {number}   o.limit      最多幾張卡
 * @param {number}   o.days       只看最近幾天的素材
 * @returns {Array} 卡片陣列,已排序;每張卡自帶 lg 供前端依聯盟篩選
 */
export function pickSpotlight({ feed = [], players = [], events = [], config = {}, today, limit = 4, days = 21 } = {}) {
  const now = today || new Date().toISOString().slice(0, 10);
  const bySlug = new Map(players.map((p) => [p.slug, p]));
  const mute = new Set(config.mute || []);
  const cards = [];

  // ---- ① 人工置頂。過期的直接不要,而且不留痕跡 —— 留著一張寫著兩週前的卡
  //      比沒有這個區塊更糟(那是這個站最常犯的錯:資料停住了但頁面看不出來)。
  for (const pin of config.pin || []) {
    if (!pin || !pin.why) continue;
    if (!pin.until || pin.until < now) continue;        // 沒帶日期 = 不生效
    const p = pin.slug ? bySlug.get(pin.slug) : null;
    cards.push({
      slug: pin.slug || null,
      name: pin.name || (p ? p.name : ""),
      meta: pin.meta || (p ? `${p.org}・${p.level}` : ""),
      why: pin.why,
      src: pin.src || "",
      date: pin.date || "",
      kind: "pin",
      lg: pin.lg || (p ? p.league : ""),
      href: pin.href || (pin.slug ? `player/${pin.slug}/` : ""),
    });
  }
  const pinned = new Set(cards.map((c) => c.slug).filter(Boolean));

  // ---- ② 自動排序。一人只留分數最高的那一則。
  const best = new Map();
  const bump = (p, score, card) => {
    const prev = best.get(p.slug);
    if (prev && prev.score >= score) return;
    best.set(p.slug, { score, card });
  };

  // ②-a 本站的事件摘要。這是站上唯一由人讀過各家報導後寫成的東西,可信度與資訊量
  //      都在媒體標題之上,所以分數給得比官方異動還高。
  //      buildFeed 不會從 events 產出條目(它只拿 events 去抑制媒體標題),所以這裡
  //      自己掃一遍 —— 少了這段,12 月整個休賽季最重要的幾條都不會出現在焦點裡。
  //      標題是我們自己寫的,直接當 why 沒有引用問題。
  //      兩條規矩是實測逼出來的。第一版把事件標到的每位球員都給一張卡,結果 2026-12-02
  //      首頁四張卡有三張是同一則「大聯盟封館」—— 那是聯盟層級的新聞,不是某個人的焦點。
  //        ① **一則事件只出一張卡,而且只給主角**。events.json 的 players 第一個就是主角
  //           (鄭宗哲遭 DFA 那則第一個是鄭宗哲、李灝宇第二個),這個慣例本來就在。
  //        ② **按標到幾個人打折**(除以 √人數)。標 5 個人的是聯盟新聞,標 1-2 個人的才是
  //           球員新聞;不打折的話封館那種大事會把每個人自己的消息都壓下去 ——
  //           李灝宇原本拿到的卡是「封館開始」,而不是他自己那則「老虎的二壘空了」。
  const byId = new Map(players.map((p) => [String(p.id), p]));
  const usedEvent = new Set();
  for (const ev of events || []) {
    if (!ev || !ev.id || !ev.title) continue;
    const at = ev.updated && ev.updated > ev.date ? ev.updated : ev.date;
    const age = Math.max(0, Math.round((dnum(now) - dnum(at)) / DAY));
    if (age > days) continue;
    const tagged = (ev.players || []).map((x) => byId.get(String(x))).filter((p) => p && p.slug);
    if (!tagged.length) continue;                       // 沒有球員頁的事件靠 pin,不自動上
    // 主角被 pin 或 mute 掉就讓給下一位,但整則事件仍然只出一張卡
    const lead = tagged.find((p) => !pinned.has(p.slug) && !mute.has(p.slug));
    if (!lead || usedEvent.has(ev.id)) continue;
    usedEvent.add(ev.id);
    bump(lead, (7 / Math.sqrt(tagged.length)) * Math.pow(0.86, age), {
      slug: lead.slug,
      name: lead.name,
      meta: [lead.org, lead.level].filter(Boolean).join("・"),
      why: ev.title,
      src: "本站事件摘要",
      date: ev.date,
      kind: "event",
      lg: lead.league,
      href: `news/${ev.id}/`,
      sub: "",
    });
  }

  for (const day of feed) {
    for (const e of day.entries) {
      const p = bySlug.get(e.player.slug) || e.player;
      if (!p || !p.slug) continue;
      if (pinned.has(p.slug) || mute.has(p.slug)) continue;
      const age = Math.max(0, Math.round((dnum(now) - dnum(e.date)) / DAY));
      if (age > days) continue;
      // 分數的量級是刻意排的,照「這件事有多少是我們自己查出來的」排序:
      //   本站事件摘要 7(人讀過各家後寫的)> 官方異動 6 > 單場亮點 2–8(看內容)
      //   > 本站層級判定 4 > 媒體標題 1.5–3。
      // 媒體標題壓在最下面是有理由的:會引用別人的標題,正是因為我們自己推不出事實。
      // 原本給到 2+others×0.4(上限 4.0),結果 2026-12-02 一則中央社的球季回顧專訪
      // 就把黃錦豪的冬盟事件(3.83)擠掉了 —— 那不該發生。
      const raw = factScore(e.facts) + gameScore(e.game)
        + (e.quote ? 1.5 + Math.min(e.others || 0, 5) * 0.3 : 0);
      if (raw <= 0) continue;
      const score = raw * Math.pow(0.86, age);          // 七天前約剩三分之一
      const prev = best.get(p.slug);
      if (prev && prev.score >= score) continue;

      // why 的來源,一律是既有事實 —— 不自己寫敘述(見檔頭)
      let why = "";
      let src = "";
      let kind = "news";
      if (e.facts && e.facts.length) {
        why = e.facts[0].text;
        src = e.facts[0].src || "";
        kind = "move";
      } else if (e.game) {
        const b = gameBadge(e.game);
        why = [b, gameLine(e.game)].filter(Boolean).join("　");
        src = "本站逐場紀錄";
        kind = "perf";
      } else if (e.quote) {
        why = `「${e.quote.title}」`;
        src = e.quote.source ? `據《${e.quote.source}》報導` : "媒體報導";
      }
      if (!why) continue;
      bump(p, score, {
        slug: p.slug,
        name: p.name,
        meta: [p.org, p.level].filter(Boolean).join("・"),
        why,
        src,
        date: e.date,
        kind,
        lg: p.league,
        // 表現卡連到那一場的表現頁,其餘連球員頁
        href: kind === "perf" && e.game
          ? `performance/${p.slug}/${e.game.date}/`
          : `player/${p.slug}/`,
        // 表現卡額外帶一行球季/近況,讓「這一場好」與「整季如何」分得開
        sub: kind === "perf" ? (e.recentForm || e.seasonLine || "") : "",
      });
    }
  }

  const auto = [...best.values()].sort((a, b) => b.score - a.score).map((x) => x.card);
  return [...cards, ...auto].slice(0, limit);
}
