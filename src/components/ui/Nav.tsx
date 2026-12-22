'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';

export interface Me {
  id: string;
  email: string;
  name: string;
  profile: { diet: string; allergens: string[]; city: string; default_budget: number; address_line: string };
}

export function useMe() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/me')
      .then((r) => r.json())
      .then((d) => setMe(d.user))
      .catch(() => setMe(null));
  }, []);
  return me;
}

function Diya({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path d="M24 3c4 6 7 9 7 14a7 7 0 0 1-14 0c0-5 3-8 7-14z" fill="#f59e0b" />
      <path d="M24 11c2 3 3 5 3 7a3 3 0 0 1-6 0c0-2 1-4 3-7z" fill="#fff4d6" />
      <path d="M4 28h40c0 9-8 15-20 15S4 37 4 28z" fill="#8a1c2b" />
      <path d="M4 28h40" stroke="#e8a317" strokeWidth="3" />
      <circle cx="14" cy="34" r="1.6" fill="#e8a317" />
      <circle cx="24" cy="37" r="1.6" fill="#e8a317" />
      <circle cx="34" cy="34" r="1.6" fill="#e8a317" />
    </svg>
  );
}

export function Nav({ me }: { me?: Me | null }) {
  const path = usePathname();
  const router = useRouter();
  const links = [
    { href: '/genie', label: 'Genie' },
    { href: '/orders', label: 'My orders' },
    { href: '/connect', label: 'Connect MCP' },
    { href: '/profile', label: 'Profile' },
  ];
  return (
    <>
      <div className="toran" />
      <header className="sticky top-0 z-30 mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <Diya className="h-9 w-9 drop-shadow" />
          <span className="font-deva text-3xl leading-none text-kumkum">ट्विगी</span>
          <span className="font-display text-lg font-semibold tracking-tight text-white/80">Twiggy</span>
          <span className="hidden rounded-full border border-kumkum/30 px-2 py-0.5 text-[10px] uppercase tracking-widest text-kumkum sm:inline">Genie</span>
        </Link>
        <nav className="flex items-center gap-1 text-sm">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className={`rounded-full px-3 py-1.5 transition ${path === l.href ? 'bg-kumkum/10 font-semibold text-kumkum' : 'text-white/65 hover:text-kumkum'}`}>
              {l.label}
            </Link>
          ))}
          {me ? (
            <button
              onClick={async () => {
                await fetch('/api/auth/logout', { method: 'POST' });
                router.push('/');
                router.refresh();
              }}
              className="ml-1 rounded-full px-3 py-1.5 text-white/55 hover:text-kumkum"
            >
              Log out
            </button>
          ) : me === null ? (
            <Link href="/login" className="ml-1 flex items-center gap-1 rounded-full btn-primary px-4 py-1.5 font-medium">
              <Sparkles size={14} /> Sign in
            </Link>
          ) : null}
        </nav>
      </header>
    </>
  );
}
