"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Input, Notice } from "@/components/ui";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

/** The client's procurement contact chooses their own password from the emailed link. */
export default function InvitePage() {
  const { t } = useI18n();
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<{ name: string; email: string; client: string } | null>(null);
  const [state, setState] = useState<"loading" | "form" | "done" | "expired">("loading");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ name: string; email: string; client: string }>(`/auth/invite/${encodeURIComponent(token)}`)
      .then((i) => (setInfo(i), setState("form")))
      .catch(() => setState("expired"));
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== again) return setError(t("passwordsDiffer"));
    try {
      await api(`/auth/invite/${encodeURIComponent(token)}`, { method: "POST", body: { password } });
      setState("done");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-brand-900 p-4">
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-white p-6 shadow-lg">
        <h1 className="text-xl font-bold text-brand-900">{t("setPassword")}</h1>
        {state === "loading" && <p className="text-sm text-muted">{t("loading")}</p>}
        {state === "expired" && <Notice>{t("inviteLinkExpired")}</Notice>}
        {state === "done" && (
          <>
            <Notice tone="ok">{t("passwordSet")}</Notice>
            <Link href="/login"><Button className="w-full">{t("goToLogin")}</Button></Link>
          </>
        )}
        {state === "form" && info && (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <p className="text-sm text-muted">{t("inviteFor", { name: info.name, client: info.client })}</p>
            <bdi className="text-sm font-semibold" dir="ltr">{info.email}</bdi>
            {error && <Notice>{error}</Notice>}
            <input type="email" value={info.email} autoComplete="username" readOnly hidden />
            <Input label={t("newPassword")} hint={t("passwordMin")} type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} dir="ltr" autoComplete="new-password" required />
            <Input label={t("confirmPassword")} type="password" value={again} onChange={(e) => setAgain(e.target.value)} minLength={10} dir="ltr" autoComplete="new-password" required />
            <Button type="submit">{t("save")}</Button>
          </form>
        )}
      </div>
    </div>
  );
}
