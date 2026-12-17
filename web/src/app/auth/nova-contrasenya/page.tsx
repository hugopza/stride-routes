"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { AuthFrame, PasswordField, Problem } from "@/components/stride/auth-screen";
import { useStride } from "@/components/stride/stride-provider";
import { authProblem, type AuthProblem } from "@/lib/auth";
import { getBrowserSupabase } from "@/lib/supabase/client";

/** Reached from the recovery e-mail, with the session the callback has just opened. */
export default function NewPasswordPage() {
  const router = useRouter();
  const { reload } = useStride();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AuthProblem | "callback" | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const auth = getBrowserSupabase()?.auth;
    if (!auth) return;
    setBusy(true);
    setProblem(null);
    const { error } = await auth.updateUser({ password });
    setBusy(false);
    if (error) {
      setProblem(error.name === "AuthSessionMissingError" ? "callback" : authProblem(error));
      return;
    }
    toast.success(t.auth.passwordSaved);
    await reload();
    router.replace("/");
  }

  return (
    <AuthFrame title={t.auth.newPasswordTitle}>
      <form onSubmit={save} className="space-y-4">
        <Problem kind={problem} />
        <PasswordField id="new-password" label={t.auth.newPassword} value={password} onChange={setPassword} isNew />
        <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={busy}>{t.auth.savePassword}</Button>
      </form>
    </AuthFrame>
  );
}
