import { Suspense } from 'react';
import { Chat } from '@/features/chat';
import { Skeleton } from '@/components/ui';
export const metadata = { title: 'Assistente' };
export default function Page() {
  return (
    <Suspense fallback={<Skeleton />}>
      <Chat />
    </Suspense>
  );
}
