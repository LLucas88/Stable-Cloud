'use client';

import { PlusIcon, RefreshCcwIcon, Settings2Icon } from 'lucide-react';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';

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
import type { RateTier } from '@/lib/core/pricing';
import { Label } from '@/components/ui/label';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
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
  ModelRecord,
  amountToMicros,
  apiRequest,
  errorMessage,
  formatMoney,
  formatInteger,
  formString,
  microsToInput,
} from '@/lib/admin-client';

export default function ModelsPage() {
  const [models, setModels] = useState<ModelRecord[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ModelRecord | null>(null);

  async function load() {
    try {
      const result = await apiRequest<{ models: ModelRecord[] }>(
        '/api/admin/models',
      );
      setLoadError('');
      setModels(result.models);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
      <PageHeader
        eyebrow="Model Catalog"
        title="模型与价格"
        description="维护客户端可选择的模型、上游映射和版本化价格。上游 Key 只引用服务端 Secret 名称。"
        action={
          <Button className="min-h-11" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> 添加模型
          </Button>
        }
      />
      <div className="mb-4 flex justify-end">
        <Button
          variant="outline"
          className="min-h-11"
          onClick={() => void load()}
        >
          <RefreshCcwIcon /> 刷新
        </Button>
      </div>

      {loadError ? (
        <ErrorPanel message={loadError} retry={() => void load()} />
      ) : models === null ? (
        <LoadingPanel />
      ) : models.length === 0 ? (
        <EmptyPanel
          title="尚未配置模型"
          description="添加第一个模型后，启用状态的模型才会出现在 Stable 客户端。"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableCaption>
              模型价格以每百万 Token
              的币种金额展示；每次改价会创建新的价格版本。
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>模型</TableHead>
                <TableHead>上游</TableHead>
                <TableHead>上下文 / 最大输出</TableHead>
                <TableHead>输入 / 缓存命中 / 输出价格</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {models.map((model) => (
                <TableRow key={model.id}>
                  <TableCell>
                    <p className="font-medium">{model.displayName}</p>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      {model.id}
                    </p>
                  </TableCell>
                  <TableCell>
                    <p>{model.provider}</p>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      {model.upstreamModel}
                    </p>
                  </TableCell>
                  <TableCell>
                    {formatInteger(model.contextWindow)} /{' '}
                    {formatInteger(model.maxOutputTokens)}
                  </TableCell>
                  <TableCell><ModelPricing model={model} /></TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        model.status === 'active' ? 'secondary' : 'outline'
                      }
                    >
                      {model.status === 'active' ? '启用' : '停用'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-9"
                      onClick={() => setEditing(model)}
                    >
                      <Settings2Icon /> 编辑
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <CreateModelDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => {
          setCreateOpen(false);
          void load();
        }}
      />
      <EditModelDialog
        model={editing}
        onClose={() => setEditing(null)}
        onUpdated={() => {
          setEditing(null);
          void load();
        }}
      />
    </>
  );
}

function CreateModelDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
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
      await apiRequest('/api/admin/models', {
        method: 'POST',
        body: JSON.stringify({
          id: formString(data, 'id'),
          displayName: formString(data, 'displayName'),
          provider: formString(data, 'provider'),
          upstreamModel: formString(data, 'upstreamModel'),
          upstreamBaseUrl: formString(data, 'upstreamBaseUrl'),
          secretName: formString(data, 'secretName'),
          contextWindow: Number(formString(data, 'contextWindow')),
          maxOutputTokens: Number(formString(data, 'maxOutputTokens')),
          status: formString(data, 'status'),
          currency: 'CNY',
          inputMicrosPerMillion: amountToMicros(formString(data, 'inputPrice')),
          outputMicrosPerMillion: amountToMicros(
            formString(data, 'outputPrice'),
          ),
        }),
      });
      onCreated();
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>添加模型</DialogTitle>
          <DialogDescription>
            创建后可随时启停和更新价格；上游地址必须命中服务端允许名单。
          </DialogDescription>
        </DialogHeader>
        {error && (
          <div
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none"
          >
            {error}
          </div>
        )}
        <form
          id="create-model-form"
          onSubmit={submit}
          className="grid gap-4 sm:grid-cols-2"
        >
          <Field id="model-id" label="模型 ID">
            <Input
              id="model-id"
              name="id"
              placeholder="deepseek-chat"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-name" label="显示名称">
            <Input
              id="model-name"
              name="displayName"
              placeholder="DeepSeek Chat"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-provider" label="服务商">
            <Input
              id="model-provider"
              name="provider"
              placeholder="deepseek"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-upstream" label="上游模型名">
            <Input
              id="model-upstream"
              name="upstreamModel"
              placeholder="deepseek-chat"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-url" label="上游 Base URL" className="sm:col-span-2">
            <Input
              id="model-url"
              name="upstreamBaseUrl"
              type="url"
              placeholder="https://api.deepseek.com/v1"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-secret" label="服务端 Secret 名">
            <Input
              id="model-secret"
              name="secretName"
              placeholder="DEEPSEEK_API_KEY"
              className="min-h-11 font-mono"
              required
            />
          </Field>
          <Field id="model-status" label="初始状态">
            <NativeSelect
              id="model-status"
              name="status"
              className="w-full [&_select]:min-h-11"
            >
              <NativeSelectOption value="disabled">先停用</NativeSelectOption>
              <NativeSelectOption value="active">立即启用</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field id="model-context" label="上下文 Token">
            <Input
              id="model-context"
              name="contextWindow"
              type="number"
              min={1}
              defaultValue={64000}
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-output" label="最大输出 Token">
            <Input
              id="model-output"
              name="maxOutputTokens"
              type="number"
              min={1}
              defaultValue={8192}
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-input-price" label="输入价（元 / 百万 Token）">
            <Input
              id="model-input-price"
              name="inputPrice"
              inputMode="decimal"
              defaultValue="1"
              className="min-h-11"
              required
            />
          </Field>
          <Field id="model-output-price" label="输出价（元 / 百万 Token）">
            <Input
              id="model-output-price"
              name="outputPrice"
              inputMode="decimal"
              defaultValue="2"
              className="min-h-11"
              required
            />
          </Field>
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
            form="create-model-form"
            type="submit"
            className="min-h-11"
            disabled={pending}
          >
            {pending ? '正在创建…' : '创建模型'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditModelDialog({
  model,
  onClose,
  onUpdated,
}: {
  model: ModelRecord | null;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    if (!model) return;
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      await apiRequest(`/api/admin/models/${encodeURIComponent(model.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: formString(data, 'displayName'),
          status: formString(data, 'status'),
          price: model.price?.pricingPolicy ? undefined : {
            currency: model.price?.currency ?? 'CNY',
            inputMicrosPerMillion: amountToMicros(
              formString(data, 'inputPrice'),
            ),
            outputMicrosPerMillion: amountToMicros(
              formString(data, 'outputPrice'),
            ),
          },
        }),
      });
      onUpdated();
    } catch (submitError) {
      setError(errorMessage(submitError));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={Boolean(model)}
      onOpenChange={(open) => {
        if (pending) return;
        if (!open) {
          setError('');
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑模型</DialogTitle>
          <DialogDescription>
            手工改价会创建新版本。已核验的分档计价规则保持完整，修改名称和状态不会改变价格。
          </DialogDescription>
        </DialogHeader>
        {error && (
          <div
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none"
          >
            {error}
          </div>
        )}
        <form
          id="edit-model-form"
          onSubmit={submit}
          className="grid gap-4 sm:grid-cols-2"
        >
          <Field
            id="edit-model-name"
            label="显示名称"
            className="sm:col-span-2"
          >
            <Input
              key={`${model?.id}-name`}
              id="edit-model-name"
              name="displayName"
              defaultValue={model?.displayName}
              className="min-h-11"
              required
            />
          </Field>
          <Field id="edit-model-status" label="状态">
            <NativeSelect
              key={`${model?.id}-status`}
              id="edit-model-status"
              name="status"
              defaultValue={model?.status}
              className="w-full [&_select]:min-h-11"
            >
              <NativeSelectOption value="active">启用</NativeSelectOption>
              <NativeSelectOption value="disabled">停用</NativeSelectOption>
            </NativeSelect>
          </Field>
          <div className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="font-mono text-foreground">{model?.id}</p>
            <p className="mt-1">{model?.secretName}</p>
          </div>
          {model?.price?.pricingPolicy && <div className="sm:col-span-2 rounded-lg border p-3"><ModelPricing model={model} /></div>}
          <Field id="edit-input-price" label="输入价（元 / 百万 Token）">
            <Input
              key={`${model?.id}-input`}
              id="edit-input-price"
              name="inputPrice"
              disabled={Boolean(model?.price?.pricingPolicy)}
              inputMode="decimal"
              defaultValue={
                model?.price
                  ? microsToInput(model.price.inputMicrosPerMillion)
                  : '0'
              }
              className="min-h-11"
              required
            />
          </Field>
          <Field id="edit-output-price" label="输出价（元 / 百万 Token）">
            <Input
              key={`${model?.id}-output`}
              id="edit-output-price"
              name="outputPrice"
              disabled={Boolean(model?.price?.pricingPolicy)}
              inputMode="decimal"
              defaultValue={
                model?.price
                  ? microsToInput(model.price.outputMicrosPerMillion)
                  : '0'
              }
              className="min-h-11"
              required
            />
          </Field>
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
            form="edit-model-form"
            type="submit"
            className="min-h-11"
            disabled={pending}
          >
            {pending ? '正在保存…' : '保存新版本'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelPricing({ model }: { model: ModelRecord }) {
  const price = model.price;
  if (!price) return <span>价格待核实 · 暂不可启用</span>;
  const policy = price.pricingPolicy;
  if (!policy) return <span>{formatMoney(price.inputMicrosPerMillion, price.currency)} / — / {formatMoney(price.outputMicrosPerMillion, price.currency)}</span>;
  const rate = (tier: RateTier) => [tier.inputMicrosPerMillion, tier.cachedInputMicrosPerMillion, tier.outputMicrosPerMillion]
    .map(value => formatMoney(value, price.currency)).join(' / ');
  const calendarMissing = policy.calendar && !policy.calendar.years.includes(new Date(Date.now() + 28800000).getUTCFullYear());
  return <div className="min-w-64 space-y-1 text-xs">
    {policy.tiers.map(tier => <p key={tier.label}><span className="text-muted-foreground">{tier.label}：</span>{rate(tier)}</p>)}
    {policy.kind === 'deepseek-time' && <p className="max-w-sm whitespace-normal text-muted-foreground">北京时间工作日 09–12、14–18 为高峰；周末及节假日低谷。网关受理时锁定价格，跨时段不重算。</p>}
    {calendarMissing && <p role="alert" className="text-destructive">本年度节假日日历待更新，暂按低谷价计费。</p>}
    {policy.reviewRequired?.map(note => <p key={note} className="max-w-sm whitespace-normal text-amber-700">待核实：{note}</p>)}
    <a href={policy.source} target="_blank" rel="noreferrer" className="underline text-primary">官方依据 · {policy.verifiedAt}</a>
  </div>;
}

function Field({
  id,
  label,
  className = '',
  children,
}: {
  id: string;
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`space-y-2 ${className}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
