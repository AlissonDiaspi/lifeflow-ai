import { Suspense } from 'react';
import { Tasks } from '@/features/tasks';
import { Skeleton } from '@/components/ui';
export const metadata = { title: 'Tarefas' };
export default function Page() {
  return (
    <Suspense fallback={<Skeleton />}>
      <Tasks />
    </Suspense>
  );
}
