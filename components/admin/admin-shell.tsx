'use client';

import {
  ActivityIcon,
  BadgeDollarSignIcon,
  BotIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  RefreshCcwIcon,
  UsersIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { apiRequest, endAdminSession, errorMessage } from '@/lib/admin-client';
import { cn } from '@/lib/utils';

const navigation = [
  { href: '/admin', label: '总览', icon: LayoutDashboardIcon },
  { href: '/admin/accounts', label: '账号', icon: UsersIcon },
  { href: '/admin/models', label: '模型', icon: BotIcon },
  { href: '/admin/usage', label: '用量', icon: ActivityIcon },
  { href: '/admin/reconciliation', label: '待对账', icon: BadgeDollarSignIcon },
];

type Session = {
  account: {
    id: string;
    username: string;
    displayName: string;
    role: 'admin';
  };
  expiresAt: string;
};

export function AdminShell({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  async function loadSession() {
    setError('');
    try {
      const result = await apiRequest<Session>('/api/web/auth/session');
      setSession(result);
    } catch (loadError) {
      if (
        loadError instanceof Error &&
        'status' in loadError &&
        Number(loadError.status) === 401
      ) {
        window.location.replace('/login');
        return;
      }
      setError(errorMessage(loadError));
    }
  }

  useEffect(() => {
    void loadSession();
  }, []);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError('');
    try {
      await endAdminSession();
      window.location.replace('/login');
    } catch (logoutFailure) {
      setLogoutError(`退出未完成，请重试：${errorMessage(logoutFailure)}`);
    } finally {
      setLoggingOut(false);
    }
  }

  if (error) {
    return (
      <main className="grid min-h-screen place-items-center p-6">
        <section className="w-full max-w-md rounded-2xl border bg-card p-6 shadow-sm">
          <p className="text-sm font-medium text-destructive" role="alert">
            {error}
          </p>
          <Button className="mt-5 min-h-11" onClick={() => void loadSession()}>
            <RefreshCcwIcon /> 重新连接
          </Button>
        </section>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="grid min-h-screen place-items-center" aria-busy="true">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span className="size-2 animate-pulse rounded-full bg-primary" />
          正在验证管理会话…
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main-content"
        className="fixed top-2 left-2 z-[100] -translate-y-20 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:translate-y-0"
      >
        跳到主内容
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r bg-sidebar md:flex md:flex-col">
        <Brand />
        <nav className="flex-1 space-y-1 p-3" aria-label="管理后台主导航">
          {navigation.map((item) => (
            <NavigationLink key={item.href} {...item} />
          ))}
        </nav>
        <div className="border-t p-4">
          <p className="truncate text-sm font-medium">
            {session.account.displayName}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            @{session.account.username}
          </p>
          <Button
            variant="ghost"
            className="mt-3 min-h-11 w-full justify-start"
            onClick={() => void logout()}
            disabled={loggingOut}
          >
            <LogOutIcon /> 退出登录
          </Button>
        </div>
      </aside>

      <div className="md:pl-64">
        <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
          <div className="flex h-16 items-center justify-between px-4 md:px-8">
            <div className="md:hidden">
              <Brand compact />
            </div>
            <div className="hidden text-xs text-muted-foreground md:block">
              Stable 内部控制平面
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11 md:hidden"
              onClick={() => void logout()}
              disabled={loggingOut}
            >
              <LogOutIcon /> 退出
            </Button>
          </div>
          <nav
            className="flex gap-1 overflow-x-auto border-t px-3 py-2 md:hidden"
            aria-label="移动端管理导航"
          >
            {navigation.map((item) => (
              <NavigationLink key={item.href} {...item} mobile />
            ))}
          </nav>
        </header>
        <main
          id="main-content"
          className="mx-auto w-full max-w-[1480px] p-4 md:p-8"
        >
          {logoutError && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{logoutError}</p>}
          {children}
        </main>
      </div>
    </div>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={cn(
        'flex items-center gap-3',
        compact ? '' : 'h-20 border-b px-5',
      )}
    >
      <span className="grid size-9 place-items-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
        S
      </span>
      <div>
        <p className="font-semibold tracking-tight">Stable Cloud</p>
        {!compact && (
          <p className="text-xs text-muted-foreground">ADMIN CONSOLE</p>
        )}
      </div>
    </div>
  );
}

function NavigationLink({
  href,
  label,
  icon: Icon,
  mobile = false,
}: {
  href: string;
  label: string;
  icon: typeof LayoutDashboardIcon;
  mobile?: boolean;
}) {
  const [path, setPath] = useState('');
  useEffect(() => {
    setPath(window.location.pathname);
  }, []);
  const active = href === '/admin' ? path === href : path.startsWith(href);
  return (
    <a
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground'
          : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
        mobile && 'shrink-0',
      )}
    >
      <Icon className="size-4" aria-hidden="true" />
      {label}
    </a>
  );
}
