"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deleteAccount } from "@/lib/account";
import { NEW_PASSWORD_PATH } from "@/lib/auth";
import { useStride } from "./stride-provider";

const linkCls = "flex min-h-11 items-center text-sm font-semibold underline underline-offset-4";

/** Password, privacy and deletion of the account. Available to everyone. */
export function AccountCard() {
  const { resetSession } = useStride();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const s = t.account;
  const sure = typed.trim().toUpperCase() === s.word;

  async function erase(e: React.FormEvent) {
    e.preventDefault();
    if (!sure || busy) return;
    setBusy(true);
    const r = await deleteAccount();
    setBusy(false);
    if (r !== "done") {
      toast.error(r === "unavailable" ? s.unavailable : s.failed);
      return;
    }
    resetSession();
    toast.success(s.deleted);
    router.replace("/auth/login");
  }

  return (
    <Card data-testid="account-card">
      <CardHeader><CardTitle>{s.title}</CardTitle></CardHeader>
      <CardContent>
        <Link href={NEW_PASSWORD_PATH} className={linkCls}>{s.changePassword}</Link>
        <Link href="/privadesa" className={linkCls}>{s.privacy}</Link>
        <Button size="lg" variant="destructive" className="mt-3 h-11 w-full" onClick={() => { setTyped(""); setOpen(true); }}>
          <Trash2 aria-hidden /> {s.delete}
        </Button>
      </CardContent>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <form onSubmit={erase} className="contents">
            <DialogHeader>
              <DialogTitle>{s.deleteTitle}</DialogTitle>
              <DialogDescription>{s.deleteBody}</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="delete-word">{s.typeWord(s.word)}</Label>
              <Input id="delete-word" className="h-11" autoComplete="off" autoCapitalize="characters" autoCorrect="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" size="lg" disabled={busy} onClick={() => setOpen(false)}>{t.app.cancel}</Button>
              <Button type="submit" variant="destructive" size="lg" disabled={!sure || busy}>{s.deleteConfirm}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
