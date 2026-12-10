import Link from "next/link";
import { ChevronRight, Flag, LogIn, Map, Settings, Smartphone } from "lucide-react";
import { t } from "@/i18n";
import { isSupabaseConfigured } from "@/lib/config";
import { LogoutButton } from "@/components/stride/logout-button";

const LINKS = [
  { href: "/cursa", label: t.more.race, icon: Flag },
  { href: "/rutes", label: t.more.routes, icon: Map },
  { href: "/configuracio", label: t.more.settings, icon: Settings },
  { href: "/instal-lar", label: t.more.install, icon: Smartphone },
];

export default function MorePage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">{t.more.title}</h1>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {LINKS.map(({ href, label, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="flex min-h-14 items-center gap-3 px-4 hover:bg-muted/50 focus-visible:bg-muted">
              <Icon className="size-5 text-muted-foreground" aria-hidden />
              <span className="flex-1 font-medium">{label}</span>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
        {isSupabaseConfigured && (
          <li>
            <Link href="/auth/login" className="flex min-h-14 items-center gap-3 px-4 hover:bg-muted/50">
              <LogIn className="size-5 text-muted-foreground" aria-hidden />
              <span className="flex-1 font-medium">{t.more.login}</span>
            </Link>
          </li>
        )}
      </ul>
      {isSupabaseConfigured && (
        <div className="mt-4">
          <LogoutButton />
        </div>
      )}
      {!isSupabaseConfigured && <p className="mt-4 text-sm text-muted-foreground">{t.app.demoExplain}</p>}
    </>
  );
}
