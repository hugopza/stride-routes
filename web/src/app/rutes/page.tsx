"use client";

import { useState } from "react";
import { Map } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageTitle } from "@/components/stride/states";

export default function RoutesPage() {
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function probe() {
    setBusy(true);
    try {
      const res = await fetch("/api/routes", { cache: "no-store" });
      setResult(res.ok ? "OK" : t.routes.unavailable);
    } catch {
      setResult(t.routes.unavailable);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle>{t.routes.title}</PageTitle>
      <Card>
        <CardContent className="flex flex-col items-center gap-4 py-6 text-center">
          <Map className="size-10 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">{t.routes.body}</p>
          <Button size="lg" variant="outline" onClick={() => void probe()} disabled={busy}>
            {t.routes.try}
          </Button>
          {result && <p role="status" className="text-sm">{result}</p>}
        </CardContent>
      </Card>
    </>
  );
}
