"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { LogOut } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { clearPrivateCaches } from "@/lib/pwa/cache";

/** Sign out and wipe every private on-device cache (plan snapshot, last sync, SW private caches). */
export function LogoutButton() {
  const router = useRouter();
  return (
    <Button
      variant="outline"
      size="lg"
      className="h-12 w-full justify-start"
      onClick={async () => {
        await getBrowserSupabase()?.auth.signOut();
        await clearPrivateCaches();
        toast(t.auth.loggedOut);
        router.replace("/auth/login");
        router.refresh();
      }}
    >
      <LogOut aria-hidden /> {t.more.logout}
    </Button>
  );
}
