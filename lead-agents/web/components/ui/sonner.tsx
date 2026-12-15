'use client';

import { Toaster as Sonner } from 'sonner';
import { useTheme } from '@/lib/theme';

export function Toaster(props: React.ComponentProps<typeof Sonner>) {
  const [theme] = useTheme();
  return (
    <Sonner
      theme={theme}
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast: 'group rounded-lg border bg-card text-foreground shadow-pop text-[13px]',
          description: 'text-muted-foreground',
        },
      }}
      {...props}
    />
  );
}
