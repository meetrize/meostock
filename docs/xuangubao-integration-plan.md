# 选股宝 API × 本站功能：缺口与程式级接入方案

> 依据：[`xuangubao-api-catalog.md`](./xuangubao-api-catalog.md) + 代码现状（2026-12-07）  
> 落地排期：[`xuangubao-dev-schedule.md`](./xuangubao-dev-schedule.md)（按日任务 / Ticket / 冒烟清单）  
> 目标：把已探测可用的选股宝能力，接到本站**已有页面/导航结构**上，补齐「有 API、无代理 / 有代理、无入口 / 有入口、字段不全」三类缺口。

---

## 1. 现状总览（矩阵）

| 上游 API | 本站代理 | 已有 UI / 能力 | 状态 |
|----------|----------|----------------|------|
| `pool/detail` · `limit_up` | `/api/zt/pool` · `/api/zt/limit-up` | 涨停池页、复盘、K 线涨停原因缓存 | ✅ 完整 |
| `pool/detail` · `limit_down` | 同上 | 跌停池页 | ✅ 完整 |
| `pool/detail` · `yesterday_limit_up` | 同上 | 昨天涨停页 | ✅ 完整 |
| `pool/detail` · `limit_up_broken` | `/api/zt/pool` | 炸板 Tab / `/limit-up-broken`；Scanner 仍可走其它源 | ✅ |
| `pool/detail` · `stock_chance` | **代理白名单已开** | **已明确不做页**（与涨停高度重合） | ⏸️ 有意不做 |
| `pool/detail` · 扩展池 | 真实池：`new_stock`；连板为本站派生；接近/资金等伪池已下线 | Tabs「更多池」仅连板+新股 | ✅ 已纠偏 |
| `pool/limit_up` 短路径 | 未用（等价 detail） | — | 可选 |
| `plate/rank` | 同步任务内调 | Boards「同步选股宝」 | ✅ |
| `plate/data` | `/api/zt/plate-data` + list live enrich | Boards 选股宝卡、涨停池概念分组 tip、题材页概况 | ✅ 主路径完整 |
| `plate/plate_set` | `/api/zt/plate-stocks`（含 top/bottom_leaders） | `/dashboard/plate/:id` 催化/领涨领跌/资讯链 | ✅ |
| `plate/index_history` | `/api/zt/plate-kline` | 题材页交互 K 线 | ✅ |
| `stocks/messages` | `/api/xgb/stocks/messages` | K 线侧栏「资讯」；题材成分链 `/dashboard/news` | ✅（上游偶发空 body 有回退） |
| **`surge_stock/plates`** | `/api/zt/surge/plates` | 异动页 + Boards 催化一行 + 题材页催化 | ✅ |
| **`surge_stock/stocks?normal=true`** | `/api/zt/surge/stocks` | 异动页个股栏 | ✅ |
| **`market_indicator/line`** | `/api/zt/market-indicator` | 涨停壳 / 异动页 `XgbMoodBar`；Research 默认仍本机温度计 | ✅（Research 切换可选未做） |
| 7×24 快讯 `/api/messages` 等 | 无 | 无 | 🚫 **暂不接**（匿名不可用） |

---

## 2. 缺口分类（按「缺什么」）

### A. 有代理、无产品入口 — ✅ 已补齐

| 能力 | 现状 |
|------|------|
| **炸板池** `limit_up_broken` | Tab/路由/`xgb-pool` 已接；Scanner 炸板可切选股宝（默认仍 SDK） |
| **历史日 `date=`** | `/api/zt/pool`、`/api/zt/market-indicator` 支持可选 `date`；盘中默认不传 |

### B. 有页面、字段/数据不全 — ✅ 主项已补

| 位置 | 现状 |
|------|------|
| **题材详情 `xgb-plate`** | 催化 / 领涨领跌 / 资讯链；涨幅 `change_percent_source`（选/本） |
| **Boards 选股宝卡** | 已有涨幅/领涨 + 盘中催化一句 |
| **涨停池概念分组** | 涨跌家数已有；`fund_flow` / `top_n` 组头增强仍可选 |
| **K 线资讯** | 题材成分链 `/dashboard/news`；K 线侧栏 messages |

### C. 全新能力 — ✅ 已接入

| 能力 | 本站 |
|------|------|
| 盘中异动·题材 | `/api/zt/surge/plates` + XgbSurge / Boards |
| 盘中异动·个股 | `/api/zt/surge/stocks` + XgbSurge |
| 情绪时序 | `/api/zt/market-indicator` + XgbMoodBar；Research 可切选股宝 |
| 扩展股池 | Tabs「更多池」+ 白名单 |

### D. 明确不做（本期）

- 全站 7×24 快讯（`api.xuangubao.cn/api/messages` 等）— 匿名不可用 / 需 token。  
- `stock_chance` 独立页 — 与涨停池高度重合。  
- 未知 `pool_name` 透传 — 上游对乱名仍可能返回列表，**禁止开放任意字符串**。

---

## 3. 目标架构（程式级）

```
                    ┌─────────────────────────────────────┐
                    │  flash-api.xuangubao.cn             │
                    │  pool | plate | surge | indicator   │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────▼──────────────────────┐
                    │  web/server.py  同源代理层          │
                    │  /api/zt/pool[s]                    │
                    │  /api/zt/plate-*  (已有)            │
                    │  /api/zt/surge/{plates,stocks} 新增 │
                    │  /api/zt/market-indicator      新增 │
                    │  短缓存 + pool 白名单 + 字段规范化  │
                    └──────────────┬──────────────────────┘
                                   │
          ┌────────────────────────┼────────────────────────┐
          ▼                        ▼                        ▼
   静态页 xgb-*.html        Dashboard (React)         调度/历史
   池表 / 题材详情          Boards / XgbPoolTabs      xgb_concept_sync
   embed iframe             异动页 / 情绪条           zt_history
```

**统一约定（所有新代理）：**

1. 响应包络：`{ ok, source: "xuangubao", … }`  
2. 涨跌幅输出：**百分数**（服务端 `_xgb_pct_to_percent`），前端禁止再猜 `*100`  
3. 缓存：盘中 15–45s（与现有 pool / plate live 同级）  
4. 白名单：`pool_name`、indicator `fields` 服务端枚举，禁止透传任意字符串  

---

## 4. 分阶段实施（建议顺序）

### P0 — 补齐「半接入」与安全底座（0.5–1 天）

**后端 `web/server.py`**

1. 抽出 `web/xuangubao/`（或 `web/zt_xgb/`）小模块，收敛：
   - `client.py`：HTTP + headers + `_xgb_pct_to_percent`
   - `pools.py`：白名单、`fetch_pool`、现有短缓存
   - `plates.py`：现有 plate_* 代理可逐步迁入
   - `surge.py` / `indicator.py`：新接口
2. 扩展 `_XGB_POOL_NAMES`（本期建议）：

```text
limit_up | limit_down | yesterday_limit_up | limit_up_broken
| continuous_limit_up | almost_limit_up | almost_limit_down
| near_amount_inflow | near_amount_outflow | new_stock
```

（`strong/weak/turnover/...` 先观察语义，P2 再开。）

3. `/api/zt/pool` 支持可选 `date=YYYY-MM-DD`（无数据返回 `items: []` + `empty: true`）。

**前端入口**

4. `XgbPoolTabs` + 路由 + `XgbPool.tsx` 增加 **炸板**：
   - path：`/limit-up-broken`（或 `/broken`）
   - iframe：`/limit-up-broken?embed=1` → 复用 `xgb-pool.html`（path 映射 `pool.id=limit_up_broken`）
5. `xgb-pool.html`：为 `limit_up_broken` 配默认列（开板次数、末封/开时间等已有字段优先）。

**验收：** 侧栏可进炸板池；代理拒绝未白名单 pool；date 参数可测。

---

### P1 — 盘中异动（核心新功能，1–2 天）

**后端**

```http
GET /api/zt/surge/plates
GET /api/zt/surge/stocks?normal=1
```

- 上游：`/api/surge_stock/plates`、`/api/surge_stock/stocks?normal=true`
- stocks：把 `fields`+行数组 **zip 成对象数组**；`px_change_rate` → `changePercent`（百分数）
- plates：原样 `items` + 规范化 `id` 为 string

**前端**

1. 新页 `apps/stock-dashboard/src/pages/XgbSurge/`（或挂在 XgbPool 下 Tab「异动」）
2. 布局：
   - 左：题材催化列表（name + description），点击 → `/dashboard/plate/{id}`
   - 右：异动个股表（代码/名称/涨幅/是否涨停/题材 chips/简述），点击 → K 线
3. 侧栏：在涨停分组下增加「盘中异动」
4. `sdk.ts`：`getXgbSurgePlates()` / `getXgbSurgeStocks()`，TTL 20–30s

**与现网打通**

5. Boards 选股宝卡：若 `surge/plates` 命中同 `plate_id`，卡上显示一行 **催化**（truncate）
6. 题材页 `xgb-plate`：header 旁显示「今日催化」——从 surge plates 按 id 匹配，或接口侧拼进 `plate-stocks`

**验收：** 异动页两栏有数；题材/个股可点穿；涨幅单位正确。

---

### P2 — 情绪时序 + 涨停页顶栏（1 天）

**后端**

```http
GET /api/zt/market-indicator?fields=rise_count,fall_count,limit_up_count,limit_down_count,limit_up_broken_count,limit_up_broken_ratio,market_temperature&date=
```

- fields 白名单；默认上述全集  
- 返回 `points: [{ ts, ... }]`（timestamp 转 ms 可选）

**前端**

1. 涨停池页（`xgb-pool` embed 顶或 Dashboard 壳）：迷你折线/数字条 —— 涨跌家数、涨停/跌停、炸板率、温度  
2. Research：可选「数据源：本机温度计 | 选股宝」切换，**不替换**现有 thermometer，避免行为回退  
3. 复盘页顶：收盘附近取 `line` 最后一点作摘要

**验收：** 盘中数字与选股宝站点量级一致；失败时静默降级不挡池表。

---

### P3 — 题材详情加深 + 扩展池（1–2 天）

**题材页 `xgb-plate` / `plate-stocks`**

1. 成分涨跌幅：在 tip 之外，对缺失标的批量补价（优先本地 snapshot；可选后续再探选股宝全量行情）——**标注数据源**  
2. 展示 `bottom_n` 领跌（若 plate-stocks 已含 tip 映射可透出）  
3. 个股行增加「资讯」链到 `SideNews` / `/api/xgb/stocks/messages`  
4. 产业链 chip 可点（若有子 plate id）

**扩展池 UI**

5. 涨停模块「更多」：连板池、接近涨停、接近跌停、资金流入/流出、新股  
6. 全部走同一 `xgb-pool.html` + `pool` query；列配置按 pool 切换默认可见列

**Boards**

7. 选股宝排序增加「涨停家数 / 资金」维度（字段已有）  
8. 同步任务 `xgb_concept_sync`：已含 top_n；确认夜间同步也写 leading（已做）即可

---

### P4 — 工程质量（穿插）

| 项 | 做法 |
|----|------|
| 单测 | `tests/test_xgb_pct.py`、白名单、surge zip |
| 文档 | catalog 增「本站代理」勾选表；本方案勾进度 |
| 观测 | 代理失败打短日志 + `statsSource`；前端 toast 不刷屏 |
| Scanner | 「炸板」可选切换数据源：`em` / `xgb:limit_up_broken`（P0 后） |

---

## 5. 文件级改动清单（落地时按此改）

### 后端

| 文件 | 动作 |
|------|------|
| `web/server.py` | 注册新路由；瘦身，委托 `web/xuangubao/*` |
| `web/xuangubao/client.py` | **新建** HTTP / pct / headers |
| `web/xuangubao/pools.py` | **新建** 白名单 + cache + date |
| `web/xuangubao/surge.py` | **新建** plates/stocks 规范化 |
| `web/xuangubao/indicator.py` | **新建** market_indicator |
| `web/scheduler/xgb_concept_sync.py` | 保持；可选写入 surge 催化缓存 |
| `web/zt_history/xgb_client.py` | POOLS 与白名单对齐（历史仍可只落涨跌停） |

### 前端 Dashboard

| 文件 | 动作 |
|------|------|
| `router/index.tsx` | `/limit-up-broken`、`/xgb-surge` |
| `Sidebar.tsx` | 入口 |
| `XgbPoolTabs.tsx` / `XgbPool.tsx` | Tab + iframe map |
| `pages/XgbSurge/*` | **新建** 异动页 |
| `services/sdk.ts` | surge / indicator API + TTL |
| `pages/Boards/Boards.tsx` | 催化一行（P1） |
| `pages/Research/Research.tsx` | 可选选股宝温度（P2） |

### 静态页

| 文件 | 动作 |
|------|------|
| `web/static/xgb-pool.html` | 新 pool id、顶栏情绪条、列预设 |
| `web/static/xgb-plate.html` | 催化、领跌、资讯入口、涨幅源标记 |

---

## 6. 接口契约草案（新增）

### `GET /api/zt/surge/plates`

```json
{
  "ok": true,
  "source": "xuangubao",
  "updatedAt": 1733550000,
  "items": [
    { "id": "6346009", "name": "大消费", "description": "……" }
  ]
}
```

### `GET /api/zt/surge/stocks`

```json
{
  "ok": true,
  "source": "xuangubao",
  "total": 12,
  "items": [
    {
      "symbol": "301061.SZ",
      "code": "301061",
      "name": "匠心家居",
      "price": 50.6,
      "changePercent": 16.75,
      "upLimit": false,
      "description": "……",
      "plates": [{ "id": "6346009", "name": "大消费" }]
    }
  ]
}
```

### `GET /api/zt/market-indicator`

```json
{
  "ok": true,
  "source": "xuangubao",
  "fields": ["rise_count", "limit_up_count", "market_temperature"],
  "date": null,
  "points": [
    { "timestamp": 1733550000, "rise_count": 1800, "limit_up_count": 40, "market_temperature": 55.3 }
  ]
}
```

---

## 7. 优先级与依赖

```text
P0 炸板入口 + pool 白名单/date
        │
        ▼
P1 异动 plates/stocks + 导航 + 点穿 plate/K线 ──► Boards/题材催化
        │
        ▼
P2 market_indicator 顶栏/Research 旁路
        │
        ▼
P3 扩展池 + 题材页字段加深
```

**不阻塞关系：** P2 可与 P1 后半并行；快讯全程不做。

---

## 8. 验收清单（总）

- [ ] 炸板池可从侧栏进入，数据来自选股宝 `limit_up_broken`
- [ ] `/api/zt/surge/*` 有短缓存；涨幅为百分数
- [ ] 异动题材 → plate 页、异动个股 → K 线
- [ ] 涨停页或壳上可见选股宝情绪要点（可关）
- [ ] 未白名单 pool / fields 返回 400
- [ ] 上游超时：池表/异动不整页挂死（空态或过期缓存）
- [ ] catalog / 本方案文档与代码代理表一致

---

## 9. 结论（一句话）

本站选股宝**题材链路与三大股池已齐**；最大空白是 **`surge_stock` 异动**与 **`market_indicator` 情绪**，其次是 **炸板有代理无入口** 和 **扩展 pool 未产品化**。按 P0→P3 接到现有涨停/板块导航上即可，无需重做信息架构；快讯类暂缓。
