"use client";

import { useState, useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useStride } from "@/components/stride/stride-provider";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { PageTitle } from "@/components/stride/states";
import { isSupabaseConfigured } from "@/lib/config";
import { getBrowserSupabase } from "@/lib/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const { reload } = useStride();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const callbackError = useSyncExternalStore(
    noopSubscribe,
    () => new URLSearchParams(window.location.search).has("error"),
    () => false,
  );

  if (!isSupabaseConfigured) {
    return (
      <>
        <PageTitle>{t.auth.title}</PageTitle>
        <Card>
          <CardContent className="space-y-4">
            <p className="text-sm">{t.auth.demoMode}</p>
            <Button nativeButton={false} size="lg" className="h-12 w-full" render={<Link href="/" />}>
              {t.auth.goDemo}
            </Button>
          </CardContent>
        </Card>
      </>
    );
  }

  const sb = getBrowserSupabase();

  async function magic() {
    if (!sb) return;
    setBusy(true);
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    setBusy(false);
    if (error) toast.error(t.auth.error);
    else setSent(true);
  }

  async function withPassword(kind: "in" | "up") {
    if (!sb) return;
    setBusy(true);
    const { data, error } =
      kind === "in"
        ? await sb.auth.signInWithPassword({ email, password })
        : await sb.auth.signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/auth/callback` } });
    setBusy(false);
    if (error) {
      toast.error(t.auth.error);
      return;
    }
    if (!data.session) {
      // Email confirmation required: no session yet, stay here.
      setPending(true);
      return;
    }
    await reload();
    router.push("/");
  }

  return (
    <>
      <PageTitle>{t.auth.title}</PageTitle>
      <Card>
        <CardContent className="space-y-4">
          {callbackError && <p role="alert" className="text-sm text-destructive">{t.auth.callbackError}</p>}
          {pending && <p role="status" className="rounded-lg bg-accent p-3 text-sm text-accent-foreground">{t.auth.confirmPending}</p>}
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void withPassword("in");
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="email">{t.auth.email}</Label>
              <Input id="email" name="email" type="email" autoComplete="username" required className="h-11" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">{t.auth.password}</Label>
              <Input id="password" name="password" type="password" autoComplete="current-password" required minLength={8} className="h-11" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <Button type="submit" size="lg" className="h-12 w-full" disabled={busy || !email || password.length < 8}>
              {t.auth.signIn}
            </Button>
            <Button type="button" size="lg" variant="outline" className="h-12 w-full" disabled={busy || !email || password.length < 8} onClick={() => void withPassword("up")}>
              {t.auth.signUp}
            </Button>
          </form>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" /> {t.auth.or} <Separator className="flex-1" />
          </div>
          <div className="space-y-2">
            <Button type="button" variant="outline" size="lg" className="h-11 w-full" disabled={busy || !email} onClick={() => void magic()}>
              {t.auth.magicLink}
            </Button>
            <p className="text-xs text-muted-foreground">{t.auth.magicNote}</p>
            {sent && <p role="status" className="text-sm text-muted-foreground">{t.auth.magicSent}</p>}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
