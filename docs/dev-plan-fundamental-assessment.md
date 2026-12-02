# 基本面评估模型 — 分步开发计划

> 权威产品/模型设计（单一事实源）：[`fundamental-assessment-model.md`](./fundamental-assessment-model.md)  
> Cursor 总控计划可对照仓库外 plan；**以本文 + 设计文档为准落地**。  
> 代码落点：`web/research/` + `apps/stock-dashboard/src/pages/StockDetail/fundamental/` + `pages/FundamentalGuide/`  
> 构建：`./scripts/build_dashboard.sh` → `web/static/dashboard`  
> 本文**不构成投资建议**。

---

## 1. 拍板

| # | 决策 | 选择 |
|---|------|------|
| 1 | 分期 | **P0→P6 串行**；每阶段单独可演示出口；未完成出口不进下一阶段 |
| 2 | 并行 | 仅 **P1 与 P2 在 P0 后可短并行**；其余严格串行 |
| 3 | 文案源 | 界面释义唯一源 = `fundamental-assessment-model.md`；`moduleId` 强制映射 |
| 4 | 纲领页 | `/research/fundamental-guide`；驾驶舱内 GuideDrawer 共用渲染器 |
| 5 | 驾驶舱挂载 | 个股详情行情卡下；旧 Scorecard 降为「交易卫星」折叠 |
| 6 | 改数联动 | 前端 `FundamentalStore` + 依赖图重算；P4 起 overrides 持久化 |
| 7 | 图表 | ECharts（补 radar/sankey/gauge）+ 漏斗/流程图自定义 SVG |

---

## 2. 阶段总览

```text
P0 冻结 ─┬─► P1 纲领页只读
         └─► P2 驾驶舱 mock 联动 ─► P3 计算器 ─► P4 API ─► P5 真证据 ─► P6 扫描
```

| 阶段 | 名称 | 可演示出口 | 主要交付 | 状态 |
|------|------|------------|----------|------|
| **P0** | 方案冻结与锚点 | `moduleId` 映射表齐；文档 `<!-- ui:… -->` 标记补齐 | 口径冻结；`explain/copy.ts` | 已交付 |
| **P1** | 纲领页（只读） | `/research/fundamental-guide` 渲染本文档 + 目录锚点 | md 单源 API、Guide 页、研判入口 | 已交付（初版） |
| **P2** | 驾驶舱壳 + mock 联动 | 总览/五子页可切；改渗透率 KPI/雷达/漏斗同屏变 | Store、Explainer、DecisionStrip | 已交付 |
| **P3** | 空间 + 漏斗计算器 | 可算 `rev_pool/op_pool/industry_pv` 与 V0–V5；交叉报警 | 纯函数计算器、校验 | 已交付 |
| **P4** | Profile API + overrides | 刷新后手改仍在 | `GET/PUT fundamental-profile` | 已交付 |
| **P5** | 真证据接入 | L3/L5/L4 闸门接 Tushare/公告/产业链 | 替换 stub | 已交付 |
| **P6** | 扫描与排序 | 长线扫描/自选用新加权 + 闸门 | `fundamental_scan` 等 | 已交付 |

每阶段结束在 [`fundamental-assessment-model.md`](./fundamental-assessment-model.md) §11 记一行「P* 已交付」，并勾选本文对应清单。

---

## 3. 现有挂载点

| 能力 | 路径 |
|------|------|
| 设计文档 | [`docs/fundamental-assessment-model.md`](./fundamental-assessment-model.md) |
| 路由 | [`apps/stock-dashboard/src/router/index.tsx`](../apps/stock-dashboard/src/router/index.tsx) |
| 侧栏 / 研判总览 | `Sidebar.tsx`、`pages/Research/Research.tsx` |
| 个股详情 / Scorecard | `pages/StockDetail/` |
| Research API | [`web/research/api.py`](../web/research/api.py) |
| 财务 / 估值 / 扫描 | `fina_probe.py`、`valuation.py`、`fundamental_scan.py`、`scorecard.py` |
| 产业链关系图 | `pages/IndustrialChain/EntityRelationView.tsx` |
| ECharts | `components/charts/echartsSetup.ts`、`LazyEChart.tsx` |

---

## 4. 任务拆解

### P0 — 方案冻结与锚点

- [x] 固化 `moduleId ↔ 纲领锚点` 到前端 `explain/copy.ts`
- [x] 设计文档关键节落下补 `<!-- ui:moduleId -->`
- [x] §10 / 本文阶段表一致；口径不再大改（仅勘误）

**验收**：映射表覆盖 §12.9 全部 moduleId；抽查锚点可在 md 中搜到。

### P1 — 纲领页只读

- [x] `GET /api/research/docs/fundamental-assessment-model` 返回仓库 md（单源）
- [x] 页面 `/research/fundamental-guide`：目录 + 正文 + hash/section 定位
- [x] 研判总览入口链接；支持 `?module=` 滚到 ui 锚点

**验收**：浏览器打开纲领页可见全文与目录；改 md 刷新即变。

### P2 — 驾驶舱壳 + mock 联动

- [x] `FundamentalCockpit` 挂个股详情；`?fund=overview|space|funnel|position|finance|value`
- [x] mock `fundamental-profile` + Store 重算（至少渗透→三 KPI）
- [x] `ModuleExplainer` + 「对照纲领」链到 P1
- [x] 旧 Scorecard 折为「交易卫星」
- [x] 五子页完整图形（§12.3）：空间流程+路径折线、漏斗 SVG、财务瀑布/仪表、估值情景柱+反推

**验收**：改 mock 渗透率，总览 KPI 与漏斗宽度变化；释义可跳纲领。

### P3 — 计算器

- [x] `industry_space`：客户法 / 产量法、路径、折现、`industry_pv`
- [x] `value_funnel` V0–V5 与校验（V1≤V0、交叉 >50%）
- [x] 单测覆盖样例数字（设计文档 §9.0.6）
- [x] API：`POST /api/research/fundamental/industry-space`、`.../value-funnel`
- [x] 前端 `calc.ts` 镜像公式；空间页 path 表 + 交叉验证；漏斗页 V1–V5

**验收**：固定输入得到稳定三输出；违规有明确错误态。

### P4 — API 与持久化

- [x] `GET/PUT/DELETE .../fundamental-profile`（含 overrides）
- [x] 工作纸存储（按 symbol，SQLite）；证据→假设日志
- [x] 驾驶舱脏数据条：保存 / 放弃 / 恢复默认

**验收**：手改保存后 F5 仍在；恢复自动值可用。

### P5 — 真证据

- [x] L3 财务、L5 相对估值（经 scorecard）挂到 `fundamental-profile.evidence`
- [x] L4 公告影响红线候选（cninfo impact，尽力而为）
- [x] 冲突列表（consistency）；空位 `data_gap`
- [x] 产业链环节简图：`findChainsForSymbol` + 驾驶舱竞争地位 `ChainStrip`
- [x] 禁止用弱证据文案填满分（缺数据保持 null + data_gap）

**验收**：有权限票能出非空 L3/L5；无数据票显式缺口。

### P6 — 扫描排序

- [x] 扫描模板 `fundamental_model`：五层近似加权 + 闸门/data_gap 透出
- [x] `run_fundamental_model_scan` 接入 `scanner_run`

**验收**：排序结果可解释到 L1–L5 / 闸门字段。

### 打磨 / 待补充（P6 后）

- [x] 驾驶舱五子页 §12.3 图形（雷达/漏斗/瀑布/仪表/情景柱）
- [x] 三套默认假设模板（应用软件 / 基模 API / 算力云）+ 驾驶舱一键套用
- [x] `POST /api/research/fundamental/batch-score`；研判 widget 排名
- [x] 自选列表「五层分」列 + 按 `model_total` 排序
- [x] 驾驶舱内 GuideDrawer（共用纲领渲染器；`?guide=1`）
- [x] 申万行业 → 同业组映射；折现率按行业表（`industry_tables` + 驾驶舱套用）
- [x] 同业 treemap / 绝对估值瀑布增强
- [x] 纲领 `<!-- ui:moduleId -->` 按层落位 + 与 `copy.ts` 对账单测
- [x] L2 同业市值份额真证据（peer → share 建议）
- [x] 示范票工作纸种子（600036 / 002230 / 300750）
- [x] 各模块「释义·来源」数据/信息来源链接
- [x] 通用 AlgoPanel：每块功能区「算法」入口（默认折叠）+ 公式/参数联动

---

## 5. 目录约定（实现）

```text
docs/
  fundamental-assessment-model.md    # 模型+UI 纲领（产品化渲染源）
  dev-plan-fundamental-assessment.md # 本文：分步开发

web/research/
  docs_serve.py                      # md 单源读取
  industry_space.py                  # P3
  value_funnel.py                    # P3
  fundamental_profile.py             # P4

apps/stock-dashboard/src/pages/
  FundamentalGuide/                  # P1
  StockDetail/fundamental/           # P2+
```

---

## 6. 修订记录

| 日期 | 说明 |
|------|------|
| 2026-03-02 | 初稿：P0–P6 从设计文档 §10 落入本仓库 docs |
| 2026-03-02 | 开工：P0 锚点 + P1 纲领页 + P2 驾驶舱总览 mock 首版 |
| 2026-03-02 | **P3 交付**：industry_space/value_funnel 计算器+单测+API；驾驶舱空间/漏斗接真公式 |
| 2026-03-02 | **P4 交付**：fundamental-profile 持久化 API + 驾驶舱保存/恢复 |
| 2026-03-02 | **P5 推进**：profile.evidence 接入 L3/L5/冲突/公告闸门；驾驶舱财务/估值页展示 |
| 2026-03-02 | **P5/P6 收口**：产业链简图 ChainStrip；扫描模板 fundamental_model |
| 2026-03-02 | **打磨**：总览 ECharts 雷达 + 漏斗 SVG；策略预设/研判入口露出五层扫描 |
| 2026-03-02 | **五子页图形补齐**：SpaceFlow/PathLine、财务瀑布与仪表、情景柱与反推 |
| 2026-03-02 | **打磨续**：假设模板三套；batch-score API；自选五层分列/排序 |
| 2026-03-02 | **GuideDrawer**：驾驶舱右侧抽屉共用纲领渲染器；对照纲领默认开抽屉 |
| 2026-03-02 | **行业表**：industry_tables 折现/同业组；profile.industry_hint；套用行业默认 |
| 2026-03-02 | **同业树图**：peer-treemap API + 空间页 Treemap；估值页绝对瀑布 |
| 2026-03-02 | **锚点/L2/样例**：ui 锚点按层；L2 市值份额；示范票 sample_worksheets |
| 2026-03-02 | **可解释性**：模块来源链接；industry_pv 公式面板与参数手改 |
| 2026-03-02 | **AlgoPanel**：各面板算法入口默认折叠；公式注册表 formulas.ts |
