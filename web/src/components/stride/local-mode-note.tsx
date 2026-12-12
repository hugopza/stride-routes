"use client";
import { t } from "@/i18n";
import { useStride } from "./stride-provider";

/** Explains where data lives when there is no account (synthetic demo vs the user's own imported data). */
export function LocalModeNote() {
  const { data } = useStride();
  if (!data) return null;
  return <p className="mt-4 text-sm text-muted-foreground">{data.synthetic ? t.app.demoExplain : t.app.localExplain}</p>;
}
