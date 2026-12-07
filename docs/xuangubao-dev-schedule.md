# 选股宝能力落地开发计划

> 依据：[缺口与架构方案](./xuangubao-integration-plan.md)、[API 目录](./xuangubao-api-catalog.md)  
> 编制日期：2026-12-07  
> 预估总工期：**4～6 个工作日**（单人全栈；可两人并行压到约 3～4 天）  
> 原则：接到现有涨停/板块导航；涨幅统一百分数；pool/fields 白名单；不做 7×24 快讯与 `stock_chance` 独立页。

---

## 0. 里程碑一览

| 里程碑 | 目标 | 工期 | 交付物 | 状态 |
|--------|------|------|--------|------|
| **M1** | 炸板有入口 + 代理底座可扩展 | 0.5～1 天 | 路由/Tab/白名单/`date` | ✅ |
| **M2** | 盘中异动（题材+个股）可点穿 | 1.5～2 天 | `/api/zt/surge/*` + 异动页 | ✅ |
| **M3** | 选股宝情绪条上涨停壳 | 0.5～1 天 | `/api/zt/market-indicator` + 顶栏 | ✅ |
| **M4** | 扩展池 + 题材页加深 | 1～1.5 天 | 更多池、催化/领跌/资讯链 | ✅ |
| **M5** | 收尾：文档勾选、冒烟、可选项 | 0.5 天 | 文档 + 验收清单全绿 | ✅ |

```text
M1 ──► M2 ──► M3
         │
         └──► M4（可与 M3 后半并行）──► M5
```

---

## 1. Day-by-day 排期（建议）

### Day 1 — M1：底座 + 炸板入口

| # | 任务 | 改动点 | DoD | 状态 |
|---|------|--------|-----|------|
| 1.1 | 抽出/收敛选股宝客户端 | `web/xuangubao/client.py`；`server.py` 复用 | 现有涨停池回归正常 | ✅ |
| 1.2 | 扩展 pool 白名单 + 可选 `date` | `pools.py`；`GET /api/zt/pool?pool=&date=` | 非法 pool→400；空 date→空数组 | ✅ |
| 1.3 | 炸板路由与 Tab | `router`、`Sidebar`、`XgbPoolTabs`、`XgbPool` | 侧栏可进炸板 iframe | ✅ |
| 1.4 | `xgb-pool.html` 识别 `limit_up_broken` | path → pool.id；开板次数列 | 表有数据、可排序 | ✅ |

---

### Day 2～3 — M2：盘中异动

| # | 任务 | 改动点 | DoD | 状态 |
|---|------|--------|-----|------|
| 2.1 | 代理 `GET /api/zt/surge/plates` | `surge.py` + `server.py` | `items[{id,name,description}]` | ✅ |
| 2.2 | 代理 `GET /api/zt/surge/stocks?normal=1` | fields+行 zip；百分数 | 有 total+对象数组 | ✅ |
| 2.3 | sdk 封装 | `getXgbSurgePlates/Stocks` | force 刷新可用 | ✅ |
| 2.4 | 异动页 UI | `pages/XgbSurge/` | 题材→plate；个股→K 线 | ✅ |
| 2.5 | 导航 | Sidebar + Tabs「盘中异动」 | 与涨停分组并列 | ✅ |
| 2.6 | Boards 催化一行 | `Boards.tsx` surge 对齐 | 无命中不展示 | ✅ |

---

### Day 3～4 — M3：情绪指标

| # | 任务 | 改动点 | DoD | 状态 |
|---|------|--------|-----|------|
| 3.1 | `GET /api/zt/market-indicator` | fields 白名单；`points[]` | 非法 field→400 | ✅ |
| 3.2 | 涨停壳顶栏 | `XgbMoodBar` 挂 `XgbPool`/`XgbSurge` | 失败静默 | ✅ |
| 3.3 | Research 旁路（可选） | 切换温度计；默认本机 | 本机/选股宝可切 | ✅ |

---

### Day 4～5 — M4：扩展池 + 题材加深

| # | 任务 | 改动点 | DoD | 状态 |
|---|------|--------|-----|------|
| 4.1 | 白名单再开一批 | continuous / almost / near_amount / new_stock | 仅白名单 | ✅ |
| 4.2 | 「更多池」入口 | Tabs 下拉；共用 `xgb-pool.html` | 每池有 meta | ✅ |
| 4.3 | 题材页催化 | `xgb-plate` 匹配 surge description | 有则显示 | ✅ |
| 4.4 | 题材页领跌 tip | `plate-stocks` 透出 top/bottom_leaders | 与领涨对称 | ✅ |
| 4.5 | 成分「资讯」入口 | 链到 `/dashboard/news?symbol=` | 可点开 | ✅ |
| 4.6 | 涨幅源标记（可选） | tip / 本地角标 | 题材表「选/本」角标 | ✅ |

---

### Day 5～6 — M5：收尾

| # | 任务 | DoD | 状态 |
|---|------|-----|------|
| 5.1 | 更新 catalog「本站代理」勾选表 | 与代码一致 | ✅ |
| 5.2 | 本计划 / integration-plan 勾进度 | 完成项打勾 | ✅ |
| 5.3 | 冒烟清单（见 §3）全跑一遍 | 全绿或记已知问题 | ✅ |
| 5.4 | （可选）Scanner 炸板数据源切 `xgb` | 默认 SDK；可切选股宝 | ✅ |
| 5.5 | `build_dashboard.sh` + 重启确认 | 生产路径可访问 | ✅ |

---

## 2. 任务看板（可直接当 Ticket）

### 后端

- [x] **BE-01** `web/xuangubao/client.py`：HTTP + pct  
- [x] **BE-02** pool 白名单扩展 + `date` 参数  
- [x] **BE-03** `GET /api/zt/surge/plates`  
- [x] **BE-04** `GET /api/zt/surge/stocks`（zip + 百分数）  
- [x] **BE-05** `GET /api/zt/market-indicator`  
- [x] **BE-06** `plate-stocks` 附带 `top_leaders` / `bottom_leaders`（催化仍由页内 surge 匹配）

### 前端 Dashboard

- [x] **FE-01** 炸板路由 + Sidebar + Tabs + iframe map  
- [x] **FE-02** 异动页 XgbSurge + sdk  
- [x] **FE-03** Boards 催化一行  
- [x] **FE-04** 涨停壳情绪顶栏  
- [x] **FE-05** 扩展池入口 UI  
- [x] **FE-06** （可选）Research 选股宝温度切换  
- [x] **FE-07** （可选）Scanner 炸板切源  

### 静态页

- [x] **ST-01** `xgb-pool.html`：炸板 + 扩展 pool id + 列预设  
- [x] **ST-02** 情绪条放 React 壳（`XgbMoodBar`），不重复做静态顶栏  
- [x] **ST-03** `xgb-plate.html`：催化 / 领跌 / 资讯  

### 文档与质量

- [x] **QA-01** 冒烟清单  
- [x] **DOC-01** catalog / plan 同步  

---

## 3. 冒烟验收清单

| # | 步骤 | 期望 |
|---|------|------|
| S1 | 打开当前涨停 / 跌停 / 昨涨停 | 与改前一致 |
| S2 | 打开炸板 | 有列表；连板/开板相关列可读 |
| S3 | `GET /api/zt/pool?pool=not_a_pool` | 400 |
| S4 | 打开异动页 | 题材+个股有数据（盘中）；非交易时段允许空个股但题材可有 |
| S5 | 异动题材点击 | 进入 plate 页 |
| S6 | 异动个股点击 | 打开 K 线 |
| S7 | Boards 选股宝 | 涨幅/领涨仍对；有催化则显示一句 |
| S8 | 情绪顶栏 | 有数字或安静隐藏；断网不挡池 |
| S9 | 扩展池任开一个 | 白名单内有数 |
| S10 | 题材页 | 涨幅无 128% 类错误；催化/领跌按有无显示 |

---

## 4. 风险与对策

| 风险 | 对策 |
|------|------|
| `surge/stocks` 无 `normal` 时 `items=null` | 代理强制 `normal=true`；UI 空态文案 |
| 扩展 `pool_name` 语义含糊 / 与涨停重合 | 先开少量；卡片注明「选股宝·{名}」；对比 hash 防接错 |
| 上游超时 | 沿用 pool 短缓存；异动/情绪失败不阻塞主表 |
| 百分数二次换算 | 新接口一律服务端转百分数；静态页 `fmtPct` 不再 `*100` |
| 大搬家 `server.py` 影响面 | Day1 只抽 client；路由仍挂 server，后续再迁 |

---

## 5. 明确不在本期

- 7×24 全站快讯（需 token / 上游不稳）  
- `stock_chance` 独立页  
- 任意 `pool_name` 透传  
- 替换 Research 默认温度计数据源  

---

## 6. 开始命令（开工检查）

```bash
# 服务
cd web && ../.venv/bin/python -m uvicorn server:app --host 0.0.0.0 --port 8765

# 冒烟上游（可选）
curl -sS 'https://flash-api.xuangubao.cn/api/surge_stock/plates' -H 'Referer: https://xuangubao.cn/' | head -c 200
curl -sS 'https://flash-api.xuangubao.cn/api/surge_stock/stocks?normal=true' -H 'Referer: https://xuangubao.cn/' | head -c 200

# 前端构建（Dashboard 改完后）
./scripts/build_dashboard.sh
```

---

## 7. 建议开工顺序（马上可做的第一刀）

1. **FE-01 + ST-01（炸板入口）** — 用户立刻可见，风险最低  
2. **BE-03/04 + FE-02（异动）** — 本期最大增量价值  
3. **BE-05 + FE-04（情绪）** — 增强涨停页信息密度  
4. **FE-05 + ST-03（扩展与题材加深）** — 打磨完整度  

若只能先做 **1 天**：完成 **M1 全量 + M2 的 BE-03/04 代理**（页可次日），保证后面不堵。
