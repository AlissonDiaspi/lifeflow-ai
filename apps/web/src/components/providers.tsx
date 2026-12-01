'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from 'next-themes';
import { Toaster } from 'sonner';
import { api, responseError } from '@/lib/api';
import type { User, AIStatus } from '@/lib/types';
const SessionContext = createContext<User | null>(null);
export const useUser = () => useContext(SessionContext);
function Toasts() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      position="bottom-right"
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      richColors
      closeButton
    />
  );
}
export function Providers({ children, nonce }: { children: ReactNode; nonce: string }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 60000, retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <ThemeProvider
      attribute="data-theme"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
      nonce={nonce}
    >
      <QueryClientProvider client={client}>
        {children}
        <Toasts />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
export function SessionProvider({ children }: { children: ReactNode }) {
  const session = useQuery({
    queryKey: ['session'],
    queryFn: async () => {
      const r = await fetch('/api/auth/session', { cache: 'no-store' });
      if (!r.ok) throw await responseError(r);
      return r.json() as Promise<{ user: User }>;
    },
    staleTime: 4 * 60000,
  });
  if (session.isPending)
    return (
      <div className="session-loading">
        <span className="brand-orbit" />
        <p>Abrindo seu espaço…</p>
      </div>
    );
  if (session.isError)
    return (
      <div className="session-loading">
        <h1>Vamos reconectar?</h1>
        <p>{session.error.message}</p>
        <a className="button primary" href="/login">
          Entrar na conta
        </a>
        <button className="button ghost" onClick={() => void session.refetch()}>
          Tentar novamente
        </button>
      </div>
    );
  return <SessionContext value={session.data.user}>{children}</SessionContext>;
}
export function useAI() {
  const status = useQuery({
    queryKey: ['resource', 'internal/ai-service/status'],
    queryFn: ({ signal }) => api<AIStatus>('internal/ai-service/status', { signal }),
    staleTime: 120000,
    retry: false,
  });
  return {
    allowed: status.data?.private_ai_allowed === true,
    loading: status.isPending,
    error: status.isError,
  };
}
