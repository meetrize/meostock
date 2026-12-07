/**
 * 路由配置
 */

import { Suspense, lazy, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider, useParams } from 'react-router-dom';
import { withFaroRouterInstrumentation } from '@grafana/faro-react';
import { Layout } from '@/components/layout';
import { Dashboard } from '@/pages/Dashboard';
import { Settings } from '@/pages/Settings';
import { Loading } from '@/components/common';
import { NotFound, RouteErrorFallback } from '@/pages/NotFound';

const Heatmap = lazy(() => import('@/pages/Heatmap').then((mod) => ({ default: mod.Heatmap })));
const Rankings = lazy(() => import('@/pages/Rankings').then((mod) => ({ default: mod.Rankings })));
const Boards = lazy(() => import('@/pages/Boards').then((mod) => ({ default: mod.Boards })));
const BoardDetail = lazy(() =>
  import('@/pages/Boards').then((mod) => ({ default: mod.BoardDetail }))
);
const Watchlist = lazy(() => import('@/pages/Watchlist').then((mod) => ({ default: mod.Watchlist })));
const Scanner = lazy(() => import('@/pages/Scanner').then((mod) => ({ default: mod.Scanner })));
const StockDetail = lazy(() =>
  import('@/pages/StockDetail').then((mod) => ({ default: mod.StockDetail }))
);
const EndOfDayPicker = lazy(() =>
  import('@/pages/EndOfDayPicker').then((mod) => ({ default: mod.EndOfDayPicker }))
);
const QuotesMarket = lazy(() =>
  import('@/pages/QuotesMarket').then((mod) => ({ default: mod.QuotesMarket }))
);
const NewsTimeline = lazy(() =>
  import('@/pages/NewsTimeline').then((mod) => ({ default: mod.NewsTimeline }))
);
const FupanReview = lazy(() =>
  import('@/pages/FupanReview').then((mod) => ({ default: mod.FupanReview }))
);
const XgbPool = lazy(() =>
  import('@/pages/XgbPool').then((mod) => ({ default: mod.XgbPool }))
);
const XgbPlate = lazy(() =>
  import('@/pages/XgbPool').then((mod) => ({ default: mod.XgbPlate }))
);
const XgbSurge = lazy(() =>
  import('@/pages/XgbSurge').then((mod) => ({ default: mod.XgbSurge }))
);
const ZtHistory = lazy(() =>
  import('@/pages/ZtHistory').then((mod) => ({ default: mod.ZtHistory }))
);
const ZtReason = lazy(() =>
  import('@/pages/ZtReason').then((mod) => ({ default: mod.ZtReason }))
);
const MarketFundFlow = lazy(() =>
  import('@/pages/MarketFundFlow').then((mod) => ({ default: mod.MarketFundFlow }))
);
const Scheduler = lazy(() =>
  import('@/pages/Scheduler').then((mod) => ({ default: mod.Scheduler }))
);
const WorkspacesManage = lazy(() =>
  import('@/pages/Workspaces').then((mod) => ({ default: mod.WorkspacesManage }))
);
const WorkspaceView = lazy(() =>
  import('@/pages/Workspaces').then((mod) => ({ default: mod.WorkspaceView }))
);
const FinanceCalendar = lazy(() =>
  import('@/pages/FinanceCalendar').then((mod) => ({ default: mod.FinanceCalendar }))
);
const Favorites = lazy(() =>
  import('@/pages/Favorites').then((mod) => ({ default: mod.Favorites }))
);
const Agent = lazy(() => import('@/pages/Agent').then((mod) => ({ default: mod.Agent })));
const Research = lazy(() =>
  import('@/pages/Research').then((mod) => ({ default: mod.Research }))
);
const FundamentalGuidePage = lazy(() =>
  import('@/pages/FundamentalGuide').then((mod) => ({ default: mod.FundamentalGuidePage }))
);
const PatternBacktest = lazy(() =>
  import('@/pages/PatternBacktest').then((mod) => ({ default: mod.PatternBacktest }))
);
const AnnouncementImpact = lazy(() =>
  import('@/pages/AnnouncementImpact').then((mod) => ({ default: mod.AnnouncementImpact }))
);
const IndustrialChain = lazy(() =>
  import('@/pages/IndustrialChain').then((mod) => ({ default: mod.IndustrialChain }))
);
const MarketDataHub = lazy(() =>
  import('@/pages/MarketData').then((mod) => ({ default: mod.MarketDataHub }))
);
const FedRateForecastPage = lazy(() =>
  import('@/pages/MarketData').then((mod) => ({ default: mod.FedRateForecastPage }))
);

function withSuspense(element: ReactNode) {
  return (
    <Suspense fallback={<Loading fullScreen text="加载页面..." />}>
      {element}
    </Suspense>
  );
}

// key 按参数重挂载：切换股票/板块即重置组件，旧实例在途请求的 setState 作废，杜绝串数据
function StockDetailRoute() {
  const { code } = useParams<{ code: string }>();
  return <StockDetail key={code} />;
}

function BoardDetailRoute() {
  const { type, code } = useParams<{ type: string; code: string }>();
  return <BoardDetail key={`${type}/${code}`} />;
}

const browserRouter = createBrowserRouter(
  [
    {
      // 全屏自定义版面：无侧栏 / 顶栏 / 页脚
      path: 'workspaces/:id',
      element: withSuspense(<WorkspaceView />),
      errorElement: <RouteErrorFallback />,
    },
    {
      path: '/',
      element: <Layout />,
      errorElement: <RouteErrorFallback />,
      children: [
        {
          index: true,
          element: <Dashboard />,
        },
        {
          path: 'data',
          element: withSuspense(<MarketDataHub />),
        },
        {
          path: 'data/fed-rate-forecast',
          element: withSuspense(<FedRateForecastPage />),
        },
        {
          path: 'quotes',
          element: withSuspense(<QuotesMarket />),
        },
        {
          path: 'news',
          element: withSuspense(<NewsTimeline />),
        },
        {
          path: 'announcement-impact',
          element: withSuspense(<AnnouncementImpact />),
        },
        {
          path: 'industrial-chain',
          element: withSuspense(<IndustrialChain />),
        },
        {
          path: 'chains',
          element: withSuspense(<IndustrialChain />),
        },
        {
          path: 'fupan',
          element: withSuspense(<FupanReview />),
        },
        {
          path: 'limit-up',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'limit-down',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'yesterday-limit-up',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'limit-up-broken',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'continuous-limit-up',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'almost-limit-up',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'almost-limit-down',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'near-inflow',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'near-outflow',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'new-stock',
          element: withSuspense(<XgbPool />),
        },
        {
          path: 'xgb-surge',
          element: withSuspense(<XgbSurge />),
        },
        {
          path: 'plate/:plateId',
          element: withSuspense(<XgbPlate />),
        },
        {
          path: 'zt-history',
          element: withSuspense(<ZtHistory />),
        },
        {
          path: 'zt',
          element: withSuspense(<ZtReason />),
        },
        {
          path: 'zt/:code',
          element: withSuspense(<ZtReason />),
        },
        {
          path: 'market-flow',
          element: withSuspense(<MarketFundFlow />),
        },
        {
          path: 'heatmap',
          element: withSuspense(<Heatmap />),
        },
        {
          path: 'rankings',
          element: withSuspense(<Rankings />),
        },
        {
          path: 'boards',
          element: withSuspense(<Boards />),
        },
        {
          path: 'boards/:type/:code',
          element: withSuspense(<BoardDetailRoute />),
        },
        {
          path: 'watchlist',
          element: withSuspense(<Watchlist />),
        },
        {
          path: 'scanner',
          element: withSuspense(<Scanner />),
        },
        {
          path: 'eod-picker',
          element: withSuspense(<EndOfDayPicker />),
        },
        {
          path: 'pattern-backtest',
          element: withSuspense(<PatternBacktest />),
        },
        {
          path: 'scheduler',
          element: withSuspense(<Scheduler />),
        },
        {
          path: 'calendar',
          element: withSuspense(<FinanceCalendar />),
        },
        {
          path: 'favorites',
          element: withSuspense(<Favorites />),
        },
        {
          path: 'research',
          element: withSuspense(<Research />),
        },
        {
          path: 'research/fundamental-guide',
          element: withSuspense(<FundamentalGuidePage />),
        },
        {
          path: 'agent',
          element: withSuspense(<Agent />),
        },
        {
          path: 'workspaces',
          element: withSuspense(<WorkspacesManage />),
        },
        {
          path: 'settings',
          // 同步引入：避免 lazy chunk 被浏览器旧缓存指到已删除文件 → Importing a module script failed
          element: <Settings />,
        },
        {
          path: 's/:code',
          element: withSuspense(<StockDetailRoute />),
        },
        {
          path: '*',
          element: <NotFound />,
        },
      ],
    },
  ],
  { basename: import.meta.env.BASE_URL }
);

// Faro 的 data-router 路由遥测必须包裹 router 实例才生效（要求 initializeFaro 已先执行，见 main.tsx 的加载顺序）
const router = import.meta.env.PROD
  ? withFaroRouterInstrumentation(browserRouter)
  : browserRouter;

export function AppRouter() {
  return <RouterProvider router={router} />;
}
