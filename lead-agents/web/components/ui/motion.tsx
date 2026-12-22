'use client';

/**
 * Small motion primitives for the agent views, after Magic UI (BorderBeam, NumberTicker) and
 * Vercel AI Elements (Shimmer), rebuilt on framer-motion + Tailwind v3 for this app.
 */
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { animate, useInView, useMotionValue, useReducedMotion } from 'framer-motion';
import { cn } from '@/lib/utils';

/** A light that runs around the border of its (relative, rounded) parent while `active`. */
export function BorderBeam({ active = true, color = 'var(--c-brand-400)', duration = 3.2, className }: { active?: boolean; color?: string; duration?: number; className?: string }) {
  if (!active) return null;
  return (
    <span
      aria-hidden
      className={cn('border-beam pointer-events-none absolute inset-0 rounded-[inherit]', className)}
      style={{ '--beam-color': color, '--beam-duration': `${duration}s` } as CSSProperties}
    />
  );
}

/** Text with a light sweeping across it: the "agent is thinking" look. */
export function Shimmer({ children, className, active = true }: { children: ReactNode; className?: string; active?: boolean }) {
  return <span className={cn(active && 'shimmer-text', className)}>{children}</span>;
}

/** A number that counts up (or down) to its new value. */
export function NumberTicker({ value, className, suffix = '' }: { value: number; className?: string; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const motionValue = useMotionValue(value);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduce || !inView) {
      el.textContent = `${Math.round(value).toLocaleString()}${suffix}`;
      motionValue.set(value);
      return;
    }
    const controls = animate(motionValue, value, {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        el.textContent = `${Math.round(v).toLocaleString()}${suffix}`;
      },
    });
    return () => controls.stop();
  }, [value, inView, reduce, motionValue, suffix]);

  return (
    <span ref={ref} className={cn('tabular-nums', className)}>
      {`${Math.round(value).toLocaleString()}${suffix}`}
    </span>
  );
}
