"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { AuthFrame, AuthScreen } from "@/components/stride/auth-screen";
import { LoadingState } from "@/components/stride/states";
import { useStride } from "@/components/stride/stride-provider";
import { isSupabaseConfigured } from "@/lib/config";

const noopSubscribe = () => () => {};

export default function LoginPage() {
  const router = useRouter();
  const { reload } = useStride();
  /** Null until the page can take input: what a password manager fills in before that would be lost. */
  const linkFailed = useSyncExternalStore(
    noopSubscribe,
    () => new URLSearchParams(window.location.search).has("error"),
    () => null,
  );
  if (!isSupabaseConfigured) {
    return (
      <AuthFrame title={t.auth.title} lead={t.auth.demoMode}>
        <Button nativeButton={false} size="lg" className="h-12 w-full" render={<Link href="/" />}>
          {t.auth.goDemo}
        </Button>
      </AuthFrame>
    );
  }
  if (linkFailed === null) return <LoadingState />;
  return (
    <AuthScreen
      linkFailed={linkFailed}
      onSignedIn={async () => {
        await reload();
        router.replace("/");
      }}
    />
  );
}
