'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check, CircleAlert, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { API_URL, ApiError, auth } from '@/lib/api';
import { cn } from '@/lib/utils';

const PIPELINE = [
  { name: 'LinkedIn agent', role: 'Finds authors in your niche' },
  { name: 'Lead researcher', role: 'Reads papers for published contacts' },
  { name: 'Research analyst', role: 'Checks evidence, matches services' },
  { name: 'CRM qualification', role: 'Removes duplicates, applies the rules' },
  { name: 'Outreach agent', role: 'Drafts a personalised email' },
];

/** Only same-site paths: `next` comes from the URL and must not send anyone to another site. */
function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\') || value.startsWith('/login')) return '/';
  return value;
}

/** shadcn login-04 block, wired to the API's session sign-in. */
export function LoginForm({ className, ...props }: React.ComponentProps<'div'>) {
  const params = useSearchParams();
  const next = safeNext(params.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<{ email?: boolean; password?: boolean }>({});
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Already signed in (a valid cookie): skip the form.
  useEffect(() => {
    let cancelled = false;
    auth
      .me()
      .then(() => !cancelled && window.location.replace(next))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [next]);

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const missing = { email: !email.trim(), password: !password };
    setInvalid(missing);
    if (missing.email || missing.password) {
      setError(missing.email && missing.password ? 'Enter your email and password.' : missing.email ? 'Enter your email.' : 'Enter your password.');
      (missing.email ? emailRef : passwordRef).current?.focus();
      return;
    }

    setPending(true);
    setError(null);
    try {
      await auth.login(email.trim(), password, remember);
      // A full load, so the page and the live stream start with the new session.
      window.location.replace(next);
    } catch (err) {
      setPending(false);
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.status === 401) {
          setInvalid({ password: true });
          setPassword('');
          passwordRef.current?.focus();
        }
      } else {
        setError(`Cannot reach the server at ${API_URL}. Check that the API is running, then try again.`);
      }
    }
  }

  return (
    <div className={cn('flex flex-col gap-6', className)} {...props}>
      <Card className="overflow-hidden rounded-2xl border-border/80 shadow-pop">
        <CardContent className="grid p-0 md:grid-cols-2">
          <form onSubmit={submit} noValidate className="p-6 sm:p-8 md:p-10" aria-describedby={error ? 'login-error' : undefined}>
            <div className="flex flex-col gap-6">
              <div className="flex flex-col items-center text-center">
                <span aria-hidden className="mb-5 grid h-10 w-10 place-items-center rounded-xl bg-primary text-[15px] font-bold text-primary-foreground">
                  M
                </span>
                <h1 className="text-2xl font-semibold tracking-[-0.02em]">Welcome back</h1>
                <p className="mt-1.5 text-balance text-[13px] text-muted-foreground">Sign in to your Research Work account</p>
              </div>

              {error && (
                <Alert variant="destructive" id="login-error" className="animate-fadein">
                  <CircleAlert />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <div className="grid gap-2">
                <Label htmlFor="email" className="text-[13px] text-foreground">
                  Email
                </Label>
                <Input
                  ref={emailRef}
                  id="email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  placeholder="you@macwillpublishers.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (invalid.email) setInvalid((v) => ({ ...v, email: false }));
                  }}
                  aria-invalid={invalid.email || undefined}
                  disabled={pending}
                  className={cn('h-10 bg-background text-sm', invalid.email && 'border-red-300 focus-visible:ring-red-400')}
                />
              </div>

              <div className="grid gap-2">
                <div className="flex items-center">
                  <Label htmlFor="password" className="text-[13px] text-foreground">
                    Password
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button type="button" className="ml-auto rounded text-[13px] text-muted-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        Forgot your password?
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-[240px] text-center">
                      Ask the person who set up your account to reset it.
                    </TooltipContent>
                  </Tooltip>
                </div>
                <div className="relative">
                  <Input
                    ref={passwordRef}
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (invalid.password) setInvalid((v) => ({ ...v, password: false }));
                    }}
                    onKeyDown={onKey}
                    onKeyUp={onKey}
                    onBlur={() => setCapsLock(false)}
                    aria-invalid={invalid.password || undefined}
                    aria-describedby={capsLock ? 'caps-lock' : undefined}
                    disabled={pending}
                    className={cn('h-10 bg-background pr-10 text-sm', invalid.password && 'border-red-300 focus-visible:ring-red-400')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    disabled={pending}
                    className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {capsLock && (
                  <p id="caps-lock" className="text-xs text-amber-600">
                    Caps Lock is on.
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="remember" className="cursor-pointer text-[13px] font-normal text-muted-foreground">
                  Keep me signed in on this computer
                </Label>
                <Switch id="remember" checked={remember} onCheckedChange={setRemember} disabled={pending} />
              </div>

              <Button type="submit" className="h-10 w-full text-sm font-semibold" disabled={pending}>
                {pending ? (
                  <>
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                    Signing in
                  </>
                ) : (
                  'Sign in'
                )}
              </Button>
            </div>
          </form>

          {/* The block's image side: the agent pipeline on a dotted field with a green glow */}
          <div className="relative hidden overflow-hidden border-l border-border bg-canvas md:block">
            <div
              aria-hidden
              className="absolute inset-0 opacity-70 [background-image:radial-gradient(rgb(var(--c-slate-300))_1px,transparent_1px)] [background-size:18px_18px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_40%,black,transparent)]"
            />
            <div aria-hidden className="absolute -top-24 left-1/2 h-72 w-[130%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(ellipse,hsl(var(--primary)/0.16),transparent_70%)]" />

            <div className="relative flex h-full flex-col justify-center px-8 py-10 lg:px-10">
              <p className="text-balance text-[19px] font-medium leading-snug tracking-[-0.015em]">
                Authors found, checked and drafted. <span className="text-primary">Nothing goes out until you approve it.</span>
              </p>
              <ol className="mt-7 space-y-1.5" aria-label="How a lead moves through the agent team">
                {PIPELINE.map((step, i) => (
                  <li
                    key={step.name}
                    className="flex items-center gap-3 rounded-lg border border-border/80 bg-card/70 px-3 py-2 opacity-0 backdrop-blur-sm animate-[fadein_420ms_cubic-bezier(0.16,1,0.3,1)_forwards] motion-reduce:animate-none motion-reduce:opacity-100"
                    style={{ animationDelay: `${100 + i * 80}ms` }}
                  >
                    <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-medium tabular-nums text-muted-foreground">
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium leading-tight">{step.name}</span>
                      <span className="mt-0.5 block text-xs leading-tight text-muted-foreground">{step.role}</span>
                    </span>
                  </li>
                ))}
                <li
                  className="flex items-center gap-3 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2.5 opacity-0 animate-[fadein_420ms_cubic-bezier(0.16,1,0.3,1)_forwards] motion-reduce:animate-none motion-reduce:opacity-100"
                  style={{ animationDelay: `${100 + PIPELINE.length * 80}ms` }}
                >
                  <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                  <span className="text-[13px] font-medium text-brand-800">You approve, then it sends</span>
                </li>
              </ol>
            </div>
          </div>
        </CardContent>
      </Card>
      <p className="text-balance text-center text-xs text-muted-foreground">Access is limited to accounts created by whoever runs this dashboard.</p>
    </div>
  );
}
