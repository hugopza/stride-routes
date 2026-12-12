import Link from "next/link";
import { ChevronRight, Flag, LogIn, Map, Settings, Smartphone } from "lucide-react";
import { t } from "@/i18n";
import { isSupabaseConfigured } from "@/lib/config";
import { LocalModeNote } from "@/components/stride/local-mode-note";
import { LogoutButton } from "@/components/stride/logout-button";

const LINKS = [
  { href: "/cursa", label: t.more.race, icon: Flag, tone: "var(--type-race)" },
  { href: "/rutes", label: t.more.routes, icon: Map, tone: "var(--type-long)" },
  { href: "/configuracio", label: t.more.settings, icon: Settings, tone: "var(--type-easy)" },
  { href: "/instal-lar", label: t.more.install, icon: Smartphone, tone: "var(--type-gym)" },
];

export default function MorePage() {
  return (
    <>
      <h1 className="mb-4 text-[1.6rem] leading-tight font-extrabold tracking-tight">{t.more.title}</h1>
      <ul className="divide-y divide-border overflow-hidden rounded-[1.5rem] border border-border bg-card shadow-(--shadow-card)">
        {LINKS.map(({ href, label, icon: Icon, tone }) => (
          <li key={href}>
            <Link href={href} className="flex min-h-16 items-center gap-3 px-4 transition hover:bg-surface-2 focus-visible:bg-surface-2">
              <span className="flex size-10 items-center justify-center rounded-xl" style={{ background: `color-mix(in oklch, ${tone} 16%, transparent)`, color: tone }} aria-hidden>
                <Icon className="size-5" />
              </span>
              <span className="flex-1 font-semibold">{label}</span>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
        {isSupabaseConfigured && (
          <li>
            <Link href="/auth/login" className="flex min-h-16 items-center gap-3 px-4 hover:bg-surface-2">
              <span className="flex size-10 items-center justify-center rounded-xl bg-surface-2" aria-hidden>
                <LogIn className="size-5 text-muted-foreground" />
              </span>
              <span className="flex-1 font-semibold">{t.more.login}</span>
            </Link>
          </li>
        )}
      </ul>
      {isSupabaseConfigured && (
        <div className="mt-4">
          <LogoutButton />
        </div>
      )}
      {!isSupabaseConfigured && <LocalModeNote />}
    </>
  );
}
