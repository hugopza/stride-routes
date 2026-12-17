"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Eye, EyeOff, Loader2, MailCheck } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MIN_PASSWORD, NEW_PASSWORD_PATH, authProblem, signupOpen, type AuthProblem } from "@/lib/auth";
import { getBrowserSupabase } from "@/lib/supabase/client";

export function AuthFrame({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-sm pt-8 sm:pt-16">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon.svg" alt="" width={56} height={56} className="rounded-2xl" />
      <h1 className="mt-5 text-[1.75rem] leading-tight font-extrabold tracking-tight">{title}</h1>
      {lead && <p className="mt-2 text-muted-foreground">{lead}</p>}
      <div className="mt-7">{children}</div>
    </div>
  );
}

export function PasswordField({ id, label, value, onChange, isNew }: { id: string; label: string; value: string; onChange: (v: string) => void; isNew: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          name={id}
          type={shown ? "text" : "password"}
          autoComplete={isNew ? "new-password" : "current-password"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          minLength={isNew ? MIN_PASSWORD : undefined}
          aria-describedby={isNew ? `${id}-hint` : undefined}
          className="h-12 rounded-xl pr-12"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          aria-label={shown ? t.auth.hidePassword : t.auth.showPassword}
          onClick={() => setShown(!shown)}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-muted-foreground"
        >
          {shown ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
        </button>
      </div>
      {isNew && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{t.auth.passwordHint}</p>}
    </div>
  );
}

export function Problem({ kind }: { kind: AuthProblem | "callback" | null }) {
  if (!kind) return null;
  return <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm font-medium text-destructive">{t.auth.problems[kind]}</p>;
}

type Mode = "in" | "up" | "forgot";
type Sent = "link" | "confirm" | "reset";
const linkCls = "min-h-11 text-sm font-semibold underline underline-offset-4";

/** Sign in, create an account (only while the project accepts them) and recover the password. */
export function AuthScreen({ onSignedIn, linkFailed = false }: { onSignedIn: () => void | Promise<void>; linkFailed?: boolean }) {
  const [mode, setMode] = useState<Mode>("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [problem, setProblem] = useState<AuthProblem | "callback" | null>(linkFailed ? "callback" : null);
  const [open, setOpen] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    void signupOpen().then((v) => live && setOpen(v));
    return () => {
      live = false;
    };
  }, []);

  const go = (m: Mode) => {
    setMode(m);
    setProblem(null);
    setPassword("");
  };

  async function run(action: "in" | "up" | "forgot" | "link") {
    const auth = getBrowserSupabase()?.auth;
    if (!auth || busy) return;
    setBusy(true);
    setProblem(null);
    const callback = `${window.location.origin}/auth/callback`;
    const address = email.trim();
    try {
      if (action === "link") {
        const { error } = await auth.signInWithOtp({ email: address, options: { emailRedirectTo: callback, shouldCreateUser: false } });
        // Whether the address has an account is not revealed.
        if (error && authProblem(error) !== "closed") throw error;
        setSent("link");
      } else if (action === "forgot") {
        const { error } = await auth.resetPasswordForEmail(address, { redirectTo: `${callback}?next=${NEW_PASSWORD_PATH}` });
        if (error) throw error;
        setSent("reset");
      } else {
        const { data, error } =
          action === "in"
            ? await auth.signInWithPassword({ email: address, password })
            : await auth.signUp({ email: address, password, options: { emailRedirectTo: callback } });
        if (error) throw error;
        if (data.session) await onSignedIn();
        else setSent("confirm");
      }
    } catch (e) {
      setProblem(authProblem(e as { code?: string }));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthFrame title={t.auth.sentTitle}>
        <div role="status" className="space-y-5">
          <p className="flex gap-3 rounded-2xl bg-surface-2 p-4">
            <MailCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{t.auth.sent[sent](email.trim())}</span>
          </p>
          <p className="text-sm text-muted-foreground">{t.auth.sentHint}</p>
          <button type="button" className={linkCls} onClick={() => { setSent(null); go("in"); }}>{t.auth.backToSignIn}</button>
        </div>
      </AuthFrame>
    );
  }

  const copy = t.auth.modes[mode];
  return (
    <AuthFrame title={copy.title} lead={copy.lead}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(mode);
        }}
      >
        <Problem kind={problem} />
        <div className="space-y-1.5">
          <Label htmlFor="email">{t.auth.email}</Label>
          <Input id="email" name="email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" required className="h-12 rounded-xl" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {mode !== "forgot" && <PasswordField key={mode} id="password" label={t.auth.password} value={password} onChange={setPassword} isNew={mode === "up"} />}
        <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden />} {copy.action}
        </Button>
        {mode === "up" && <p className="text-sm text-muted-foreground">{t.auth.privacy} <Link href="/privadesa" className="font-semibold text-foreground underline underline-offset-4">{t.account.privacy}</Link></p>}
      </form>

      {mode === "in" ? (
        <div className="mt-4 flex flex-col items-start">
          <button type="button" className={linkCls} onClick={() => go("forgot")}>{t.auth.forgot}</button>
          <button type="button" className={linkCls} disabled={busy} onClick={() => (/^\S+@\S+\.\S+$/.test(email.trim()) ? void run("link") : setProblem("email"))}>
            {t.auth.magicLink}
          </button>
          <p className="text-xs text-muted-foreground">{t.auth.magicNote}</p>
        </div>
      ) : (
        <button type="button" className={`mt-4 ${linkCls}`} onClick={() => go("in")}>{t.auth.backToSignIn}</button>
      )}
      {mode === "in" && open !== null && (
        <div className="mt-6 border-t border-border pt-5 text-sm">
          {open ? (
            <p>
              {t.auth.noAccount}{" "}
              <button type="button" className={linkCls} onClick={() => go("up")}>{t.auth.modes.up.action}</button>
            </p>
          ) : (
            <p className="text-muted-foreground">{t.auth.closed}</p>
          )}
        </div>
      )}
    </AuthFrame>
  );
}
