# 选股宝 / 选股通 API 目录

> 探测日期：2026-12-07  
> 范围：公开可匿名访问的 HTTP JSON 接口（`flash-api` 为主；内容站另述）  
> 关联细文档：
> - [涨停池 `pool/detail`](./xuangubao-limit-up-pool-api.md)
> - [个股消息流 `stocks/messages`](./xuangubao-stocks-messages-api.md)

本文汇总**本站已接入**与**本次探测可用**的选股宝系 API：URL、作用、关键参数、响应要点，以及与本站代理的对应关系。

**说明**

- 建议请求头：`Accept: application/json`，`Referer: https://xuangubao.cn/`（或 `https://xuangutong.com.cn/`），`User-Agent` 使用常规浏览器。
- 成功信封多为：`{ "code": 20000, "message": "OK", "data": ... }`。
- 涨跌幅类字段多为**小数**（`0.1` = +10%），不是百分数。
- 浏览器直连常遇 CORS；本站通过 `/api/zt/*`、`/api/xgb/*` 同源代理。
- 非官方文档；字段语义为实测推断，上游可能变更。

---

## 0. 主机一览

| 主机 | 角色 | 本次探测 |
|------|------|----------|
| `flash-api.xuangubao.cn` | 行情 / 股池 / 题材 / 情绪指标 / 盘中异动 | **主站，多数接口可用** |
| `api.xuangubao.com.cn` | 内容：个股消息流等 | 历史可用；今日探测偶发 **空 body** |
| `api.xuangubao.cn` | 公开资料称有 7×24 快讯 `/api/messages` | **连接超时**，未验证 |
| `api-ddc-wscn.xuangubao.cn` | 华尔街见闻同源 DDC（lives 类） | 根路径 `ok`；`/apiv1/content/lives` 返回业务 71404 Not Found |
| `static.xuangubao.cn` / `image.xuangubao.cn` | 静态资源 | 非数据 API |
| `xuangubao.cn` / `xuangutong.com.cn` | 前端站点 | SPA；接口不在页面 HTML 内 |

---

## 1. 本站已接入（此前已知）

### 1.1 股池详情 — `GET /api/pool/detail`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/pool/detail` |
| 作用 | 盘中各类股票池快照（涨停、跌停、炸板、昨日涨停等） |
| 关键参数 | `pool_name`；可选 `date=YYYY-MM-DD`（历史日；无数据时 `data: null`） |
| 本站代理 | `GET /api/zt/pool?pool=…`，`GET /api/zt/limit-up`，`GET /api/zt/limit-pool` |
| 细文档 | [xuangubao-limit-up-pool-api.md](./xuangubao-limit-up-pool-api.md) |

**已验证 `pool_name`（语义明确、样本量区分度高）：**

| `pool_name` | 作用 | 2026-12-07 约样本量 |
|-------------|------|---------------------|
| `limit_up` | 当前涨停 | 53 |
| `limit_down` | 当前跌停 | 32 |
| `yesterday_limit_up` | 昨日涨停 | 39 |
| `limit_up_broken` | 炸板（曾涨停后打开） | 21 |
| `stock_chance` | 机会池（成分与涨停池不同） | 53 |
| `new_stock` | 新股相关 | 1 |

**同 path 另测可用（成分与涨停池不同，命名自字面推断）：**

| `pool_name` | 推断用途 |
|-------------|---------|
| `near_amount_inflow` | 近端资金流入相关排序池 |
| `near_amount_outflow` | 近端资金流出相关排序池 |
| `continuous_limit_up` | 连板 / 持续涨停倾向（样本多含多板） |
| `almost_limit_up` | 接近涨停 |
| `almost_limit_down` | 接近跌停 |
| `st_risk` | ST / 风险相关 |
| `strong` / `weak` | 强弱池 |
| `turnover` | 换手相关 |
| `huge_volume` | 放量相关 |
| `abnormal_amount` / `abnormal` | 异动金额 / 异动 |
| `yidong` | 异动（命名直译） |

**注意：** 任意未知 `pool_name`（如 `foo_bar_not_exist`）也可能返回一串列表（HTTP 200），**不会报错**。接入时务必用已知池名，并用成分哈希校验是否真是目标池。

单条字段含：`symbol`、`stock_chi_name`、`price`、`change_percent`、`limit_up_days`、`surge_reason`、封单/开板时间线等（详见涨停池细文档）。

### 1.2 股池短路径（等价别名）

| URL | 作用 |
|-----|------|
| `https://flash-api.xuangubao.cn/api/pool/limit_up` | 同 `pool/detail?pool_name=limit_up` |
| `https://flash-api.xuangubao.cn/api/pool/limit_down` | 同 `pool/detail?pool_name=limit_down` |

### 1.3 题材排序 ID — `GET /api/plate/rank`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/plate/rank` |
| 作用 | 按某字段排序返回题材 `plate_id` 列表（通常仅 ID，无名称） |
| 参数 | `count`（如 10000）；`field`：实测 `core_avg_pcp`、`fund_flow` 可用；`limit_up_count` 本次返回 `null` |
| 本站 | 选股宝概念同步：`web/scheduler/xgb_concept_sync.py` |

示例：`…/api/plate/rank?count=10000&field=core_avg_pcp`

### 1.4 题材概况 — `GET /api/plate/data`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/plate/data` |
| 作用 | 批量题材概况：名称、核心均涨、涨跌家数、涨停家数、资金流、成分代码、领涨/领跌 tip 等 |
| 参数 | `plates`：逗号分隔 plate_id（建议 ≤40/批）；`fields`：逗号分隔字段名 |
| 本站代理 | `GET /api/zt/plate-data`；列表实时补行情 / 概念页概况 |

常用 `fields`：

```
plate_name,core_avg_pcp,rise_count,fall_count,stay_count,
limit_up_count,fund_flow,stocks,core_stocks,top_n_stocks,bottom_n_stocks
```

- `core_avg_pcp`：核心均涨（小数）
- `top_n_stocks.items[]`：领涨 tip（`stock_chi_name` / `change_percent` / `symbol`）
- `bottom_n_stocks`：领跌 tip

### 1.5 题材详情（成分 + 文案）— `GET /api/plate/plate_set`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/plate/plate_set?id={plate_id}` |
| 作用 | 单题材详情：描述、产业链、成分（含 `desc`/`core_flag`）、均涨等 |
| 参数 | **`id`**（`plate_id` / `plates` 参数实测无效） |
| 本站代理 | `GET /api/zt/plate-stocks`（详情页成分表） |

### 1.6 题材指数日线 — `GET /api/plate/index_history`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/plate/index_history` |
| 作用 | 概念指数 OHLC 日线 |
| 参数 | `plate_id`、`index_type`（实测 1/2）、`data_count` |
| 本站代理 | `GET /api/zt/plate-kline` |
| 页面 | `/dashboard/plate/{id}` 嵌入交互 K 线 |

响应 `data[]`：`date_time`（Unix 秒）、`open`/`high`/`low`/`close`。

### 1.7 个股消息流 — `GET /api/stocks/messages`

| 项 | 说明 |
|----|------|
| URL | `https://api.xuangubao.com.cn/api/stocks/messages` |
| 作用 | 按股票聚合的资讯 / 公告 / 栏目文章时间线 |
| 参数 | `Symbol`（如 `603960.SS`）、`Limit`、`Mark`（翻页） |
| 本站代理 | `GET /api/xgb/stocks/messages` |
| 细文档 | [xuangubao-stocks-messages-api.md](./xuangubao-stocks-messages-api.md) |

**2026-12-07 探测：** 上游偶发 HTTP 200 + **空 body**；本站代理有 feedgen 回退逻辑。

---

## 2. 本次新确认（盘中异动 / 情绪）

### 2.1 异动题材催化 — `GET /api/surge_stock/plates`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/surge_stock/plates` |
| 作用 | **盘中异动 / 热点题材列表**：题材 id、名称、催化文案（description） |
| 参数 | 可选 `limit`（影响不明，列表仍可很长） |
| 响应 | `data.items[]`：`{ id, name, description }`；另有 `timestamp`、`manual_updated_at` |
| 本站 | `GET /api/zt/surge/plates` |

示例（截断）：大消费 / 房地产 / 后量子密码 … 各带一句催化说明。

### 2.2 异动个股 — `GET /api/surge_stock/stocks`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/surge_stock/stocks` |
| 作用 | **盘中异动个股**：代码、名称、现价、涨跌幅、流通市值、简述、是否涨停、所属题材等 |
| 参数 | 无参时 `items` 可能为 `null`；实测 **`?normal=true`** 返回行数据 |
| 响应 | `data.fields` + `data.items`（行数组，与 fields 对齐） |
| 本站 | `GET /api/zt/surge/stocks?normal=1`（代理强制 normal） |

`fields` 实测：

`code, prod_name, cur_price, px_change_rate, circulation_value, description, enter_time, up_limit, plates, time_on_market, turnover_ratio, m_days_n_boards, report_id, report_title, report_type, report_url, …`

### 2.3 市场情绪时序 — `GET /api/market_indicator/line`

| 项 | 说明 |
|----|------|
| URL | `https://flash-api.xuangubao.cn/api/market_indicator/line` |
| 作用 | 盘中（及历史日）市场指标折线：上涨家数、涨停家数、炸板率、市场温度等 |
| 参数 | `fields`（逗号分隔）；可选 `date=YYYY-MM-DD` |
| 本站 | `GET /api/zt/market-indicator`（fields 白名单） |

**已验证可用 `fields`：**

| field | 含义 |
|-------|------|
| `rise_count` | 上涨家数 |
| `fall_count` | 下跌家数 |
| `limit_up_count` | 涨停家数 |
| `limit_down_count` | 跌停家数 |
| `limit_up_broken_count` | 炸板家数 |
| `limit_up_broken_ratio` | 炸板率 |
| `market_temperature` | 市场温度（数值） |

`sentiment`、`highest_limit_up_days` 路径可用，但样本点多为 `null`。

示例：

```
https://flash-api.xuangubao.cn/api/market_indicator/line?fields=rise_count,fall_count,limit_up_count,limit_down_count,limit_up_broken_count,limit_up_broken_ratio,market_temperature
```

---

## 3. 快讯 / 7×24（探测结论）

公开资料与旧文常见写法：

| 声称 URL | 作用 | 2026-12-07 实测 |
|----------|------|----------------|
| `https://api.xuangubao.cn/api/messages?channel=a-stock&limit=20` | A 股频道快讯 | **连接超时** |
| `https://api.xuangubao.com.cn/api/messages?channel=a-stock&limit=3` | 同上（.com.cn） | HTTP 200 **空 body** |
| `https://api-ddc-wscn.xuangubao.cn/apiv1/content/lives?channel=a-stock-channel` | 见闻式 lives | 业务码 **71404 Not Found** |
| `https://api.wallstreetcn.com/apiv1/content/lives?…` | 见闻正式域 | **403** |

社区反馈：部分「选股宝快讯」现需登录 token。  
**结论：** 快讯类接口**当前无法稳定匿名拉取**；个股维度资讯仍优先走 `api.xuangubao.com.cn/api/stocks/messages`（及本站代理 + 回退）。

---

## 4. 探测为 404 / 无效的路径（节选）

以下在 `flash-api.xuangubao.cn` 返回 `{"message":"Not Found"}`：

- `/api/market/sentiment`
- `/api/market_indicator/home`、`/api/market_indicator/realtime`
- `/api/live/list`、`/api/news/flash`、`/api/event/list`
- `/api/plate/list`、`/api/plate/hot`
- `/api/messages`
- `/api/stock/plates`、`/api/stocks/plates`

---

## 5. 本站代理对照表

| 上游 | 本站 | 用途 |
|------|------|------|
| `flash-api…/api/pool/detail` | `/api/zt/pool`、`/api/zt/limit-up`、`/api/zt/limit-pool` | 涨停/跌停等池 |
| `flash-api…/api/plate/data` | `/api/zt/plate-data`；Boards 选股宝列表 live 补行情 | 题材概况 |
| `flash-api…/api/plate/plate_set` + `plate/data` | `/api/zt/plate-stocks`（含 top/bottom_leaders） | 题材详情+成分+领涨领跌 |
| `flash-api…/api/plate/index_history` | `/api/zt/plate-kline` | 题材日 K |
| `flash-api…/api/plate/rank` + `plate/data` | 定时/手动「同步选股宝」 | 全概念目录 |
| `api.xuangubao.com.cn/api/stocks/messages` | `/api/xgb/stocks/messages` | K 线侧栏资讯 |
| `flash-api…/api/surge_stock/plates` | `/api/zt/surge/plates` | 盘中异动题材 |
| `flash-api…/api/surge_stock/stocks` | `/api/zt/surge/stocks` | 盘中异动个股 |
| `flash-api…/api/market_indicator/line` | `/api/zt/market-indicator` | 情绪顶栏 |

---

## 6. 推荐阅读顺序（接入新功能）

1. **涨停复盘 / 池子**：`pool/detail`（+ 可选短路径 `pool/limit_up`）  
2. **题材榜 / 概念页**：`plate/rank` → `plate/data` → `plate_set` / `index_history`  
3. **盘中异动**：`surge_stock/plates` + `surge_stock/stocks?normal=true`  
4. **情绪仪表**：`market_indicator/line`  
5. **个股资讯**：`stocks/messages`（内容站；注意空 body）  
6. **全市场快讯**：暂无稳定匿名接口，勿强依赖

---

## 7. 变更记录

| 日期 | 内容 |
|------|------|
| 2026-11-23 | 初版涨停池、个股消息流分文档 |
| 2026-12-07 | 汇总目录；确认 `surge_stock`、`market_indicator`、扩展 `pool_name`；记录快讯类不可用状态 |
| 2026-12-07 | M1–M4 落地：异动/情绪/扩展池/题材领跌资讯代理已接入 |
