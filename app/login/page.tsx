'use client';

import { EyeIcon, EyeOffIcon, LockKeyholeIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, errorMessage, formString } from '@/lib/admin-client';

export default function LoginPage() {
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void apiRequest<{ initialized: boolean }>('/api/setup/status')
      .then((result) => setInitialized(result.initialized))
      .catch(() => setInitialized(null));
    void apiRequest('/api/web/auth/session')
      .then(() => window.location.replace('/admin'))
      .catch(() => undefined);
  }, []);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      await apiRequest('/api/web/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: formString(data, 'username'),
          password: formString(data, 'password'),
        }),
      });
      window.location.replace('/admin');
    } catch (submitError) {
      setError(errorMessage(submitError));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_0.9fr]">
      <section className="hidden border-r bg-sidebar p-12 lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-3">
          <span className="grid size-11 place-items-center rounded-xl bg-primary font-bold text-primary-foreground">
            S
          </span>
          <div>
            <p className="font-semibold">Stable Cloud</p>
            <p className="text-xs text-muted-foreground">
              INTERNAL CONTROL PLANE
            </p>
          </div>
        </div>
        <div className="max-w-xl">
          <p className="font-mono text-xs tracking-[0.2em] text-primary uppercase">
            Private by design
          </p>
          <h1 className="mt-4 text-4xl font-semibold leading-tight tracking-tight">
            把账号、额度与模型网关放在同一个可信边界内。
          </h1>
          <p className="mt-5 max-w-lg leading-7 text-muted-foreground">
            这是 Stable 内部管理入口。网页会话仅保存在安全 Cookie
            中，不会写入浏览器本地存储。
          </p>
        </div>
        <p className="text-xs text-muted-foreground">仅限授权管理员使用</p>
      </section>

      <section className="flex items-center justify-center p-5 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <span className="grid size-10 place-items-center rounded-xl bg-primary font-bold text-primary-foreground">
              S
            </span>
            <p className="mt-4 font-semibold">Stable Cloud</p>
          </div>
          <div className="mb-7">
            <div className="mb-4 grid size-11 place-items-center rounded-xl border bg-card">
              <LockKeyholeIcon className="size-5 text-primary" />
            </div>
            <h2 className="text-2xl font-semibold tracking-tight">
              管理员登录
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              使用已初始化的管理员账号进入控制台。
            </p>
          </div>

          {error && (
            <div
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="mb-5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none"
            >
              {error}
            </div>
          )}

          <form onSubmit={submit} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="username">账号</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                className="min-h-11"
                maxLength={64}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">密码</Label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  className="min-h-11 pr-12"
                  maxLength={128}
                  required
                />
                <button
                  type="button"
                  className="absolute inset-y-0 right-0 grid min-w-11 place-items-center rounded-r-lg text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </button>
              </div>
            </div>
            <Button
              type="submit"
              className="min-h-11 w-full"
              disabled={pending}
            >
              {pending ? '正在验证…' : '登录控制台'}
            </Button>
          </form>

          {initialized === false && (
            <div className="mt-6 rounded-lg border border-dashed p-4 text-sm">
              <p className="font-medium">系统尚未初始化</p>
              <p className="mt-1 text-muted-foreground">
                请先创建首个管理员账号。
              </p>
              <Link
                className="mt-3 inline-block font-medium text-primary underline-offset-4 hover:underline"
                href="/setup"
              >
                前往初始化
              </Link>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
