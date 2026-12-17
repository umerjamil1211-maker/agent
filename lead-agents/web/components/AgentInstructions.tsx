'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { AgentPrompts, BrandSummary, CategorySummary, InstructionKey, Instructions } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';

const MAX_CHARS = 2000;

const AGENTS: { key: InstructionKey; label: string; does: string; example: string }[] = [
  {
    key: 'all',
    label: 'All agents',
    does: 'Goes to every agent below: tone, language, markets, anything they should all know.',
    example: 'We only work with businesses in the UAE and Saudi Arabia. Write in British English.',
  },
  {
    key: 'strategist',
    label: 'Source strategist',
    does: 'Reads the website and plans where leads come from: the databases and topics, or the web searches.',
    example: 'Focus on hotels and clinics opening new branches. Skip government tenders.',
  },
  {
    key: 'finder',
    label: 'Lead finder',
    does: 'Picks possible customers from the pages it reads, or finds each author’s published contacts.',
    example: 'Skip companies that look smaller than 20 people. Prefer a named decision maker over a general inbox.',
  },
  {
    key: 'analyst',
    label: 'Analyst',
    does: 'Scores how well each lead fits and picks the services to offer.',
    example: 'A developer launching a new project scores 80 or more. Agencies that sell what we sell score below 30.',
  },
  {
    key: 'writer',
    label: 'Email writer',
    does: 'Writes the first email that you review before it is sent.',
    example: 'Offer our free website audit. Keep it under 90 words. Sign as Ahmed Khan, Partnerships.',
  },
];

type Target = { kind: 'brand'; brand: BrandSummary; category: CategorySummary | null } | { kind: 'category'; category: CategorySummary };

/**
 * The team's instructions for a brand's or a category's agents, one text per agent, written into
 * each agent's system prompt. For a brand it also shows each agent's full prompt as the model gets it.
 */
export function AgentInstructionsDialog({
  open,
  onOpenChange,
  target,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: Target | null;
  onSaved: () => void;
}) {
  const saved = useMemo<Instructions>(() => (target ? (target.kind === 'brand' ? target.brand.instructions : target.category.instructions) ?? {} : {}), [target]);
  const inherited = target?.kind === 'brand' ? target.category?.instructions ?? {} : {};
  const [form, setForm] = useState<Instructions>({});
  // What is stored now: the opened target's, then whatever this dialog saved.
  const [baseline, setBaseline] = useState<Instructions>({});
  const [agent, setAgent] = useState<InstructionKey>('all');
  const [saving, setSaving] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [prompts, setPrompts] = useState<AgentPrompts | null>(null);
  const [loadingPrompts, setLoadingPrompts] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(saved);
    setBaseline(saved);
    setAgent('all');
    setShowPrompt(false);
    setPrompts(null);
  }, [open, saved]);

  const brandId = target?.kind === 'brand' ? target.brand.id : null;
  const loadPrompts = useCallback(async () => {
    if (!brandId) return;
    setLoadingPrompts(true);
    try {
      setPrompts(await api<AgentPrompts>(`/api/brands/${brandId}/prompts`));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load the prompts');
    } finally {
      setLoadingPrompts(false);
    }
  }, [brandId]);

  useEffect(() => {
    if (showPrompt && !prompts) void loadPrompts();
  }, [showPrompt, prompts, loadPrompts]);

  if (!target) return null;
  const name = target.kind === 'brand' ? target.brand.name : target.category.name;
  const current = AGENTS.find((a) => a.key === agent)!;
  const text = form[agent] ?? '';
  const dirty = AGENTS.some((a) => (form[a.key] ?? '').trim() !== (baseline[a.key] ?? '').trim());
  const fromCategory = [inherited.all, agent === 'all' ? undefined : inherited[agent]].filter(Boolean) as string[];
  const fullPrompt = agent === 'all' ? null : prompts?.agents.find((a) => a.key === agent)?.prompt ?? null;

  const save = async () => {
    setSaving(true);
    try {
      const instructions = Object.fromEntries(AGENTS.map((a) => [a.key, (form[a.key] ?? '').trim()]));
      const path = target.kind === 'brand' ? `/api/brands/${target.brand.id}` : `/api/categories/${target.category.id}`;
      const saved = await api<{ replanning?: boolean }>(path, { method: 'PATCH', body: JSON.stringify({ instructions }) });
      setBaseline(instructions);
      toast.success(
        saved?.replanning
          ? `${name}’s agents follow these instructions from now on. The Source strategist is planning new searches with them for the next run.`
          : target.kind === 'brand'
            ? `${name}’s agents follow these instructions from the next step on`
            : `Every ${name} brand’s agents follow these instructions`,
      );
      onSaved();
      if (showPrompt) await loadPrompts();
      else onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl gap-0 p-0">
        <DialogHeader className="border-b border-border px-6 pb-4 pt-6">
          <DialogTitle>Agent instructions · {name}</DialogTitle>
          <DialogDescription>
            {target.kind === 'brand'
              ? `Written into the system prompt of ${name}’s agents, after its category’s instructions. Their safety rules stay: only real facts and published contacts, and every email waits for your review.`
              : `Written into the system prompt of the agents of every brand in ${name}. A brand’s own instructions come after these and win where they differ.`}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-[380px] sm:grid-cols-[200px_1fr]">
          <nav aria-label="Agents" className="flex gap-1 overflow-x-auto border-b border-border p-2 sm:flex-col sm:border-b-0 sm:border-r">
            {AGENTS.map((a) => {
              const has = Boolean((form[a.key] ?? '').trim());
              return (
                <button
                  key={a.key}
                  type="button"
                  onClick={() => setAgent(a.key)}
                  aria-current={agent === a.key}
                  className={cn(
                    'flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-[13px] transition-colors',
                    agent === a.key ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  {a.label}
                  {has && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" aria-label="has instructions" />}
                </button>
              );
            })}
          </nav>

          <div className="flex min-w-0 flex-col gap-3 p-5">
            <div>
              <Label htmlFor="agent-instructions" className="text-[13px]">
                {current.label}
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground">{current.does}</p>
            </div>

            {fromCategory.length > 0 && (
              <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">From {target.kind === 'brand' ? target.category?.name : ''} category: </span>
                {fromCategory.join(' ')}
              </div>
            )}

            <Textarea
              id="agent-instructions"
              rows={7}
              value={text}
              maxLength={MAX_CHARS}
              onChange={(e) => setForm((f) => ({ ...f, [agent]: e.target.value }))}
              placeholder={`e.g. ${current.example}`}
              className="min-h-[150px] resize-y text-[13px] leading-relaxed"
            />
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Plain sentences work best. Leave empty for none.</span>
              <span className="tabular-nums">
                {text.length} / {MAX_CHARS}
              </span>
            </div>

            {target.kind === 'brand' && agent !== 'all' && (
              <div className="mt-1">
                <Button type="button" variant="ghost" size="sm" className="-ml-2 h-8" onClick={() => setShowPrompt((s) => !s)}>
                  {showPrompt ? <EyeOff /> : <Eye />}
                  {showPrompt ? 'Hide the full system prompt' : 'Show the full system prompt'}
                </Button>
                {showPrompt && (
                  <div className="mt-2">
                    {dirty && <p className="mb-1.5 text-xs text-amber-600 dark:text-amber-400">Showing the saved version. Save to see your changes in it.</p>}
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-[11.5px] leading-relaxed text-muted-foreground ring-1 ring-inset ring-border">
                      {loadingPrompts && !fullPrompt ? 'Loading…' : fullPrompt ?? 'Not available'}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="border-t border-border px-6 py-4">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {showPrompt && !dirty ? 'Close' : 'Cancel'}
          </Button>
          <Button onClick={() => void save()} disabled={saving || !dirty}>
            {saving && <Loader2 className="animate-spin" />}
            Save instructions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
