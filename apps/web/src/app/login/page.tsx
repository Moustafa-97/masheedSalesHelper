"use client";

import { useState, type FormEvent } from "react";
import { Button, Input, Notice } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { User } from "@/lib/types";

type Step1 = User | { needsCode: true; challengeId: string; sentTo: string };

export default function LoginPage() {
  const { t, locale, setLocale } = useI18n();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<{ id: string; sentTo: string } | null>(null);
  const [code, setCode] = useState("");
  const [trust, setTrust] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const enter = (user: User) => {
    if (user.locale !== locale) document.cookie = `locale=${user.locale}; path=/; max-age=31536000; samesite=lax`;
    const next = new URLSearchParams(window.location.search).get("next");
    window.location.href = next?.startsWith("/") && !next.startsWith("//") ? next : "/";
  };

  const explain = (err: unknown) => {
    if (!(err instanceof ApiError)) return t("error");
    if (err.status === 401) return t("invalidLogin");
    if (err.code === "LOCKED") return t("loginLocked", { minutes: String((err.data as { minutes?: number }).minutes ?? 15) });
    if (err.status === 429) return t("tooManyRequests");
    if (err.code === "BAD_CODE") return err.message;
    if (err.code === "CODE_EXPIRED") return t("codeExpired");
    if (err.status === 503) return t("codeNotSent");
    return t("error");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<Step1>("/auth/login", { method: "POST", body: { identifier, password } });
      if ("needsCode" in res) {
        setChallenge({ id: res.challengeId, sentTo: res.sentTo });
        setBusy(false);
      } else enter(res);
    } catch (err) {
      setError(explain(err));
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      enter(await api<User>("/auth/login/verify", { method: "POST", body: { challengeId: challenge!.id, code, trustDevice: trust } }));
    } catch (err) {
      if (err instanceof ApiError && err.code === "CODE_EXPIRED") {
        setChallenge(null);
        setCode("");
      }
      setError(explain(err));
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-brand-900 p-4">
      {challenge ? (
        <form onSubmit={verify} className="flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-white p-6 shadow-lg">
          <div>
            <h1 className="text-xl font-bold text-brand-900">{t("enterCode")}</h1>
            <p className="text-sm text-muted">{t("codeSentTo", { email: challenge.sentTo })}</p>
          </div>
          {error && <Notice>{error}</Notice>}
          <Input
            label={t("code")}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="\d{6}"
            dir="ltr"
            className="text-center text-2xl tracking-[0.5em]"
            autoFocus
            required
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} className="size-5" />
            {t("trustDevice")}
          </label>
          <Button type="submit" disabled={busy || code.length !== 6}>
            {busy ? t("loading") : t("confirm")}
          </Button>
          <button type="button" onClick={() => (setChallenge(null), setCode(""), setError(null))} className="min-h-11 text-sm text-brand-700">
            {t("back")}
          </button>
        </form>
      ) : (
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-white p-6 shadow-lg">
        <div>
          <h1 className="text-xl font-bold text-brand-900">{t("appName")}</h1>
          <p className="text-sm text-muted">{t("login")}</p>
        </div>
        {error && <Notice>{error}</Notice>}
        <Input
          label={t("identifier")}
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          autoComplete="username"
          inputMode="email"
          dir="ltr"
          required
        />
        <Input
          label={t("password")}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          dir="ltr"
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? t("loading") : t("login")}
        </Button>
        <button
          type="button"
          onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
          className="min-h-11 text-sm text-brand-700"
        >
          {locale === "ar" ? "English" : "العربية"}
        </button>
      </form>
      )}
    </div>
  );
}
