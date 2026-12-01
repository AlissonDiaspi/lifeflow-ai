import { SessionProvider } from '@/components/providers';
import { Shell } from '@/components/shell';
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <Shell>{children}</Shell>
    </SessionProvider>
  );
}
