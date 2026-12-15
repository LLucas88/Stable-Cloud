'use client';

import { ArrowRightIcon, CircleAlertIcon, RefreshCcwIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EgressStatus } from '@/components/admin/egress-status';

import {
  ErrorPanel,
  LoadingPanel,
  MetricCard,
  PageHeader,
} from '@/components/admin/page-elements';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AccountRecord,
  ModelRecord,
  apiRequest,
  errorMessage,
  formatInteger,
} from '@/lib/admin-client';
import { formatUsageMoney, type SpendByCurrency } from '@/lib/usage-display';

type DashboardData = {
  accounts: AccountRecord[];
  models: ModelRecord[];
  usage: {
    totals: {
      request_count: number;
      spend_by_currency: SpendByCurrency;
      usage_unknown_count: number;
    };
  };
  pending: number;
};

export default function AdminOverviewPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');

  async function load() {
    try {
      const [accountData, modelData, usageData, reconciliationData] =
        await Promise.all([
          apiRequest<{ accounts: AccountRecord[] }>('/api/admin/accounts'),
          apiRequest<{ models: ModelRecord[] }>('/api/admin/models'),
          apiRequest<DashboardData['usage']>('/api/admin/usage'),
          apiRequest<{ requests: unknown[] }>(
            '/api/admin/reconciliation?limit=200',
          ),
        ]);
      setError('');
      setData({
        accounts: accountData.accounts,
        models: modelData.models,
        usage: usageData,
        pending: reconciliationData.requests.length,
      });
    } catch (loadError) {
      setError(errorMessage(loadError));
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const activeMembers =
    data?.accounts.filter(
      (account) => account.role === 'member' && account.status === 'active',
    ).length ?? 0;
  const activeModels =
    data?.models.filter((model) => model.status === 'active').length ?? 0;

  return (
    <>
      <PageHeader
        eyebrow="Control Plane"
        title="运行总览"
        description="以下指标来自当前 D1 数据，不代表远程部署、真实供应商连通或 Stable 桌面端已经接入。"
        action={
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => void load()}
          >
            <RefreshCcwIcon /> 刷新
          </Button>
        }
      />
      <EgressStatus />
      {error ? (
        <ErrorPanel message={error} retry={() => void load()} />
      ) : !data ? (
        <LoadingPanel />
      ) : (
        <div className="space-y-6">
          <section
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
            aria-label="运行关键指标"
          >
            <MetricCard
              label="启用成员"
              value={formatInteger(activeMembers)}
              detail={`共 ${data.accounts.length} 个账号（含管理员）`}
            />
            <MetricCard
              label="启用模型"
              value={formatInteger(activeModels)}
              detail={`目录共 ${data.models.length} 个模型`}
            />
            <MetricCard
              label="近 30 天确认成本"
              value={formatUsageMoney(data.usage.totals.spend_by_currency, 'confirmed_micros')}
              detail={`${formatInteger(data.usage.totals.request_count)} 笔网关请求`}
            />
            <MetricCard
              label="待对账"
              value={formatInteger(data.pending)}
              detail={
                data.pending > 0
                  ? `当前预扣 ${formatUsageMoney(data.usage.totals.spend_by_currency, 'uncertain_micros')}`
                  : '异常队列为空'
              }
            />
          </section>

          {data.pending > 0 && (
            <Link
              href="/admin/reconciliation"
              className="flex min-h-16 items-center justify-between rounded-xl border border-destructive/20 bg-destructive/5 px-5 transition-colors hover:bg-destructive/10 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <span className="flex items-center gap-3">
                <CircleAlertIcon className="size-5 text-destructive" />
                <span>
                  <strong>{data.pending} 笔请求等待人工核定</strong>
                  <span className="ml-2 text-sm text-muted-foreground">
                    未核定前按预占金额计费
                  </span>
                </span>
              </span>
              <ArrowRightIcon className="size-4" />
            </Link>
          )}

          <section className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="text-base">账号状态</CardTitle>
                <Link
                  href="/admin/accounts"
                  className="text-sm font-medium text-primary hover:underline"
                >
                  管理账号
                </Link>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.accounts.slice(0, 5).map((account) => (
                  <div
                    key={account.id}
                    className="flex items-center justify-between border-b pb-3 last:border-0 last:pb-0"
                  >
                    <div>
                      <p className="text-sm font-medium">
                        {account.displayName}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        @{account.username}
                      </p>
                    </div>
                    <Badge
                      variant={
                        account.status === 'active'
                          ? 'secondary'
                          : 'destructive'
                      }
                    >
                      {account.status === 'active' ? '启用' : '停用'}
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="text-base">模型目录</CardTitle>
                <Link
                  href="/admin/models"
                  className="text-sm font-medium text-primary hover:underline"
                >
                  管理模型
                </Link>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.models.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    尚未配置模型。
                  </p>
                ) : (
                  data.models.slice(0, 5).map((model) => (
                    <div
                      key={model.id}
                      className="flex items-center justify-between border-b pb-3 last:border-0 last:pb-0"
                    >
                      <div>
                        <p className="text-sm font-medium">
                          {model.displayName}
                        </p>
                        <p className="font-mono text-xs text-muted-foreground">
                          {model.id}
                        </p>
                      </div>
                      <Badge
                        variant={
                          model.status === 'active' ? 'secondary' : 'outline'
                        }
                      >
                        {model.status === 'active' ? '启用' : '停用'}
                      </Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </section>
        </div>
      )}
    </>
  );
}
