import { AlertCircleIcon, LoaderCircleIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <p className="mb-2 font-mono text-xs tracking-[0.18em] text-primary uppercase">
          {eyebrow}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
          {title}
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
      {action}
    </header>
  );
}

export function MetricCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold tracking-tight">{value}</p>
        {detail && (
          <p className="mt-2 text-xs text-muted-foreground">{detail}</p>
        )}
      </CardContent>
    </Card>
  );
}

export function LoadingPanel({ label = '正在加载数据…' }: { label?: string }) {
  return (
    <div
      className="flex min-h-56 items-center justify-center rounded-xl border bg-card text-sm text-muted-foreground"
      aria-busy="true"
    >
      <LoaderCircleIcon className="mr-2 size-4 animate-spin" /> {label}
    </div>
  );
}

export function ErrorPanel({
  message,
  retry,
}: {
  message: string;
  retry: () => void;
}) {
  return (
    <div
      className="rounded-xl border border-destructive/30 bg-destructive/5 p-5"
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertCircleIcon className="mt-0.5 size-5 text-destructive" />
        <div>
          <p className="font-medium">数据加载失败</p>
          <p className="mt-1 text-sm text-muted-foreground">{message}</p>
          <Button variant="outline" className="mt-4 min-h-11" onClick={retry}>
            重试
          </Button>
        </div>
      </div>
    </div>
  );
}

export function EmptyPanel({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-xl border border-dashed bg-card p-10 text-center">
      <p className="font-medium">{title}</p>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
