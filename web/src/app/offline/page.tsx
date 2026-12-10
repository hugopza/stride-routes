import { CloudOff } from "lucide-react";
import Link from "next/link";
import { t } from "@/i18n";

export const metadata = { title: "Sense connexió" };

export default function OfflinePage() {
  return (
    <div className="flex flex-col items-center gap-4 py-16 text-center">
      <CloudOff className="size-10 text-muted-foreground" aria-hidden />
      <h1 className="text-xl font-semibold">{t.offline.banner}</h1>
      <Link href="/pla" className="underline underline-offset-4">
        {t.nav.plan}
      </Link>
    </div>
  );
}
