'use client';

import { LoaderCircleIcon } from 'lucide-react';
import { useEffect } from 'react';

export default function HomePage() {
  useEffect(() => {
    fetch('/api/web/auth/session', {
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then((response) => {
        window.location.replace(response.ok ? '/admin' : '/login');
      })
      .catch(() => window.location.replace('/login'));
  }, []);

  return (
    <main className="grid min-h-screen place-items-center">
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-4 animate-spin" />
        正在进入 Stable Cloud…
      </div>
    </main>
  );
}
