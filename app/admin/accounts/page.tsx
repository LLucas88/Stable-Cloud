'use client';

import { ChevronDownIcon, CopyIcon, KeyRoundIcon, PlusIcon, RefreshCcwIcon } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';

import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
  PageHeader,
} from '@/components/admin/page-elements';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  type AccountQuota,
  type AccountRecord,
  amountToMicros,
  apiRequest,
  errorMessage,
  formatDate,
  formatModelRequestTime,
  formatMoney,
  formString,
  microsToInput,
} from '@/lib/admin-client';
import type { AccountSpendDates, AccountSpendPeriod } from '@/lib/core/account-confirmed-spend';

type Action = 'reveal' | 'adjust' | 'renew' | 'reset' | 'status';
const spendPeriods = { day: '今日', week: '本周', month: '本月' } as const;
const beijingDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  timeZone: 'Asia/Shanghai',
});

export default function AccountsPage() {
  const [accounts, setAccounts] = useState<AccountRecord[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [showDisabled, setShowDisabled] = useState<boolean | null>(null);
  const [spendPeriod, setSpendPeriod] = useState<AccountSpendPeriod>('day');
  const [spendDates, setSpendDates] = useState<AccountSpendDates | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<AccountRecord | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [secret, setSecret] = useState<{
    title: string;
    password: string;
  } | null>(null);

  async function load() {
    try {
      const result = await apiRequest<{ accounts: AccountRecord[]; spendDates?: AccountSpendDates }>(
        '/api/admin/accounts',
      );
      setLoadError('');
      setAccounts(result.accounts);
      setSpendDates(result.spendDates ?? null);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!accounts || !keyword) return accounts ?? [];
    return accounts.filter((account) =>
      `${account.username} ${account.displayName}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [accounts, query]);
  const activeAccounts = filtered.filter((account) => account.status === 'active');
  const disabledAccounts = filtered.filter((account) => account.status === 'disabled');
  const disabledExpanded = showDisabled ?? Boolean(query.trim());
  const startDate = spendDates && beijingDate.format(new Date(spendDates.starts[spendPeriod]));
  const asOfDate = spendDates && beijingDate.format(new Date(spendDates.asOf));
  const spendDateLabel = startDate === asOfDate ? startDate : `${startDate} 至 ${asOfDate}`;

  function openAction(account: AccountRecord, nextAction: Action) {
    setSelected(account);
    setAction(nextAction);
  }

  return (
    <>
      <PageHeader
        eyebrow="Identity & Quota"
        title="账号与额度"
        description="创建内部成员账号、调整当前额度、立即开启新周期，或撤销账号访问权限。"
        action={
          <Button className="min-h-11" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> 创建账号
          </Button>
        }
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setShowDisabled(null);
          }}
          placeholder="搜索账号或显示名称"
          aria-label="搜索账号"
          className="min-h-11 max-w-md"
        />
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="已确认消耗统计周期" className="inline-flex gap-1 rounded-lg border bg-card p-1">
            {(['day', 'week', 'month'] as const).map((period) => (
              <Button
                key={period}
                type="button"
                size="sm"
                variant={period === spendPeriod ? 'secondary' : 'ghost'}
                aria-pressed={period === spendPeriod}
                onClick={() => setSpendPeriod(period)}
              >
                {spendPeriods[period]}
              </Button>
            ))}
          </div>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => void load()}
          >
            <RefreshCcwIcon /> 刷新
          </Button>
        </div>
      </div>

      {loadError ? (
        <ErrorPanel message={loadError} retry={() => void load()} />
      ) : accounts === null ? (
        <LoadingPanel />
      ) : filtered.length === 0 ? (
        <EmptyPanel
          title="没有匹配账号"
          description="修改搜索条件，或创建一个新的成员账号。"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableCaption>
              共 {filtered.length} 个账号
              {spendDates && ` · 已确认消耗按请求时间统计（北京时间 ${spendDateLabel}）`}
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>账号</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="min-w-72">当前额度</TableHead>
                <TableHead className="min-w-32 text-right">{spendPeriods[spendPeriod]}已确认消耗</TableHead>
                <TableHead>周期结束</TableHead>
                <TableHead>最近模型请求时间（北京时间）</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {activeAccounts.map(renderAccount)}
              {disabledAccounts.length > 0 && (
                <TableRow className="bg-muted/30">
                  <TableCell colSpan={7}>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-expanded={disabledExpanded}
                      aria-controls="disabled-accounts"
                      onClick={() => setShowDisabled(!disabledExpanded)}
                    >
                      <ChevronDownIcon aria-hidden="true" className={disabledExpanded ? 'rotate-180' : ''} />
                      已停用账号（{disabledAccounts.length}）
                    </Button>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            {disabledAccounts.length > 0 && (
              <TableBody id="disabled-accounts" hidden={!disabledExpanded}>
                {disabledExpanded && disabledAccounts.map(renderAccount)}
              </TableBody>
            )}
          </Table>
        </div>
      )}

      <CreateAccountDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(password) => {
          setCreateOpen(false);
          setSecret({ title: '账号已创建', password });
          void load();
        }}
      />
      <AccountActionDialog
        key={`${selected?.id ?? ''}:${action ?? ''}`}
        account={selected}
        action={action}
        onClose={() => {
          setSelected(null);
          setAction(null);
        }}
        onCompleted={(password) => {
          setSelected(null);
          setAction(null);
          if (password) setSecret({ title: action === 'reveal' ? '成员当前密码' : '密码已重置', password });
          void load();
        }}
      />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </>
  );

  function renderAccount(account: AccountRecord) {
    const quotas = accountQuotas(account);
    return (
      <TableRow key={account.id}>
        <TableCell>
          <p className="font-medium">{account.displayName}</p>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            @{account.username}
          </p>
          {account.role === 'admin' && (
            <Badge className="mt-2" variant="outline">
              管理员
            </Badge>
          )}
        </TableCell>
        <TableCell>
          <Badge
            variant={
              account.status === 'active'
                ? 'secondary'
                : 'destructive'
            }
          >
            {account.status === 'active' ? '启用' : '停用'}
          </Badge>
          {account.mustChangePassword &&
            account.role === 'member' && (
              <p className="mt-2 text-xs text-muted-foreground">
                等待首次改密
              </p>
            )}
        </TableCell>
        <TableCell>
          {quotas.length > 0 ? (
            <div className="space-y-4">
              {quotas.map((quota) => <QuotaSummary key={quota.id} quota={quota} />)}
            </div>
          ) : (
            <span className="text-muted-foreground">无活动额度</span>
          )}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          <ConfirmedSpend account={account} period={spendPeriod} />
        </TableCell>
        <TableCell>
          {quotas.length === 0 ? '—' : quotas.map((quota) => (
            <div key={quota.id}>
              <span className="text-muted-foreground">{quota.currency} · </span>
              {isLongTerm(quota) ? '长期' : formatDate(quota.periodEnd)}
            </div>
          ))}
        </TableCell>
        <TableCell className="whitespace-nowrap">{formatModelRequestTime(account.lastModelRequestAt)}</TableCell>
        <TableCell>
          {account.role === 'member' ? (
            <div className="flex justify-end gap-1">
              <Button variant="ghost" size="sm" className="min-h-9" disabled={!account.passwordAvailable} title={account.passwordAvailable ? '验证管理员身份后查看' : '旧密码不可查看，需修改或重置'} onClick={() => openAction(account, 'reveal')}>{account.passwordAvailable ? '查看密码' : '密码不可查看'}</Button>
              <Button
                variant="ghost"
                size="sm"
                className="min-h-9"
                disabled={quotas.length === 0}
                onClick={() => openAction(account, 'adjust')}
              >
                调额
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="min-h-9"
                disabled={!quotas.some((quota) => !isLongTerm(quota))}
                onClick={() => openAction(account, 'renew')}
              >
                续期
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="min-h-9"
                onClick={() => openAction(account, 'reset')}
              >
                重置密码
              </Button>
              <Button
                variant={
                  account.status === 'active'
                    ? 'destructive'
                    : 'outline'
                }
                size="sm"
                className="min-h-9"
                onClick={() => openAction(account, 'status')}
              >
                {account.status === 'active' ? '停用' : '启用'}
              </Button>
            </div>
          ) : (
            <span className="block text-right text-xs text-muted-foreground">
              受保护
            </span>
          )}
        </TableCell>
      </TableRow>
    );
  }
}

function accountQuotas(account: AccountRecord): AccountQuota[] {
  return account.quotas ?? (account.quota ? [account.quota] : []);
}

function isLongTerm(quota: AccountQuota) {
  return quota.periodEnd.startsWith('9999-12-31T');
}

function ConfirmedSpend({ account, period }: { account: AccountRecord; period: AccountSpendPeriod }) {
  if (!account.confirmedSpend) return <span className="text-muted-foreground">—</span>;
  const spending = new Map(accountQuotas(account).map(({ currency }) => [currency, 0]));
  for (const item of account.confirmedSpend) {
    if (item.micros[period] !== 0) spending.set(item.currency, item.micros[period]);
  }
  if (spending.size === 0) return formatMoney(0, account.quota?.currency);
  return [...spending].map(([currency, micros]) => (
    <div key={currency}>{formatMoney(micros, currency)}</div>
  ));
}

function QuotaSummary({ quota }: { quota: AccountQuota }) {
  const committed = quota.spentMicros + quota.reservedMicros;
  const percentage =
    quota.limitMicros > 0
      ? Math.min(100, (committed / quota.limitMicros) * 100)
      : 100;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-4 text-xs">
        <span>
          {formatMoney(committed, quota.currency)} /{' '}
          {formatMoney(quota.limitMicros, quota.currency)}
        </span>
        <span className="text-muted-foreground">
          余 {formatMoney(quota.remainingMicros, quota.currency)}
        </span>
      </div>
      <Progress
        value={percentage}
        aria-label={`${quota.currency} 额度已使用 ${percentage.toFixed(0)}%`}
      />
      {quota.reservedMicros > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          含预占 {formatMoney(quota.reservedMicros, quota.currency)}
        </p>
      )}
    </div>
  );
}

function CreateAccountDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (password: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      const result = await apiRequest<{ temporaryPassword: string }>(
        '/api/admin/accounts',
        {
          method: 'POST',
          body: JSON.stringify({
            username: formString(data, 'username'),
            displayName: formString(data, 'displayName'),
            limitMicros: amountToMicros(formString(data, 'limitAmount')),
            currency: 'CNY',
            periodDays: Number(formString(data, 'periodDays')),
          }),
        },
      );
      onCreated(result.temporaryPassword);
    } catch (submitError) {
      setError(errorMessage(submitError));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setError('');
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>创建成员账号</DialogTitle>
          <DialogDescription>
            系统将生成一次性临时密码，成员首次登录后必须修改。
          </DialogDescription>
        </DialogHeader>
        {error && <DialogError ref={errorRef} message={error} />}
        <form
          id="create-account-form"
          onSubmit={submit}
          className="grid gap-4 sm:grid-cols-2"
        >
          <FormField id="create-username" label="账号">
            <Input
              id="create-username"
              name="username"
              autoComplete="off"
              className="min-h-11"
              maxLength={64}
              minLength={3}
              pattern="[a-zA-Z0-9][a-zA-Z0-9._+@\-]{2,63}"
              title="3–64 位字母、数字或 . _ + @ -，以字母或数字开头"
              required
            />
          </FormField>
          <FormField id="create-name" label="显示名称">
            <Input
              id="create-name"
              name="displayName"
              className="min-h-11"
              maxLength={80}
              required
            />
          </FormField>
          <FormField id="create-limit" label="初始额度（元）">
            <Input
              id="create-limit"
              name="limitAmount"
              inputMode="decimal"
              defaultValue="100"
              className="min-h-11"
              required
            />
          </FormField>
          <FormField id="create-days" label="周期（天）">
            <Input
              id="create-days"
              name="periodDays"
              type="number"
              min={1}
              max={3650}
              defaultValue={30}
              className="min-h-11"
              required
            />
          </FormField>
        </form>
        <DialogFooter>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            取消
          </Button>
          <Button
            form="create-account-form"
            type="submit"
            className="min-h-11"
            disabled={pending}
          >
            {pending ? '正在创建…' : '创建账号'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountActionDialog({
  account,
  action,
  onClose,
  onCompleted,
}: {
  account: AccountRecord | null;
  action: Action | null;
  onClose: () => void;
  onCompleted: (password?: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);
  const open = Boolean(account && action);
  const [quotaId, setQuotaId] = useState('');
  const quotaAction = action === 'adjust' || action === 'renew';
  const quotas = account && quotaAction
    ? accountQuotas(account).filter((quota) => action !== 'renew' || !isLongTerm(quota))
    : [];
  const quota = quotas.find(({ id }) => id === quotaId) ?? quotas[0];

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    if (!account || !action) return;
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      if (action === 'reveal') {
        const adminPassword = formString(data, 'adminPassword');
        event.currentTarget.reset();
        const result = await apiRequest<{password:string}>(`/api/admin/accounts/${encodeURIComponent(account.id)}/reveal-password`, {method:'POST',body:JSON.stringify({adminPassword})});
        onCompleted(result.password);
        return;
      } else if (action === 'adjust') {
        if (!quota) throw new Error('账号没有可调整的活动额度。');
        await apiRequest(
          `/api/admin/accounts/${encodeURIComponent(account.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              expectedQuotaId: quota.id,
              limitMicros: amountToMicros(formString(data, 'limitAmount')),
            }),
          },
        );
      } else if (action === 'renew') {
        if (!quota) throw new Error('账号没有可续期的活动额度。');
        await apiRequest(
          `/api/admin/accounts/${encodeURIComponent(account.id)}/renew-quota`,
          {
            method: 'POST',
            body: JSON.stringify({
              expectedQuotaId: quota.id,
              limitMicros: amountToMicros(formString(data, 'limitAmount')),
              currency: quota.currency,
              periodDays: Number(formString(data, 'periodDays')),
            }),
          },
        );
      } else if (action === 'reset') {
        const result = await apiRequest<{ temporaryPassword: string }>(
          `/api/admin/accounts/${encodeURIComponent(account.id)}/reset-password`,
          {
            method: 'POST',
            body: JSON.stringify({ expectedAuthVersion: account.authVersion }),
          },
        );
        onCompleted(result.temporaryPassword);
        return;
      } else {
        await apiRequest(
          `/api/admin/accounts/${encodeURIComponent(account.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              status: account.status === 'active' ? 'disabled' : 'active',
            }),
          },
        );
      }
      onCompleted();
    } catch (submitError) {
      setError(errorMessage(submitError));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  const title =
    action === 'reveal' ? '查看成员密码' : action === 'adjust'
      ? '调整当前额度'
      : action === 'renew'
        ? '开启新额度周期'
        : action === 'reset'
          ? '重置成员密码'
          : account?.status === 'active'
            ? '停用账号'
            : '重新启用账号';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) {
          setError('');
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {action === 'reveal' ? '请输入你当前的管理员密码。每次查看都会记录审计。' : action === 'renew'
              ? '新周期立即生效，旧周期不结转。若存在在途预占请求，系统会拒绝续期。'
              : action === 'reset'
                ? '所有设备需重新登录，原设备聊天记录保留。系统将生成临时密码，成员登录后须修改。'
                : action === 'status'
                  ? `确认${account?.status === 'active' ? '停用' : '启用'} ${account?.displayName}？`
                  : '新上限不能低于已消费金额与当前预占金额之和。'}
          </DialogDescription>
        </DialogHeader>
        {error && <DialogError ref={errorRef} message={error} />}
        <form id="account-action-form" onSubmit={submit} className="space-y-4">
          {action === 'reveal' && <FormField id="reveal-admin-password" label="管理员当前密码"><Input id="reveal-admin-password" name="adminPassword" type="password" autoComplete="current-password" required maxLength={128} /></FormField>}
          {quotaAction && quotas.length > 1 && (
            <FormField id="action-currency" label="额度币种">
              <NativeSelect
                id="action-currency"
                className="w-full [&>select]:h-11"
                value={quota?.id}
                onChange={(event) => setQuotaId(event.target.value)}
                disabled={pending}
              >
                {quotas.map(({ id, currency }) => (
                  <NativeSelectOption key={id} value={id}>{currency}</NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
          )}
          {quota && (
            <FormField id="action-limit" label={`额度（${quota.currency}）`}>
              <Input
                key={quota.id}
                id="action-limit"
                name="limitAmount"
                inputMode="decimal"
                defaultValue={microsToInput(quota.limitMicros)}
                className="min-h-11"
                required
              />
            </FormField>
          )}
          {action === 'renew' && (
            <FormField id="action-days" label="新周期天数">
              <Input
                id="action-days"
                name="periodDays"
                type="number"
                min={1}
                max={3650}
                defaultValue={30}
                className="min-h-11"
                required
              />
            </FormField>
          )}
        </form>
        <DialogFooter>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={onClose}
            disabled={pending}
          >
            取消
          </Button>
          <Button
            form="account-action-form"
            type="submit"
            variant={
              action === 'reset' ||
              (action === 'status' && account?.status === 'active')
                ? 'destructive'
                : 'default'
            }
            className="min-h-11"
            disabled={pending || (quotaAction && !quota)}
          >
            {pending ? '正在处理…' : '确认操作'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SecretDialog({
  secret,
  onClose,
}: {
  secret: { title: string; password: string } | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(onClose, 60000);
    const hide = () => { if (document.hidden) onClose(); };
    document.addEventListener('visibilitychange', hide);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', hide); };
  }, [secret, onClose]);
  function close() {
    setCopied(false);
    onClose();
  }
  return (
    <Dialog
      open={Boolean(secret)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <div className="mb-2 grid size-10 place-items-center rounded-lg bg-primary/10 text-primary">
            <KeyRoundIcon className="size-5" />
          </div>
          <DialogTitle>{secret?.title}</DialogTitle>
          <DialogDescription>
            请妥善保管，不要公开分享。此窗口将在 60 秒后或切换页面时隐藏。
          </DialogDescription>
        </DialogHeader>
        <div
          className="rounded-lg border bg-muted/50 p-4 font-mono text-base break-all"
          aria-label="账号密码"
        >
          {secret?.password}
        </div>
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={close}>
            我已保存
          </Button>
          <Button
            className="min-h-11"
            onClick={() => {
              if (secret)
                void navigator.clipboard
                  .writeText(secret.password)
                  .then(() => setCopied(true));
            }}
          >
            <CopyIcon /> {copied ? '已复制' : '复制密码'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FormField({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

const DialogError = forwardRef<HTMLDivElement, { message: string }>(
  function DialogError({ message }, ref) {
    return (
      <div
        ref={ref}
        tabIndex={-1}
        role="alert"
        className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none"
      >
        {message}
      </div>
    );
  },
);

DialogError.displayName = 'DialogError';
