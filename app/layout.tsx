import type { Metadata } from 'next';

import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL ?? 'http://localhost:3000'),
  title: 'Stable Cloud 控制台',
  description: 'Stable 内部账号、金额额度与统一模型网关控制台。',
  openGraph: {
    title: 'Stable Cloud',
    description: '账号、额度与模型网关',
    images: [{ url: '/og.png', width: 1200, height: 630 }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Stable Cloud',
    description: '账号、额度与模型网关',
    images: ['/og.png'],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>
        {children}
        <footer className="site-icp-filing">
          <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">
            京ICP备2026084635号-1
          </a>
        </footer>
      </body>
    </html>
  );
}
