"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Badge, Button, Card, Input, Muted, Notice, PageHeader, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe, useSecurity } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import type { Locale, User } from "@/lib/types";

function ProfileForm({ me }: { me: User }) {
  const { t, locale, setLocale } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: me.name,
    email: me.email ?? "",
    phone: me.phone ?? "",
    jobTitle: me.jobTitle ?? "",
    locale: me.locale,
    supplyContactName: me.supplyContactName ?? "",
    supplyContactPhone: me.supplyContactPhone ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = useMutation({
    mutationFn: () =>
      api<User>("/auth/me", {
        method: "PATCH",
        body: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "")),
      }),
    onSuccess: (user) => {
      qc.setQueryData(["me"], user);
      if (user.locale !== locale) setLocale(user.locale);
    },
  });

  return (
    <form onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())} className="flex flex-col gap-3">
      <div>
        <h2 className="font-bold">{t("profile")}</h2>
        <p className="text-xs text-muted">{t("quoteInfo")}</p>
      </div>
      {save.error && <Notice>{save.error.message}</Notice>}
      {save.isSuccess && <Notice tone="ok">{t("saved")}</Notice>}
      <Input label={t("name")} value={f.name} onChange={set("name")} required />
      <Input label={t("jobTitle")} value={f.jobTitle} onChange={set("jobTitle")} />
      <Input label={t("email")} value={f.email} onChange={set("email")} type="email" dir="ltr" />
      <Input label={t("phone")} value={f.phone} onChange={set("phone")} dir="ltr" inputMode="tel" />
      {me.role !== "CLIENT" && (
        <fieldset className="flex flex-col gap-3 rounded-xl border border-line p-3">
          <legend className="px-1 text-xs font-semibold text-muted">{t("supplyContact")}</legend>
          <Input label={t("supplyContactName")} value={f.supplyContactName} onChange={set("supplyContactName")} />
          <Input
            label={t("supplyContactPhone")}
            value={f.supplyContactPhone}
            onChange={set("supplyContactPhone")}
            dir="ltr"
            inputMode="tel"
            placeholder="05xxxxxxxx"
          />
        </fieldset>
      )}
      <Select label={t("language")} value={f.locale} onChange={(e) => setF((s) => ({ ...s, locale: e.target.value as Locale }))}>
        <option value="ar">العربية</option>
        <option value="en">English</option>
      </Select>
      <Button type="submit" disabled={save.isPending}>{save.isPending ? t("saving") : t("save")}</Button>
    </form>
  );
}

function PasswordForm() {
  const { t } = useI18n();
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const save = useMutation({
    mutationFn: () => api("/auth/change-password", { method: "POST", body: { currentPassword, newPassword } }),
    onSuccess: () => (setCurrent(""), setNew("")),
  });
  return (
    <form onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())} className="flex flex-col gap-3">
      <h2 className="font-bold">{t("changePassword")}</h2>
      {save.error && <Notice>{save.error.message}</Notice>}
      {save.isSuccess && <Notice tone="ok">{t("saved")}</Notice>}
      <Input label={t("currentPassword")} value={currentPassword} onChange={(e) => setCurrent(e.target.value)} type="password" dir="ltr" required autoComplete="current-password" />
      <Input label={t("newPassword")} hint={t("passwordMin")} value={newPassword} onChange={(e) => setNew(e.target.value)} type="password" minLength={10} dir="ltr" required autoComplete="new-password" />
      <Button type="submit" variant="secondary" disabled={save.isPending}>{t("save")}</Button>
    </form>
  );
}

const shortAgent = (ua: string | null) => {
  if (!ua) return "—";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : "";
  return [browser, os].filter(Boolean).join(" · ") || ua.slice(0, 40);
};
const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" }) : "—");

/** Two-step sign-in, trusted browsers, recent sign-ins, and signing out everywhere. */
function SecurityCard({ client }: { client: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: sec } = useSecurity();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!sec) return <Muted>{t("loading")}</Muted>;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["security"] });
    qc.invalidateQueries({ queryKey: ["me"] });
  };
  const toggle = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api("/auth/two-factor", { method: "POST", body: { enabled: !sec.twoFactor, password } });
      setPassword("");
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const forget = async (id: string) => {
    await api(`/auth/devices/${id}`, { method: "DELETE" });
    refresh();
  };
  const everywhere = async () => {
    if (!window.confirm(t("signOutEverywhereConfirm"))) return;
    await api("/auth/sign-out-everywhere", { method: "POST" });
    window.location.replace("/login");
  };
  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-bold">{t("security")}</h2>
      <form onSubmit={toggle} className="flex flex-col gap-2 rounded-xl bg-canvas p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{t("twoFactor")}</span>
          <Badge tone={sec.twoFactor ? "ok" : "warn"}>{sec.twoFactor ? t("on") : t("off")}</Badge>
        </div>
        <p className="text-xs text-muted">{t("twoFactorHint")}</p>
        {client && <p className="text-xs font-semibold text-brand-700">{t("twoFactorRequired")}</p>}
        {!sec.mailConfigured && !sec.twoFactor && <Notice tone="warn">{t("twoFactorNeedsMail")}</Notice>}
        {error && <Notice>{error}</Notice>}
        {!client && <div className="flex flex-wrap items-end gap-2">
          <Input label={t("currentPassword")} type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" required autoComplete="current-password" className="w-56" />
          <Button type="submit" variant={sec.twoFactor ? "secondary" : "primary"} disabled={!sec.twoFactor && !sec.mailConfigured}>
            {sec.twoFactor ? t("turnOff") : t("turnOn")}
          </Button>
        </div>}
      </form>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("trustedDevices")}</h3>
        {sec.devices.length === 0 ? (
          <p className="text-xs text-muted">{t("noTrustedDevices")}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {sec.devices.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2">
                <span>
                  {shortAgent(d.userAgent)} · <bdi className="text-xs text-muted">{d.ip} · {when(d.lastUsedAt)}</bdi>
                </span>
                <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => forget(d.id)}>{t("forget")}</Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("recentSignIns")}</h3>
        <ul className="flex flex-col gap-1 text-xs">
          {sec.logins.map((l) => (
            <li key={l.id} className="flex flex-wrap justify-between gap-2">
              <span className={l.outcome === "OK" ? "" : "font-semibold text-danger"}>{t(`loginOutcome.${l.outcome}`)}</span>
              <bdi className="text-muted">{when(l.createdAt)} · {l.ip} · {shortAgent(l.userAgent)}</bdi>
            </li>
          ))}
        </ul>
      </div>

      <Button variant="danger" onClick={everywhere}>{t("signOutEverywhere")}</Button>
    </div>
  );
}

export default function ProfilePage() {
  const { t } = useI18n();
  const { data: me } = useMe();
  if (!me) return <Muted>{t("loading")}</Muted>;
  return (
    <>
      <PageHeader
        title={t("profile")}
        actions={me.role !== "CLIENT" && <Link href="/settings"><Button variant="secondary">{t("settings")}</Button></Link>}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><ProfileForm me={me} /></Card>
        <Card><PasswordForm /></Card>
        <Card className="lg:col-span-2"><SecurityCard client={me.role === "CLIENT"} /></Card>
      </div>
    </>
  );
}
