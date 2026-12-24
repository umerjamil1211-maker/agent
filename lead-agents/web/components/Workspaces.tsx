'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, CalendarClock, ExternalLink, Globe, Loader2, MapPin, MoreHorizontal, Pencil, Plus, RefreshCw, ScrollText, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { brandColor, CATEGORY_ICONS, categoryIcon, COLOR_KEYS, ENGINE_LABEL } from '@/lib/brands';
import type { BrandEngine, BrandSummary, CategorySummary, RunInfo, Workspaces as WorkspacesData } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AgentInstructionsDialog } from './AgentInstructions';
import { AutopilotDialog, scheduleLabel } from './AutopilotDialog';
import { BrandMark, LiveDot } from './BrandSwitcher';
import { CountryPicker } from './CountryPicker';
import { SocialNetworkPicker, networkList } from './SocialNetworkPicker';
import type { SocialNetwork } from '@/lib/types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const call = <T,>(path: string, method: string, body?: unknown) =>
  api<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const PLAN_LABEL: Record<BrandSummary['plan'], { text: string; tone: 'success' | 'warning' | 'muted' | 'danger' | 'info' }> = {
  none: { text: 'Not analysed', tone: 'muted' },
  analysing: { text: 'AI reading website', tone: 'info' },
  ready: { text: 'Plan ready to apply', tone: 'warning' },
  applied: { text: 'Plan in use', tone: 'success' },
  failed: { text: 'Analysis failed', tone: 'danger' },
};

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-[13px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------- dialogs

const MAX_LINKS = 10;

/** The links typed in the box: one per line (or separated by spaces / commas). */
const LINK_RE = /^(https?:\/\/)?[^\s/]+\.[^\s]+/i;

function linksOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((t) => t.trim()).filter((t) => LINK_RE.test(t)))];
}

/** Words typed in the links box that are not links ("amazon kindle", "htps//x"): shown as an error, never dropped silently. */
function notLinksOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((t) => t.trim().replace(/^["“”']+|["“”']+$/g, '')).filter((t) => t && !LINK_RE.test(t)))];
}

/** Same reading as the server's: instructions saying to take leads only from the links. */
const ONLY_LINKS = [
  /\b(only|just|solely|exclusively|sirf|srif)\b[^.\n]{0,40}\b(links?|urls?|sites?|websites?|pages?)\b/i,
  /\b(links?|urls?|sites?|websites?|pages?)\b[^.\n]{0,12}\b(only|sirf|srif)\b/i,
  /\bnowhere else\b|\b(not?|never|don'?t)\b[^.\n]{0,30}\b(anywhere|other)\b[^.\n]{0,12}\b(else|sites?|websites?|search(es)?|sources?)\b/i,
];
const instructionsSayLinksOnly = (text: string) => ONLY_LINKS.some((re) => re.test(text));

/** Optional: sites where the agents look for this brand's leads first, the way its instructions say. */
function SourceLinksField({
  id,
  value,
  onChange,
  only,
  onOnly,
  instructions,
}: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  only: boolean;
  onOnly: (on: boolean) => void;
  instructions: string;
}) {
  const links = linksOf(value);
  const tooMany = links.length > MAX_LINKS;
  const bad = notLinksOf(value);
  const byInstructions = !only && links.length > 0 && instructionsSayLinksOnly(instructions);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        Links to find leads on <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Textarea
        id={id}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'One link per line, for example:\nyellowpages.ae/category/restaurants\nfacebook.com/groups/dubai-small-business'}
        className="font-mono text-[12.5px]"
      />
      <p className={cn('text-xs leading-relaxed', tooMany ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
        {tooMany
          ? `${links.length} links: only the first ${MAX_LINKS} are kept.`
          : 'Every run looks on these sites first, as the instructions say: a directory or member list is read page by page; a Facebook group, subreddit, hashtag or LinkedIn page is searched through Google (never logged into).'}
      </p>
      {bad.length > 0 && (
        <p className="text-xs font-medium text-destructive">
          Not a link: {bad.slice(0, 4).map((b) => `“${b.length > 40 ? `${b.slice(0, 40)}…` : b}”`).join(', ')}. Paste the full address (https://…), one per line.
        </p>
      )}
      {links.length > 0 && (
        <div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <Label htmlFor={`${id}-only`}>Only search these links</Label>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {only || byInstructions
                ? `On${byInstructions ? ' (your instructions say “only on this link”)' : ''}: leads come only from these links, read page after page. No other web search runs. A broken or wrong link stops the run with an error.`
                : 'Off: the links are read first, then the AI searches the web too.'}
            </p>
          </div>
          <Switch id={`${id}-only`} checked={only || byInstructions} disabled={byInstructions} onCheckedChange={onOnly} className="mt-0.5 shrink-0" />
        </div>
      )}
    </div>
  );
}

/** Optional: what every agent of the brand follows (the "All agents" instructions). */
function BrandInstructionsField({ id, value, onChange }: { id: string; value: string; onChange: (text: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        Instructions for the agents <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Textarea
        id={id}
        rows={3}
        value={value}
        maxLength={2000}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Only restaurants and cafés that opened in the last year. Skip hotel chains. Keep emails short and friendly."
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        Every agent follows these: what to look for, who to leave out, how to write. A lead that goes against them is rejected with the instruction as the reason, and every email is checked against them before it reaches review. Instructions for one agent at a time are under “Agent instructions” in the brand’s menu.
      </p>
    </div>
  );
}

/** Escape in an open country list closes the list, not the dialog around it. */
const keepOpenForList = (event: KeyboardEvent) => {
  if (event.target instanceof HTMLElement && event.target.getAttribute('role') === 'combobox' && event.target.getAttribute('aria-expanded') === 'true') event.preventDefault();
};

/** Web search on / off: off keeps every run on the brand's social networks only. */
function WebSearchField({ id, value, onChange, socials }: { id: string; value: boolean; onChange: (on: boolean) => void; socials: SocialNetwork[] }) {
  const on = socials.length ? networkList(socials) : 'Instagram and Facebook';
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="flex items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-muted-foreground" />
          Web search
        </Label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {value
            ? 'On: agents search the open web for leads and visit each business’s website to find its email and phone.'
            : `Off: leads come only from ${on}. No web search and no website visits; only the email or phone printed on the post or page is used.`}
        </p>
      </div>
      <Switch id={id} checked={value} onCheckedChange={onChange} className="mt-0.5 shrink-0" />
    </div>
  );
}


/** Add a brand: a category, a name and the website. The AI reads the site as soon as it is saved. */
export function AddBrandDialog({
  open,
  onOpenChange,
  categories,
  defaultCategoryId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: CategorySummary[];
  defaultCategoryId?: string;
  onCreated: (brand: { id: string; name: string }) => void;
}) {
  const [categoryId, setCategoryId] = useState('');
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  const [socials, setSocials] = useState<SocialNetwork[]>(['instagram', 'facebook']);
  const [webSearch, setWebSearch] = useState(true);
  const [instructions, setInstructions] = useState('');
  const [links, setLinks] = useState('');
  const [linksOnly, setLinksOnly] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLinksOnly(false);
    setSocials(['instagram', 'facebook']);
    setWebSearch(true);
    setInstructions('');
    setLinks('');
    setCategoryId(defaultCategoryId ?? categories[0]?.id ?? '');
    setName('');
    setWebsite('');
    setCountries([]);
  }, [open, defaultCategoryId, categories]);

  // A name from the address when none is typed: "digitalgravity.ae" -> "Digitalgravity".
  const suggested = (() => {
    if (
      !website
        .trim()
        .replace(/^https?:\/\//i, '')
        .includes('.')
    )
      return '';
    const h = host(/^https?:\/\//.test(website) ? website : `https://${website}`).split('.')[0] ?? '';
    return h ? h.charAt(0).toUpperCase() + h.slice(1) : '';
  })();

  const save = async () => {
    const bad = notLinksOf(links);
    if (bad.length) {
      toast.error(`Not a valid link: ${bad.join(', ')}. Paste the full address, e.g. https://www.example.com/page`);
      return;
    }
    setBusy(true);
    try {
      const brand = await call<{ id: string; name: string }>('/api/brands', 'POST', {
        categoryId,
        name: name.trim() || suggested,
        websiteUrl: website.trim(),
        countries,
        socials,
        webSearch,
        sourceLinks: linksOf(links).slice(0, MAX_LINKS),
        linksOnly,
        ...(instructions.trim() ? { instructions: { all: instructions.trim() } } : {}),
      });
      toast.success(`${brand.name} added: the AI is reading its website to plan the lead sources`);
      onOpenChange(false);
      onCreated(brand);
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto" onEscapeKeyDown={keepOpenForList}>
        <DialogHeader>
          <DialogTitle>Add a brand</DialogTitle>
          <DialogDescription>
            Give the brand&apos;s website. The Source strategist reads it, works out who buys from this brand, and plans where its agents look for leads.
          </DialogDescription>
        </DialogHeader>
        <form
          id="add-brand"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (website.trim() && categoryId) void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="brand-website">Website</Label>
            <div className="relative">
              <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="brand-website" autoFocus inputMode="url" placeholder="example.com" value={website} onChange={(e) => setWebsite(e.target.value)} className="pl-9" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="brand-name">Brand name</Label>
              <Input id="brand-name" placeholder={suggested || 'e.g. Pixel Forge'} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="brand-category">Category</Label>
              <select id="brand-category" className={selectClass} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="brand-countries">Countries to find leads in</Label>
            <CountryPicker id="brand-countries" value={countries} onChange={setCountries} />
          </div>
          <WebSearchField id="add-web-search" value={webSearch} onChange={setWebSearch} socials={socials} />
          <div className="space-y-1.5">
            <span className="text-sm font-medium leading-none" id="add-socials">
              Social media to find leads on
            </span>
            <SocialNetworkPicker labelledBy="add-socials" value={socials} onChange={setSocials} />
            <p className="text-xs leading-relaxed text-muted-foreground">
              {socials.length
                ? `Social media runs read public posts and pages on ${networkList(socials)} through Google: people asking for what this brand sells (“need a website”) and businesses that could buy it.`
                : 'None picked: social media runs use Instagram and Facebook.'}
            </p>
          </div>
          <SourceLinksField id="add-links" value={links} onChange={setLinks} only={linksOnly} onOnly={setLinksOnly} instructions={instructions} />
          <BrandInstructionsField id="add-instructions" value={instructions} onChange={setInstructions} />
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="add-brand" disabled={busy || !website.trim() || !categoryId || (!name.trim() && !suggested)}>
            {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} Add and analyse
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CategoryDialog({ open, onOpenChange, category, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; category: CategorySummary | null; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState('folder');
  const [color, setColor] = useState('emerald');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(category?.name ?? '');
    setDescription(category?.description ?? '');
    setIcon(category?.icon ?? 'briefcase');
    setColor(category?.color ?? 'sky');
  }, [open, category]);

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        description: description.trim() || undefined,
        icon,
        color,
      };
      if (category) await call(`/api/categories/${category.id}`, 'PATCH', body);
      else await call('/api/categories', 'POST', body);
      toast.success(category ? 'Category saved' : `Category “${body.name}” added`);
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{category ? 'Edit category' : 'New category'}</DialogTitle>
          <DialogDescription>A line of business, such as Trade or IT services. Its brands each get their own agents and leads.</DialogDescription>
        </DialogHeader>
        <form
          id="category-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim().length >= 2) void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="category-name">Name</Label>
            <Input id="category-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Real estate" maxLength={60} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="category-description">Description</Label>
            <Input id="category-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" maxLength={200} />
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Icon</legend>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(CATEGORY_ICONS).map(([key, Icon]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={icon === key}
                  aria-label={key.replace('-', ' ')}
                  onClick={() => setIcon(key)}
                  className={cn(
                    'grid h-9 w-9 place-items-center rounded-md border text-muted-foreground transition-colors hover:text-foreground',
                    icon === key && 'border-primary bg-primary/10 text-primary',
                  )}
                >
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </fieldset>
          <ColorPicker value={color} onChange={setColor} />
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="category-form" disabled={busy || name.trim().length < 2}>
            {busy && <Loader2 className="animate-spin" />} {category ? 'Save' : 'Add category'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">Colour</legend>
      <div className="flex flex-wrap gap-2">
        {COLOR_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            aria-label={key}
            onClick={() => onChange(key)}
            className={cn('h-7 w-7 rounded-full ring-offset-2 ring-offset-card transition-shadow', value === key && 'ring-2 ring-foreground')}
            style={{ background: brandColor(key).mark }}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** Everything the agents use about a brand: name, site, category, how leads are found, services, signature. */
function EditBrandDialog({
  open,
  onOpenChange,
  brand,
  categories,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  brand: BrandSummary | null;
  categories: CategorySummary[];
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    name: '',
    websiteUrl: '',
    categoryId: '',
    color: 'emerald',
    engine: 'web' as BrandEngine,
    senderName: '',
    address: '',
    logoUrl: '',
  });
  const [logoBroken, setLogoBroken] = useState(false);
  useEffect(() => setLogoBroken(false), [form.logoUrl]);
  const [services, setServices] = useState<string[]>([]);
  const [newService, setNewService] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  const [socials, setSocials] = useState<SocialNetwork[]>([]);
  const [webSearch, setWebSearch] = useState(true);
  const [links, setLinks] = useState('');
  const [linksOnly, setLinksOnly] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !brand) return;
    setLinks((brand.sourceLinks ?? []).join('\n'));
    setLinksOnly(brand.linksOnly ?? false);
    setInstructions(brand.instructions?.all ?? '');
    setCountries((brand.countries ?? []).map((c) => c.code));
    setSocials(brand.socials ?? []);
    setWebSearch(brand.webSearch ?? true);
    setForm({
      name: brand.name,
      websiteUrl: brand.websiteUrl,
      categoryId: brand.categoryId,
      color: brand.color,
      engine: brand.engine,
      senderName: brand.senderName ?? '',
      address: brand.address ?? '',
      logoUrl: brand.logoUrl ?? '',
    });
    setServices(brand.services.map((s) => s.name));
    setNewService('');
  }, [open, brand]);

  if (!brand) return null;
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const addService = () => {
    const s = newService.trim();
    if (s.length < 2 || services.includes(s) || services.length >= 12) return;
    setServices([...services, s]);
    setNewService('');
  };

  const save = async () => {
    const bad = notLinksOf(links);
    if (bad.length) {
      toast.error(`Not a valid link: ${bad.join(', ')}. Paste the full address, e.g. https://www.example.com/page`);
      return;
    }
    setBusy(true);
    try {
      const saved = await call<{ replanning?: boolean }>(`/api/brands/${brand.id}`, 'PATCH', {
        ...form,
        senderName: form.senderName.trim() || null,
        address: form.address.trim() || null,
        logoUrl: form.logoUrl.trim(),
        services,
        countries,
        socials,
        webSearch,
        sourceLinks: linksOf(links).slice(0, MAX_LINKS),
        linksOnly,
        instructions: { all: instructions.trim() },
      });
      toast.success(saved?.replanning ? `${form.name} saved. The Source strategist is planning new searches with the new instructions.` : `${form.name} saved`);
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto" onEscapeKeyDown={keepOpenForList}>
        <DialogHeader>
          <DialogTitle>Edit {brand.name}</DialogTitle>
          <DialogDescription>The analyst matches these services to every lead, and the outreach agent signs and addresses emails with them.</DialogDescription>
        </DialogHeader>
        <form
          id="edit-brand"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="eb-name">Name</Label>
              <Input id="eb-name" value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eb-site">Website</Label>
              <Input id="eb-site" value={form.websiteUrl} onChange={(e) => set('websiteUrl', e.target.value)} inputMode="url" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eb-category">Category</Label>
              <select id="eb-category" className={selectClass} value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eb-engine">Leads come from</Label>
              <select id="eb-engine" className={selectClass} value={form.engine} onChange={(e) => set('engine', e.target.value as BrandEngine)}>
                <option value="web">Web search (businesses, people)</option>
                <option value="papers">Research papers (academic authors)</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="eb-countries">Countries to find leads in</Label>
            <CountryPicker id="eb-countries" value={countries} onChange={setCountries} />
          </div>
          {form.engine === 'web' && (
            <>
              <WebSearchField id="eb-web-search" value={webSearch} onChange={setWebSearch} socials={socials} />
              <div className="space-y-1.5">
                <span className="text-sm font-medium leading-none" id="eb-socials">
                  Social media to find leads on
                </span>
                <SocialNetworkPicker labelledBy="eb-socials" value={socials} onChange={setSocials} />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {socials.length
                    ? `Social media runs read public posts and pages on ${networkList(socials)} through Google: people asking for what this brand sells (“need a website”) and businesses that could buy it.`
                    : 'None picked: social media runs use Instagram and Facebook.'}
                </p>
              </div>
              <SourceLinksField id="eb-links" value={links} onChange={setLinks} only={linksOnly} onOnly={setLinksOnly} instructions={instructions} />
            </>
          )}
          <BrandInstructionsField id="eb-instructions" value={instructions} onChange={setInstructions} />

          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Services</legend>
            <div className="flex flex-wrap gap-1.5">
              {services.length === 0 && <span className="text-[13px] text-muted-foreground">None yet: the AI fills these in when it reads the website.</span>}
              {services.map((s) => (
                <span key={s} className="inline-flex h-7 items-center gap-1 rounded-full bg-secondary pl-3 pr-1 text-xs">
                  {s}
                  <button
                    type="button"
                    onClick={() => setServices(services.filter((x) => x !== s))}
                    className="grid h-5 w-5 place-items-center rounded-full hover:bg-accent"
                    aria-label={`Remove ${s}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                aria-label="Add a service"
                value={newService}
                onChange={(e) => setNewService(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addService();
                  }
                }}
                placeholder="Add a service"
                maxLength={80}
              />
              <Button type="button" variant="outline" onClick={addService} disabled={newService.trim().length < 2}>
                <Plus /> Add
              </Button>
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="eb-sender">Email sign-off</Label>
              <Input id="eb-sender" value={form.senderName} onChange={(e) => set('senderName', e.target.value)} placeholder={`The ${form.name} team`} maxLength={80} />
            </div>
            <ColorPicker value={form.color} onChange={(c) => set('color', c)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="eb-address">Postal address in the email footer</Label>
            <Textarea
              id="eb-address"
              rows={2}
              value={form.address}
              onChange={(e) => set('address', e.target.value)}
              placeholder="Required in every outreach email"
              maxLength={200}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="eb-logo">Logo on top of its emails</Label>
            <div className="flex items-center gap-3">
              <Input
                id="eb-logo"
                type="url"
                value={form.logoUrl}
                onChange={(e) => set('logoUrl', e.target.value)}
                placeholder="https://… a PNG, JPG or WebP; empty for no logo"
                maxLength={500}
              />
              {/^https?:\/\//i.test(form.logoUrl.trim()) && (
                <span className="grid h-9 w-24 shrink-0 place-items-center overflow-hidden rounded-md bg-white px-2 ring-1 ring-inset ring-border">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={form.logoUrl.trim()} alt="" onError={() => setLogoBroken(true)} className={cn('max-h-7 max-w-full object-contain', logoBroken && 'hidden')} />
                </span>
              )}
            </div>
            <p className={cn('text-xs', logoBroken ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
              {logoBroken
                ? 'This image does not load, so emails would show a broken picture. Use another link or leave it empty.'
                : 'Found on the brand’s website when it is analysed, on a white email background. Mail apps do not show SVG images.'}
            </p>
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="edit-brand" disabled={busy || form.name.trim().length < 2}>
            {busy && <Loader2 className="animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- page

/** Where the brand's approved drafts go out from; a brand with no mailbox cannot send yet. */
function MailboxState({ brand, onClick }: { brand: BrandSummary; onClick: () => void }) {
  const { mailboxes, envMailbox, whatsapp } = brand.channels;
  const none = !mailboxes && !envMailbox;
  return (
    <button
      type="button"
      onClick={onClick}
      title={none ? `Approved drafts stay in the review queue until ${brand.name} has a mailbox` : 'SMTP accounts of this brand'}
      className={cn('mt-0.5 block text-left hover:underline hover:underline-offset-4', none ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}
    >
      {none ? 'No mailbox yet' : mailboxes ? `${mailboxes} mailbox${mailboxes === 1 ? '' : 'es'}` : 'Mailbox from .env'}
      {whatsapp ? ' · WhatsApp' : ''}
    </button>
  );
}

function BrandRow({
  brand,
  run,
  current,
  onOpen,
  onEdit,
  onAnalyse,
  onDelete,
  onMailboxes,
  onInstructions,
  onAutopilot,
}: {
  brand: BrandSummary;
  run?: RunInfo;
  current: boolean;
  onOpen: () => void;
  onMailboxes: () => void;
  onInstructions: () => void;
  onAutopilot: () => void;
  onEdit: () => void;
  onAnalyse: () => void;
  onDelete: () => void;
}) {
  const plan = PLAN_LABEL[brand.plan];
  const target = run?.stats?.target ?? 0;
  return (
    <li className="group flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-nowrap">
      <BrandMark name={brand.name} color={brand.color} />
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onOpen} className="truncate text-[13.5px] font-medium hover:underline hover:underline-offset-4">
            {brand.name}
          </button>
          {current && <span className="rounded-full bg-muted px-1.5 py-px text-[10.5px] font-medium text-muted-foreground">Open now</span>}
        </div>
        <a
          href={brand.websiteUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs text-muted-foreground hover:text-foreground"
        >
          {host(brand.websiteUrl)} <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      </div>
      <div className="hidden w-32 shrink-0 text-xs text-muted-foreground md:block">
        {ENGINE_LABEL[brand.engine]}
        {brand.engine === 'web' && brand.webSearch === false && <div className="mt-0.5 text-[11px] text-amber-700">Socials only</div>}
        <MailboxState brand={brand} onClick={onMailboxes} />
        {(brand.countries?.length ?? 0) > 0 && (
          <button
            type="button"
            onClick={onEdit}
            className="mt-0.5 flex max-w-full items-center gap-1 truncate text-left hover:text-foreground hover:underline hover:underline-offset-4"
            title={`Leads only from ${brand.countries.map((c) => c.name).join(', ')}`}
          >
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate">{brand.countries.length > 3 ? `${brand.countries.length} countries` : brand.countries.map((c) => c.code).join(' · ')}</span>
          </button>
        )}
        {brand.autopilot.on && (
          <button
            type="button"
            onClick={onAutopilot}
            className="mt-0.5 flex items-center gap-1 text-left text-brand-700 hover:underline hover:underline-offset-4 dark:text-brand-400"
            title="Autopilot: starts by itself"
          >
            <CalendarClock className="h-3 w-3 shrink-0" />
            {scheduleLabel(brand.autopilot.days, brand.autopilot.hour)}
          </button>
        )}
      </div>
      <div className="w-36 shrink-0">
        {run ? (
          <span className="inline-flex items-center gap-2 text-xs font-medium text-brand-700">
            <LiveDot paused={run.status === 'PAUSED' || run.paused} />
            {run.status === 'PAUSED' || run.paused ? 'Paused' : 'Running'}
            {target ? (
              <span className="tabular-nums text-muted-foreground">
                {Math.min(run.stats.qualified, target)}/{target}
              </span>
            ) : null}
          </span>
        ) : (
          <Badge variant={plan.tone} className="font-normal">
            {brand.plan === 'analysing' && <Loader2 className="h-3 w-3 animate-spin" />}
            {plan.text}
          </Badge>
        )}
      </div>
      <div className="w-28 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        <span className="text-[13px] font-medium text-foreground">{brand.qualified}</span> qualified
        <div>{brand.leads} leads</div>
        {brand.week.qualified > 0 && <div className="font-medium text-brand-700 dark:text-brand-400">+{brand.week.qualified} this week</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="outline" onClick={onOpen}>
          Open <ArrowRight />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More for ${brand.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onAutopilot}>
              <CalendarClock /> Autopilot
              {brand.autopilot.on && <span className="ml-auto text-[11px] text-muted-foreground">On</span>}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onInstructions}>
              <ScrollText /> Agent instructions
              {Object.values(brand.instructions ?? {}).some((t) => t?.trim()) && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-brand-500" aria-label="set" />}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil className="h-4 w-4" /> Edit brand
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onAnalyse} disabled={brand.plan === 'analysing'}>
              <RefreshCw className="h-4 w-4" /> Analyse website again
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete} className="text-red-600 focus:text-red-600" disabled={Boolean(run)}>
              <Trash2 className="h-4 w-4" /> Delete brand
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

export function Workspaces({
  data,
  currentBrandId,
  activeRuns,
  onOpenBrand,
  onChanged,
  addBrandOpen,
  setAddBrandOpen,
}: {
  data: WorkspacesData | null;
  currentBrandId: string | null;
  activeRuns: Record<string, RunInfo>;
  onOpenBrand: (id: string, view?: 'overview' | 'sources' | 'smtp') => void;
  onChanged: () => Promise<void> | void;
  addBrandOpen: boolean;
  setAddBrandOpen: (open: boolean) => void;
}) {
  const [addIn, setAddIn] = useState<string | undefined>(undefined);
  const [categoryDialog, setCategoryDialog] = useState<{
    open: boolean;
    category: CategorySummary | null;
  }>({ open: false, category: null });
  const [editing, setEditing] = useState<BrandSummary | null>(null);
  const [scheduling, setScheduling] = useState<BrandSummary | null>(null);
  const [instructing, setInstructing] = useState<Parameters<typeof AgentInstructionsDialog>[0]['target']>(null);
  const [deleting, setDeleting] = useState<BrandSummary | null>(null);
  const [deletingCategory, setDeletingCategory] = useState<CategorySummary | null>(null);

  // A brand being analysed: refresh until the AI is done.
  const analysing = data?.categories.some((c) => c.brands.some((b) => b.plan === 'analysing'));
  useEffect(() => {
    if (!analysing) return;
    const t = setInterval(() => void onChanged(), 4000);
    return () => clearInterval(t);
  }, [analysing, onChanged]);

  if (!data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const categories = data.categories;
  const brandCount = categories.reduce((n, c) => n + c.brands.length, 0);
  const runningCount = Object.keys(activeRuns).length;

  const analyse = async (b: BrandSummary) => {
    try {
      await call('/api/sources/analyze', 'POST', { brandId: b.id });
      toast.success(`The AI is reading ${host(b.websiteUrl)} again`);
      await onChanged();
    } catch (error) {
      toast.error(message(error));
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">Categories and brands</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            Each brand has its own agent team, lead sources, leads and review queue, and brands run at the same time.{' '}
            <span className="tabular-nums">
              {brandCount} brand{brandCount === 1 ? '' : 's'} in {categories.length} categories
              {runningCount ? ` · ${runningCount} running now` : ''}.
            </span>
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setCategoryDialog({ open: true, category: null })}>
            <Plus /> New category
          </Button>
          <Button
            onClick={() => {
              setAddIn(undefined);
              setAddBrandOpen(true);
            }}
          >
            <Sparkles /> Add a brand
          </Button>
        </div>
      </div>

      {data?.week && <WeekStrip week={data.week} brands={brandCount} />}

      {categories.map((c) => {
        const Icon = categoryIcon(c.icon);
        const color = brandColor(c.color);
        return (
          <section key={c.id} aria-labelledby={`cat-${c.id}`} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg" style={{ background: color.soft, color: color.text }}>
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <div className="min-w-0">
                  <h3 id={`cat-${c.id}`} className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                    {c.name}
                  </h3>
                  {c.description && <p className="truncate text-xs text-muted-foreground">{c.description}</p>}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setAddIn(c.id);
                    setAddBrandOpen(true);
                  }}
                >
                  <Plus /> Brand
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More for ${c.name}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setInstructing({ kind: 'category', category: c })}>
                      <ScrollText /> Agent instructions
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setCategoryDialog({ open: true, category: c })}>
                      <Pencil className="h-4 w-4" /> Edit category
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setDeletingCategory(c)} disabled={c.brands.length > 0} className="text-red-600 focus:text-red-600">
                      <Trash2 className="h-4 w-4" /> Delete category
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {c.brands.length ? (
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {c.brands.map((b) => (
                  <BrandRow
                    key={b.id}
                    brand={b}
                    run={activeRuns[b.id]}
                    current={b.id === currentBrandId}
                    onOpen={() => onOpenBrand(b.id, b.plan === 'ready' || b.plan === 'none' || b.plan === 'failed' ? 'sources' : 'overview')}
                    onEdit={() => setEditing(b)}
                    onAnalyse={() => void analyse(b)}
                    onDelete={() => setDeleting(b)}
                    onMailboxes={() => onOpenBrand(b.id, 'smtp')}
                    onInstructions={() => setInstructing({ kind: 'brand', brand: b, category: c })}
                    onAutopilot={() => setScheduling(b)}
                  />
                ))}
              </ul>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAddIn(c.id);
                  setAddBrandOpen(true);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-[13px] text-muted-foreground transition-colors hover:border-input hover:bg-muted/30 hover:text-foreground"
              >
                <Plus className="h-4 w-4" /> Add the first {c.name} brand: paste its website and the AI plans its lead sources
              </button>
            )}
          </section>
        );
      })}

      <AddBrandDialog
        open={addBrandOpen}
        onOpenChange={setAddBrandOpen}
        categories={categories}
        defaultCategoryId={addIn}
        onCreated={async (b) => {
          await onChanged();
          onOpenBrand(b.id, 'sources');
        }}
      />
      <CategoryDialog
        open={categoryDialog.open}
        onOpenChange={(open) => setCategoryDialog((d) => ({ ...d, open }))}
        category={categoryDialog.category}
        onSaved={() => void onChanged()}
      />
      <AutopilotDialog
        open={Boolean(scheduling)}
        onOpenChange={(o) => !o && setScheduling(null)}
        brand={scheduling}
        serverOffsetMinutes={data?.serverOffsetMinutes}
        onSaved={() => void onChanged()}
      />
      <AgentInstructionsDialog open={Boolean(instructing)} onOpenChange={(o) => !o && setInstructing(null)} target={instructing} onSaved={() => void onChanged()} />
      <EditBrandDialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)} brand={editing} categories={categories} onSaved={() => void onChanged()} />

      <AlertDialog open={Boolean(deleting)} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Its {deleting?.leads ?? 0} leads, their drafts, its runs and its activity are deleted with it. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                const b = deleting;
                if (!b) return;
                try {
                  await call(`/api/brands/${b.id}`, 'DELETE');
                  toast.success(`${b.name} deleted`);
                  await onChanged();
                } catch (error) {
                  toast.error(message(error));
                }
              }}
            >
              Delete brand
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={Boolean(deletingCategory)} onOpenChange={(o) => !o && setDeletingCategory(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the {deletingCategory?.name} category?</AlertDialogTitle>
            <AlertDialogDescription>It has no brands, so nothing else is removed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                const c = deletingCategory;
                if (!c) return;
                try {
                  await call(`/api/categories/${c.id}`, 'DELETE');
                  await onChanged();
                } catch (error) {
                  toast.error(message(error));
                }
              }}
            >
              Delete category
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Every brand's last seven days in one row: what the agents found and what went out. */
function WeekStrip({ week, brands }: { week: NonNullable<WorkspacesData['week']>; brands: number }) {
  const cells = [
    { label: 'Leads found', value: week.leads },
    { label: 'Qualified', value: week.qualified },
    { label: 'Emails sent', value: week.sent },
    {
      label: 'Waiting for review',
      value: week.pendingReview,
      warn: week.pendingReview > 0,
    },
  ];
  return (
    <section aria-label="The last 7 days across all brands" className="rounded-xl ring-1 ring-inset ring-border">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-4">
        <h3 className="text-[13px] font-medium">Last 7 days</h3>
        <span className="text-xs text-muted-foreground">
          All {brands} brand{brands === 1 ? '' : 's'}
        </span>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-4">
        {cells.map((c, i) => (
          <div key={c.label} className={cn('px-5 pb-4 pt-2', i > 0 && 'sm:border-l sm:border-border')}>
            <dt className="text-xs text-muted-foreground">{c.label}</dt>
            <dd className={cn('mt-0.5 text-2xl font-semibold tabular-nums tracking-[-0.02em]', c.warn && 'text-amber-600 dark:text-amber-400')}>{c.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
