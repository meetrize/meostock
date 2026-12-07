/**
 * 个股 Hero：上市公司全称 + 工商信息 + 实际控制人 + 招投标公告
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getBidNoticesByCode,
  getCompanyBundleByCode,
  type ActualControllerItem,
  type ActualControllersResult,
  type BidNoticeItem,
  type BidNoticesResult,
  type CompanyBasicInfo,
} from '@/services/sdk';
import styles from './ActualControllersStrip.module.css';

const BID_PAGE_SIZE = 10;

/** 工商字段展示顺序与中文标签（先全部展示） */
const BASIC_INFO_FIELDS: Array<{ key: keyof CompanyBasicInfo | string; label: string }> = [
  { key: 'ent_name', label: '企业名称' },
  { key: 'english_name', label: '英文名' },
  { key: 'history_name', label: '曾用名' },
  { key: 'ent_status', label: '经营状态' },
  { key: 'legal_person', label: '法定代表人' },
  { key: 'legal_person_type', label: '代表人类型' },
  { key: 'establish_date', label: '成立日期' },
  { key: 'approval_date', label: '核准日期' },
  { key: 'registered_capital', label: '注册资本' },
  { key: 'registered_capital_amount', label: '注册资本数值' },
  { key: 'paid_in_capital', label: '实缴资本' },
  { key: 'insured_count', label: '参保人数' },
  { key: 'insured_year', label: '参保年份' },
  { key: 'annual_report_employee_count', label: '年报从业人数' },
  { key: 'ent_type', label: '企业类型' },
  { key: 'industry_name', label: '所属行业' },
  { key: 'region_name', label: '所属地区' },
  { key: 'address', label: '注册地址' },
  { key: 'mailing_address', label: '通信地址' },
  { key: 'register_org', label: '登记机关' },
  { key: 'credit_code', label: '统一社会信用代码' },
  { key: 'tax_id', label: '纳税人识别号' },
  { key: 'org_code', label: '组织机构代码' },
  { key: 'reg_no', label: '工商注册号' },
  { key: 'ent_id', label: '企业 ID' },
  { key: 'order_no', label: '风鸟 orderNo' },
  { key: 'intro', label: '企业简介' },
  { key: 'business_scope', label: '经营范围' },
  { key: 'cached', label: '缓存命中' },
];

const SKIP_EXTRA_KEYS = new Set([
  'ok',
  'error',
  'source',
  'profile',
  'company_name',
  ...BASIC_INFO_FIELDS.map((f) => f.key),
]);

function controllerName(item: ActualControllerItem | null | undefined): string {
  return String(item?.actual_controller_name || item?.controller_name || '').trim();
}

function formatHoldingShares(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return '';
  const n = Number(value);
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2).replace(/\.00$/, '')}亿股`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(2).replace(/\.00$/, '')}万股`;
  return `${n}股`;
}

function formatBasicValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function roleChipClass(role: string | null | undefined): string {
  const t = String(role || '');
  if (t.includes('中标')) return styles.roleWin;
  if (t.includes('招标')) return styles.roleBid;
  return '';
}

export function ActualControllersStrip({ code }: { code: string }) {
  const [ctrl, setCtrl] = useState<ActualControllersResult | null>(null);
  const [basic, setBasic] = useState<CompanyBasicInfo | null>(null);
  const [bids, setBids] = useState<BidNoticesResult | null>(null);
  const [bidItems, setBidItems] = useState<BidNoticeItem[]>([]);
  const [bidPage, setBidPage] = useState(1);
  const [bidLoadingMore, setBidLoadingMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadBundle = useCallback(async () => {
    if (!code) {
      setCtrl(null);
      setBasic(null);
      setBids(null);
      setBidItems([]);
      setBidPage(1);
      return;
    }
    setLoading(true);
    setBidPage(1);
    try {
      const bundle = await getCompanyBundleByCode(code, {
        bidPage: 1,
        bidSize: BID_PAGE_SIZE,
      });
      setBasic(bundle.basic_info);
      setCtrl(bundle.actual_controllers);
      setBids(bundle.bid_notices);
      setBidItems(Array.isArray(bundle.bid_notices.items) ? bundle.bid_notices.items : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBasic({ ok: false, error: msg });
      setCtrl({ ok: false, items: [], error: msg });
      setBids({ ok: false, items: [], total: 0, error: msg });
      setBidItems([]);
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!code) {
        setCtrl(null);
        setBasic(null);
        setBids(null);
        setBidItems([]);
        setBidPage(1);
        return;
      }
      setLoading(true);
      setBidPage(1);
      try {
        const bundle = await getCompanyBundleByCode(code, {
          bidPage: 1,
          bidSize: BID_PAGE_SIZE,
        });
        if (cancelled) return;
        setBasic(bundle.basic_info);
        setCtrl(bundle.actual_controllers);
        setBids(bundle.bid_notices);
        setBidItems(Array.isArray(bundle.bid_notices.items) ? bundle.bid_notices.items : []);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setBasic({ ok: false, error: msg });
        setCtrl({ ok: false, items: [], error: msg });
        setBids({ ok: false, items: [], total: 0, error: msg });
        setBidItems([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);

  const loadMoreBids = useCallback(async () => {
    if (!code || bidLoadingMore) return;
    const nextPage = bidPage + 1;
    setBidLoadingMore(true);
    try {
      const res = await getBidNoticesByCode(code, { page: nextPage, size: BID_PAGE_SIZE });
      setBids(res);
      if (res.ok && res.items.length) {
        setBidItems((prev) => {
          const seen = new Set(prev.map((x) => x.notice_id || `${x.title}-${x.publish_date}`));
          const merged = [...prev];
          for (const item of res.items) {
            const key = item.notice_id || `${item.title}-${item.publish_date}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(item);
          }
          return merged;
        });
        setBidPage(nextPage);
      }
    } finally {
      setBidLoadingMore(false);
    }
  }, [bidLoadingMore, bidPage, code]);

  const companyName =
    basic?.profile?.company_name ||
    basic?.company_name ||
    basic?.ent_name ||
    ctrl?.profile?.company_name ||
    ctrl?.company_name ||
    bids?.company_name ||
    '';

  const controllers = useMemo(() => ctrl?.items || [], [ctrl?.items]);
  const latest = controllers[0] || null;
  const history = controllers.slice(1, 8);

  const basicRows = useMemo(() => {
    if (!basic?.ok) return [];
    const rows: Array<{ key: string; label: string; value: string; wide?: boolean }> = [];
    for (const field of BASIC_INFO_FIELDS) {
      const raw = basic[field.key as keyof CompanyBasicInfo];
      const value = formatBasicValue(raw);
      if (!value) continue;
      rows.push({
        key: String(field.key),
        label: field.label,
        value,
        wide:
          field.key === 'business_scope' ||
          field.key === 'intro' ||
          field.key === 'address' ||
          field.key === 'mailing_address' ||
          field.key === 'industry_name',
      });
    }
    for (const [key, raw] of Object.entries(basic)) {
      if (SKIP_EXTRA_KEYS.has(key)) continue;
      const value = formatBasicValue(raw);
      if (!value) continue;
      rows.push({ key, label: key, value });
    }
    return rows;
  }, [basic]);

  const bidTotal = Number(bids?.total) || 0;
  const hasMoreBids = bidItems.length < bidTotal;

  if (loading && !basic && !ctrl && !bids) {
    return (
      <div className={styles.strip}>
        <div className={styles.muted}>加载上市公司工商 / 实控人 / 招投标…</div>
      </div>
    );
  }

  const hasAnything =
    Boolean(companyName) ||
    basicRows.length > 0 ||
    controllers.length > 0 ||
    bidItems.length > 0 ||
    Boolean(basic?.error) ||
    Boolean(ctrl?.error) ||
    Boolean(bids?.error);

  if (!hasAnything) {
    return null;
  }

  return (
    <div className={styles.strip}>
      {companyName ? (
        <div className={styles.companyRow} title={companyName}>
          <span className={styles.label}>上市公司</span>
          <span className={styles.companyName}>{companyName}</span>
        </div>
      ) : null}

      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <span className={styles.label}>工商信息</span>
          {basic?.cached ? <span className={styles.muted}>缓存</span> : null}
        </div>
        {basicRows.length > 0 ? (
          <dl className={styles.basicGrid}>
            {basicRows.map((row) => (
              <div
                key={row.key}
                className={`${styles.basicItem} ${row.wide ? styles.basicWide : ''}`}
              >
                <dt className={styles.basicLabel}>{row.label}</dt>
                <dd className={styles.basicValue} title={row.value}>
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className={styles.basicEmpty}>
            <span className={styles.muted}>
              {basic && !basic.ok ? basic.error || '工商信息暂不可用' : '暂无工商信息'}
            </span>
            {basic && !basic.ok ? (
              <button
                type="button"
                className={styles.moreBtn}
                disabled={loading}
                onClick={() => void loadBundle()}
              >
                {loading ? '重试中…' : '重试'}
              </button>
            ) : null}
          </div>
        )}
      </div>

      {latest ? (
        <div className={styles.ctrlBlock}>
          <div className={styles.ctrlHeader}>
            <span className={styles.label}>实际控制人</span>
            {ctrl?.record_count && ctrl.record_count > 1 ? (
              <span className={styles.muted}>{ctrl.record_count} 期</span>
            ) : null}
            {ctrl?.synced_at ? (
              <span className={styles.muted} title={ctrl.from_db ? '来自本地库' : '刚回填入库'}>
                {new Date(Number(ctrl.synced_at) * 1000).toLocaleString('zh-CN', {
                  hour12: false,
                })}
              </span>
            ) : null}
          </div>
          <ul className={styles.ctrlList}>
            <li className={styles.ctrlItem}>
              <div className={styles.ctrlMain}>
                <span className={styles.ctrlName} title={controllerName(latest) || '—'}>
                  {controllerName(latest) || '—'}
                </span>
                {latest.benefit_ratio ? (
                  <span className={styles.ratio}>{latest.benefit_ratio}</span>
                ) : null}
              </div>
              <div className={styles.ctrlMeta}>
                {(latest.actual_controller_type_labels || []).map((tag) => (
                  <span key={tag} className={styles.metaChip}>
                    {tag}
                  </span>
                ))}
                {latest.control_type_label ? (
                  <span className={styles.metaChip}>{latest.control_type_label}</span>
                ) : null}
                {latest.report_date ? (
                  <span className={styles.metaChip}>报告期 {latest.report_date}</span>
                ) : null}
                {formatHoldingShares(latest.holding_shares) ? (
                  <span className={styles.metaChip}>
                    {formatHoldingShares(latest.holding_shares)}
                  </span>
                ) : null}
              </div>
              {latest.direct_controller_name ? (
                <div className={styles.ctrlDirect} title={latest.direct_controller_name}>
                  直接控制人 {latest.direct_controller_name}
                </div>
              ) : null}
            </li>
            {history.map((item, index) => {
              const name = controllerName(item) || '—';
              return (
                <li
                  key={`${item.report_date || name}-${index}`}
                  className={styles.ctrlItem}
                >
                  <div className={styles.ctrlMain}>
                    <span className={styles.ctrlName} title={name}>
                      {name}
                    </span>
                    {item.benefit_ratio ? (
                      <span className={styles.ratio}>{item.benefit_ratio}</span>
                    ) : null}
                  </div>
                  <div className={styles.ctrlMeta}>
                    {item.report_date ? (
                      <span className={styles.metaChip}>{item.report_date}</span>
                    ) : null}
                    {(item.actual_controller_type_labels || []).slice(0, 2).map((tag) => (
                      <span key={tag} className={styles.metaChip}>
                        {tag}
                      </span>
                    ))}
                    {item.control_type_label ? (
                      <span className={styles.metaChip}>{item.control_type_label}</span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : ctrl?.ok ? (
        <div className={styles.muted}>暂无实际控制人数据</div>
      ) : ctrl && !ctrl.ok ? (
        <div className={styles.muted}>{ctrl.error || '实控人暂不可用'}</div>
      ) : null}

      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <span className={styles.label}>招投标公告</span>
          {bidTotal > 0 ? (
            <span className={styles.muted}>
              共 {bidTotal} 条 · 已显示 {bidItems.length}
            </span>
          ) : null}
          {bids?.cached ? <span className={styles.muted}>缓存</span> : null}
        </div>
        {bidItems.length > 0 ? (
          <>
            <ul className={styles.bidList}>
              {bidItems.map((item, index) => {
                const title = String(item.title || '—');
                const date = String(item.publish_date || '').trim();
                const role = String(item.role_type || '').trim();
                const ntype = String(item.notice_type || '').trim();
                const tenderee = String(item.tenderee || '').trim();
                const region = String(item.region || '').trim();
                const budget = String(item.project_budget || '').trim();
                return (
                  <li
                    key={item.notice_id || `${title}-${date}-${index}`}
                    className={styles.bidItem}
                  >
                    <div className={styles.bidTop}>
                      {date ? <span className={styles.bidDate}>{date}</span> : null}
                      {ntype ? <span className={styles.metaChip}>{ntype}</span> : null}
                      {role ? (
                        <span className={`${styles.metaChip} ${roleChipClass(role)}`}>
                          {role}
                        </span>
                      ) : null}
                      {region ? <span className={styles.metaChip}>{region}</span> : null}
                      {budget ? <span className={styles.bidBudget}>{budget}</span> : null}
                    </div>
                    <div className={styles.bidTitle} title={title}>
                      {title}
                    </div>
                    {tenderee ? (
                      <div className={styles.bidTenderee} title={tenderee}>
                        招标方 {tenderee}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {hasMoreBids ? (
              <button
                type="button"
                className={styles.moreBtn}
                disabled={bidLoadingMore}
                onClick={() => void loadMoreBids()}
              >
                {bidLoadingMore ? '加载中…' : '加载更多招投标'}
              </button>
            ) : null}
          </>
        ) : (
          <div className={styles.muted}>
            {bids && !bids.ok ? bids.error || '招投标公告暂不可用' : '暂无招投标公告'}
          </div>
        )}
      </div>
    </div>
  );
}
