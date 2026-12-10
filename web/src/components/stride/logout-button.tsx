"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { LogOut } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { clearPrivateCaches } from "@/lib/pwa/cache";
import { useStride } from "./stride-provider";

/**
 * Logout order matters: (1) drop in-memory private state and invalidate any
 * in-flight load, (2) sign out locally, (3) wipe every on-device cache, and
 * only then navigate. Errors are reported, never announced as success.
 */
export function LogoutButton() {
  const router = useRouter();
  const { resetSession } = useStride();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="lg"
      className="h-12 w-full justify-start"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        resetSession();
        const sb = getBrowserSupabase();
        const res = sb ? await sb.auth.signOut({ scope: "local" }) : { error: null };
        await clearPrivateCaches();
        setBusy(false);
        if (res.error) toast.error(t.auth.logoutError);
        else toast(t.auth.loggedOut);
        router.replace("/auth/login");
      }}
    >
      <LogOut aria-hidden /> {t.more.logout}
    </Button>
  );
}
