'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  amountToMicros,
  apiRequest,
  errorMessage,
  formString,
} from '@/lib/admin-client';

export default function SetupPage() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void apiRequest<{ initialized: boolean }>('/api/setup/status').then(
      (result) => {
        if (result.initialized) window.location.replace('/login');
      },
    );
  }, []);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    const password = formString(data, 'password');
    if (password !== formString(data, 'confirmPassword')) {
      setPending(false);
      setError('两次输入的密码不一致。');
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    try {
      const limitMicros = amountToMicros(formString(data, 'limitAmount'));
      await apiRequest('/api/setup/bootstrap', {
        method: 'POST',
        headers: {
          'x-stable-bootstrap-token': formString(data, 'bootstrapToken'),
        },
        body: JSON.stringify({
          username: formString(data, 'username'),
          displayName: formString(data, 'displayName'),
          password,
          limitMicros,
          currency: 'CNY',
          periodDays: Number(formString(data, 'periodDays')),
        }),
      });
      window.location.replace('/login?initialized=1');
    } catch (submitError) {
      setError(errorMessage(submitError));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="min-h-screen p-5 sm:p-10">
      <div className="mx-auto max-w-2xl">
        <Link
          href="/login"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← 返回登录
        </Link>
        <div className="mt-10 rounded-2xl border bg-card p-5 shadow-sm sm:p-8">
          <p className="font-mono text-xs tracking-[0.18em] text-primary uppercase">
            One-time setup
          </p>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight">
            初始化 Stable Cloud
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            此页面只在数据库为空时有效。初始化令牌仅随本次 HTTPS
            请求发送，不会保存在浏览器中。
          </p>

          {error && (
            <div
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="mt-6 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none"
            >
              {error}
            </div>
          )}

          <form onSubmit={submit} className="mt-7 grid gap-5 sm:grid-cols-2">
            <Field
              id="bootstrapToken"
              label="初始化令牌"
              className="sm:col-span-2"
            >
              <Input
                id="bootstrapToken"
                name="bootstrapToken"
                type="password"
                autoComplete="off"
                className="min-h-11"
                required
              />
            </Field>
            <Field id="username" label="管理员账号">
              <Input
                id="username"
                name="username"
                autoComplete="username"
                className="min-h-11"
                maxLength={64}
                required
              />
            </Field>
            <Field id="displayName" label="显示名称">
              <Input
                id="displayName"
                name="displayName"
                className="min-h-11"
                maxLength={80}
                required
              />
            </Field>
            <Field id="password" label="管理员密码">
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                className="min-h-11"
                maxLength={128}
                required
              />
            </Field>
            <Field id="confirmPassword" label="确认密码">
              <Input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                className="min-h-11"
                maxLength={128}
                required
              />
            </Field>
            <Field id="limitAmount" label="初始额度（元）">
              <Input
                id="limitAmount"
                name="limitAmount"
                inputMode="decimal"
                defaultValue="1000"
                className="min-h-11"
                required
              />
            </Field>
            <Field id="periodDays" label="额度周期（天）">
              <Input
                id="periodDays"
                name="periodDays"
                type="number"
                min={1}
                max={3650}
                defaultValue={30}
                className="min-h-11"
                required
              />
            </Field>
            <Button
              type="submit"
              className="min-h-11 sm:col-span-2"
              disabled={pending}
            >
              {pending ? '正在初始化…' : '创建管理员并完成初始化'}
            </Button>
          </form>
        </div>
      </div>
    </main>
  );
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
