"""A 股板块/概念：多源拉取、去重入库、后台全量同步。

kind:
  - concept: 概念
  - industry / region: 归入「板块」查询（board）
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from cache.db import _lock, get_conn, init_db

_log = logging.getLogger("quote-cache.board-concepts")

_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
EM_CLIST_HOSTS = (
    "push2delay.eastmoney.com",
    "82.push2.eastmoney.com",
    "7.push2.eastmoney.com",
    "48.push2.eastmoney.com",
    "push2.eastmoney.com",
)
EM_CLIST = f"https://{EM_CLIST_HOSTS[0]}/api/qt/clist/get"
# 行业目录：涨跌家数 / 领涨股等行情字段
_EM_INDUSTRY_FIELDS = (
    "f12,f14,f2,f3,f4,f8,f20,f104,f105,f128,f136,f140,f141,f207,f208,f209"
)
# 概念资金流目录（data.eastmoney.com/bkzj/gn）：不采超大单及以后字段
_EM_CONCEPT_FLOW_FIELDS = "f12,f14,f2,f3,f62,f184,f204,f205,f124,f1,f13"
_EM_CONCEPT_FLOW_UT = "8dec03ba335b81bf4ebdf7b29ec27d15"
_EM_BOARD_UT = "bd1d9ddb04089700cf9c27f6f7426281"

_sync_lock = threading.Lock()
_sync_thread: threading.Thread | None = None
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "done": 0,
    "total": 0,
    "ok_count": 0,
    "failed": 0,
    "message": "",
    "synced_at": None,
    "last_error": None,
}


def _set_progress(**kwargs: Any) -> None:
    with _sync_lock:
        _progress.update(kwargs)


def get_sync_progress() -> dict[str, Any]:
    with _sync_lock:
        return dict(_progress)


def _http_get_bytes(url: str, *, timeout: float = 15.0, headers: dict[str, str] | None = None) -> bytes:
    req_headers = {
        "User-Agent": _BROWSER_UA,
        "Accept": "*/*",
        "Accept-Encoding": "gzip, deflate",
        **(headers or {}),
    }
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _unwrap_em_payload(text: str) -> dict[str, Any]:
    """解析东财 clist：纯 JSON 或 jQuery JSONP 包装。"""
    s = (text or "").strip()
    if not s:
        raise ValueError("empty eastmoney payload")
    if s.startswith("{") or s.startswith("["):
        data = json.loads(s)
    else:
        # jQuery1123...( {...} );
        start = s.find("(")
        end = s.rfind(")")
        if start < 0 or end <= start:
            raise ValueError("invalid eastmoney jsonp")
        data = json.loads(s[start + 1 : end])
    if not isinstance(data, dict):
        raise ValueError("expected json object")
    return data


def _http_get_json(url: str, *, timeout: float = 12.0, headers: dict[str, str] | None = None) -> dict[str, Any]:
    raw = _http_get_bytes(url, timeout=timeout, headers=headers)
    if raw[:2] == b"\x1f\x8b":
        import gzip

        raw = gzip.decompress(raw)
    return _unwrap_em_payload(raw.decode("utf-8", errors="replace"))


def _em_clist_get_json(
    params: dict[str, str],
    *,
    timeout: float = 15.0,
    referer: str = "https://data.eastmoney.com/bkzj/gn.html",
    retries_per_host: int = 2,
) -> dict[str, Any]:
    """多镜像拉取东财 clist；主站偶发空响应，短重试。"""
    qs = urllib.parse.urlencode(params)
    headers = {
        "Referer": referer,
        "Accept": "application/json,text/javascript,*/*;q=0.1",
        "Connection": "close",
    }
    last_err: Exception | None = None
    for host in EM_CLIST_HOSTS:
        url = f"https://{host}/api/qt/clist/get?{qs}"
        for attempt in range(max(1, retries_per_host)):
            try:
                return _http_get_json(url, timeout=timeout, headers=headers)
            except Exception as e:  # noqa: BLE001
                last_err = e
                _log.debug("em clist %s attempt %s failed: %s", host, attempt + 1, e)
                time.sleep(0.15 * (attempt + 1))
    # Node 偶发比 urllib 更稳（本机 TLS/HTTP2 差异）
    try:
        return _em_clist_get_json_via_node(params, referer=referer, timeout=timeout)
    except Exception as e:  # noqa: BLE001
        last_err = e
        _log.debug("em clist node fallback failed: %s", e)
    raise RuntimeError(str(last_err) if last_err else "eastmoney clist failed")


def _em_clist_get_json_via_node(
    params: dict[str, str],
    *,
    referer: str,
    timeout: float = 15.0,
) -> dict[str, Any]:
    """用 node https 拉 clist（urllib 空响应时的兜底）。"""
    import shutil
    import subprocess

    if not shutil.which("node"):
        raise RuntimeError("node not found")
    qs = urllib.parse.urlencode(params)
    hosts_js = json.dumps(list(EM_CLIST_HOSTS))
    script = f"""
const https = require('https');
const hosts = {hosts_js};
const qs = {json.dumps(qs)};
const referer = {json.dumps(referer)};
const timeoutMs = {int(max(3.0, timeout) * 1000)};
function once(host) {{
  return new Promise((resolve, reject) => {{
    const req = https.get('https://' + host + '/api/qt/clist/get?' + qs, {{
      headers: {{
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Referer': referer,
        'Accept': 'application/json,text/javascript,*/*;q=0.1',
        'Connection': 'close',
      }},
      timeout: timeoutMs,
    }}, (res) => {{
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => {{
        if (res.statusCode >= 200 && res.statusCode < 300 && d) resolve(d);
        else reject(new Error('status ' + res.statusCode + ' empty=' + !d));
      }});
    }});
    req.on('error', reject);
    req.on('timeout', () => {{ req.destroy(); reject(new Error('timeout')); }});
  }});
}}
(async () => {{
  let last = null;
  for (const h of hosts) {{
    for (let i = 0; i < 2; i++) {{
      try {{
        const raw = await once(h);
        process.stdout.write(raw);
        return;
      }} catch (e) {{ last = e; }}
    }}
  }}
  console.error(String(last || 'failed'));
  process.exit(1);
}})();
"""
    proc = subprocess.run(
        ["node", "-e", script],
        capture_output=True,
        timeout=max(8.0, timeout * len(EM_CLIST_HOSTS) + 5),
        check=False,
    )
    if proc.returncode != 0:
        err = (proc.stderr or b"").decode("utf-8", errors="replace")[:300]
        raise RuntimeError(err or f"node exit {proc.returncode}")
    return _unwrap_em_payload((proc.stdout or b"").decode("utf-8", errors="replace"))


def _normalize_diff(diff: Any) -> list[dict[str, Any]]:
    if isinstance(diff, dict):
        return [v for v in diff.values() if isinstance(v, dict)]
    if isinstance(diff, list):
        return [x for x in diff if isinstance(x, dict)]
    return []


def _num_or_none(v: Any) -> float | None:
    if v is None or v == "" or v == "-":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def concept_name_key(name: str) -> str:
    s = str(name or "").strip()
    for suf in ("概念", "板块"):
        if len(s) > len(suf) and s.endswith(suf):
            s = s[: -len(suf)]
    return s.casefold()


def pure_a_share_code(raw: str) -> str:
    s = str(raw or "").strip()
    s = re.sub(r"^(sh|sz|bj)", "", s, flags=re.I)
    s = re.sub(r"\.(SH|SZ|BJ)$", "", s, flags=re.I)
    return "".join(ch for ch in s if ch.isdigit())


def _em_sec_prefix(code: str) -> str:
    """东财 F10 用 SH/SZ/BJ 前缀。北交所 92/8/4 须优先于沪市 9 开头判断。"""
    c = pure_a_share_code(code)
    if c.startswith("92") or c.startswith(("8", "4")):
        return f"BJ{c}"
    if c.startswith(("6", "9")):
        return f"SH{c}"
    return f"SZ{c}"


def _upsert_sync_meta(
    key: str,
    *,
    state: str,
    done: int = 0,
    total: int = 0,
    row_count: int | None = None,
    error: str | None = None,
    synced_at: float | None = None,
    detail: dict[str, Any] | None = None,
) -> None:
    init_db()
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO board_sync_meta(
              key, synced_at, row_count, sync_state, last_error,
              progress_done, progress_total, detail_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              synced_at=excluded.synced_at,
              row_count=COALESCE(excluded.row_count, board_sync_meta.row_count),
              sync_state=excluded.sync_state,
              last_error=excluded.last_error,
              progress_done=excluded.progress_done,
              progress_total=excluded.progress_total,
              detail_json=excluded.detail_json
            """,
            (
                key,
                synced_at,
                int(row_count or 0),
                state,
                error,
                int(done),
                int(total),
                json.dumps(detail, ensure_ascii=False) if detail is not None else None,
            ),
        )
        conn.commit()


def list_cn_codes() -> list[str]:
    """优先 quote_snapshot，其次 symbol。"""
    init_db()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT code FROM quote_snapshot
            WHERE market = 'cn'
            ORDER BY code
            """
        ).fetchall()
        if not rows:
            rows = conn.execute(
                """
                SELECT code FROM symbol
                WHERE market = 'cn' AND status = 'active'
                ORDER BY code
                """
            ).fetchall()
    out: list[str] = []
    seen: set[str] = set()
    for r in rows:
        pure = pure_a_share_code(str(r["code"] if hasattr(r, "keys") else r[0]))
        if pure and pure not in seen:
            seen.add(pure)
            out.append(pure)
    return out


def _map_em_industry_catalog_row(row: dict[str, Any]) -> dict[str, Any] | None:
    code = str(row.get("f12") or "").strip()
    name = str(row.get("f14") or "").strip()
    if not code or not name:
        return None
    return {
        "source": "eastmoney",
        "kind": "industry",
        "code": code,
        "name": name,
        "name_key": concept_name_key(name),
        "extra": {
            "price": _num_or_none(row.get("f2")),
            "change": _num_or_none(row.get("f4")),
            "changePercent": _num_or_none(row.get("f3")),
            "totalMarketCap": _num_or_none(row.get("f20")),
            "turnoverRate": _num_or_none(row.get("f8")),
            "riseCount": _num_or_none(row.get("f104")),
            "fallCount": _num_or_none(row.get("f105")),
            "leadingStock": (str(row.get("f128") or "").strip() or None),
            "leadingStockChangePercent": _num_or_none(row.get("f136")),
            "quote_source": "em_clist",
        },
    }


def _map_em_concept_flow_row(row: dict[str, Any]) -> dict[str, Any] | None:
    """板块资金流页字段：名称/涨跌幅/主力净流入额占比/主力净流入最大股。

    不采集超大单及以后（f66/f69/…）。
    f62 为元；入库同时写 zjjlr（亿元）便于列表卡片复用。
    """
    code = str(row.get("f12") or "").strip()
    name = str(row.get("f14") or "").strip()
    if not code or not name:
        return None
    main_net = _num_or_none(row.get("f62"))
    main_pct = _num_or_none(row.get("f184"))
    leader = str(row.get("f204") or "").strip() or None
    leader_code = str(row.get("f205") or "").strip() or None
    zjjlr = round(main_net / 1e8, 4) if main_net is not None else None
    return {
        "source": "eastmoney",
        "kind": "concept",
        "code": code,
        "name": name,
        "name_key": concept_name_key(name),
        "extra": {
            "price": _num_or_none(row.get("f2")),
            "changePercent": _num_or_none(row.get("f3")),
            "mainNetInflow": main_net,
            "mainNetInflowPercent": main_pct,
            "zjjlr": zjjlr,
            "leadingStock": leader,
            "leadingStockCode": leader_code,
            "quote_source": "em_bkzj",
        },
    }


def _em_board_catalog_spec(board_type: str) -> dict[str, Any] | None:
    if board_type == "concept":
        return {
            "board_type": "concept",
            "label": "概念",
            "fs": "m:90+t:3",
            "fields": _EM_CONCEPT_FLOW_FIELDS,
            "ut": _EM_CONCEPT_FLOW_UT,
            "pz": 50,
            "max_pages": 80,
            "map_row": _map_em_concept_flow_row,
            "referer": "https://data.eastmoney.com/bkzj/gn.html",
        }
    if board_type == "industry":
        return {
            "board_type": "industry",
            "label": "行业",
            "fs": "m:90+t:2+f:!50",
            "fields": _EM_INDUSTRY_FIELDS,
            "ut": _EM_BOARD_UT,
            "pz": 100,
            "max_pages": 40,
            "map_row": _map_em_industry_catalog_row,
            "referer": "https://quote.eastmoney.com/",
        }
    return None


def _em_clist_page(
    *,
    board_type: str,
    pn: int,
    pz: int,
    ut: str,
    fs: str,
    fields: str,
    referer: str,
    fast: bool = False,
) -> dict[str, Any]:
    params = {
        "pn": str(pn),
        "pz": str(pz),
        "po": "1",
        "np": "1",
        "ut": ut,
        "fltt": "2",
        "invt": "2",
        "fid": "f3",
        "fs": fs,
        "fields": fields,
    }
    # 探测走快路径：先 node，再少量镜像；翻页仍用稳健重试
    if fast:
        try:
            return _em_clist_get_json_via_node(params, referer=referer, timeout=8.0)
        except Exception as e:  # noqa: BLE001
            _log.debug("em probe node failed %s: %s", board_type, e)
        try:
            return _em_clist_get_json(
                params,
                timeout=8.0,
                referer=referer,
                retries_per_host=1,
            )
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(str(e)) from e

    last_err: Exception | None = None
    for attempt in range(1, 4):
        try:
            return _em_clist_get_json(
                params,
                timeout=12.0,
                referer=referer,
                retries_per_host=2,
            )
        except Exception as e:  # noqa: BLE001
            last_err = e
            _log.warning(
                "em catalog %s page %s attempt %s failed: %s",
                board_type,
                pn,
                attempt,
                e,
            )
            time.sleep(0.25 * attempt)
    raise RuntimeError(str(last_err) if last_err else "em catalog failed")


def probe_em_board_catalog(board_type: str) -> dict[str, Any]:
    """只拉第 1 页，探测 total / 总页数；返回可复用的首包。"""
    spec = _em_board_catalog_spec(board_type)
    if not spec:
        return {
            "board_type": board_type,
            "label": board_type,
            "total_hint": 0,
            "total_pages": 0,
            "pz": 0,
            "probe": None,
        }
    pz = int(spec["pz"])
    probe = _em_clist_page(
        board_type=board_type,
        pn=1,
        pz=pz,
        ut=str(spec["ut"]),
        fs=str(spec["fs"]),
        fields=str(spec["fields"]),
        referer=str(spec["referer"]),
        fast=True,
    )
    total_hint = int((((probe or {}).get("data") or {}).get("total")) or 0)
    total_pages = max(1, (total_hint + pz - 1) // pz) if total_hint > 0 else 0
    return {
        "board_type": board_type,
        "label": str(spec["label"]),
        "total_hint": total_hint,
        "total_pages": total_pages,
        "pz": pz,
        "probe": probe,
    }


def fetch_em_board_catalog(
    board_type: str,
    *,
    on_progress: Any | None = None,
    probe: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """东财行业/概念目录（全部分页）。

    概念改用板块资金流 clist（fs=m:90+t:3），解析 JSON/JSONP。
    行业仍用原行情目录字段。
    可传入 probe_em_board_catalog() 结果复用首包；若实际页数超出探测值会动态上调。
    """
    spec = _em_board_catalog_spec(board_type)
    if not spec:
        return []
    pz = int(spec["pz"])
    max_pages = int(spec["max_pages"])
    map_row = spec["map_row"]
    label = str(spec["label"])

    def _emit(**kwargs: Any) -> None:
        if not callable(on_progress):
            return
        try:
            on_progress(
                {
                    "board_type": board_type,
                    "label": label,
                    **kwargs,
                }
            )
        except Exception:  # noqa: BLE001
            pass

    def _get_page(pn: int) -> dict[str, Any]:
        return _em_clist_page(
            board_type=board_type,
            pn=pn,
            pz=pz,
            ut=str(spec["ut"]),
            fs=str(spec["fs"]),
            fields=str(spec["fields"]),
            referer=str(spec["referer"]),
        )

    if probe and probe.get("probe") is not None:
        first = probe["probe"]
        total_hint = int(probe.get("total_hint") or 0)
        total_pages = int(probe.get("total_pages") or 0)
    else:
        _emit(page=0, total_pages=0, fetched=0, total_hint=0, probing=True)
        first = _get_page(1)
        total_hint = int((((first or {}).get("data") or {}).get("total")) or 0)
        total_pages = max(1, (total_hint + pz - 1) // pz) if total_hint > 0 else 0
        _emit(
            page=0,
            total_pages=total_pages,
            fetched=0,
            total_hint=total_hint,
            probing=False,
        )

    rows: list[dict[str, Any]] = []
    data_by_page: dict[int, dict[str, Any]] = {1: first}
    hard_cap = max(max_pages, total_pages + 20) if total_pages else max_pages

    for pn in range(1, hard_cap + 1):
        try:
            data = data_by_page.pop(pn, None) or _get_page(pn)
        except Exception as e:  # noqa: BLE001
            if pn == 1:
                raise
            _log.warning("em catalog %s stop at page %s: %s", board_type, pn, e)
            break
        page_total = int((((data or {}).get("data") or {}).get("total")) or 0)
        if page_total > total_hint:
            total_hint = page_total
            total_pages = max(total_pages, (total_hint + pz - 1) // pz)
        diff = _normalize_diff((((data or {}).get("data") or {}).get("diff")))
        if not diff:
            if total_pages <= 0:
                total_pages = max(1, pn - 1)
            break
        for row in diff:
            mapped = map_row(row)
            if mapped:
                rows.append(mapped)
        if pn > total_pages:
            total_pages = pn if len(diff) < pz else pn + 1
        _emit(
            page=pn,
            total_pages=max(total_pages, pn),
            fetched=len(rows),
            total_hint=total_hint,
            probing=False,
        )
        if len(diff) < pz:
            total_pages = pn
            _emit(
                page=pn,
                total_pages=total_pages,
                fetched=len(rows),
                total_hint=total_hint,
                probing=False,
            )
            break
        time.sleep(0.25)

    seen: set[str] = set()
    uniq: list[dict[str, Any]] = []
    for row in rows:
        if row["code"] in seen:
            continue
        seen.add(row["code"])
        uniq.append(row)
    return uniq


def fetch_ths_concept_catalog() -> list[dict[str, Any]]:
    """同花顺概念目录（委托 scheduler 实现：字母表∪gnSection）。"""
    try:
        from scheduler.ths_concept_sync import fetch_concept_catalog

        return fetch_concept_catalog(delay=0.2)
    except Exception as e:  # noqa: BLE001
        _log.warning("ths catalog via scheduler failed, fallback home scrape: %s", e)
    url = "https://q.10jqka.com.cn/gn/"
    raw = _http_get_bytes(
        url,
        timeout=20.0,
        headers={"Referer": "https://q.10jqka.com.cn/", "Accept": "text/html,*/*"},
    )
    text = raw.decode("gbk", errors="replace")
    pairs = re.findall(r"/gn/detail/code/(\d+)/[^>\"]*\"[^>]*>([^<]+)<", text)
    if not pairs:
        pairs = re.findall(r"/gn/detail/code/(\d+)/[^>]*>([^<]+)<", text)
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for cid, name in pairs:
        cid = str(cid).strip()
        name = str(name).strip()
        if not cid or not name or cid in seen:
            continue
        seen.add(cid)
        rows.append(
            {
                "source": "ths",
                "kind": "concept",
                "code": f"ths:{cid}",
                "name": name,
                "name_key": concept_name_key(name),
                "extra": {"ths_id": cid},
            }
        )
    return rows


def save_board_catalog(rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        for row in rows:
            conn.execute(
                """
                INSERT INTO board_catalog(source, kind, code, name, name_key, extra_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(source, kind, code) DO UPDATE SET
                  name=excluded.name,
                  name_key=excluded.name_key,
                  extra_json=excluded.extra_json,
                  updated_at=excluded.updated_at
                """,
                (
                    row["source"],
                    row["kind"],
                    row["code"],
                    row["name"],
                    row["name_key"],
                    json.dumps(row.get("extra") or {}, ensure_ascii=False),
                    now,
                ),
            )
        conn.commit()
    return len(rows)


def fetch_em_stock_boards(code: str, *, raise_on_error: bool = False) -> list[dict[str, Any]]:
    pure = pure_a_share_code(code)
    if not pure:
        return []
    em_code = _em_sec_prefix(pure)
    url = (
        "https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax"
        f"?code={urllib.parse.quote(em_code)}"
    )
    try:
        data = _http_get_json(
            url,
            timeout=12.0,
            headers={"Referer": "https://emweb.securities.eastmoney.com/"},
        )
    except Exception:
        if raise_on_error:
            raise
        return []
    out: list[dict[str, Any]] = []
    for row in data.get("ssbk") or []:
        if not isinstance(row, dict):
            continue
        name = str(row.get("BOARD_NAME") or "").strip()
        if not name:
            continue
        out.append(
            {
                "name": name,
                "source": "eastmoney",
                "kind": "concept",
                "boardCode": str(row.get("BOARD_CODE") or "").strip() or None,
            }
        )
    try:
        q = urllib.parse.urlencode(
            {
                "reportName": "RPT_F10_CORETHEME_BOARDTYPE",
                "columns": "ALL",
                "filter": f'(SECURITY_CODE="{pure}")',
                "pageNumber": "1",
                "pageSize": "50",
                "sortTypes": "1",
                "sortColumns": "BOARD_RANK",
                "source": "WEB",
                "client": "WEB",
            }
        )
        typed = _http_get_json(
            f"https://datacenter-web.eastmoney.com/api/data/v1/get?{q}",
            timeout=12.0,
        )
        by_name = {
            str(x.get("BOARD_NAME") or "").strip(): x
            for x in ((typed.get("result") or {}).get("data") or [])
            if isinstance(x, dict)
        }
        for item in out:
            meta = by_name.get(item["name"]) or {}
            btype = str(meta.get("BOARD_TYPE") or "").strip()
            if btype == "行业":
                item["kind"] = "industry"
            elif btype == "板块":
                item["kind"] = "region"
            else:
                item["kind"] = "concept"
    except Exception:  # noqa: BLE001
        pass
    return out


def _ths_concept_name_ok(name: str) -> bool:
    n = str(name or "").strip()
    if len(n) < 2 or len(n) > 40:
        return False
    if "展开" in n or "&nbsp" in n or n.isdigit():
        return False
    return True


def _parse_ths_concept_html(text: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _add(cid: str, name: str) -> None:
        name = str(name or "").strip()
        if not _ths_concept_name_ok(name):
            return
        key = concept_name_key(name)
        if key in seen:
            return
        seen.add(key)
        board = f"ths:{cid}" if cid else None
        out.append(
            {
                "name": name,
                "source": "ths",
                "kind": "concept",
                "boardCode": board,
            }
        )

    # F10：<a ... cid="308582" tag="光刻胶">光刻胶</a>
    for cid, name in re.findall(
        r'cid="(\d+)"[^>]*\btag="([^"]+)"',
        text or "",
    ):
        _add(cid, name)
    # 兼容旧链
    for cid, name in re.findall(
        r"/gn/detail/code/(\d+)/[^>]*>([^<]+)<",
        text or "",
    ):
        _add(cid, name)
    if out:
        return out
    # 表格 gnName（clid 为指数代码，仅有名称）
    for name in re.findall(
        r'class="gnName"[^>]*>\s*([^<]+?)\s*<',
        text or "",
    ):
        _add("", name)
    return out


def _fetch_ths_stock_concepts_html(pure: str) -> list[dict[str, Any]] | None:
    """F10 概念页兜底。失败返回 None；成功返回 list（可空）。"""
    url = f"https://basic.10jqka.com.cn/{urllib.parse.quote(pure)}/concept.html"
    try:
        raw = _http_get_bytes(
            url,
            timeout=15.0,
            headers={
                "Referer": "https://basic.10jqka.com.cn/",
                "Accept": "text/html,*/*",
            },
        )
    except Exception:  # noqa: BLE001
        return None
    text = ""
    for enc in ("gbk", "utf-8"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        text = raw.decode("utf-8", errors="replace")
    if len(text) < 200:
        return None
    return _parse_ths_concept_html(text)


def fetch_ths_stock_concepts(code: str) -> list[dict[str, Any]]:
    """同花顺个股概念：优先 stockph JSON，空则解析 F10 concept.html。"""
    items, _ok = fetch_ths_stock_concepts_result(code)
    return items


def fetch_ths_stock_concepts_result(code: str) -> tuple[list[dict[str, Any]], bool]:
    """返回 (concepts, ok)。ok=False 表示拉取失败，调用方不应清空已有 ths 标注。"""
    pure = pure_a_share_code(code)
    if not pure:
        return [], False
    url = f"https://basic.10jqka.com.cn/api/stockph/concept.php?code={urllib.parse.quote(pure)}"
    out: list[dict[str, Any]] = []
    api_ok = False
    try:
        data = _http_get_json(
            url,
            timeout=12.0,
            headers={
                "Referer": "https://basic.10jqka.com.cn/",
                "Accept": "application/json,*/*",
            },
        )
        status = data.get("status_code")
        if status is None or int(status) == 0:
            api_ok = True
            for row in data.get("data") or []:
                if not isinstance(row, dict):
                    continue
                name = str(row.get("name") or "").strip()
                if not _ths_concept_name_ok(name):
                    continue
                cid = str(row.get("cid") or row.get("plateid") or "").strip()
                out.append(
                    {
                        "name": name,
                        "source": "ths",
                        "kind": "concept",
                        "boardCode": f"ths:{cid}" if cid else None,
                    }
                )
    except Exception:  # noqa: BLE001
        api_ok = False
        out = []
    if out:
        return out, True
    html_items = _fetch_ths_stock_concepts_html(pure)
    if html_items is None:
        # API 明确空且 HTML 失败：对北交所等视为失败，避免误删
        return [], bool(api_ok and out == [] and not pure.startswith(("92", "8", "4")))
    if html_items:
        return html_items, True
    return [], api_ok


def merge_named_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    buckets: dict[tuple[str, str], dict[str, Any]] = {}
    order: list[tuple[str, str]] = []
    for row in items:
        name = str(row.get("name") or "").strip()
        if not name:
            continue
        kind = str(row.get("kind") or "concept")
        # industry/region 统一可按 board 查询，但仍分种存储
        key = (concept_name_key(name), kind)
        src = str(row.get("source") or "unknown")
        if key not in buckets:
            buckets[key] = {
                "name": name,
                "name_key": key[0],
                "kind": kind,
                "sources": [src],
            }
            order.append(key)
            continue
        cur = buckets[key]
        if src not in cur["sources"]:
            cur["sources"].append(src)
        if len(name) > len(str(cur.get("name") or "")):
            cur["name"] = name
    return [buckets[k] for k in order]


def fetch_stock_items_merged(code: str) -> list[dict[str, Any]]:
    em_items: list[dict[str, Any]] = []
    ths_items: list[dict[str, Any]] = []
    try:
        em_items = fetch_em_stock_boards(code)
    except Exception:  # noqa: BLE001
        em_items = []
    try:
        ths_items = fetch_ths_stock_concepts(code)
    except Exception:  # noqa: BLE001
        ths_items = []
    return merge_named_items([*em_items, *ths_items])


def save_stock_items(code: str, items: list[dict[str, Any]]) -> int:
    pure = pure_a_share_code(code)
    if not pure:
        return 0
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        conn.execute("DELETE FROM stock_board_map WHERE code = ?", (pure,))
        for item in items:
            conn.execute(
                """
                INSERT INTO stock_board_map(code, name_key, name, kind, sources_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    pure,
                    item["name_key"],
                    item["name"],
                    item["kind"],
                    json.dumps(item.get("sources") or [], ensure_ascii=False),
                    now,
                ),
            )
        conn.commit()
    return len(items)


def get_stock_items_from_db(
    codes: list[str],
    *,
    category: str = "all",
) -> dict[str, list[dict[str, Any]]]:
    """category: all | concept | board（board=industry+region）。"""
    pure_list = []
    seen: set[str] = set()
    for c in codes:
        p = pure_a_share_code(c)
        if p and p not in seen:
            seen.add(p)
            pure_list.append(p)
    if not pure_list:
        return {}
    init_db()
    conn = get_conn()
    placeholders = ",".join("?" for _ in pure_list)
    if category == "concept":
        kind_sql = "AND kind = 'concept'"
    elif category == "board":
        kind_sql = "AND kind IN ('industry', 'region')"
    else:
        kind_sql = ""
    with _lock:
        rows = conn.execute(
            f"""
            SELECT code, name, kind, sources_json, name_key
            FROM stock_board_map
            WHERE code IN ({placeholders}) {kind_sql}
            ORDER BY code, kind, name
            """,
            pure_list,
        ).fetchall()
    out: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        code = str(r["code"])
        try:
            sources = json.loads(r["sources_json"] or "[]")
        except json.JSONDecodeError:
            sources = []
        out.setdefault(code, []).append(
            {
                "name": str(r["name"]),
                "sources": sources if isinstance(sources, list) else [],
                "kinds": [str(r["kind"])],
                "kind": str(r["kind"]),
            }
        )
    return out


def get_catalog_from_db(
    *,
    kind: str = "concept",
    source: str = "all",
) -> list[dict[str, Any]]:
    """kind: concept|industry；source: eastmoney|ths|xuangubao|all。"""
    init_db()
    conn = get_conn()
    params: list[Any] = []
    where = ["kind = ?"]
    params.append(kind)
    if source in ("eastmoney", "ths", "sina", "xuangubao"):
        where.append("source = ?")
        params.append(source)
    with _lock:
        rows = conn.execute(
            f"""
            SELECT source, kind, code, name, name_key, extra_json, updated_at
            FROM board_catalog
            WHERE {' AND '.join(where)}
            ORDER BY name
            """,
            params,
        ).fetchall()

    if source != "all":
        items = []
        for i, r in enumerate(rows, start=1):
            try:
                extra = json.loads(r["extra_json"] or "{}")
            except json.JSONDecodeError:
                extra = {}
            if not isinstance(extra, dict):
                extra = {}
            chg = extra.get("changePercent")
            if chg is None:
                chg = extra.get("199112")
            price = extra.get("price")
            if price is None:
                price = extra.get("industryIndex")
            member_count = extra.get("memberCount")
            if member_count is None:
                member_count = extra.get("companyCount")
            quote_src = str(extra.get("quote_source") or "")
            items.append(
                {
                    "rank": i,
                    "code": str(r["code"]),
                    "name": str(r["name"]),
                    "price": price,
                    "change": extra.get("change"),
                    "changePercent": chg,
                    "totalMarketCap": extra.get("totalMarketCap"),
                    "turnoverRate": extra.get("turnoverRate"),
                    "riseCount": extra.get("riseCount"),
                    "fallCount": extra.get("fallCount"),
                    "stayCount": extra.get("stayCount"),
                    "limitUpCount": extra.get("limitUpCount"),
                    "leadingStock": extra.get("leadingStock"),
                    "leadingStockChangePercent": extra.get("leadingStockChangePercent"),
                    "leadingStockCode": extra.get("leadingStockCode"),
                    "platecode": extra.get("platecode"),
                    "zjjlr": extra.get("zjjlr"),
                    "fundFlow": extra.get("fundFlow"),
                    "mainNetInflow": extra.get("mainNetInflow"),
                    "mainNetInflowPercent": extra.get("mainNetInflowPercent"),
                    "inflow": extra.get("inflow"),
                    "outflow": extra.get("outflow"),
                    "industryIndex": extra.get("industryIndex"),
                    "memberCount": member_count,
                    "zfl": extra.get("zfl"),
                    "quoteSource": quote_src or None,
                    "statsSource": (
                        "ths_official"
                        if quote_src.startswith("ths_") and chg is not None
                        else (
                            "em_bkzj"
                            if quote_src == "em_bkzj" and chg is not None
                            else (
                                "xgb_plate_data"
                                if quote_src.startswith("xgb_") and chg is not None
                                else None
                            )
                        )
                    ),
                    "source": str(r["source"]),
                    "sources": [str(r["source"])],
                    "kind": str(r["kind"]),
                }
            )
        return items

    # 合并同名
    buckets: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for r in rows:
        name = str(r["name"])
        key = str(r["name_key"] or concept_name_key(name))
        src = str(r["source"])
        try:
            extra = json.loads(r["extra_json"] or "{}")
        except json.JSONDecodeError:
            extra = {}
        if not isinstance(extra, dict):
            extra = {}
        if key not in buckets:
            buckets[key] = {
                "code": str(r["code"]),
                "name": name,
                "source": src,
                "sources": [src],
                "kind": str(r["kind"]),
                **{
                    k: extra.get(k)
                    for k in (
                        "price",
                        "change",
                        "changePercent",
                        "totalMarketCap",
                        "turnoverRate",
                        "riseCount",
                        "fallCount",
                        "leadingStock",
                        "leadingStockChangePercent",
                        "leadingStockCode",
                        "zjjlr",
                        "mainNetInflow",
                        "mainNetInflowPercent",
                    )
                },
            }
            order.append(key)
            continue
        cur = buckets[key]
        if src not in cur["sources"]:
            cur["sources"].append(src)
        if src == "eastmoney" or (
            "eastmoney" in cur["sources"] and cur.get("source") != "eastmoney"
        ):
            cur["code"] = str(r["code"])
            cur["source"] = "eastmoney"
            for field in (
                "price",
                "change",
                "changePercent",
                "totalMarketCap",
                "turnoverRate",
                "riseCount",
                "fallCount",
                "leadingStock",
                "leadingStockChangePercent",
                "leadingStockCode",
                "zjjlr",
                "mainNetInflow",
                "mainNetInflowPercent",
            ):
                if extra.get(field) is not None:
                    cur[field] = extra.get(field)
        if len(name) > len(str(cur.get("name") or "")):
            cur["name"] = name
        cur["source"] = "eastmoney" if "eastmoney" in cur["sources"] else cur["sources"][0]

    items = []
    for i, key in enumerate(order, start=1):
        row = buckets[key]
        row["rank"] = i
        items.append(row)
    items.sort(
        key=lambda x: (
            x.get("changePercent") is not None,
            x.get("changePercent") if x.get("changePercent") is not None else -1e18,
            str(x.get("name") or ""),
        ),
        reverse=True,
    )
    for i, row in enumerate(items, start=1):
        row["rank"] = i
    return items


def _run_full_sync(*, force: bool = False) -> None:
    try:
        _set_progress(
            active=True,
            phase="catalog",
            done=0,
            total=3,
            ok_count=0,
            failed=0,
            message="同步板块/概念目录…",
            last_error=None,
        )
        _upsert_sync_meta("full", state="running", done=0, total=0, error=None)

        # 1) 目录
        catalogs: list[dict[str, Any]] = []
        for label, fetcher in (
            ("eastmoney-concept", lambda: fetch_em_board_catalog("concept")),
            ("eastmoney-industry", lambda: fetch_em_board_catalog("industry")),
            ("ths-concept", fetch_ths_concept_catalog),
        ):
            try:
                part = fetcher()
                catalogs.extend(part)
                _log.info("catalog %s: %s", label, len(part))
            except Exception as e:  # noqa: BLE001
                _log.warning("catalog %s failed: %s", label, e)
            _set_progress(done=_progress["done"] + 1, total=3)

        n_cat = save_board_catalog(catalogs)
        _upsert_sync_meta(
            "catalog",
            state="idle",
            row_count=n_cat,
            synced_at=time.time(),
            done=3,
            total=3,
        )

        # 2) 个股全量
        codes = list_cn_codes()
        total = len(codes)
        _set_progress(
            phase="stocks",
            done=0,
            total=total,
            ok_count=0,
            failed=0,
            message=f"同步个股板块/概念 0/{total}",
        )
        _upsert_sync_meta("stocks", state="running", done=0, total=total)

        ok = 0
        failed = 0
        workers = 6

        def _one(c: str) -> tuple[str, int, bool]:
            try:
                items = fetch_stock_items_merged(c)
                if items:
                    save_stock_items(c, items)
                    return c, len(items), True
                # 空也写库清旧数据
                save_stock_items(c, [])
                return c, 0, True
            except Exception as e:  # noqa: BLE001
                _log.debug("stock %s failed: %s", c, e)
                return c, 0, False

        done = 0
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_one, c) for c in codes]
            for fut in as_completed(futs):
                _code, _n, success = fut.result()
                done += 1
                if success:
                    ok += 1
                else:
                    failed += 1
                if done % 20 == 0 or done == total:
                    _set_progress(
                        done=done,
                        total=total,
                        ok_count=ok,
                        failed=failed,
                        message=f"同步个股板块/概念 {done}/{total}",
                    )
                    _upsert_sync_meta(
                        "stocks",
                        state="running",
                        done=done,
                        total=total,
                        row_count=ok,
                    )

        now = time.time()
        _upsert_sync_meta(
            "stocks",
            state="idle",
            done=total,
            total=total,
            row_count=ok,
            synced_at=now,
        )
        _upsert_sync_meta(
            "full",
            state="idle",
            done=total,
            total=total,
            row_count=ok,
            synced_at=now,
            detail={"catalog": n_cat, "stocks_ok": ok, "stocks_failed": failed},
        )
        _set_progress(
            active=False,
            phase="done",
            done=total,
            total=total,
            ok_count=ok,
            failed=failed,
            message="同步完成",
            synced_at=now,
        )
    except Exception as e:  # noqa: BLE001
        _log.exception("full board/concept sync failed")
        _upsert_sync_meta("full", state="error", error=str(e))
        _set_progress(active=False, phase="error", last_error=str(e), message="同步失败")


def get_codes_by_concept_names(
    names: list[str],
    *,
    kind: str = "concept",
    match: str = "and",
) -> list[str]:
    """按概念/板块名反查股票代码。match=and 需同时命中全部名称。"""
    keys: list[str] = []
    seen: set[str] = set()
    for n in names:
        k = concept_name_key(n)
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    if not keys:
        return []
    init_db()
    conn = get_conn()
    kind_sql = ""
    params: list[Any] = list(keys)
    if kind == "concept":
        kind_sql = "AND kind = 'concept'"
    elif kind == "board":
        kind_sql = "AND kind IN ('industry', 'region')"
    placeholders = ",".join("?" for _ in keys)
    with _lock:
        rows = conn.execute(
            f"""
            SELECT code, name_key
            FROM stock_board_map
            WHERE name_key IN ({placeholders}) {kind_sql}
            """,
            params,
        ).fetchall()
    by_code: dict[str, set[str]] = {}
    for r in rows:
        by_code.setdefault(str(r["code"]), set()).add(str(r["name_key"]))
    need = set(keys)
    out: list[str] = []
    for code, hit in by_code.items():
        if match == "and":
            if need.issubset(hit):
                out.append(code)
        elif hit & need:
            out.append(code)
    out.sort()
    return out


def list_bj_codes() -> list[str]:
    """北交所代码（92/8/4）。"""
    return [
        c
        for c in list_cn_codes()
        if c.startswith("92") or c.startswith(("8", "4"))
    ]


def _source_sql_clause(source: str | None) -> tuple[str, list[Any]]:
    """sources_json 过滤：仅保留含该平台来源的成份（含双源「东财+同花顺」）。"""
    if source in (None, "", "all"):
        return "", []
    return "AND instr(lower(sources_json), ?) > 0", [str(source).lower()]


def upsert_stock_concept_source(
    code: str,
    *,
    name: str,
    source: str = "ths",
    kind: str = "concept",
) -> bool:
    """合并写入个股概念来源。已有东财同名概念时追加 ths → 东财+同花顺。"""
    pure = pure_a_share_code(code)
    name = str(name or "").strip()
    source = str(source or "").strip().lower()
    if not pure or not name or not source:
        return False
    key = concept_name_key(name)
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        row = conn.execute(
            """
            SELECT sources_json, name FROM stock_board_map
            WHERE code = ? AND name_key = ? AND kind = ?
            """,
            (pure, key, kind),
        ).fetchone()
        if row:
            try:
                sources = json.loads(row["sources_json"] or "[]")
            except json.JSONDecodeError:
                sources = []
            if not isinstance(sources, list):
                sources = []
            sources = [str(s).lower() for s in sources if str(s).strip()]
            if source not in sources:
                sources.append(source)
            # 稳定顺序：eastmoney, ths, 其它
            order = {"eastmoney": 0, "ths": 1}
            sources = sorted(set(sources), key=lambda s: (order.get(s, 9), s))
            cur_name = str(row["name"] or name)
            if len(name) > len(cur_name):
                cur_name = name
            conn.execute(
                """
                UPDATE stock_board_map
                SET name = ?, sources_json = ?, updated_at = ?
                WHERE code = ? AND name_key = ? AND kind = ?
                """,
                (
                    cur_name,
                    json.dumps(sources, ensure_ascii=False),
                    now,
                    pure,
                    key,
                    kind,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO stock_board_map(code, name_key, name, kind, sources_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    pure,
                    key,
                    name,
                    kind,
                    json.dumps([source], ensure_ascii=False),
                    now,
                ),
            )
        conn.commit()
    return True


def remove_stock_concept_source(
    code: str,
    *,
    name: str = "",
    name_key: str = "",
    source: str = "ths",
    kind: str = "concept",
) -> bool:
    """从个股概念中移除某一来源；sources 空则删行。"""
    pure = pure_a_share_code(code)
    source = str(source or "").strip().lower()
    key = str(name_key or "").strip() or concept_name_key(name)
    if not pure or not source or not key:
        return False
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        row = conn.execute(
            """
            SELECT sources_json FROM stock_board_map
            WHERE code = ? AND name_key = ? AND kind = ?
            """,
            (pure, key, kind),
        ).fetchone()
        if not row:
            return False
        try:
            sources = json.loads(row["sources_json"] or "[]")
        except json.JSONDecodeError:
            sources = []
        if not isinstance(sources, list):
            sources = []
        sources = [str(s).lower() for s in sources if str(s).strip()]
        if source not in sources:
            return False
        sources = [s for s in sources if s != source]
        if sources:
            conn.execute(
                """
                UPDATE stock_board_map
                SET sources_json = ?, updated_at = ?
                WHERE code = ? AND name_key = ? AND kind = ?
                """,
                (json.dumps(sources, ensure_ascii=False), now, pure, key, kind),
            )
        else:
            conn.execute(
                """
                DELETE FROM stock_board_map
                WHERE code = ? AND name_key = ? AND kind = ?
                """,
                (pure, key, kind),
            )
        conn.commit()
    return True


def reconcile_stock_board_source(
    code: str,
    boards: list[dict[str, Any]],
    *,
    source: str = "ths",
    kind: str = "concept",
) -> dict[str, int]:
    """严格对齐：该股在指定 kind 下的 source 集合 = boards（多删少补）。"""
    pure = pure_a_share_code(code)
    source = str(source or "").strip().lower()
    kind = str(kind or "concept").strip().lower() or "concept"
    if not pure or not source:
        return {"added": 0, "removed": 0, "kept": 0}
    desired: dict[str, str] = {}
    for row in boards or []:
        name = str((row or {}).get("name") or "").strip()
        if source == "ths" and not _ths_concept_name_ok(name):
            continue
        if not name or len(name) < 2:
            continue
        row_kind = str((row or {}).get("kind") or kind).strip().lower() or kind
        if row_kind != kind:
            continue
        desired[concept_name_key(name)] = name

    init_db()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT name_key, name, sources_json FROM stock_board_map
            WHERE code = ? AND kind = ?
            """,
            (pure, kind),
        ).fetchall()

    removed = 0
    kept = 0
    current: set[str] = set()
    for row in rows:
        try:
            sources = json.loads(row["sources_json"] or "[]")
        except json.JSONDecodeError:
            sources = []
        if not isinstance(sources, list):
            sources = []
        sources_l = [str(s).lower() for s in sources if str(s).strip()]
        if source not in sources_l:
            continue
        key = str(row["name_key"] or "")
        current.add(key)
        if key not in desired:
            if remove_stock_concept_source(
                pure, name_key=key, source=source, kind=kind
            ):
                removed += 1
        else:
            kept += 1

    added = 0
    for key, name in desired.items():
        if upsert_stock_concept_source(pure, name=name, source=source, kind=kind):
            if key not in current:
                added += 1
    return {"added": added, "removed": removed, "kept": kept}


def reconcile_stock_ths_concepts(
    code: str,
    concepts: list[dict[str, Any]],
    *,
    kind: str = "concept",
) -> dict[str, int]:
    """严格对齐：该股同花顺概念集合 = concepts（多删少补）。"""
    return reconcile_stock_board_source(
        code, concepts, source="ths", kind=kind
    )


def reconcile_stock_em_boards(code: str, boards: list[dict[str, Any]]) -> dict[str, int]:
    """严格对齐东财行业/概念/地域（按 kind 分别多删少补）。"""
    totals = {"added": 0, "removed": 0, "kept": 0}
    by_kind: dict[str, list[dict[str, Any]]] = {}
    for row in boards or []:
        kind = str((row or {}).get("kind") or "concept").strip().lower() or "concept"
        if kind not in ("concept", "industry", "region"):
            kind = "concept"
        by_kind.setdefault(kind, []).append(row)
    for kind in ("concept", "industry", "region"):
        stats = reconcile_stock_board_source(
            code, by_kind.get(kind) or [], source="eastmoney", kind=kind
        )
        for k in totals:
            totals[k] += int(stats.get(k) or 0)
    return totals


def fetch_em_stock_boards_result(code: str) -> tuple[list[dict[str, Any]], bool]:
    """返回 (boards, ok)。HTTP 失败时 ok=False，避免误清空东财标注。"""
    try:
        return fetch_em_stock_boards(code, raise_on_error=True), True
    except Exception:  # noqa: BLE001
        return [], False


def aggregate_concept_stats_from_db(
    *,
    source: str | None = "ths",
    kind: str = "concept",
) -> dict[str, dict[str, Any]]:
    """按 name_key 聚合成份行情（本库 quote_snapshot）。

    返回 name_key -> {changePercent, riseCount, fallCount, leadingStock, ...}
    效率：一次 SQL，适合板块列表批量补字段。

    source=ths/eastmoney 时只统计 sources_json 含该平台的成份（含双源）。
    kind=concept|industry|region；industry 含 region。
    """
    init_db()
    conn = get_conn()
    src_sql, src_params = _source_sql_clause(source)
    kind = str(kind or "concept").strip().lower() or "concept"
    if kind in ("industry", "region", "board"):
        kind_sql = "AND m.kind IN ('industry', 'region')"
    else:
        kind_sql = "AND m.kind = 'concept'"
    with _lock:
        # 基础聚合
        rows = conn.execute(
            f"""
            SELECT
              m.name_key AS name_key,
              MAX(m.name) AS name,
              COUNT(*) AS member_count,
              AVG(q.change_percent) AS avg_change_percent,
              SUM(CASE WHEN q.change_percent > 0 THEN 1 ELSE 0 END) AS rise_count,
              SUM(CASE WHEN q.change_percent < 0 THEN 1 ELSE 0 END) AS fall_count,
              SUM(q.total_market_cap) AS total_market_cap,
              AVG(q.turnover_rate) AS avg_turnover_rate
            FROM stock_board_map m
            JOIN quote_snapshot q
              ON q.market = 'cn' AND q.code = m.code
            WHERE 1=1 {kind_sql} {src_sql}
            GROUP BY m.name_key
            """,
            src_params,
        ).fetchall()
        leaders = conn.execute(
            f"""
            SELECT name_key, stock_name, change_percent FROM (
              SELECT
                m.name_key AS name_key,
                q.name AS stock_name,
                q.change_percent AS change_percent,
                ROW_NUMBER() OVER (
                  PARTITION BY m.name_key
                  ORDER BY q.change_percent DESC NULLS LAST
                ) AS rn
              FROM stock_board_map m
              JOIN quote_snapshot q
                ON q.market = 'cn' AND q.code = m.code
              WHERE 1=1 {kind_sql} {src_sql}
            ) t
            WHERE rn = 1
            """,
            src_params,
        ).fetchall()
    lead_map = {
        str(r["name_key"]): {
            "leadingStock": str(r["stock_name"] or "") or None,
            "leadingStockChangePercent": (
                float(r["change_percent"])
                if r["change_percent"] is not None
                else None
            ),
        }
        for r in leaders
    }
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        key = str(r["name_key"])
        lead = lead_map.get(key) or {}
        out[key] = {
            "name": str(r["name"] or ""),
            "memberCount": int(r["member_count"] or 0),
            "changePercent": (
                float(r["avg_change_percent"])
                if r["avg_change_percent"] is not None
                else None
            ),
            "riseCount": int(r["rise_count"] or 0),
            "fallCount": int(r["fall_count"] or 0),
            "totalMarketCap": (
                float(r["total_market_cap"])
                if r["total_market_cap"] is not None
                else None
            ),
            "turnoverRate": (
                float(r["avg_turnover_rate"])
                if r["avg_turnover_rate"] is not None
                else None
            ),
            "leadingStock": lead.get("leadingStock"),
            "leadingStockChangePercent": lead.get("leadingStockChangePercent"),
            "statsSource": "db_aggregate",
        }
    return out


def enrich_board_items_from_db(
    items: list[dict[str, Any]],
    *,
    source: str | None = "ths",
    kind: str = "concept",
    only_missing: bool = True,
) -> list[dict[str, Any]]:
    """把本库聚合行情填到板块列表项（按 name_key 对齐）。

    同花顺：涨跌幅/资金/领涨股以同步字段为准；
    成份股数量、涨跌家数始终用库内成份实际统计覆盖。
    """
    if not items:
        return items
    stats = aggregate_concept_stats_from_db(source=source, kind=kind)
    if not stats:
        # 仍按已有涨跌幅排序（同步字段）
        items.sort(
            key=lambda x: (
                x.get("changePercent") is not None,
                x.get("changePercent") if x.get("changePercent") is not None else -1e18,
            ),
            reverse=True,
        )
        for i, row in enumerate(items, start=1):
            row["rank"] = i
        return items
    ths_mode = str(source or "").lower() == "ths"
    for item in items:
        key = concept_name_key(str(item.get("name") or ""))
        st = stats.get(key)
        if not st:
            if ths_mode and item.get("changePercent") is not None:
                item["statsSource"] = item.get("statsSource") or "ths_official"
            continue
        quote_src = str(item.get("quoteSource") or "")
        official = quote_src.startswith("ths_") or (
            ths_mode and item.get("changePercent") is not None
        )
        # 同步来的「公司家数」另存，卡片成份数改用库内统计
        if item.get("memberCount") is not None and item.get("thsCompanyCount") is None:
            if official or quote_src.startswith("ths_"):
                item["thsCompanyCount"] = item.get("memberCount")
        for field in (
            "changePercent",
            "riseCount",
            "fallCount",
            "totalMarketCap",
            "turnoverRate",
            "leadingStock",
            "leadingStockChangePercent",
        ):
            # 同花顺涨跌幅：只展示同步值，禁止成份聚合回填
            if ths_mode and field == "changePercent":
                continue
            # 涨跌家数：始终用库内个股涨跌实况
            if field in ("riseCount", "fallCount"):
                if st.get(field) is not None:
                    item[field] = st.get(field)
                continue
            if official and field in (
                "leadingStock",
                "leadingStockChangePercent",
            ):
                if item.get(field) is not None:
                    continue
            if only_missing and item.get(field) is not None:
                continue
            if st.get(field) is not None:
                item[field] = st.get(field)
        # 成份股数量：始终用库内实际成份数
        if st.get("memberCount") is not None:
            item["memberCount"] = st.get("memberCount")
        item["statsSource"] = (
            "ths_official"
            if official and item.get("changePercent") is not None
            else st.get("statsSource")
        )
    # 按涨跌幅重排（同步字段优先已在 item 上）
    items.sort(
        key=lambda x: (
            x.get("changePercent") is not None,
            x.get("changePercent") if x.get("changePercent") is not None else -1e18,
        ),
        reverse=True,
    )
    for i, row in enumerate(items, start=1):
        row["rank"] = i
    return items


def get_concept_board_from_db(
    code: str,
    *,
    source: str = "ths",
    kind: str = "concept",
) -> dict[str, Any] | None:
    """按 ths:ID / BK代码 / 名称 取板块元信息 + 聚合行情。"""
    raw = str(code or "").strip()
    if not raw:
        return None
    kind = str(kind or "concept").strip().lower() or "concept"
    if kind in ("industry", "region", "board"):
        kind_filter = ("industry", "region")
        kind_sql = "kind IN ('industry', 'region')"
    else:
        kind_filter = ("concept",)
        kind_sql = "kind = 'concept'"
    src = str(source or "auto").strip().lower() or "auto"
    init_db()
    conn = get_conn()
    name = ""
    board_code = raw
    name_key = ""
    resolved_source = src if src not in ("auto", "all") else None
    catalog_extra: dict[str, Any] = {}
    with _lock:
        if raw.startswith("xgb:") or (
            src == "xuangubao" and kind == "concept" and raw.isdigit()
        ):
            pid = raw.replace("xgb:", "").strip()
            row = conn.execute(
                f"""
                SELECT code, name, name_key, source, extra_json FROM board_catalog
                WHERE source = 'xuangubao' AND {kind_sql}
                  AND (code = ? OR code = ?)
                LIMIT 1
                """,
                (f"xgb:{pid}", pid),
            ).fetchone()
            if row:
                board_code = str(row["code"])
                name = str(row["name"])
                name_key = str(row["name_key"])
                resolved_source = "xuangubao"
                try:
                    catalog_extra = json.loads(row["extra_json"] or "{}")
                except json.JSONDecodeError:
                    catalog_extra = {}
                if not isinstance(catalog_extra, dict):
                    catalog_extra = {}
        if not name_key and (
            raw.startswith("ths:")
            or (raw.isdigit() and kind == "concept" and src != "xuangubao")
        ):
            cid = raw.replace("ths:", "")
            row = conn.execute(
                f"""
                SELECT code, name, name_key, source, extra_json FROM board_catalog
                WHERE source = 'ths' AND {kind_sql}
                  AND (code = ? OR code = ?)
                LIMIT 1
                """,
                (f"ths:{cid}", cid),
            ).fetchone()
            if row:
                board_code = str(row["code"])
                name = str(row["name"])
                name_key = str(row["name_key"])
                resolved_source = "ths"
                try:
                    catalog_extra = json.loads(row["extra_json"] or "{}")
                except json.JSONDecodeError:
                    catalog_extra = {}
                if not isinstance(catalog_extra, dict):
                    catalog_extra = {}
        if not name_key and raw.upper().startswith("BK"):
            row = conn.execute(
                f"""
                SELECT code, name, name_key, source, extra_json FROM board_catalog
                WHERE source = 'eastmoney' AND {kind_sql} AND code = ?
                LIMIT 1
                """,
                (raw.upper() if raw.startswith("BK") else raw,),
            ).fetchone()
            if not row:
                row = conn.execute(
                    f"""
                    SELECT code, name, name_key, source, extra_json FROM board_catalog
                    WHERE source = 'eastmoney' AND {kind_sql} AND upper(code) = ?
                    LIMIT 1
                    """,
                    (raw.upper(),),
                ).fetchone()
            if row:
                board_code = str(row["code"])
                name = str(row["name"])
                name_key = str(row["name_key"])
                resolved_source = "eastmoney"
                try:
                    catalog_extra = json.loads(row["extra_json"] or "{}")
                except json.JSONDecodeError:
                    catalog_extra = {}
                if not isinstance(catalog_extra, dict):
                    catalog_extra = {}
        if not name_key:
            name_key = concept_name_key(raw)
            order_sql = (
                "CASE source WHEN 'eastmoney' THEN 0 WHEN 'ths' THEN 1 ELSE 2 END"
                if src in ("eastmoney", "auto", "all")
                else "CASE source WHEN 'ths' THEN 0 ELSE 1 END"
            )
            if src in ("eastmoney", "ths"):
                row = conn.execute(
                    f"""
                    SELECT code, name, name_key, source, extra_json FROM board_catalog
                    WHERE {kind_sql} AND name_key = ? AND source = ?
                    LIMIT 1
                    """,
                    (name_key, src),
                ).fetchone()
            else:
                row = conn.execute(
                    f"""
                    SELECT code, name, name_key, source, extra_json FROM board_catalog
                    WHERE {kind_sql} AND name_key = ?
                    ORDER BY {order_sql}
                    LIMIT 1
                    """,
                    (name_key,),
                ).fetchone()
            if row:
                board_code = str(row["code"])
                name = str(row["name"])
                name_key = str(row["name_key"])
                resolved_source = str(row["source"] or resolved_source or "eastmoney")
                try:
                    catalog_extra = json.loads(row["extra_json"] or "{}")
                except json.JSONDecodeError:
                    catalog_extra = {}
                if not isinstance(catalog_extra, dict):
                    catalog_extra = {}
    if not name_key:
        return None
    stats_source = resolved_source or ("ths" if raw.startswith("ths:") else "eastmoney")
    if src in ("ths", "eastmoney"):
        stats_source = src
    stats = (
        aggregate_concept_stats_from_db(source=stats_source, kind=kind).get(name_key)
        or {}
    )
    # 同花顺官方同步字段（资金流/详情/gnSection）优先；涨跌幅不再回退成份聚合
    official_chg = catalog_extra.get("changePercent")
    if official_chg is None:
        official_chg = catalog_extra.get("199112")
    official_rise = catalog_extra.get("riseCount")
    official_fall = catalog_extra.get("fallCount")
    official_zjjlr = catalog_extra.get("zjjlr")
    official_leader = catalog_extra.get("leadingStock")
    official_leader_chg = catalog_extra.get("leadingStockChangePercent")
    official_members = catalog_extra.get("memberCount")
    if official_members is None:
        official_members = catalog_extra.get("companyCount")
    industry_index = catalog_extra.get("industryIndex")
    if industry_index is None:
        industry_index = catalog_extra.get("price")
    quote_src = str(catalog_extra.get("quote_source") or "")
    ths_board = stats_source == "ths" or board_code.startswith("ths:")
    has_official = quote_src.startswith("ths_") or official_chg is not None
    if ths_board:
        change_percent = official_chg  # 缺同步值则显示空，不用成份聚合
        leading = official_leader
        leading_chg = official_leader_chg
    else:
        change_percent = (
            official_chg if official_chg is not None else stats.get("changePercent")
        )
        leading = official_leader or stats.get("leadingStock")
        leading_chg = (
            official_leader_chg
            if official_leader_chg is not None
            else stats.get("leadingStockChangePercent")
        )
    # 成份数 / 涨跌家数：一律用库内成份实况
    members = stats.get("memberCount")
    if members is None:
        members = official_members
    rise_count = stats.get("riseCount")
    if rise_count is None:
        rise_count = official_rise
    fall_count = stats.get("fallCount")
    if fall_count is None:
        fall_count = official_fall
    return {
        "rank": 0,
        "code": board_code,
        "name": name or stats.get("name") or raw,
        "price": industry_index,
        "change": None,
        "changePercent": change_percent,
        "totalMarketCap": stats.get("totalMarketCap"),
        "turnoverRate": stats.get("turnoverRate"),
        "riseCount": rise_count,
        "fallCount": fall_count,
        "leadingStock": leading,
        "leadingStockChangePercent": leading_chg,
        "memberCount": members,
        "thsCompanyCount": official_members if ths_board else None,
        "platecode": catalog_extra.get("platecode"),
        "zjjlr": official_zjjlr,
        "mainNetInflow": catalog_extra.get("mainNetInflow"),
        "mainNetInflowPercent": catalog_extra.get("mainNetInflowPercent"),
        "leadingStockCode": catalog_extra.get("leadingStockCode"),
        "inflow": catalog_extra.get("inflow"),
        "outflow": catalog_extra.get("outflow"),
        "industryIndex": industry_index,
        "zfl": catalog_extra.get("zfl"),
        "quoteSource": catalog_extra.get("quote_source"),
        "source": stats_source,
        "sources": [stats_source],
        "statsSource": (
            "ths_official"
            if has_official and official_chg is not None
            else (
                "em_bkzj"
                if quote_src == "em_bkzj" and official_chg is not None
                else (stats.get("statsSource") or "db_aggregate")
            )
        ),
        "nameKey": name_key,
        "kind": kind_filter[0],
    }


def get_concept_constituents_from_db(
    code: str,
    *,
    source: str = "ths",
    kind: str = "concept",
) -> dict[str, Any]:
    """库内板块成份：按 name_key 对齐；只含该平台来源（含双源）。"""
    kind = str(kind or "concept").strip().lower() or "concept"
    meta = get_concept_board_from_db(code, source=source, kind=kind)
    if not meta:
        return {"board": None, "items": []}
    name_key = str(meta.get("nameKey") or concept_name_key(str(meta.get("name") or "")))
    init_db()
    conn = get_conn()
    filter_src = str(meta.get("source") or source)
    if source in ("ths", "eastmoney", "xuangubao"):
        filter_src = source
    elif filter_src in ("auto", "", "all"):
        if str(code).startswith("xgb:"):
            filter_src = "xuangubao"
        elif str(code).startswith("ths:"):
            filter_src = "ths"
        else:
            filter_src = "eastmoney"
    src_sql, src_params = _source_sql_clause(filter_src)
    if kind in ("industry", "region", "board"):
        kind_sql = "AND m.kind IN ('industry', 'region')"
    else:
        kind_sql = "AND m.kind = 'concept'"
    def _f(row: Any, key: str) -> float | None:
        v = row[key] if key in row.keys() else None
        if v is None:
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    with _lock:
        rows = conn.execute(
            f"""
            SELECT
              m.code AS code,
              q.name AS name,
              q.price AS price,
              q.change_amt AS change_amt,
              q.change_percent AS change_percent,
              q.rise_speed AS rise_speed,
              q.amount AS amount,
              q.volume AS volume,
              q.turnover_rate AS turnover_rate,
              q.volume_ratio AS volume_ratio,
              q.amplitude AS amplitude,
              q.pe AS pe,
              q.pb AS pb,
              q.total_market_cap AS total_market_cap,
              q.circulating_market_cap AS circulating_market_cap,
              q.open AS open,
              q.prev_close AS prev_close,
              q.high AS high,
              q.low AS low,
              q.change_percent_5d AS change_percent_5d,
              q.change_percent_10d AS change_percent_10d,
              q.change_percent_20d AS change_percent_20d,
              m.sources_json AS sources_json
            FROM stock_board_map m
            LEFT JOIN quote_snapshot q
              ON q.market = 'cn' AND q.code = m.code
            WHERE m.name_key = ? {kind_sql} {src_sql}
            ORDER BY q.change_percent DESC NULLS LAST, m.code
            """,
            [name_key, *src_params],
        ).fetchall()
    items = []
    for i, r in enumerate(rows, start=1):
        try:
            sources = json.loads(r["sources_json"] or "[]")
        except json.JSONDecodeError:
            sources = []
        if not isinstance(sources, list):
            sources = []
        items.append(
            {
                "rank": i,
                "code": str(r["code"]),
                "name": str(r["name"] or r["code"]),
                "price": _f(r, "price"),
                "change": _f(r, "change_amt"),
                "changePercent": _f(r, "change_percent"),
                "riseSpeed": _f(r, "rise_speed"),
                "amount": _f(r, "amount"),
                "volume": _f(r, "volume"),
                "turnoverRate": _f(r, "turnover_rate"),
                "volumeRatio": _f(r, "volume_ratio"),
                "amplitude": _f(r, "amplitude"),
                "pe": _f(r, "pe"),
                "pb": _f(r, "pb"),
                "totalMarketCap": _f(r, "total_market_cap"),
                "circulatingMarketCap": _f(r, "circulating_market_cap"),
                "open": _f(r, "open"),
                "prevClose": _f(r, "prev_close"),
                "high": _f(r, "high"),
                "low": _f(r, "low"),
                "changePercent5d": _f(r, "change_percent_5d"),
                "changePercent10d": _f(r, "change_percent_10d"),
                "changePercent20d": _f(r, "change_percent_20d"),
                "sources": sources,
            }
        )
    return {"board": meta, "items": items}


def _run_codes_sync(codes: list[str], *, label: str = "codes") -> None:
    try:
        uniq: list[str] = []
        seen: set[str] = set()
        for c in codes:
            p = pure_a_share_code(c)
            if p and p not in seen:
                seen.add(p)
                uniq.append(p)
        total = len(uniq)
        _set_progress(
            active=True,
            phase="stocks",
            done=0,
            total=total,
            ok_count=0,
            failed=0,
            message=f"补同步{label} 0/{total}",
            last_error=None,
        )
        ok = 0
        failed = 0
        done = 0

        def _one(c: str) -> bool:
            try:
                items = fetch_stock_items_merged(c)
                save_stock_items(c, items)
                return True
            except Exception:  # noqa: BLE001
                return False

        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(_one, c) for c in uniq]
            for fut in as_completed(futs):
                success = fut.result()
                done += 1
                if success:
                    ok += 1
                else:
                    failed += 1
                if done % 10 == 0 or done == total:
                    _set_progress(
                        done=done,
                        total=total,
                        ok_count=ok,
                        failed=failed,
                        message=f"补同步{label} {done}/{total}",
                    )
        _set_progress(
            active=False,
            phase="done",
            done=total,
            total=total,
            ok_count=ok,
            failed=failed,
            message=f"补同步{label}完成",
            synced_at=time.time(),
        )
    except Exception as e:  # noqa: BLE001
        _log.exception("codes board/concept sync failed")
        _set_progress(active=False, phase="error", last_error=str(e), message="补同步失败")


def start_full_sync(*, force: bool = False) -> dict[str, Any]:
    global _sync_thread
    with _sync_lock:
        if _progress.get("active") and _sync_thread and _sync_thread.is_alive():
            return {"ok": True, "started": False, "reason": "already_running", **get_sync_progress()}
        t = threading.Thread(
            target=_run_full_sync,
            kwargs={"force": force},
            name="board-concepts-sync",
            daemon=True,
        )
        _sync_thread = t
        t.start()
    return {"ok": True, "started": True, **get_sync_progress()}


def start_bj_resync() -> dict[str, Any]:
    """修复北交所前缀后，补拉北交所个股概念/板块。"""
    global _sync_thread
    codes = list_bj_codes()
    with _sync_lock:
        if _progress.get("active") and _sync_thread and _sync_thread.is_alive():
            return {"ok": True, "started": False, "reason": "already_running", **get_sync_progress()}
        t = threading.Thread(
            target=_run_codes_sync,
            kwargs={"codes": codes, "label": "北交所"},
            name="board-concepts-bj-sync",
            daemon=True,
        )
        _sync_thread = t
        t.start()
    return {
        "ok": True,
        "started": True,
        "codes": len(codes),
        **get_sync_progress(),
    }


def db_stats() -> dict[str, Any]:
    init_db()
    conn = get_conn()
    with _lock:
        cat = conn.execute("SELECT COUNT(*) AS c FROM board_catalog").fetchone()["c"]
        maps = conn.execute("SELECT COUNT(*) AS c FROM stock_board_map").fetchone()["c"]
        stocks = conn.execute(
            "SELECT COUNT(DISTINCT code) AS c FROM stock_board_map"
        ).fetchone()["c"]
        concepts = conn.execute(
            "SELECT COUNT(*) AS c FROM stock_board_map WHERE kind='concept'"
        ).fetchone()["c"]
        boards = conn.execute(
            "SELECT COUNT(*) AS c FROM stock_board_map WHERE kind IN ('industry','region')"
        ).fetchone()["c"]
        meta = conn.execute(
            "SELECT key, synced_at, row_count, sync_state, last_error, progress_done, progress_total FROM board_sync_meta"
        ).fetchall()
    return {
        "catalog": int(cat or 0),
        "map_rows": int(maps or 0),
        "stocks": int(stocks or 0),
        "concept_rows": int(concepts or 0),
        "board_rows": int(boards or 0),
        "meta": [
            {
                "key": r["key"],
                "synced_at": r["synced_at"],
                "row_count": r["row_count"],
                "sync_state": r["sync_state"],
                "last_error": r["last_error"],
                "progress_done": r["progress_done"],
                "progress_total": r["progress_total"],
            }
            for r in meta
        ],
    }
