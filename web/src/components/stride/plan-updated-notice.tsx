"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { t } from "@/i18n";
import { STORAGE_PREFIX, browserStore } from "@/lib/repo/storage";
import type { StrideData } from "./stride-provider";
import { ChangeList } from "./plan-actions";

/** Last plan update this person closed, on this device. Cleared on logout with the rest of `stride:*`. */
const closedKey = (scope: string) => `${STORAGE_PREFIX}closed-update:${scope}`;

/**
 * "El pla s'ha actualitzat". Information, so it can be closed: the plan itself shows the result.
 * While something is paused or held back for safety, the same card explains why, and it stays.
 */
export function PlanUpdatedNotice({ data }: { data: StrideData }) {
  const id = data.plan?.id ?? "";
  const key = closedKey(data.decisionScope);
  const [closed, setClosed] = useState(() => browserStore().get(key));
  if (!data.autoChange) return null;
  const r = data.engine.recovery;
  const closable = r.status === "ok" && !r.hold.active && !r.runningSuspended && !r.qualityPaused;
  if (closable && closed === id) return null;

  function close() {
    setClosed(id);
    try {
      browserStore().set(key, id);
    } catch {
      /* private mode: closed until the app is opened again */
    }
  }

  return (
    <section aria-label={t.plan.autoChangeTitle} className="relative space-y-2 rounded-2xl border border-border bg-card p-3.5" data-testid="auto-change">
      <p className={closable ? "pr-10 font-semibold" : "font-semibold"}>{t.plan.autoChangeTitle}</p>
      <p className={closable ? "pr-10 text-sm text-muted-foreground" : "text-sm text-muted-foreground"}>{data.autoChange.reason}</p>
      <ChangeList changes={data.autoChange.diff.changes.slice(0, 6)} />
      {closable && (
        <button type="button" onClick={close} aria-label={t.plan.autoChangeClose} className="absolute top-0 right-0 grid size-12 place-items-center rounded-2xl text-muted-foreground hover:text-foreground">
          <X className="size-4" aria-hidden />
        </button>
      )}
    </section>
  );
}
