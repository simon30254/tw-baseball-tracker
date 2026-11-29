"""
旅美台灣球員資料抓取腳本
=========================
資料來源:MLB Stats API (statsapi.mlb.com,官方免費、無需金鑰)

流程:
1. 掃描 MLB + 小聯盟各層級 (AAA/AA/High-A/Single-A/Rookie) 的球員名單,
   用 birthCountry 自動找出台灣球員 —— 不用手動維護名單
2. 逐一抓取每位球員的球季累積數據 + 逐場 game log
3. 輸出 public/data/players.json 給前端使用

執行: python3 scripts/fetch_data.py
"""

import json
import re
import time
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

HAND = {"R": "右", "L": "左", "S": "兩"}
POS_ZH = {
    "P": "投手", "C": "捕手", "1B": "一壘手", "2B": "二壘手", "3B": "三壘手",
    "SS": "游擊手", "LF": "外野手", "CF": "外野手", "RF": "外野手", "OF": "外野手",
    "DH": "指定打擊", "IF": "內野手", "TWP": "二刀流",
}


def height_cm(h):
    m = re.match(r"(\d+)'\s*(\d+)", h or "")
    return round((int(m.group(1)) * 12 + int(m.group(2))) * 2.54) if m else None


def weight_kg(w):
    try:
        return round(int(w) * 0.4536)
    except (ValueError, TypeError):
        return None

API = "https://statsapi.mlb.com/api/v1"
SEASON = datetime.now().year

# sportId 對應層級
SPORTS = {
    1: "MLB",
    11: "AAA",
    12: "AA",
    13: "High-A",
    14: "A",
    16: "Rookie",
}

TAIWAN_LABELS = {"Taiwan", "Chinese Taipei", "Taiwan, Republic of China"}

ROOT = Path(__file__).resolve().parent.parent
NAME_MAP_PATH = ROOT / "scripts" / "name_map.json"
HERITAGE_PATH = ROOT / "scripts" / "heritage_roster.json"
OUTPUT_PATH = ROOT / "public" / "data" / "mlb.json"

# 台裔球員(海外出生、有台灣血統;birthCountry 非 Taiwan 需靠名冊強制納入)
_heritage_raw = json.loads(HERITAGE_PATH.read_text(encoding="utf-8")) if HERITAGE_PATH.exists() else {}
HERITAGE = {k: v for k, v in _heritage_raw.items() if not k.startswith("_")}
HERITAGE_IDS = {int(k) for k in HERITAGE}


def get(url: str):
    """帶重試的 GET,回傳 JSON。"""
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "tw-baseball-tracker"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode())
        except Exception as e:
            if attempt == 2:
                print(f"  [WARN] 放棄請求 {url}: {e}")
                return None
            time.sleep(2 * (attempt + 1))


def discover_taiwanese_players():
    """掃描各層級球員名單,找出台灣球員。回傳 {player_id: info}。"""
    players = {}
    for sport_id, level in SPORTS.items():
        print(f"掃描 {level} (sportId={sport_id}) ...")
        data = get(f"{API}/sports/{sport_id}/players?season={SEASON}")
        if not data:
            continue
        for p in data.get("people", []):
            if p.get("birthCountry") in TAIWAN_LABELS or p["id"] in HERITAGE_IDS:
                pid = p["id"]
                # 同一人可能出現在多個層級名單,以最高層級為準(sportId 小 = 層級高)
                if pid in players and players[pid]["sport_id"] <= sport_id:
                    continue
                pos = (p.get("primaryPosition") or {}).get("abbreviation", "")
                players[pid] = {
                    "id": pid,
                    "name_en": p.get("fullName", ""),
                    "heritage": pid in HERITAGE_IDS,
                    "sport_id": sport_id,
                    "level": level,
                    "position": pos,
                    "position_type": (p.get("primaryPosition") or {}).get("type", ""),
                    "team_id": (p.get("currentTeam") or {}).get("id"),
                    "active": p.get("active", True),
                    "bio": {
                        "age": p.get("currentAge"),
                        "pos_zh": POS_ZH.get(pos, ""),
                        "throws": HAND.get((p.get("pitchHand") or {}).get("code"), ""),
                        "bats": HAND.get((p.get("batSide") or {}).get("code"), ""),
                        "ht": height_cm(p.get("height")),
                        "wt": weight_kg(p.get("weight")),
                        # 生日:結構化資料拿它當實體辨識用(currentAge 每年會漂)。
                        # 同一包回應裡本來就有,不用多打 API。
                        # birthCity 刻意不收 —— 官方對台灣球員的拼法亂七八糟
                        # (Taoyuen / Hwa-Lian / Taitong City / Taifung / 'Taiwan City'),
                        # 要中文化只能自己音譯,違反「查不到就別加」。
                        "birth": p.get("birthDate"),
                        "debut": p.get("mlbDebutDate"),  # 大聯盟初登場日
                    },
                }
        time.sleep(0.3)
    # 整季沒出賽的現役(受傷、被交易後沒上場:沈家羲 2025 水手 1A → 2026 天使未出賽)
    # 不會出現在本季的 sports/{id}/players,原本會整個從站上消失。補掃上一季,
    # 只收「官方仍標 active、且目前球隊屬於上面這幾個層級」的人(獨立聯盟、已退休的不收)
    for sport_id in SPORTS:
        data = get(f"{API}/sports/{sport_id}/players?season={SEASON - 1}")
        for p in (data or {}).get("people", []):
            if p["id"] in players or not (p.get("birthCountry") in TAIWAN_LABELS or p["id"] in HERITAGE_IDS):
                continue
            info = (get(f"{API}/people/{p['id']}?hydrate=currentTeam") or {}).get("people", [{}])[0]
            team = info.get("currentTeam") or {}
            if not info.get("active") or not team.get("id"):
                continue
            t = ((get(f"{API}/teams/{team['id']}") or {}).get("teams") or [{}])[0]
            cur_sport = (t.get("sport") or {}).get("id")
            if cur_sport not in SPORTS:
                continue
            pos = (info.get("primaryPosition") or {}).get("abbreviation", "")
            players[p["id"]] = {
                "id": p["id"], "name_en": info.get("fullName", ""), "heritage": p["id"] in HERITAGE_IDS,
                "sport_id": cur_sport, "level": SPORTS[cur_sport], "position": pos,
                "position_type": (info.get("primaryPosition") or {}).get("type", ""),
                "team_id": team["id"], "active": True,
                "bio": {
                    "age": info.get("currentAge"), "pos_zh": POS_ZH.get(pos, ""),
                    "throws": HAND.get((info.get("pitchHand") or {}).get("code"), ""),
                    "bats": HAND.get((info.get("batSide") or {}).get("code"), ""),
                    "ht": height_cm(info.get("height")), "wt": weight_kg(info.get("weight")),
                    "birth": info.get("birthDate"),
                    "debut": info.get("mlbDebutDate"),
                },
            }
            print(f"  本季未出賽但仍在職:{info.get('fullName')}({t.get('name')})")
            time.sleep(0.15)
        time.sleep(0.3)
    print(f"共找到 {len(players)} 位台灣球員")
    return players


def offseason_status(player_ids):
    """休賽季的身分狀態(自由球員、讓渡中)。回傳 {player_id: (status, note)}。

    傷兵狀態讀得到是因為人還在球隊名單上(fetch_roster_status);**被 DFA 或宣告自由
    球員的人不在任何名單上,那條路看不到他**,官方的 currentTeam 也還停在最後一隊。
    2026-11-29 的狀況:費爾柴德 11/02 宣告自由球員、站上仍寫「水手」,鄭宗哲 11/27
    遭老虎 DFA、站上連隊伍都還是紅襪。休賽季這種狀態就是那個人最重要的資訊,
    不能只靠「最近沒出賽」帶過。

    判斷方式刻意簡單:看那個人**最後一筆**官方異動是什麼。中間被 DFA、之後又被
    指定下放或交易走的人,最後一筆不是 DFA,就不會被標。
    """
    today = datetime.now(timezone.utc).date()
    start = (today - timedelta(days=150)).isoformat()
    data = get(f"{API}/transactions?startDate={start}&endDate={today.isoformat()}")
    if not data:
        return {}
    last = {}
    for t in data.get("transactions", []):
        pid = (t.get("person") or {}).get("id")
        if pid not in player_ids or not t.get("date"):
            continue
        cur = last.get(pid)
        if not cur or t["date"] >= cur["date"]:
            last[pid] = t
    # typeCode:DFA = Declared Free Agency(宣告自由球員)、DES = Designated for
    # Assignment(指定讓渡)、REL = Released(釋出)。**DFA 這個代碼不是「指定讓渡」**,
    # 官方把指定讓渡放在 DES —— 兩個很容易看反。
    LABEL = {"DFA": ("自由球員", "宣告自由球員"), "REL": ("自由球員", "遭球團釋出"),
             "DES": ("讓渡中", "遭指定讓渡（DFA）")}
    out = {}
    for pid, t in last.items():
        hit = LABEL.get(t.get("typeCode"))
        if hit:
            out[pid] = (hit[0], f"{t['date']} {hit[1]}")
    return out


def fetch_team_info(team_id):
    """取得球隊名稱與所屬母隊 (小聯盟球隊會有 parentOrgName)。"""
    if not team_id:
        return {"team": "", "org": ""}
    data = get(f"{API}/teams/{team_id}")
    if not data or not data.get("teams"):
        return {"team": "", "org": ""}
    t = data["teams"][0]
    return {
        "team": t.get("name", ""),
        "org": t.get("parentOrgName", "") or t.get("name", ""),
    }


IL_NOTE = {"D7": "7日IL", "D10": "10日IL", "D15": "15日IL", "D60": "60日IL", "ILF": "整季報銷"}


def fetch_roster_status(team_id):
    """回傳 {player_id: (status, note)}。僅傷兵/復健球員有值。"""
    out = {}
    if not team_id:
        return out
    data = get(f"{API}/teams/{team_id}/roster?rosterType=fullRoster")
    if not data:
        return out
    for e in data.get("roster", []):
        s = e.get("status", {})
        desc, code = s.get("description", ""), s.get("code", "")
        pid = (e.get("person") or {}).get("id")
        if "Injured" in desc:
            out[pid] = ("傷兵", IL_NOTE.get(code, "傷兵名單"))
        elif code == "RA" or "Rehab" in desc:
            out[pid] = ("傷兵", "復健中")
    return out


def fetch_upcoming_starts(pitcher_ids):
    """抓未來 2-3 天賽程,找出我方投手擔任先發預告的下一場。回傳 {pid: {game_time, opp, home}}。"""
    now = datetime.now(timezone.utc)
    start = now.date().isoformat()
    end = (now.date() + timedelta(days=2)).isoformat()
    starts = {}
    for sport_id in SPORTS:
        data = get(f"{API}/schedule?sportId={sport_id}&startDate={start}&endDate={end}"
                   f"&hydrate=probablePitcher,team")
        time.sleep(0.2)
        if not data:
            continue
        for day in data.get("dates", []):
            for g in day.get("games", []):
                gd = g.get("gameDate")
                if not gd:
                    continue
                try:
                    if datetime.fromisoformat(gd.replace("Z", "+00:00")) < now - timedelta(hours=3):
                        continue  # 已開打/過去的略過
                except ValueError:
                    pass
                for side, other in (("home", "away"), ("away", "home")):
                    pp = g["teams"][side].get("probablePitcher") or {}
                    pid = pp.get("id")
                    if pid in pitcher_ids and (pid not in starts or gd < starts[pid]["game_time"]):
                        starts[pid] = {
                            "game_time": gd,
                            "opp": (g["teams"][other].get("team") or {}).get("name", ""),
                            "home": side == "home",
                        }
    return starts


# 季後賽輪次:gameLog 只說是季後賽(gameType=P),第幾輪要用 gamePk 查賽程的 seriesDescription
_ROUND_ZH = [("World Series", "世界大賽"), ("Championship Series", "聯盟冠軍賽"),
             ("Division Series", "分區系列賽"), ("Wild Card", "外卡系列賽"),
             ("Semifinal", "準決賽"), ("Final", "冠軍賽"), ("Championship", "冠軍賽")]
_round_cache = {}


def post_round(pk):
    """gamePk → ("國聯外卡系列賽", 第幾戰)。查不到回 (None, None),不擋。"""
    if not pk:
        return None, None
    if pk not in _round_cache:
        g = {}
        data = get(f"{API}/schedule?gamePk={pk}")
        try:
            g = data["dates"][0]["games"][0]
        except (TypeError, KeyError, IndexError):
            pass
        desc = g.get("seriesDescription") or ""
        zh = next((z for k, z in _ROUND_ZH if k in desc), None)
        if zh and desc.startswith(("AL ", "NL ")):
            zh = ("美聯" if desc.startswith("AL ") else "國聯") + zh.replace("聯盟冠軍賽", "冠軍賽")
        _round_cache[pk] = (zh or desc or None, g.get("seriesGameNumber"))
    return _round_cache[pk]


def parse_game_log(splits, group, post=False):
    """把 API 的 game log split 轉成前端要的精簡格式。post=季後賽。"""
    games = []
    for s in splits:
        stat = s.get("stat", {})
        base = {
            "date": s.get("date", ""),
            "level": (s.get("sport") or {}).get("abbreviation", ""),
            "opponent": (s.get("opponent") or {}).get("name", ""),
            "is_home": s.get("isHome", None),
            **({"post": True, "pk": (s.get("game") or {}).get("gamePk")} if post else {}),
        }
        if group == "pitching":
            base.update({
                "type": "pitching",
                "ip": stat.get("inningsPitched", "0"),
                "h": stat.get("hits", 0),
                "r": stat.get("runs", 0),
                "er": stat.get("earnedRuns", 0),
                "bb": stat.get("baseOnBalls", 0),
                "so": stat.get("strikeOuts", 0),
                "hr": stat.get("homeRuns", 0),
                "started": stat.get("gamesStarted", 0) > 0,
                "win": stat.get("wins", 0) > 0,
                "loss": stat.get("losses", 0) > 0,
                "save": stat.get("saves", 0) > 0,
                "hold": stat.get("holds", 0) > 0,
            })
        else:
            base.update({
                "type": "hitting",
                "ab": stat.get("atBats", 0),
                "h": stat.get("hits", 0),
                "hr": stat.get("homeRuns", 0),
                "rbi": stat.get("rbi", 0),
                "r": stat.get("runs", 0),
                "bb": stat.get("baseOnBalls", 0),
                "so": stat.get("strikeOuts", 0),
                "sb": stat.get("stolenBases", 0),
                "avg": stat.get("avg", ""),
            })
        games.append(base)
    return games


def season_stat_dict(stat, is_pitcher):
    """把 API 的 season split 轉成前端要的累積數據 dict。"""
    if is_pitcher:
        return {
            "g": stat.get("gamesPlayed", 0),
            "gs": stat.get("gamesStarted", 0),
            "w": stat.get("wins", 0),
            "l": stat.get("losses", 0),
            "sv": stat.get("saves", 0),
            # 季累積的中繼成功。逐場 game_logs 只留最近 60 場,拿它加總會低估,
            # 所以季累積一定要走 API 自己的 holds 欄(sportId 11-14 都有給)。
            "hld": stat.get("holds", 0),
            "ip": stat.get("inningsPitched", "0"),
            "h": stat.get("hits", 0),
            "hr": stat.get("homeRuns", 0),
            "so": stat.get("strikeOuts", 0),
            "bb": stat.get("baseOnBalls", 0),
            "tbf": stat.get("battersFaced", 0),
            "era": stat.get("era", ""),
            "whip": stat.get("whip", ""),
        }
    return {
        "g": stat.get("gamesPlayed", 0),
        "pa": stat.get("plateAppearances", 0),
        "ab": stat.get("atBats", 0),
        "h": stat.get("hits", 0),
        "hr": stat.get("homeRuns", 0),
        "rbi": stat.get("rbi", 0),
        "r": stat.get("runs", 0),
        "sb": stat.get("stolenBases", 0),
        "bb": stat.get("baseOnBalls", 0),
        "so": stat.get("strikeOuts", 0),
        "avg": stat.get("avg", ""),
        "obp": stat.get("obp", ""),
        "ops": stat.get("ops", ""),
    }


HISTORY_YEARS = 3  # 回追前幾個賽季(不含本季)


def fetch_history_and_career(pid, group):
    """抓歷年累積(yearByYear,取近 HISTORY_YEARS 年)+ 生涯合計(career)。
    回傳 (history={year: {level: dict}}, career={level: dict})。"""
    is_pitcher = group == "pitching"
    want = {str(SEASON - n) for n in range(1, HISTORY_YEARS + 1)}
    history, career = {}, {}
    for sport_id, level in SPORTS.items():
        # 歷年:yearByYear 一次拿多年;多隊年份會有 team=None 的年度總計
        data = get(f"{API}/people/{pid}/stats?stats=yearByYear&group={group}&sportId={sport_id}")
        if data:
            by_year = {}
            for block in data.get("stats", []):
                for s in block.get("splits", []):
                    yr = str(s.get("season", ""))
                    if yr not in want:
                        continue
                    slot = by_year.setdefault(yr, {"total": None, "single": None, "teams": []})
                    tm = (s.get("team") or {}).get("name")
                    if tm is None:
                        slot["total"] = s.get("stat", {})
                    else:
                        slot["teams"].append(tm)
                        slot["single"] = s.get("stat", {})
            for yr, slot in by_year.items():
                stat = slot["total"] or slot["single"]
                if not stat:
                    continue
                d = season_stat_dict(stat, is_pitcher)
                if slot["teams"]:
                    d["team"] = "、".join(dict.fromkeys(slot["teams"]))
                history.setdefault(yr, {})[level] = d
        # 生涯合計:career(各層級一筆)
        data = get(f"{API}/people/{pid}/stats?stats=career&group={group}&sportId={sport_id}")
        if data:
            for block in data.get("stats", []):
                for s in block.get("splits", []):
                    stat = s.get("stat", {})
                    if stat:
                        career[level] = season_stat_dict(stat, is_pitcher)
        time.sleep(0.15)
    return history, career


def fetch_player_stats(pid, is_pitcher):
    """抓本季累積 + 逐場紀錄 + 去年(回追)累積。逐場要掃各層級 (球員可能季中升降)。"""
    group = "pitching" if is_pitcher else "hitting"
    season_stats = {}
    game_logs = []

    # 本季累積 + 逐場:不帶固定 sportId 逐層查,彙整各層級
    for sport_id, level in SPORTS.items():
        data = get(
            f"{API}/people/{pid}/stats"
            f"?stats=season&group={group}&season={SEASON}&sportId={sport_id}"
        )
        if data:
            # **隊名也要收。** prev_season 的每一列都有 team(yearByYear 那邊有收),
            # season_stats 原本沒有 —— 2026-11-25 把本季加進球員頁的「生涯逐年數據」
            # 之後,本季那幾列的「球隊」欄全是「—」(59 列),只有人工維護的韓職那列有。
            # 多隊的處理跟 yearByYear 完全一致:team=None 的那筆是 API 自己算的
            # season 總計,優先用它;有隊名的逐筆收起來用「、」串(鄭宗哲本季被交易到
            # 老虎,同層級會有兩筆)。原本的寫法是「最後一筆覆蓋」,多隊時只會留下
            # 後面那一隊的數字,改用總計同時把那個也修掉。
            slot = {"total": None, "single": None, "teams": []}
            for block in data.get("stats", []):
                for s in block.get("splits", []):
                    stat = s.get("stat", {})
                    if not stat:
                        continue
                    tm = (s.get("team") or {}).get("name")
                    if tm is None:
                        slot["total"] = stat
                    else:
                        slot["teams"].append(tm)
                        slot["single"] = stat
            stat = slot["total"] or slot["single"]
            if stat:
                d = season_stat_dict(stat, is_pitcher)
                if slot["teams"]:
                    d["team"] = "、".join(dict.fromkeys(slot["teams"]))
                season_stats[level] = d

        # 逐場紀錄:**要分開查例行賽與季後賽**。不帶 gameType 只會拿到例行賽,
        # 九月正是季後賽期間 —— 蘇嵐鴻 1A 封王那兩場就這樣整個不在站上,
        # 連帶最新表現、球員頁最近出賽、表現頁都少了它們。
        # (季賽累積刻意維持只算例行賽:站上到處的「本季成績」講的都是例行賽。)
        for gt in ("R", "P"):
            data = get(
                f"{API}/people/{pid}/stats"
                f"?stats=gameLog&group={group}&season={SEASON}&sportId={sport_id}&gameType={gt}"
            )
            if data:
                for block in data.get("stats", []):
                    game_logs.extend(parse_game_log(block.get("splits", []), group, post=(gt == "P")))
            time.sleep(0.15)
        for g in game_logs:
            if g.get("post"):
                rd, n = post_round(g.pop("pk", None))
                if rd:
                    g["round"] = rd
                if n:
                    g["round_g"] = n

    game_logs.sort(key=lambda g: g["date"], reverse=True)
    # 歷年回追 + 生涯合計(僅累積數據,不含逐場)
    history, career = fetch_history_and_career(pid, group)
    return season_stats, game_logs, history, career


def main():
    name_map = {}
    if NAME_MAP_PATH.exists():
        name_map = json.loads(NAME_MAP_PATH.read_text(encoding="utf-8"))
    # 併入台裔名冊的中文譯名(name_map 已有的優先)
    for k, v in HERITAGE.items():
        if v.get("zh") and k not in name_map:
            name_map[k] = {"zh": v["zh"]}

    roster = discover_taiwanese_players()
    offseason = offseason_status(set(roster))
    # /sports/{id}/players?season= 回報的 currentTeam 會停在那一季的球隊 ——
    # 球季結束後換隊的人就會一直寫著舊東家(鄭宗哲 10/29 被紅襪交易到老虎,站上卻
    # 從老虎「改回」紅襪)。/people?hydrate=currentTeam 才是「現在在哪」,拿它覆蓋,
    # 層級也跟著重新判定(換隊常常同時換層級)。
    # 自由球員不覆蓋:他本來就沒有球隊,官方欄位停在最後一隊,顯示最後一隊才對。
    ids = [str(pid) for pid, info in roster.items()
           if (offseason.get(pid) or ("", ""))[0] != "自由球員"]
    moved = 0
    for i in range(0, len(ids), 40):
        data = get(f"{API}/people?personIds={','.join(ids[i:i + 40])}&hydrate=currentTeam")
        for person in (data or {}).get("people", []):
            pid, cur = person.get("id"), (person.get("currentTeam") or {})
            info = roster.get(pid)
            if not info or not cur.get("id") or cur["id"] == info["team_id"]:
                continue
            t = ((get(f"{API}/teams/{cur['id']}") or {}).get("teams") or [{}])[0]
            sid = (t.get("sport") or {}).get("id")
            if sid not in SPORTS:
                continue
            info["team_id"], info["sport_id"], info["level"] = cur["id"], sid, SPORTS[sid]
            moved += 1
            print(f"  現屬球隊更新:{info['name_en']} → {t.get('name')}（{SPORTS[sid]}）")
    if moved:
        print(f"官方 currentTeam 覆蓋 {moved} 位")
    team_cache = {}
    status_cache = {}
    output_players = []

    print("抓先發預告 ...")
    pitcher_ids = {pid for pid, info in roster.items() if info["position_type"] == "Pitcher"}
    upcoming = fetch_upcoming_starts(pitcher_ids)
    print(f"  今日先發預告:{len(upcoming)} 位")

    for i, (pid, info) in enumerate(sorted(roster.items()), 1):
        print(f"[{i}/{len(roster)}] {info['name_en']} ({info['level']})")
        tid = info["team_id"]
        if tid not in team_cache:
            team_cache[tid] = fetch_team_info(tid)
            status_cache[tid] = fetch_roster_status(tid)
        team_info = team_cache[tid]
        # 傷兵優先(還在名單上才讀得到);沒有才看休賽季的身分狀態
        status, status_note = status_cache[tid].get(pid, offseason.get(pid, ("", "")))

        is_pitcher = info["position_type"] == "Pitcher"
        season_stats, game_logs, history, career = fetch_player_stats(pid, is_pitcher)

        player = {
            "id": pid,
            "name": name_map.get(str(pid), {}).get("zh") or info["name_en"],
            "name_en": info["name_en"],
            "league": "mlb" if info["sport_id"] == 1 else "milb",
            "level": info["level"],
            "team": team_info["team"],
            "org": team_info["org"],
            "position": info["position"],
            "role": "pitcher" if is_pitcher else "batter",
            "heritage": info.get("heritage", False),
            "status": status,
            "status_note": status_note,
            "bio": info["bio"],
            "next_start": upcoming.get(pid),
            "season_stats": season_stats,
            "game_logs": game_logs[:60],  # 最近 60 場,控制檔案大小
        }
        if history:
            player["prev_season"] = history
        if career:
            player["career"] = career
        output_players.append(player)

    tz_taipei = timezone(timedelta(hours=8))
    result = {
        "updated_at": datetime.now(tz_taipei).isoformat(timespec="seconds"),
        "season": SEASON,
        "players": output_players,
    }

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    size_kb = OUTPUT_PATH.stat().st_size / 1024
    print(f"完成:{OUTPUT_PATH} ({size_kb:.0f} KB, {len(output_players)} 位球員)")


if __name__ == "__main__":
    main()
