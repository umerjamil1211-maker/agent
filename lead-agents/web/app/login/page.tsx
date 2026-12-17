import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginForm } from '@/components/login-form';
import { ThemeToggle } from '@/components/ThemeToggle';

export const metadata: Metadata = { title: 'Sign in · Research Work' };

export default function LoginPage() { 
  return (
    <div className="relative flex min-h-svh flex-col items-center justify-center overflow-hidden bg-background p-6 md:p-10">
      {/* soft green light from above, as on the qoder.com hero */}
      <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[900px] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(ellipse,hsl(var(--primary)/0.1),transparent_70%)]" />
      <ThemeToggle className="absolute right-4 top-4 bg-card" />
      <div className="relative w-full max-w-sm md:max-w-3xl">
        <Suspense fallback={<div className="h-[520px] rounded-2xl border bg-card" />}>
          <LoginForm />
        </Suspense>
      </div>
    </div>
  );
}
