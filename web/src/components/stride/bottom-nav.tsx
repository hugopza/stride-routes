"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, ChartLine, Footprints, House, LayoutGrid } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useStride } from "./stride-provider";

const ITEMS = [
  { href: "/", label: t.nav.today, icon: House },
  { href: "/pla", label: t.nav.plan, icon: CalendarDays },
  { href: "/activitats", label: t.nav.activities, icon: Footprints },
  { href: "/rendiment", label: t.nav.performance, icon: ChartLine },
  { href: "/mes", label: t.nav.more, icon: LayoutGrid },
] as const;

const MORE_ROUTES = ["/mes", "/cursa", "/rutes", "/configuracio", "/instal-lar", "/auth"];

export function BottomNav() {
  const pathname = usePathname();
  const { error, repo } = useStride();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : href === "/mes" ? MORE_ROUTES.some((r) => pathname.startsWith(r)) : pathname.startsWith(href);
  if (pathname.startsWith("/auth") || (repo.mode === "supabase" && error === "not-authenticated")) return null;
  return (
    <nav aria-label="Navegació principal" className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3">
      <ul className="pointer-events-auto mx-auto grid max-w-md grid-cols-5 rounded-[1.4rem] border border-border bg-card/90 p-1 shadow-[0_12px_40px_-12px_rgb(0_0_0/0.45)] backdrop-blur-xl supports-backdrop-filter:bg-card/75">
        {ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isActive(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-[1.1rem] text-[10px] font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-ring",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex h-7 w-11 items-center justify-center rounded-full transition-all duration-300",
                    active ? "bg-foreground text-background" : "group-active:scale-90",
                  )}
                >
                  <Icon className="size-[1.1rem]" strokeWidth={active ? 2.5 : 2} aria-hidden />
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
