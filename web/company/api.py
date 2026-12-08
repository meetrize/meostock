"""上市公司资料 API：东财公司全称 + 理杏仁实际控制人 + 风鸟工商/招投标。"""

from __future__ import annotations

import json
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from threading import Lock
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

router = APIRouter(prefix="/api/company", tags=["company"])
_log = logging.getLogger("company-api")

SPIDER_RELAY_BASE_URL = os.environ.get("SPIDER_RELAY_BASE_URL", "http://127.0.0.1:8790").rstrip("/")
SPIDER_RELAY_TIMEOUT = float(os.environ.get("SPIDER_RELAY_TIMEOUT", "20") or 20)
_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

# 简单进程内缓存：全称长 TTL；上游结果短 TTL
_NAME_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CTRL_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_BASIC_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_BID_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_NAME_TTL = 24 * 3600
_CTRL_TTL = 6 * 3600
_BASIC_TTL = 6 * 3600
_BID_TTL = 30 * 60
# 同一股票/企业全称的并发首屏请求合并，避免东财/上游冷启动被打爆
_NAME_LOCKS: dict[str, Lock] = {}
_NAME_LOCKS_GUARD = Lock()
_HTTP_RETRIES = 3
_HTTP_RETRY_SLEEP = 0.35


def _name_lock(key: str) -> Lock:
    with _NAME_LOCKS_GUARD:
        lock = _NAME_LOCKS.get(key)
        if lock is None:
            lock = Lock()
            _NAME_LOCKS[key] = lock
        return lock


def _is_transient_parse_error(err: str | None) -> bool:
    s = str(err or "")
    return (
        "Expecting value" in s
        or "JSONDecodeError" in s
        or "empty response" in s.lower()
        or "返回空" in s
        or "非 JSON" in s
        or "Unterminated string" in s
    )


def _em_code(symbol: str) -> str | None:
    """sz000158 / 000158.SZ / 000158 → SZ000158。"""
    raw = (symbol or "").strip()
    if not raw:
        return None
    up = raw.upper()
    m = re.fullmatch(r"(SH|SZ|BJ)(\d{6})", up)
    if m:
        return f"{m.group(1)}{m.group(2)}"
    m = re.fullmatch(r"(\d{6})\.(SS|SZ|BJ)", up)
    if m:
        exch = "SH" if m.group(2) == "SS" else m.group(2)
        return f"{exch}{m.group(1)}"
    low = raw.lower()
    if low.startswith(("sh", "sz", "bj")) and len(low) >= 8:
        digits = re.sub(r"\D", "", low[2:])
        if len(digits) == 6:
            return f"{low[:2].upper()}{digits}"
    digits = re.sub(r"\D", "", raw)
    if len(digits) != 6:
        return None
    # 裸码粗分：6 开头沪市，其余深市（北交所需前缀）
    if digits.startswith(("5", "6", "9")):
        return f"SH{digits}"
    return f"SZ{digits}"


def _http_json_once(
    url: str,
    *,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    timeout: float = 15.0,
    headers: dict[str, str] | None = None,
) -> tuple[int, Any]:
    data = None
    req_headers = {
        "User-Agent": _BROWSER_UA,
        "Accept": "application/json,text/plain,*/*",
    }
    if headers:
        req_headers.update(headers)
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if not raw.strip():
                return int(resp.status), {"error": "empty response", "error_code": "empty_body"}
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError as e:
                preview = raw[:120].replace("\n", " ")
                return 502, {
                    "error": str(e),
                    "error_code": "bad_json",
                    "preview": preview,
                }
            if not isinstance(payload, dict):
                return int(resp.status), {"error": "expected object", "raw": payload}
            return int(resp.status), payload
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            payload = json.loads(raw) if raw.strip() else {"error": e.reason}
        except json.JSONDecodeError:
            payload = {"error": raw.strip() or str(e.reason) or f"HTTP {e.code}"}
        if not isinstance(payload, dict):
            payload = {"error": str(payload)}
        return int(e.code), payload
    except Exception as e:  # noqa: BLE001
        return 502, {"error": str(e)}


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    timeout: float = 15.0,
    headers: dict[str, str] | None = None,
    retries: int = _HTTP_RETRIES,
) -> tuple[int, Any]:
    """带短重试：消化东财/上游冷启动偶发空 body、非 JSON。"""
    attempts = max(1, int(retries or 1))
    last_status = 502
    last_payload: Any = {"error": "request failed"}
    for i in range(attempts):
        status, payload = _http_json_once(
            url, method=method, body=body, timeout=timeout, headers=headers
        )
        last_status, last_payload = status, payload
        err = None
        if isinstance(payload, dict):
            err = payload.get("error") or payload.get("detail")
        # 成功 JSON 对象且无瞬时解析错误码
        if (
            status < 400
            and isinstance(payload, dict)
            and payload.get("error_code") not in ("empty_body", "bad_json")
            and not _is_transient_parse_error(str(err) if err else None)
        ):
            return status, payload
        # 业务 4xx（缺参等）不重试
        if 400 <= status < 500 and status != 429:
            return status, payload
        if i + 1 < attempts:
            time.sleep(_HTTP_RETRY_SLEEP * (i + 1))
            _log.warning(
                "http retry %s/%s %s %s",
                i + 1,
                attempts,
                method,
                url.split("?", 1)[0],
            )
    return last_status, last_payload


def fetch_listed_company_profile(symbol: str) -> dict[str, Any]:
    """东财 F10 公司概况：全称 gsmc 等。"""
    em = _em_code(symbol)
    if not em:
        return {"ok": False, "error": "无效代码", "error_code": "bad_symbol"}

    now = time.time()
    hit = _NAME_CACHE.get(em)
    if hit and hit[0] > now:
        return {**hit[1], "cached": True}

    lock = _name_lock(f"em:{em}")
    with lock:
        now = time.time()
        hit = _NAME_CACHE.get(em)
        if hit and hit[0] > now:
            return {**hit[1], "cached": True}

        url = (
            "https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/"
            f"CompanySurveyAjax?code={urllib.parse.quote(em)}"
        )
        status, data = _http_json(
            url,
            timeout=12.0,
            headers={"Referer": "https://emweb.securities.eastmoney.com/"},
        )
        if status >= 400 or not isinstance(data, dict) or data.get("error_code") in (
            "empty_body",
            "bad_json",
        ):
            return {
                "ok": False,
                "error": (data.get("error") if isinstance(data, dict) else None)
                or f"东财公司概况失败 HTTP {status}",
                "em_code": em,
            }

        jbzl = data.get("jbzl") if isinstance(data.get("jbzl"), dict) else {}
        company_name = str(jbzl.get("gsmc") or "").strip()
        short_name = str(jbzl.get("agjc") or "").strip()
        if not company_name:
            return {
                "ok": False,
                "error": "未解析到企业全称",
                "em_code": em,
                "raw_keys": list(data.keys())[:12],
            }

        credit_code = str(jbzl.get("gsdj") or "").strip()
        if credit_code in ("", "--"):
            credit_code = ""
        out = {
            "ok": True,
            "em_code": em,
            "company_name": company_name,
            "short_name": short_name if short_name not in ("", "--") else "",
            "credit_code": credit_code or None,
            "legal_person": str(jbzl.get("frdb") or "").strip() or None,
            "chairman": str(jbzl.get("dsz") or "").strip() or None,
            "industry": str(jbzl.get("sshy") or "").strip() or None,
            "website": str(jbzl.get("gswz") or "").strip() or None,
            "cached": False,
        }
        _NAME_CACHE[em] = (now + _NAME_TTL, {**out, "cached": True})
        return out


def _spider_err_text(data: Any) -> str:
    if not isinstance(data, dict):
        return str(data or "")
    raw = data.get("error") or data.get("detail") or ""
    if isinstance(raw, list):
        return json.dumps(raw, ensure_ascii=False)
    return str(raw)


def _request_lixinger_controllers(keyword: str) -> tuple[int, Any]:
    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/lixinger/controllers"
    return _http_json(
        url,
        method="POST",
        body={"keyword": keyword},
        timeout=max(SPIDER_RELAY_TIMEOUT, 45.0),
    )


def _normalize_lixinger_payload(
    data: dict[str, Any],
    *,
    keyword: str,
    profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from company import store as company_store

    records = data.get("records") if isinstance(data.get("records"), list) else []
    items = [company_store.snapshot_item(r) for r in records if isinstance(r, dict)]
    if not items:
        items = [company_store.snapshot_item(data)]
        items = [x for x in items if x.get("actual_controller_name")]
    latest = items[0] if items else company_store.snapshot_item({})
    stock_name = str(data.get("stock_name") or "").strip()
    company_name = (
        str((profile or {}).get("company_name") or "").strip()
        or stock_name
        or keyword
    )
    brief = (
        {
            "company_name": (profile or {}).get("company_name") or company_name,
            "short_name": (profile or {}).get("short_name") or stock_name or None,
            "em_code": (profile or {}).get("em_code"),
            "credit_code": (profile or {}).get("credit_code"),
            "legal_person": (profile or {}).get("legal_person"),
            "chairman": (profile or {}).get("chairman"),
            "industry": (profile or {}).get("industry"),
        }
        if profile
        else {"company_name": company_name, "short_name": stock_name or None}
    )
    return {
        "ok": True,
        "keyword": str(data.get("keyword") or keyword),
        "company_name": company_name,
        "stock_id": data.get("stock_id"),
        "stock_code": str(data.get("stock_code") or ""),
        "stock_name": stock_name,
        "exchange": data.get("exchange"),
        "total": int(data.get("record_count") or len(items)),
        "record_count": int(data.get("record_count") or len(items)),
        "items": items,
        "cached": bool(data.get("cached")),
        "source": "lixinger",
        "profile": brief,
        **latest,
    }


def fetch_actual_controllers(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
    keyword: str | None = None,
) -> dict[str, Any]:
    """按股票代码 / 简称 / 全称查理杏仁实际控制人。优先用 6 位代码。"""
    from company import store as company_store

    profile: dict[str, Any] | None = None
    query = (keyword or "").strip()
    if not query and symbol:
        code = company_store.pure_code(symbol)
        if len(code) == 6:
            query = code
    if not query:
        query = (company_name or "").strip()

    if len(query) < 2:
        return {
            "ok": False,
            "error": "缺少 keyword、company_name 或有效 symbol",
            "error_code": "bad_request",
        }

    cache_key = query.casefold()
    now = time.time()
    hit = _CTRL_CACHE.get(cache_key)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        return cached

    status, data = _request_lixinger_controllers(query)
    err_txt = _spider_err_text(data)

    # 没有实际控制人记录：视为成功空结果，避免全市场任务反复重打
    if status == 404 and "没有实际控制人" in err_txt:
        out = {
            "ok": True,
            "keyword": query,
            "company_name": (company_name or "").strip(),
            "stock_code": company_store.pure_code(symbol or query),
            "stock_name": "",
            "total": 0,
            "record_count": 0,
            "items": [],
            "cached": False,
            "source": "lixinger",
            "empty_reason": err_txt,
            "profile": {"company_name": company_name} if company_name else None,
            "actual_controller_name": None,
        }
        _CTRL_CACHE[cache_key] = (now + _CTRL_TTL, {**out})
        return out

    if status >= 400 or not isinstance(data, dict) or data.get("error_code"):
        err = err_txt or f"理杏仁实控人查询失败 HTTP {status}"
        return {
            "ok": False,
            "error": str(err),
            "keyword": query,
            "company_name": company_name or "",
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": profile,
        }

    out = _normalize_lixinger_payload(data, keyword=query, profile=profile)
    _CTRL_CACHE[cache_key] = (now + _CTRL_TTL, {**out})
    return out


def resolve_actual_controllers(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
    keyword: str | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """优先读库；缺库时实时查理杏仁并写入（页面回填）。"""
    from company import store as company_store

    sym = (symbol or "").strip()
    if sym and not force_refresh:
        try:
            db_hit = company_store.get_controllers_payload(sym)
        except Exception as exc:  # noqa: BLE001
            _log.warning("controllers db read failed %s: %s", sym, exc)
            db_hit = None
        if db_hit is not None:
            return db_hit

    live = fetch_actual_controllers(
        company_name=company_name, symbol=symbol or None, keyword=keyword
    )
    persist_code = sym or str(live.get("stock_code") or "")
    if live.get("ok") and persist_code:
        try:
            company_store.save_controllers_success(
                code=persist_code, symbol=sym or persist_code, payload=live
            )
            live = {
                **live,
                "from_db": False,
                "persisted": True,
                "synced_at": time.time(),
                "source": live.get("source") or "lixinger",
            }
        except Exception as exc:  # noqa: BLE001
            _log.warning("controllers persist failed %s: %s", persist_code, exc)
    return live


def _resolve_company_name(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
) -> tuple[str, dict[str, Any] | None, dict[str, Any] | None]:
    """返回 (name, profile|None, error_payload|None)。"""
    profile: dict[str, Any] | None = None
    name = (company_name or "").strip()
    if not name and symbol:
        profile = fetch_listed_company_profile(symbol)
        if not profile.get("ok"):
            return (
                "",
                profile,
                {
                    "ok": False,
                    "error": profile.get("error") or "无法解析企业全称",
                    "symbol": symbol,
                    "profile": profile,
                },
            )
        name = str(profile.get("company_name") or "").strip()
    if len(name) < 2:
        return (
            "",
            profile,
            {
                "ok": False,
                "error": "缺少 company_name 或有效 symbol",
                "error_code": "bad_request",
            },
        )
    return name, profile, None


def _profile_brief(profile: dict[str, Any] | None, name: str) -> dict[str, Any]:
    if not profile:
        return {"company_name": name}
    return {
        "company_name": profile.get("company_name") or name,
        "short_name": profile.get("short_name"),
        "em_code": profile.get("em_code"),
        "legal_person": profile.get("legal_person"),
        "chairman": profile.get("chairman"),
        "industry": profile.get("industry"),
    }


def fetch_basic_info(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
) -> dict[str, Any]:
    """按企业全称（或代码）查风鸟工商信息。"""
    name, profile, err = _resolve_company_name(company_name=company_name, symbol=symbol)
    if err:
        return err

    now = time.time()
    hit = _BASIC_CACHE.get(name)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        cached["profile"] = _profile_brief(profile, name)
        return cached

    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/riskbird/basic-info"
    status, data = _http_json(
        url,
        method="POST",
        body={"company_name": name},
        timeout=SPIDER_RELAY_TIMEOUT,
    )
    if status >= 400 or not isinstance(data, dict):
        err_msg = (
            data.get("error")
            or data.get("detail")
            or f"风鸟工商信息查询失败 HTTP {status}"
        )
        if isinstance(err_msg, list):
            err_msg = json.dumps(err_msg, ensure_ascii=False)
        return {
            "ok": False,
            "error": str(err_msg),
            "company_name": name,
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": _profile_brief(profile, name),
        }

    # 透传上游全部工商字段，前端「先显示所有信息」
    out = {
        "ok": True,
        "source": "riskbird",
        "profile": _profile_brief(profile, name),
        **{k: v for k, v in data.items() if k != "ok"},
        "company_name": str(data.get("company_name") or name),
        "cached": bool(data.get("cached")),
    }
    _BASIC_CACHE[name] = (now + _BASIC_TTL, {**out})
    return out


def fetch_bid_notices(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
    page: int = 1,
    size: int = 10,
) -> dict[str, Any]:
    """按企业全称（或代码）查风鸟招投标公告。"""
    name, profile, err = _resolve_company_name(company_name=company_name, symbol=symbol)
    if err:
        return err

    page_n = max(1, int(page or 1))
    size_n = max(1, min(100, int(size or 10)))
    cache_key = f"{name}|{page_n}|{size_n}"
    now = time.time()
    hit = _BID_CACHE.get(cache_key)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        cached["profile"] = _profile_brief(profile, name)
        return cached

    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/riskbird/bid-notices"
    status, data = _http_json(
        url,
        method="POST",
        body={"company_name": name, "page": page_n, "size": size_n},
        timeout=SPIDER_RELAY_TIMEOUT,
    )
    if status >= 400 or not isinstance(data, dict):
        err_msg = (
            data.get("error")
            or data.get("detail")
            or f"风鸟招投标公告查询失败 HTTP {status}"
        )
        if isinstance(err_msg, list):
            err_msg = json.dumps(err_msg, ensure_ascii=False)
        return {
            "ok": False,
            "error": str(err_msg),
            "company_name": name,
            "page": page_n,
            "size": size_n,
            "total": 0,
            "items": [],
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": _profile_brief(profile, name),
        }

    items = data.get("items") if isinstance(data.get("items"), list) else []
    out = {
        "ok": True,
        "source": "riskbird",
        "profile": _profile_brief(profile, name),
        "company_name": str(data.get("company_name") or name),
        "order_no": str(data.get("order_no") or ""),
        "page": int(data.get("page") or page_n),
        "size": int(data.get("size") or size_n),
        "total": int(data.get("total") or len(items)),
        "items": items,
        "cached": bool(data.get("cached")),
    }
    _BID_CACHE[cache_key] = (now + _BID_TTL, {**out})
    return out


def fetch_company_bundle(
    symbol: str,
    *,
    bid_page: int = 1,
    bid_size: int = 10,
    refresh_controllers: bool = False,
) -> dict[str, Any]:
    """个股页首屏：全称只解析一次，再并行拉工商 / 实控人 / 招投标。

    实控人优先读库；缺库时按股票代码查理杏仁并写入。工商/招投标仍走风鸟。
    """
    profile = fetch_listed_company_profile(symbol)
    name = str((profile or {}).get("company_name") or "").strip()

    def _basic() -> dict[str, Any]:
        if not name:
            return {
                "ok": False,
                "error": (profile or {}).get("error") or "无法解析企业全称",
            }
        return fetch_basic_info(company_name=name)

    def _ctrl() -> dict[str, Any]:
        return resolve_actual_controllers(
            symbol=symbol,
            company_name=name or None,
            force_refresh=refresh_controllers,
        )

    def _bids() -> dict[str, Any]:
        if not name:
            return {
                "ok": False,
                "error": (profile or {}).get("error") or "无法解析企业全称",
                "items": [],
                "total": 0,
            }
        return fetch_bid_notices(company_name=name, page=bid_page, size=bid_size)

    basic: dict[str, Any] = {"ok": False, "error": "未执行"}
    ctrl: dict[str, Any] = {"ok": False, "error": "未执行", "items": []}
    bids: dict[str, Any] = {"ok": False, "error": "未执行", "items": [], "total": 0}

    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = {
            pool.submit(_basic): "basic",
            pool.submit(_ctrl): "ctrl",
            pool.submit(_bids): "bids",
        }
        for fut in as_completed(futs):
            kind = futs[fut]
            try:
                data = fut.result()
            except Exception as exc:  # noqa: BLE001
                data = {"ok": False, "error": str(exc)}
            if kind == "basic":
                basic = data
            elif kind == "ctrl":
                ctrl = data
            else:
                bids = data

    # 附上统一 profile，避免子结果缺全称
    brief = _profile_brief(profile, name)
    for part in (basic, ctrl, bids):
        if isinstance(part, dict) and not part.get("profile"):
            part["profile"] = brief

    ok_any = bool(basic.get("ok") or ctrl.get("ok") or bids.get("ok"))
    return {
        "ok": ok_any,
        "company_name": name
        or str(ctrl.get("company_name") or ctrl.get("stock_name") or ""),
        "profile": brief,
        "basic_info": basic,
        "actual_controllers": ctrl,
        "bid_notices": bids,
        "error": None
        if ok_any
        else (
            basic.get("error")
            or ctrl.get("error")
            or bids.get("error")
            or "企业资料暂不可用"
        ),
    }


@router.get("/profile")
def company_profile(
    code: str = Query(..., description="如 sz000158 / 000158.SZ / 000158"),
) -> JSONResponse:
    """东财 F10：上市公司全称等基础资料。"""
    data = fetch_listed_company_profile(code)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_symbol" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/bundle")
def company_bundle(
    code: str = Query(..., description="如 sz002026；一次返回工商+实控人+招投标"),
    bid_page: int = Query(1, ge=1),
    bid_size: int = Query(10, ge=1, le=100),
    refresh: int = Query(0, ge=0, le=1, description="1=强制刷新实控人并写库"),
) -> JSONResponse:
    """个股详情首屏聚合，避免前端并行打三次导致冷启动空响应。"""
    data = fetch_company_bundle(
        code,
        bid_page=bid_page,
        bid_size=bid_size,
        refresh_controllers=bool(refresh),
    )
    # 有全称或任一块成功 → 200；全失败才 502
    has_name = bool((data.get("company_name") or "").strip())
    status = 200 if has_name or data.get("ok") else 502
    return JSONResponse(data, status_code=status)


@router.get("/basic-info")
def basic_info_by_code(
    code: str = Query(..., description="如 sz000158；服务端先解析全称再查风鸟工商信息"),
) -> JSONResponse:
    """按股票代码查工商信息（东财全称 + 风鸟 basic-info）。"""
    data = fetch_basic_info(symbol=code)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/basic-info")
def basic_info_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按企业全称直查风鸟工商信息。"""
    name = str((payload or {}).get("company_name") or "").strip()
    data = fetch_basic_info(company_name=name)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/bid-notices")
def bid_notices_by_code(
    code: str = Query(..., description="如 sz000158；服务端先解析全称再查风鸟招投标"),
    page: int = Query(1, ge=1, description="页码，从 1 起"),
    size: int = Query(10, ge=1, le=100, description="每页条数，最大 100"),
) -> JSONResponse:
    """按股票代码查招投标公告（东财全称 + 风鸟 bid-notices）。"""
    data = fetch_bid_notices(symbol=code, page=page, size=size)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/bid-notices")
def bid_notices_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按企业全称直查风鸟招投标公告。"""
    name = str((payload or {}).get("company_name") or "").strip()
    page = int((payload or {}).get("page") or 1)
    size = int((payload or {}).get("size") or 10)
    data = fetch_bid_notices(company_name=name, page=page, size=size)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/ultimate-controllers")
def ultimate_controllers_map(
    codes: str = Query(..., description="逗号分隔，如 000158,000001 或 sz000158"),
) -> JSONResponse:
    """行情表批量：每只股票只返回最新一条实际控制人（读库，不打上游）。"""
    from company import store as company_store

    parts = [p.strip() for p in (codes or "").split(",") if p.strip()]
    if not parts:
        return JSONResponse({"ok": False, "error": "缺少 codes"}, status_code=400)
    if len(parts) > 200:
        return JSONResponse({"ok": False, "error": "codes 最多 200 个"}, status_code=400)
    try:
        data = company_store.get_ultimate_controllers_map(parts)
    except Exception as exc:  # noqa: BLE001
        _log.warning("ultimate-controllers map failed: %s", exc)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse({"ok": True, "map": data, "count": len(data)})


@router.get("/ultimate-controllers/by-person")
def ultimate_controllers_by_person(
    name: str = Query(
        ...,
        description="姓名：匹配最新一条的最终实控人或直接控制人分段",
    ),
) -> JSONResponse:
    """行情过滤：按最新一条实控人/直接控制人分段姓名反查股票代码。"""
    from company import store as company_store

    person = str(name or "").strip()
    if not person:
        return JSONResponse({"ok": False, "error": "缺少 name"}, status_code=400)
    if len(person) > 80:
        return JSONResponse({"ok": False, "error": "name 过长"}, status_code=400)
    try:
        codes = company_store.get_codes_by_controller_person(person)
    except Exception as exc:  # noqa: BLE001
        _log.warning("ultimate-controllers by-person failed: %s", exc)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse({"ok": True, "name": person, "codes": codes, "count": len(codes)})


@router.get("/ultimate-controllers/by-type")
def ultimate_controllers_by_type(
    label: str = Query(..., description="实控人类型标签，如 国有 / 自然人"),
) -> JSONResponse:
    """行情过滤：按最新一条实控人类型标签反查股票代码。"""
    from company import store as company_store

    type_label = str(label or "").strip()
    if not type_label:
        return JSONResponse({"ok": False, "error": "缺少 label"}, status_code=400)
    if len(type_label) > 40:
        return JSONResponse({"ok": False, "error": "label 过长"}, status_code=400)
    try:
        codes = company_store.get_codes_by_controller_type(type_label)
    except Exception as exc:  # noqa: BLE001
        _log.warning("ultimate-controllers by-type failed: %s", exc)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse(
        {"ok": True, "type": type_label, "codes": codes, "count": len(codes)}
    )


@router.get("/actual-controllers")
def actual_controllers_by_code(
    code: str = Query(..., description="如 sz000158；优先读库，缺库时实时回填"),
    refresh: int = Query(0, ge=0, le=1, description="1=强制刷新并写库"),
) -> JSONResponse:
    """按股票代码查实际控制人：库优先，缺库实时回填写入。"""
    data = resolve_actual_controllers(symbol=code, force_refresh=bool(refresh))
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/actual-controllers")
def actual_controllers_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按代码/简称/全称查理杏仁（运维/调试；成功时若能解析代码则写库）。"""
    body = payload or {}
    keyword = str(body.get("keyword") or "").strip()
    name = str(body.get("company_name") or "").strip()
    code = str(body.get("code") or body.get("symbol") or "").strip() or None
    refresh = bool(body.get("refresh"))
    data = resolve_actual_controllers(
        symbol=code,
        company_name=name or None,
        keyword=keyword or None,
        force_refresh=refresh,
    )
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)
