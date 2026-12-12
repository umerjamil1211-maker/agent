'use client';

import { Toaster as Sonner } from 'sonner';

export function Toaster(props: React.ComponentProps<typeof Sonner>) {
  return (
    <Sonner
      theme="dark"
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
