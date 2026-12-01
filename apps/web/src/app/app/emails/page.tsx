import { Suspense } from 'react';
import { InboxPage } from '@/features/mail';
import { Skeleton } from '@/components/ui';
export const metadata = { title: 'Caixa de entrada' };
export default function Page() {
  return (
    <Suspense fallback={<Skeleton />}>
      <InboxPage />
    </Suspense>
  );
}
