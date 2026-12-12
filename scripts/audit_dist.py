#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dist/ 完整性稽核:在 prerender 之後跑,把「頁面自己講不通」的地方抓出來。
============================================================================
為什麼需要這支:2026-10-21 起 npb.jp 整站逾時,季累積被空值覆蓋,12 位日職球員的
meta description 變成「2026 球季尚無出賽紀錄。最近一場出賽在 10月16日。近 5 場
投 5.1 局…」—— 同一段話自相矛盾,而那是 Google 直接拿去當搜尋摘要的句子。
**靜默壞了三天沒人發現**,是查 GSC 時看到「排第 3 名卻 0 點擊」才回推出來的。
抓取端已各自補上「抓不到就沿用既有資料」,這支是最後一道網:不論哪個聯盟、哪支
腳本出問題,只要渲染出來的頁面講不通就會在 Actions 執行摘要上示警。

只示警不中斷(exit 0)。中斷會讓部署停住、線上停留在舊版,那比有瑕疵更糟。

執行:python3 scripts/audit_dist.py [dist 目錄]
"""
import collections
import glob
import html
import json
import os
import re
import sys

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dist")
SITE = "https://players.clutchgtime.com/"

# team_zh.json 的「保留原文」:查不到通用中文譯名、刻意留英文的隊名。
# 稽核不該把這些報成「未翻譯」,否則示警永遠亮著,真的漏譯就看不見了。
_TZ_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "team_zh.json")
with open(_TZ_PATH, encoding="utf-8") as _f:
    KEEP_AS_IS = list(json.load(_f).get("保留原文") or [])
DESC_MAX = 170          # 超過就會被 Google 截斷
BAD_TOKENS = ["NaN", "undefined", "Infinity", "：。", "、。", "。。", "(null)"]

issues = collections.defaultdict(list)


def add(kind, detail):
    issues[kind].append(detail)


def meta(s, name):
    m = re.search(r'<meta name="%s" content="(.*?)"' % name, s, re.S)
    return html.unescape(m.group(1)) if m else ""


def title_of(s):
    m = re.search(r"<title>(.*?)</title>", s, re.S)
    return html.unescape(m.group(1)) if m else ""


def main():
    if not os.path.isdir(ROOT):
        print(f"找不到 {ROOT},跳過稽核")
        return 0

    pages = sorted(glob.glob(ROOT + "/**/index.html", recursive=True))
    titles = []
    stubs = set()
    for f in pages:
        url = "/" + os.path.relpath(f, ROOT).replace("index.html", "")
        s = open(f, encoding="utf-8").read()
        t, d = title_of(s), meta(s, "description")
        noindex = 'name="robots" content="noindex' in s

        # ⓪ 轉址殼。GitHub Pages 沒有伺服器轉址,根網址(/standings/、/mlb-leaders/、
        #    /npb-standings/)只能用 meta refresh + canonical 指到最新一季。這種頁
        #    本來就沒有 description、也刻意不被內鏈(入口是年份頁),拿一般頁的標準
        #    去量就會天天亮兩個誤報 —— 而常駐的誤報會讓人連真的示警一起略過,
        #    這支腳本的意義就沒了(同 KEEP_AS_IS 那段的理由)。
        #    改成只驗它該負責的事:轉址目標真的存在,且 canonical 指向同一個網址。
        #    這兩項壞掉是真的會死 —— 入口 404,或 canonical 把權重指到不存在的頁。
        mref = re.search(r'http-equiv="refresh"[^>]*content="[^"]*url=([^"\']+)"', s)
        if mref:
            tgt = mref.group(1)
            stubs.add(url)
            if not os.path.exists(os.path.join(ROOT, tgt.strip("/"), "index.html")):
                add("轉址殼指向不存在的頁面(入口直接 404)", f"{url} → {tgt}")
            mcan = re.search(r'<link rel="canonical" href="([^"]+)"', s)
            if not mcan or mcan.group(1) != SITE.rstrip("/") + tgt:
                add("轉址殼的 canonical 與轉址目標不一致",
                    f"{url} → {tgt},canonical={mcan.group(1) if mcan else '(無)'}")
            continue

        # ① 摘要自相矛盾 —— 這一類最嚴重,會原封不動出現在搜尋結果上
        if "尚無出賽紀錄" in d and "最近一場出賽" in d:
            add("摘要自相矛盾:說本季沒出賽,下一句又說最近一場出賽在某天", url)
        # ② 程式漏出來的空值
        for bad in BAD_TOKENS:
            if bad in d or bad in t:
                add(f"標題或摘要出現 {bad!r}", url)
        # ③ 缺 meta
        if not t:
            add("沒有 title", url)
        if not d:
            add("沒有 meta description", url)
        if d and len(d) > DESC_MAX:
            add(f"摘要超過 {DESC_MAX} 字(會被截斷)", f"{url} [{len(d)}]")
        # ④ 散文裡的極端率值 = 樣本太小(見 recap.js 的 thinSample);
        #    數據表格不算,所以只看摘要
        for m in re.finditer(r"防禦率 (\d+\.\d+)", d):
            if float(m.group(1)) > 25:
                add("摘要的防禦率 > 25(樣本過小的率值不該當摘要)", f"{url} {m.group(1)}")
        # ⑤ 標題第二段留著未翻譯的英文隊名。兩種要放過:
        #    7-ELEVEn 是中職官方隊名;team_zh.json 的「保留原文」是刻意不譯的
        #    (DeNA 在中文媒體本來就寫 DeNA,音譯反而沒人看得懂)。
        seg = t.split("｜")
        if len(seg) > 2 and re.search(r"[A-Za-z]{4}", seg[1]):
            rest = seg[1]
            for keep in ["7-ELEVEn"] + KEEP_AS_IS:
                rest = rest.replace(keep, "")
            if re.search(r"[A-Za-z]{4}", rest):
                add("標題第 2 段含未翻譯英文", f"{url} {seg[1]}")
        if not noindex:
            titles.append((t, url))

    # ⑥ 同名標題會互搶同一個查詢
    for t, n in collections.Counter(t for t, _ in titles if t).items():
        if n > 1:
            add("可索引頁的標題重複", f"{n} 頁:{t[:70]}")

    # ⑦ 站內死連結
    def exists(path):
        p = path.split("#")[0].split("?")[0]
        if p.endswith("/"):
            p += "index.html"
        return os.path.exists(os.path.join(ROOT, p.lstrip("/")))

    dead = collections.defaultdict(set)
    nlink = 0
    allhtml = sorted(glob.glob(ROOT + "/**/*.html", recursive=True))
    linked = set()
    for f in allhtml:
        s = open(f, encoding="utf-8").read()
        for m in re.finditer(r'(?:href|src)="(/[^"]*)"', s):
            u = m.group(1)
            if u.startswith("//"):
                continue
            nlink += 1
            if not exists(u):
                dead[u].add("/" + os.path.relpath(f, ROOT))
        for m in re.finditer(r'href="(/[^"#?]*)"', s):
            linked.add(m.group(1))
    for u, srcs in dead.items():
        add("站內死連結", f"{u} ← {len(srcs)} 頁引用,例 {sorted(srcs)[0]}")

    # ⑧ sitemap 與 robots 自相矛盾
    sm = set()
    for f in glob.glob(ROOT + "/sitemap-*.xml"):
        sm |= set(re.findall(r"<loc>(.*?)</loc>", open(f, encoding="utf-8").read()))
    for u in sorted(sm):
        p = u.replace(SITE, "/")
        f = os.path.join(ROOT, p.lstrip("/") + ("index.html" if p.endswith("/") else ""))
        if not os.path.exists(f):
            add("sitemap 收錄的網址檔案不存在(會 404)", u)
        elif 'name="robots" content="noindex' in open(f, encoding="utf-8").read():
            add("sitemap 收錄的網址卻標 noindex(自相矛盾)", u)

    # ⑨ 球探報告散文裡引用的 20-80 評分,要跟 grades.json 對得上。
    #    2026-11-26 的教訓:費爾柴德與龍恩兩份報告的數字全來自「同一個 key 被後面的
    #    split 覆蓋」那個 bug(aab1031 修)。資料修好後 fetch_grades.py 會自動重算,
    #    **但散文是當時抄下來的快照,不會跟著修** —— 龍恩那份甚至還據此宣告
    #    「選球 75 分是全站最高」(重算後是 55,全站最高其實是柯敬賢的 65)。
    #    這種句子最難用眼睛抓,因為它讀起來永遠合理。
    #    判準刻意寬鬆:一份報告可以同時談同一人多個層級(莊陳仲敖那份就寫了 2A 與 3A),
    #    所以只要該球員該季「任一層級」有這個分數就放過;對不上才報。
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                               "scouting.json"), encoding="utf-8") as fh:
            _rp = json.load(fh).get("reports") or []
        with open(os.path.join(ROOT, "data", "grades.json"), encoding="utf-8") as fh:
            _gr = json.load(fh)
        _ids = {}
        for _fn in ("players.json", "alumni.json"):
            try:
                with open(os.path.join(ROOT, "data", _fn), encoding="utf-8") as fh:
                    for _p in json.load(fh)["players"]:
                        _ids[_p["slug"]] = str(_p["id"])
            except Exception:
                pass
        TOOLS = ("打擊", "力量", "選球", "接觸", "三振", "控球", "壓制", "被長打", "整體")
        for _r in _rp:
            _pid = _ids.get(_r.get("slug"))
            _byyear = _gr.get(_pid) or {}
            _ok = set()
            for _lvs in _byyear.get(str(_r.get("season")), {}).values():
                for _k, _v in (_lvs.get("grades") or {}).items():
                    _ok.add((_k, _v))
            if not _ok:
                continue          # 沒有算出評分的球員(樣本不足),這份報告不比
            _txt = _r.get("verdict", "") + " " + " ".join(_r.get("body") or [])
            # **歸屬判斷**:同一句話裡的「控球 55」可能是本站算的,也可能是 BA 或
            # Pipeline 給的 —— 報告現在常常把兩套尺並排比較(那正是這個站的賣點),
            # 一律當成本站評分會報一堆假警報。規則:往前找最近一次出現的「本站」或
            # 某家機構名,誰近算誰的;機構的就跳過(那本來就該跟 grades.json 不一樣)。
            # 代價是:本站評分如果寫在機構名後面,就查不到。所以散文請維持
            # 「本站依…算出來的是 X」這種明講主詞的寫法 —— 這條規則抓的就是那種句子。
            _ORGS = ("Baseball America", "MLB Pipeline", "FanGraphs", "Prospects Live",
                     "Baseball Prospectus", "Just Baseball", "BA ")
            for _m in re.finditer(r"(%s)\s*(?:評分)?\s*(\d{2})\s*分?" % "|".join(TOOLS), _txt):
                _tool, _val = _m.group(1), int(_m.group(2))
                _before = _txt[:_m.start()]
                _mine, _ext = _before.rfind("本站"), max(_before.rfind(o) for o in _ORGS)
                if _ext > _mine:
                    continue      # 這個數字是外部機構給的,不該拿 grades.json 對
                if 20 <= _val <= 80 and _val % 5 == 0 and (_tool, _val) not in _ok:
                    add("球探報告的評分與 grades.json 對不上(資料修好了但散文沒跟著改)",
                        f"/scouting/{_r['id']}/ 寫「{_tool} {_val}」,實際 "
                        + "、".join(f"{k} {v}" for k, v in sorted(_ok) if k == _tool) or "(無該項)")
    except FileNotFoundError:
        pass

    # ⑩ 孤島:可索引但站內沒有任何連結指到它。2026-10 的對照實驗結論是
    #    「只放 sitemap 不會被爬,要有內鏈」,所以孤島等於不會被收錄。
    for f in pages:
        s = open(f, encoding="utf-8").read()
        if 'name="robots" content="noindex' in s:
            continue
        p = "/" + os.path.relpath(f, ROOT).replace("index.html", "")
        # 轉址殼不是落地頁,沒有內鏈是刻意的(見上面 ⓪)
        if p != "/" and p not in linked and p not in stubs:
            add("可索引頁但站內無任何連結(孤島,不會被爬到)", p)

    # ---- 輸出 ----
    print(f"dist 稽核:{len(pages)} 頁(含 {len(stubs)} 個轉址殼)、"
          f"{nlink} 個站內連結、{len(sm)} 個 sitemap 網址")
    if not issues:
        print("  沒有發現問題 ✓")
        return 0
    for kind in sorted(issues, key=lambda k: -len(issues[k])):
        v = issues[kind]
        print(f"  ■ {kind}:{len(v)}")
        for x in v[:6]:
            print(f"     {x}")
        if len(v) > 6:
            print(f"     …另 {len(v) - 6} 筆")
        # ::warning:: 會出現在 Actions 的執行摘要上 —— 埋在日誌裡的訊息沒有用
        print(f"::warning title=dist 稽核::{kind}:{len(v)} 筆(例:{v[0]})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
