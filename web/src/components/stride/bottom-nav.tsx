"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, CalendarDays, Home, LineChart, Menu } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/", label: t.nav.today, icon: Home },
  { href: "/pla", label: t.nav.plan, icon: CalendarDays },
  { href: "/activitats", label: t.nav.activities, icon: Activity },
  { href: "/rendiment", label: t.nav.performance, icon: LineChart },
  { href: "/mes", label: t.nav.more, icon: Menu },
] as const;

const MORE_ROUTES = ["/mes", "/cursa", "/rutes", "/configuracio", "/instal-lar", "/auth"];

export function BottomNav() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : href === "/mes" ? MORE_ROUTES.some((r) => pathname.startsWith(r)) : pathname.startsWith(href);
  return (
    <nav
      aria-label="Navegació principal"
      className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/80"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isActive(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex h-7 w-12 items-center justify-center rounded-full transition-colors",
                    active && "bg-accent text-accent-foreground",
                  )}
                >
                  <Icon className="size-5" aria-hidden />
                </span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
