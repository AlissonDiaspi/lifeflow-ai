import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/600.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import './globals.css';
import './theme.css';
import { Providers } from '@/components/providers';
export const metadata: Metadata = {
  title: { default: 'LifeFlow AI — mais espaço para viver', template: '%s · LifeFlow' },
  description:
    'Seu espaço para organizar e-mails, tarefas, documentos e agenda. Com clareza, contexto e você no controle.',
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#102e2b' };
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? '';
  return (
    <html lang="pt-BR" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        <a href="#main" className="skip-link">
          Pular para o conteúdo
        </a>
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
