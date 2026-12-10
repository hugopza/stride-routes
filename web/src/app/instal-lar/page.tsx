"use client";

import { useSyncExternalStore } from "react";
import { Share, SquarePlus } from "lucide-react";
import { t } from "@/i18n";
import { Card, CardContent } from "@/components/ui/card";
import { PageTitle } from "@/components/stride/states";

const subscribe = () => () => {};
const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export default function InstallPage() {
  const standalone = useSyncExternalStore(subscribe, isStandalone, () => false);
  return (
    <>
      <PageTitle>{t.install.title}</PageTitle>
      {standalone && (
        <p role="status" className="mb-3 rounded-lg bg-accent p-3 text-sm text-accent-foreground">
          {t.install.installed}
        </p>
      )}
      <Card>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t.install.intro}</p>
          <ol className="space-y-3">
            {t.install.steps.map((s, i) => (
              <li key={s} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                  {i + 1}
                </span>
                <span className="pt-0.5 text-sm">
                  {s}
                  {i === 1 && <Share className="ml-1 inline size-4" aria-hidden />}
                  {i === 2 && <SquarePlus className="ml-1 inline size-4" aria-hidden />}
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </>
  );
}
