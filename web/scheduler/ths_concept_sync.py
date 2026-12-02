"""同花顺概念目录 + 个股概念严格对齐同步。

目录来源（互补，缺一不全）：
1. https://q.10jqka.com.cn/gn/ 字母索引（较全，约 360+）
2. /gn/index/.../ajax/1/ 隐藏域 #gnSection（含 platecode / cid / 名称；ajax 常 401，首页常带回）
3. 概念资金流分页 data.10jqka.com.cn/funds/gnzjl/...（行业指数/涨跌幅/流入流出净额/家数/领涨股）

#gnSection 字段含义（对照详情页 /gn/detail/code/{cid}/）：
- platecode: 同花顺板块行情代码（详情标题旁，如 886084）
- platename: 概念名称
- cid: 详情页 code（URL /gn/detail/code/{cid}/）
- 199112: 板块涨跌幅 %（列表排序 field=199112；现以资金流页为准）
- zjjlr: 资金净流入（亿元；现以资金流「净额」为准）
- zfl: 涨跌相关指标（近似上涨家数占比，非精确家数）

行情展示：板块列表/详情的涨跌幅、资金、领涨股直接用同步字段，不再用成份股聚合推算。

说明：概念成分深分页常被同花顺拦截；按个股概念反推成份可完整覆盖（含北交所）。
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from cache.board_concepts import (
    concept_name_key,
    fetch_ths_stock_concepts_result,
    get_catalog_from_db,
    list_cn_codes,
    reconcile_stock_ths_concepts,
    save_board_catalog,
)
from cache.db import _lock, get_conn, init_db

_log = logging.getLogger("scheduler.ths-concept")

_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
_GN_HOME = "https://q.10jqka.com.cn/gn/"
_INDEX_PAGE = (
    "https://q.10jqka.com.cn/gn/index/field/addtime/order/desc/page/{page}/ajax/1/"
)
_INDEX_PAGE_ZDF = (
    "https://q.10jqka.com.cn/gn/index/field/199112/order/desc/page/{page}/ajax/1/"
)
_FUNDS_HOME = "http://data.10jqka.com.cn/funds/gnzjl/"
# ajax 常被 chameleon 401；同路径去掉 /ajax/1/ 的整页通常可直接解析表格
_FUNDS_PAGE_AJAX = (
    "http://data.10jqka.com.cn/funds/gnzjl/field/tradezdf/order/desc/page/{page}/ajax/1/"
)
_FUNDS_PAGE = (
    "http://data.10jqka.com.cn/funds/gnzjl/field/tradezdf/order/desc/page/{page}/"
)

_sync_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "",  # catalog | stocks
    "done": 0,
    "total": 0,
    "ok_count": 0,
    "failed": 0,
    "tagged": 0,
    "removed": 0,
    "skipped": 0,
    "message": "",
    "synced_at": None,
    "last_error": None,
    "new_concepts": [],
    "new_count": 0,
    "catalog_count": 0,
}
_thread: threading.Thread | None = None
_NOTICE_KEY = "ths_concept_new_notice"


def get_progress() -> dict[str, Any]:
    with _sync_lock:
        out = dict(_progress)
    notice = load_new_concept_notice()
    if notice and not out.get("new_concepts"):
        out["new_concepts"] = notice.get("items") or []
        out["new_count"] = int(notice.get("count") or 0)
        out["notice_at"] = notice.get("at")
    return out


def _set_progress(**kwargs: Any) -> None:
    with _sync_lock:
        _progress.update(kwargs)


def _ensure_notice_table() -> None:
    init_db()
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS app_kv (
              key TEXT PRIMARY KEY,
              value_json TEXT NOT NULL,
              updated_at REAL NOT NULL
            )
            """
        )
        conn.commit()


def save_new_concept_notice(items: list[dict[str, Any]]) -> None:
    _ensure_notice_table()
    payload = {
        "at": time.time(),
        "count": len(items),
        "items": items[:50],
        "dismissed": False,
    }
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO app_kv(key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value_json=excluded.value_json,
              updated_at=excluded.updated_at
            """,
            (_NOTICE_KEY, json.dumps(payload, ensure_ascii=False), time.time()),
        )
        conn.commit()


def load_new_concept_notice() -> dict[str, Any] | None:
    try:
        _ensure_notice_table()
    except Exception:  # noqa: BLE001
        return None
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT value_json FROM app_kv WHERE key = ?",
            (_NOTICE_KEY,),
        ).fetchone()
    if not row:
        return None
    try:
        data = json.loads(row["value_json"] or "{}")
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict) or data.get("dismissed"):
        return None
    return data


def dismiss_new_concept_notice() -> dict[str, Any]:
    notice = load_new_concept_notice()
    if not notice:
        return {"ok": True, "dismissed": False}
    notice["dismissed"] = True
    _ensure_notice_table()
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO app_kv(key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value_json=excluded.value_json,
              updated_at=excluded.updated_at
            """,
            (_NOTICE_KEY, json.dumps(notice, ensure_ascii=False), time.time()),
        )
        conn.commit()
    _set_progress(new_concepts=[], new_count=0)
    return {"ok": True, "dismissed": True}


def _http_get(url: str, *, referer: str, timeout: float = 20.0) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _BROWSER_UA,
            "Referer": referer,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "X-Requested-With": "XMLHttpRequest",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
    if raw[:2] == b"\x1f\x8b":
        import gzip

        raw = gzip.decompress(raw)
    # 同花顺页面常混入非法字节；优先 gbk/gb18030 + replace，避免整页失败后按 utf-8 解出乱码
    for enc in ("gb18030", "gbk"):
        try:
            return raw.decode(enc, errors="replace")
        except Exception:  # noqa: BLE001
            continue
    return raw.decode("utf-8", errors="replace")


def _is_login_wall(html: str) -> bool:
    """真正拦内容时才算登录墙；页头「登录」链接不算。"""
    s = html or ""
    if "m-table" in s or "stockpage.10jqka.com.cn" in s or "gn/detail/code" in s:
        return False
    if 'id="gnSection"' in s:
        return False
    if len(s) < 800 and "chameleon" in s:
        return True
    if "upass.10jqka.com.cn/login" in s and "gn/detail" not in s:
        return True
    return False


def _parse_concept_links(html: str) -> list[tuple[str, str]]:
    """返回 [(cid, name), ...]。"""
    pairs = re.findall(
        r"/gn/detail/code/(\d+)/\"[^>]*>([^<]+)<",
        html,
    )
    if not pairs:
        pairs = re.findall(
            r"gn/detail/code/(\d+)/[^>\"]*\"[^>]*>([^<]+)<",
            html,
        )
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for cid, name in pairs:
        cid = str(cid).strip()
        name = str(name).strip()
        if not cid or not name or cid in seen:
            continue
        if "展开" in name:
            continue
        seen.add(cid)
        out.append((cid, name))
    return out


def _parse_page_total(html: str) -> int:
    m = re.search(r'class="page_info">\s*\d+/(\d+)\s*<', html or "")
    if m:
        try:
            return max(1, int(m.group(1)))
        except ValueError:
            return 1
    pages = [int(x) for x in re.findall(r'changePage"\s+page="(\d+)"', html or "")]
    return max(pages) if pages else 1


def _parse_gn_section(html: str) -> dict[str, dict[str, Any]]:
    """解析 #gnSection：cid -> 字段字典。

    value 多为单引号包裹的 JSON（内部全是双引号）；不可用 [\'\"] 做收尾，
    否则会在首个 JSON 双引号处截断。
    """
    raw = ""
    m = re.search(
        r"""id=["']gnSection["']\s+value='(.*?)'\s*/?>""",
        html or "",
        re.S,
    )
    if m:
        raw = m.group(1)
    else:
        m = re.search(
            r"""id=["']gnSection["']\s+value="(.*?)"\s*/?>""",
            html or "",
            re.S,
        )
        if m:
            raw = m.group(1)
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for _k, v in data.items():
        if not isinstance(v, dict):
            continue
        cid = str(v.get("cid") or "").strip()
        if not cid:
            continue
        out[cid] = v
    return out


def _num(v: Any) -> float | None:
    if v is None or v == "" or v == "-":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _pct(v: Any) -> float | None:
    if v is None:
        return None
    s = str(v).strip().replace("%", "").replace(",", "")
    return _num(s)


def _int_or_none(v: Any) -> int | None:
    if v is None or v == "" or v == "-":
        return None
    try:
        return int(float(str(v).strip().replace(",", "")))
    except (TypeError, ValueError):
        return None


def _strip_cell(html: str) -> str:
    return re.sub(r"<[^>]+>", "", html or "").strip()


def _parse_funds_gnzjl_rows(html: str) -> list[dict[str, Any]]:
    """解析概念资金流表格行。

    列：序号 / 行业 / 行业指数 / 涨跌幅 / 流入资金(亿) / 流出资金(亿) /
        净额(亿) / 公司家数 / 领涨股 / 领涨股涨跌幅 / 当前价(元)
    """
    out: list[dict[str, Any]] = []
    for tr in re.findall(r"<tr[^>]*>.*?</tr>", html or "", re.S):
        if "<th" in tr.lower():
            continue
        tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
        if len(tds) < 9:
            continue
        cells = [_strip_cell(t) for t in tds]
        m = re.search(r"/gn/detail/code/(\d+)/", tr)
        cid = m.group(1) if m else ""
        name = cells[1]
        if not cid or not name or name in ("行业", "概念"):
            continue
        out.append(
            {
                "cid": cid,
                "platename": name,
                "industryIndex": _num(cells[2]),
                "199112": _pct(cells[3]),
                "inflow": _num(cells[4]),
                "outflow": _num(cells[5]),
                "zjjlr": _num(cells[6]),
                "companyCount": _int_or_none(cells[7]),
                "leadingStock": cells[8] or None,
                "leadingStockChangePercent": _pct(cells[9]) if len(cells) > 9 else None,
                "leadingStockPrice": _num(cells[10]) if len(cells) > 10 else None,
            }
        )
    return out


def fetch_funds_gnzjl_quotes(*, delay: float = 0.2, max_pages: int = 40) -> dict[str, dict[str, Any]]:
    """翻页抓取概念资金流，直到某页无概念行。

    优先尝试 ajax URL（用户指定）；401/墙则回退同路径整页 HTML（实测可用）。
    进度按真实页码 / 页头探测总页数更新，不用条数估算。
    """
    by_cid: dict[str, dict[str, Any]] = {}
    use_ajax: bool | None = None
    empty_streak = 0
    total_pages = 0
    _set_progress(
        phase="funds",
        done=0,
        total=0,
        message="探测同花顺概念资金流总页数…",
    )

    def _candidates(page: int) -> list[str]:
        if use_ajax is True:
            return [_FUNDS_PAGE_AJAX.format(page=page)]
        if use_ajax is False:
            return [_FUNDS_PAGE.format(page=page)]
        return [
            _FUNDS_PAGE_AJAX.format(page=page),
            _FUNDS_PAGE.format(page=page),
        ]

    for page in range(1, max(1, max_pages) + 1):
        html = ""
        fetched = False
        for url in _candidates(page):
            try:
                html = _http_get(url, referer=_FUNDS_HOME, timeout=20.0)
            except Exception as e:  # noqa: BLE001
                _log.info("ths funds page %s failed (%s): %s", page, url[-24:], e)
                continue
            if _is_login_wall(html):
                _log.info("ths funds page %s wall (%s)", page, url[-24:])
                continue
            rows = _parse_funds_gnzjl_rows(html)
            if not rows and "m-table" not in html and "/gn/detail/code/" not in html:
                continue
            fetched = True
            if use_ajax is None:
                use_ajax = "/ajax/1/" in url
            if page == 1:
                probed = _parse_page_total(html)
                total_pages = min(max(probed, 1), max_pages) if probed > 0 else 0
                _set_progress(
                    phase="funds",
                    done=0,
                    total=total_pages,
                    message=(
                        f"资金流约 {total_pages} 页，开始拉取…"
                        if total_pages > 0
                        else "资金流页数未知，按翻页拉取…"
                    ),
                )
            if not rows:
                empty_streak += 1
                _log.info("ths funds page %s empty (stop)", page)
                break
            empty_streak = 0
            for row in rows:
                by_cid[str(row["cid"])] = row
            # 超出探测页数时上调；末页以短页为准收口
            if total_pages <= 0:
                total_pages = page
            elif page > total_pages:
                total_pages = page
            _set_progress(
                phase="funds",
                done=page,
                total=max(total_pages, page),
                ok_count=len(by_cid),
                message=f"概念资金流第 {page}/{max(total_pages, page)} 页 · 已收录 {len(by_cid)}",
            )
            break
        if not fetched or empty_streak:
            if page > 1 and total_pages > 0:
                _set_progress(
                    phase="funds",
                    done=max(page - 1, 0),
                    total=max(page - 1, total_pages),
                    ok_count=len(by_cid),
                    message=f"概念资金流翻页结束 · 共 {len(by_cid)} 条",
                )
            break
        if delay > 0:
            time.sleep(delay)
    return by_cid


def _fetch_detail_meta(cid: str) -> dict[str, Any]:
    """详情页拉取官方行情字段（ajax/gnSection 被拦时的可靠回退）。

    对齐 gnSection：
    - platecode / platename / cid
    - 199112 ← 板块涨幅 %
    - zjjlr ← 资金净流入(亿)
    - riseCount/fallCount ← 涨跌家数（详情页有；gnSection 的 zfl 为相关占比指标）
    """
    url = f"https://q.10jqka.com.cn/gn/detail/code/{cid}/"
    try:
        html = _http_get(url, referer=_GN_HOME, timeout=15.0)
    except Exception as e:  # noqa: BLE001
        _log.debug("ths detail %s failed: %s", cid, e)
        return {}
    out: dict[str, Any] = {"cid": str(cid)}
    m = re.search(r"<h3>\s*([^<]+?)\s*<span>\s*(\d{5,8})\s*</span>", html)
    if m:
        out["platename"] = m.group(1).strip()
        out["platecode"] = m.group(2).strip()
    m2 = re.search(r"板块涨幅</dt>\s*<dd[^>]*>\s*([+-]?\d+(?:\.\d+)?)%", html, re.S)
    if m2:
        out["199112"] = _num(m2.group(1))
    m3 = re.search(r"资金净流入\(亿\)</dt>\s*<dd[^>]*>\s*([+-]?\d+(?:\.\d+)?)", html, re.S)
    if m3:
        out["zjjlr"] = _num(m3.group(1))
    m4 = re.search(
        r'涨跌家数</dt>\s*<dd>\s*<span class="arr-rise-s">\s*(\d+)\s*</span>\s*'
        r'<span class="arr-fall-s">\s*(\d+)\s*</span>',
        html,
        re.S,
    )
    if m4:
        out["riseCount"] = int(m4.group(1))
        out["fallCount"] = int(m4.group(2))
        total = out["riseCount"] + out["fallCount"]
        if total > 0:
            out["zfl"] = round(100.0 * out["riseCount"] / total, 2)
    return out


def _name_looks_garbled(name: str) -> bool:
    """检测明显乱码（UTF-8 误解 GBK、替换符等）。"""
    s = str(name or "").strip()
    if not s:
        return True
    if "\ufffd" in s or "�" in s:
        return True
    # 常见「����」形态：几乎全是 Latin-1 高位/控制残留，无汉字
    has_cjk = any("\u4e00" <= c <= "\u9fff" for c in s)
    if has_cjk:
        return False
    # 允许纯英文/数字概念名；若含大量非 ASCII 拉丁字符则判乱码
    weird = sum(1 for c in s if ord(c) > 127)
    return weird >= max(2, len(s) // 2)


def _apply_quote_meta(
    row: dict[str, Any],
    meta: dict[str, Any],
    *,
    source: str = "ths_detail",
    overwrite: bool = True,
) -> None:
    """把详情/gnSection/资金流行情写入 catalog row.extra。

    overwrite=False 时只补空字段（用于详情补 platecode，不覆盖资金流涨跌幅）。
    """
    if not meta:
        return
    extra = dict(row.get("extra") or {})

    def _set(key: str, value: Any, *, force: bool = False) -> None:
        if value is None or value == "":
            return
        if force or overwrite or extra.get(key) is None:
            extra[key] = value

    if meta.get("platecode"):
        _set("platecode", str(meta["platecode"]), force=True)
    platename = str(meta.get("platename") or "").strip()
    # 详情名乱码时保留字母索引里的正确中文名
    if platename and not _name_looks_garbled(platename):
        if overwrite or _name_looks_garbled(str(row.get("name") or "")):
            row["name"] = platename
            row["name_key"] = concept_name_key(row["name"])
    elif _name_looks_garbled(str(row.get("name") or "")) and platename and not _name_looks_garbled(
        platename
    ):
        row["name"] = platename
        row["name_key"] = concept_name_key(row["name"])
    chg = _num(meta.get("199112"))
    if chg is None:
        chg = _num(meta.get("changePercent"))
    if chg is not None:
        _set("changePercent", chg)
        _set("199112", chg)
    zjjlr = _num(meta.get("zjjlr"))
    if zjjlr is not None:
        _set("zjjlr", zjjlr)
    for k in ("inflow", "outflow", "industryIndex"):
        val = _num(meta.get(k))
        if val is not None:
            _set(k, val)
    if extra.get("industryIndex") is not None and (overwrite or extra.get("price") is None):
        extra["price"] = extra["industryIndex"]
    zfl = _num(meta.get("zfl"))
    if zfl is not None:
        _set("zfl", zfl)
    company_count = _int_or_none(meta.get("companyCount"))
    if company_count is None:
        company_count = _int_or_none(meta.get("memberCount"))
    if company_count is not None:
        _set("companyCount", company_count)
        _set("memberCount", company_count)
    if meta.get("leadingStock"):
        lead = str(meta["leadingStock"]).strip()
        if lead:
            _set("leadingStock", lead)
    lead_chg = _num(meta.get("leadingStockChangePercent"))
    if lead_chg is not None:
        _set("leadingStockChangePercent", lead_chg)
    lead_price = _num(meta.get("leadingStockPrice"))
    if lead_price is not None:
        _set("leadingStockPrice", lead_price)
    if meta.get("riseCount") is not None:
        _set("riseCount", int(meta["riseCount"]), force=True)
    if meta.get("fallCount") is not None:
        _set("fallCount", int(meta["fallCount"]), force=True)
    wrote_quote = (
        chg is not None
        or zjjlr is not None
        or company_count is not None
        or meta.get("leadingStock")
    )
    if wrote_quote and (overwrite or not extra.get("quote_source")):
        extra["quote_source"] = source
        extra["quote_synced_at"] = time.time()
    elif meta.get("platecode") and not extra.get("quote_source"):
        extra["quote_source"] = source
        extra["quote_synced_at"] = time.time()
    row["extra"] = extra


def _apply_funds_quotes_to_catalog(
    catalog: list[dict[str, Any]],
    funds: dict[str, dict[str, Any]],
) -> dict[str, int]:
    """把资金流行情合并进目录；资金流独有概念补入库。"""
    by_code = {str(r["code"]): r for r in catalog}
    hit = 0
    for cid, meta in funds.items():
        code = f"ths:{cid}"
        row = by_code.get(code)
        if not row:
            name = str(meta.get("platename") or f"概念{cid}")
            row = {
                "source": "ths",
                "kind": "concept",
                "code": code,
                "name": name,
                "name_key": concept_name_key(name),
                "extra": {"ths_id": cid},
            }
            catalog.append(row)
            by_code[code] = row
        _apply_quote_meta(row, meta, source="ths_funds")
        hit += 1
    return {"ok": hit, "total": len(funds), "catalog": len(catalog)}


def _enrich_catalog_quotes(
    catalog: list[dict[str, Any]],
    *,
    workers: int = 8,
    delay: float = 0.05,
) -> dict[str, int]:
    """并发详情页刷新全部概念的涨跌幅/资金净流入/platecode。"""
    by_code = {str(r["code"]): r for r in catalog}
    cids = [
        str((r.get("extra") or {}).get("ths_id") or "").strip()
        for r in catalog
    ]
    cids = [c for c in cids if c]
    ok = 0
    failed = 0
    done = 0
    total = len(cids)
    _set_progress(
        phase="quotes",
        done=0,
        total=total,
        message=f"详情补缺 0/{total}（资金流未覆盖项）",
    )

    def _one(cid: str) -> tuple[str, dict[str, Any] | None]:
        try:
            meta = _fetch_detail_meta(cid)
            if delay > 0:
                time.sleep(delay)
            return cid, meta if meta else None
        except Exception:  # noqa: BLE001
            return cid, None

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futs = {pool.submit(_one, cid): cid for cid in cids}
        for fut in as_completed(futs):
            done += 1
            cid, meta = fut.result()
            code = f"ths:{cid}"
            row = by_code.get(code)
            if row and meta and (
                meta.get("199112") is not None
                or meta.get("zjjlr") is not None
                or meta.get("platecode")
            ):
                keep_funds = str((row.get("extra") or {}).get("quote_source") or "") == "ths_funds"
                _apply_quote_meta(
                    row,
                    meta,
                    source="ths_detail",
                    overwrite=not keep_funds,
                )
                ok += 1
            else:
                failed += 1
            if done % 10 == 0 or done == total:
                _set_progress(
                    phase="quotes",
                    done=done,
                    total=total,
                    ok_count=ok,
                    failed=failed,
                    message=f"详情补缺 {done}/{total} · 成功 {ok}",
                )
    return {"ok": ok, "failed": failed, "total": total}


def fetch_concept_catalog(
    *,
    delay: float = 0.35,
    enrich_missing_platecode: bool = False,
    enrich_limit: int = 40,
) -> list[dict[str, Any]]:
    """收集同花顺概念目录（字母表为主；gnSection/分页能通则补；否则详情页补新）。

    实测：`/gn/index/.../ajax/1/` 可能被 401 拦截；`/gn/` 字母索引与详情页通常可用。
    gnSection 单独约 294，字母索引约 360+，必须合并字母表才算全。
    """
    by_id: dict[str, dict[str, Any]] = {}

    def upsert(cid: str, name: str, meta: dict[str, Any] | None = None) -> None:
        cid = str(cid).strip()
        name = str(name or "").strip()
        if not cid:
            return
        cur = by_id.get(cid) or {
            "cid": cid,
            "name": name or f"概念{cid}",
            "platecode": None,
            "changePercent": None,
            "zjjlr": None,
            "zfl": None,
        }
        if name and (not cur.get("name") or str(cur["name"]).startswith("概念")):
            cur["name"] = name
        if meta:
            platecode = str(meta.get("platecode") or "").strip() or None
            platename = str(meta.get("platename") or "").strip()
            if platecode:
                cur["platecode"] = platecode
            if platename:
                cur["name"] = platename
            chg = _num(meta.get("199112"))
            if chg is not None:
                cur["changePercent"] = chg
            zjjlr = _num(meta.get("zjjlr"))
            if zjjlr is not None:
                cur["zjjlr"] = zjjlr
            zfl = _num(meta.get("zfl"))
            if zfl is not None:
                cur["zfl"] = zfl
        by_id[cid] = cur

    # 1) 首页字母索引（较全，当前最稳）
    home = _http_get(_GN_HOME, referer="https://q.10jqka.com.cn/")
    for cid, name in _parse_concept_links(home):
        upsert(cid, name)
    for cid, meta in _parse_gn_section(home).items():
        upsert(cid, str(meta.get("platename") or ""), meta)

    # 2) 尝试 ajax + gnSection（可能 401，失败则跳过）
    ajax_ok = False
    for page_tpl in (_INDEX_PAGE, _INDEX_PAGE_ZDF):
        try:
            html = _http_get(page_tpl.format(page=1), referer=_GN_HOME)
        except Exception as e:  # noqa: BLE001
            _log.info("ths ajax catalog blocked/failed: %s", e)
            continue
        if _is_login_wall(html) or "m-table" not in html:
            _log.info("ths ajax catalog unavailable (wall or empty)")
            continue
        ajax_ok = True
        for cid, meta in _parse_gn_section(html).items():
            upsert(cid, str(meta.get("platename") or ""), meta)
        for cid, name in _parse_concept_links(html):
            upsert(cid, name)
        total_pages = min(_parse_page_total(html), 40)
        for page in range(2, total_pages + 1):
            url = page_tpl.format(page=page)
            try:
                html = _http_get(url, referer=_GN_HOME)
            except Exception as e:  # noqa: BLE001
                _log.debug("ths catalog page %s failed: %s", page, e)
                break
            if _is_login_wall(html) or "m-table" not in html:
                break
            for cid, name in _parse_concept_links(html):
                upsert(cid, name)
            for cid, meta in _parse_gn_section(html).items():
                upsert(cid, str(meta.get("platename") or ""), meta)
            time.sleep(delay)
        if ajax_ok:
            break

    # 3) 缺 platecode 时：按需用详情页补（默认只补 enrich_limit 个，避免过慢）
    if enrich_missing_platecode:
        missing = [cid for cid, it in by_id.items() if not it.get("platecode")]
        for cid in missing[: max(0, enrich_limit)]:
            meta = _fetch_detail_meta(cid)
            if meta:
                upsert(cid, str(meta.get("platename") or ""), meta)
            time.sleep(max(0.12, delay * 0.5))

    rows: list[dict[str, Any]] = []
    for cid, item in sorted(by_id.items(), key=lambda x: x[1].get("name") or x[0]):
        name = str(item.get("name") or f"概念{cid}")
        rows.append(
            {
                "source": "ths",
                "kind": "concept",
                "code": f"ths:{cid}",
                "name": name,
                "name_key": concept_name_key(name),
                "extra": {
                    "ths_id": cid,
                    "platecode": item.get("platecode"),
                    "changePercent": item.get("changePercent"),
                    "zjjlr": item.get("zjjlr"),
                    "zfl": item.get("zfl"),
                    "199112": item.get("changePercent"),
                    "ajax_ok": ajax_ok,
                },
            }
        )
    return rows


def _existing_ths_codes() -> set[str]:
    rows = get_catalog_from_db(kind="concept", source="ths") or []
    return {str(r.get("code") or "") for r in rows if r.get("code")}


_PRESERVE_EXTRA_KEYS = (
    "platecode",
    "changePercent",
    "zjjlr",
    "199112",
    "riseCount",
    "fallCount",
    "zfl",
    "inflow",
    "outflow",
    "industryIndex",
    "companyCount",
    "memberCount",
    "leadingStock",
    "leadingStockChangePercent",
    "leadingStockPrice",
    "quote_source",
)


def run_ths_concept_catalog_sync(*, delay: float = 0.25) -> dict[str, Any]:
    """仅同步概念目录 + 资金流行情（适合每日 11:00 / 手动快速同步）。"""
    started = time.time()
    _set_progress(
        active=True,
        phase="catalog",
        mode="catalog",
        done=0,
        total=0,
        ok_count=0,
        failed=0,
        tagged=0,
        removed=0,
        skipped=0,
        message="抓取同花顺概念目录（字母表 + gnSection）…",
        last_error=None,
        new_concepts=[],
        new_count=0,
        catalog_count=0,
    )
    before_rows = get_catalog_from_db(kind="concept", source="ths") or []
    before = {str(r.get("code") or "") for r in before_rows if r.get("code")}
    before_extra: dict[str, dict[str, Any]] = {}
    for r in before_rows:
        code = str(r.get("code") or "")
        if not code:
            continue
        before_extra[code] = {
            k: r.get(k)
            for k in (
                "platecode",
                "changePercent",
                "zjjlr",
                "inflow",
                "outflow",
                "industryIndex",
                "memberCount",
                "leadingStock",
                "leadingStockChangePercent",
                "quoteSource",
            )
            if r.get(k) is not None
        }
        if before_extra[code].get("quoteSource") is not None:
            before_extra[code]["quote_source"] = before_extra[code].pop("quoteSource")
        if before_extra[code].get("memberCount") is not None:
            before_extra[code]["companyCount"] = before_extra[code]["memberCount"]
    catalog = fetch_concept_catalog(delay=max(delay, 0.15))
    # 保留库内已有字段，避免短暂失败把历史洗掉；随后资金流/详情覆盖
    for row in catalog:
        prev = before_extra.get(row["code"]) or {}
        extra = dict(row.get("extra") or {})
        for k in _PRESERVE_EXTRA_KEYS:
            if extra.get(k) is None and prev.get(k) is not None:
                extra[k] = prev.get(k)
        row["extra"] = extra

    funds = fetch_funds_gnzjl_quotes(delay=max(0.12, min(delay, 0.35)))
    funds_stats = _apply_funds_quotes_to_catalog(catalog, funds)

    # 资金流未覆盖涨跌幅的概念才拉详情；platecode 缺省时最多补 60 个（避免全量翻详情）
    by_code_rows: dict[str, dict[str, Any]] = {}
    for r in catalog:
        extra = r.get("extra") or {}
        if extra.get("changePercent") is None:
            by_code_rows[str(r["code"])] = r
    plate_missing = [
        r for r in catalog if not (r.get("extra") or {}).get("platecode")
    ][:60]
    for r in plate_missing:
        by_code_rows[str(r["code"])] = r
    subset = list(by_code_rows.values())
    detail_stats = {"ok": 0, "failed": 0, "total": 0}
    if subset:
        detail_stats = _enrich_catalog_quotes(
            subset,
            workers=6,
            delay=max(0.04, min(delay, 0.12)),
        )

    n_cat = save_board_catalog(catalog)
    new_items = [
        {
            "code": r["code"],
            "name": r["name"],
            "platecode": (r.get("extra") or {}).get("platecode"),
            "changePercent": (r.get("extra") or {}).get("changePercent"),
        }
        for r in catalog
        if r["code"] not in before
    ]
    if new_items:
        save_new_concept_notice(new_items)
    finished = time.time()
    # 抽检：华为昇腾应写入官方 涨跌幅/资金净流入
    sample = next(
        (
            {
                "code": r["code"],
                "name": r["name"],
                "platecode": (r.get("extra") or {}).get("platecode"),
                "changePercent": (r.get("extra") or {}).get("changePercent"),
                "zjjlr": (r.get("extra") or {}).get("zjjlr"),
                "inflow": (r.get("extra") or {}).get("inflow"),
                "outflow": (r.get("extra") or {}).get("outflow"),
                "industryIndex": (r.get("extra") or {}).get("industryIndex"),
                "companyCount": (r.get("extra") or {}).get("companyCount"),
                "leadingStock": (r.get("extra") or {}).get("leadingStock"),
                "quote_source": (r.get("extra") or {}).get("quote_source"),
            }
            for r in catalog
            if r["code"] == "ths:309090" or "昇腾" in str(r.get("name") or "")
        ),
        None,
    )
    quote_ok = int(funds_stats.get("ok") or 0)
    result = {
        "ok": True,
        "mode": "catalog_only",
        "catalog": n_cat,
        "concepts": len(catalog),
        "funds_ok": quote_ok,
        "funds_total": int(funds_stats.get("total") or 0),
        "quote_ok": quote_ok,
        "quote_failed": int(detail_stats.get("failed") or 0),
        "detail_ok": int(detail_stats.get("ok") or 0),
        "new_count": len(new_items),
        "new_concepts": new_items[:50],
        "sample": sample,
        "elapsed_sec": round(finished - started, 1),
        "note": (
            "目录=字母索引∪gnSection；行情=funds/gnzjl 翻页"
            "（行业指数/涨跌幅/流入/流出/净额/公司家数/领涨股），写入 board_catalog.extra_json；"
            "列表涨跌幅直接展示同步值，不再用成份聚合"
        ),
    }
    _set_progress(
        active=False,
        phase="done",
        done=max(quote_ok, 1),
        total=max(quote_ok, 1),
        ok_count=quote_ok,
        failed=int(detail_stats.get("failed") or 0),
        catalog_count=len(catalog),
        new_count=len(new_items),
        new_concepts=new_items[:50],
        message=(
            f"同花顺概念同步完成 · 目录 {len(catalog)} · "
            f"资金流 {quote_ok}"
            + (f" · 详情补缺 {detail_stats.get('ok')}" if detail_stats.get("ok") else "")
            + (f" · 新增 {len(new_items)}" if new_items else "")
        ),
        synced_at=finished,
        last_error=None,
    )
    return result


def _sync_one_stock(code: str) -> dict[str, Any]:
    try:
        concepts, fetch_ok = fetch_ths_stock_concepts_result(code)
        if not fetch_ok:
            return {
                "ok": False,
                "code": code,
                "error": "fetch_failed",
                "skipped": True,
            }
        stats = reconcile_stock_ths_concepts(code, concepts)
        return {
            "ok": True,
            "code": code,
            "concepts": len(concepts),
            **stats,
        }
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": code, "error": str(e)}


def run_ths_concept_sync(
    *,
    delay: float = 0.05,
    workers: int = 6,
    catalog_only: bool = False,
) -> dict[str, Any]:
    """同步入口：默认目录+全库个股；catalog_only 时仅目录。"""
    if catalog_only:
        return run_ths_concept_catalog_sync(delay=max(delay, 0.15))

    started = time.time()
    _set_progress(
        active=True,
        phase="catalog",
        mode="stocks",
        done=0,
        total=0,
        ok_count=0,
        failed=0,
        tagged=0,
        removed=0,
        skipped=0,
        message="抓取同花顺概念目录…",
        last_error=None,
        new_concepts=[],
        new_count=0,
    )
    before = _existing_ths_codes()
    catalog = fetch_concept_catalog(delay=max(delay, 0.2))
    try:
        funds = fetch_funds_gnzjl_quotes(delay=max(0.12, min(delay, 0.35)))
        _apply_funds_quotes_to_catalog(catalog, funds)
    except Exception as e:  # noqa: BLE001
        _log.warning("ths funds enrich in full sync failed: %s", e)
    n_cat = save_board_catalog(catalog)
    new_items = [
        {
            "code": r["code"],
            "name": r["name"],
            "platecode": (r.get("extra") or {}).get("platecode"),
        }
        for r in catalog
        if r["code"] not in before
    ]
    if new_items:
        save_new_concept_notice(new_items)
    _set_progress(new_concepts=new_items[:50], new_count=len(new_items), catalog_count=len(catalog))

    codes = list_cn_codes()
    total = len(codes)
    _set_progress(
        phase="stocks",
        done=0,
        total=total,
        message=f"同步个股同花顺概念 0/{total}",
    )

    ok = 0
    failed = 0
    skipped = 0
    tagged = 0
    removed = 0
    empty = 0
    done = 0
    samples: list[dict[str, Any]] = []

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = {pool.submit(_sync_one_stock, c): c for c in codes}
        for fut in as_completed(futures):
            done += 1
            row = fut.result()
            if row.get("ok"):
                ok += 1
                tagged += int(row.get("added") or 0)
                removed += int(row.get("removed") or 0)
                if int(row.get("concepts") or 0) == 0:
                    empty += 1
                if len(samples) < 30 and (
                    int(row.get("added") or 0) or int(row.get("removed") or 0)
                ):
                    samples.append(row)
            elif row.get("skipped"):
                skipped += 1
            else:
                failed += 1
                if len(samples) < 40:
                    samples.append(row)
            if done % 20 == 0 or done == total:
                _set_progress(
                    done=done,
                    total=total,
                    ok_count=ok,
                    failed=failed,
                    skipped=skipped,
                    tagged=tagged,
                    removed=removed,
                    message=(
                        f"同步个股同花顺概念 {done}/{total} · "
                        f"新增 {tagged} · 移除 {removed} · 跳过 {skipped}"
                    ),
                )
            if delay > 0:
                time.sleep(delay / max(1, workers))

    finished = time.time()
    result = {
        "catalog": n_cat,
        "concepts": len(catalog),
        "new_count": len(new_items),
        "new_concepts": new_items[:50],
        "stocks": total,
        "ok": ok,
        "failed": failed,
        "skipped": skipped,
        "tagged": tagged,
        "removed": removed,
        "empty_concepts": empty,
        "elapsed_sec": round(finished - started, 1),
        "samples": samples[:30],
        "note": "按同花顺个股概念页/接口严格对齐成份（多删少补）",
    }
    _set_progress(
        active=False,
        phase="done",
        done=total,
        total=total,
        ok_count=ok,
        failed=failed,
        skipped=skipped,
        tagged=tagged,
        removed=removed,
        catalog_count=len(catalog),
        new_count=len(new_items),
        new_concepts=new_items[:50],
        message="同花顺概念同步完成"
        + (f" · 目录新增 {len(new_items)}" if new_items else ""),
        synced_at=finished,
        last_error=None,
    )
    return result


def start_ths_concept_sync(
    *,
    delay: float = 0.05,
    catalog_only: bool = True,
) -> dict[str, Any]:
    """后台启动同步。默认仅目录（页面手动同步）；全量个股对齐传 catalog_only=False。"""
    global _thread
    with _sync_lock:
        if _progress.get("active") and _thread and _thread.is_alive():
            return {
                "ok": True,
                "started": False,
                "reason": "already_running",
                **get_progress(),
            }

        def _run() -> None:
            try:
                run_ths_concept_sync(delay=delay, catalog_only=catalog_only)
            except Exception as e:  # noqa: BLE001
                _log.exception("ths concept sync crashed")
                _set_progress(
                    active=False,
                    phase="error",
                    last_error=str(e),
                    message="同花顺概念同步失败",
                )

        t = threading.Thread(target=_run, name="ths-concept-sync", daemon=True)
        _thread = t
        t.start()
    return {"ok": True, "started": True, "catalog_only": catalog_only, **get_progress()}
