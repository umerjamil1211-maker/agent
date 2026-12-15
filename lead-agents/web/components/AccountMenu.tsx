'use client';

import { useEffect, useState } from 'react';
import { LoaderCircle, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { auth, type SessionUser } from '@/lib/api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

function initials(user: SessionUser) {
  const source = user.name?.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (user.name ? (parts[1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** The signed-in account, with sign out. */
 export function AccountMenu() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    auth
      .me()
      .then((r) => setUser(r.user))
      .catch(() => undefined);
  }, []);

  async function signOut() {
    setSigningOut(true);
    try {
      await auth.logout();
    } catch {
      toast.error('Could not reach the server; you are signed out on this page only.');
    }
    window.location.replace('/login');
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={user ? `Account: ${user.email}` : 'Account'}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-100 text-[12px] font-semibold text-brand-800 transition-colors hover:bg-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
      >
        {signingOut ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : user ? initials(user) : ''}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <div className="px-2 py-1.5">
          <div className="truncate text-[13px] font-medium">{user?.name || 'Signed in'}</div>
          <div className="truncate text-xs text-muted-foreground">{user?.email}</div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()} disabled={signingOut}>
          <LogOut className="h-4 w-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
 }
