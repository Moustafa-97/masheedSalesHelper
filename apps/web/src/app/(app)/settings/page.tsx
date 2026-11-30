"use client";

import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { isolate } from "@/components/credit-panel";
import { Badge, Button, Card, Input, Muted, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { useAlertSettings, useAlertsToday, useEmailLog, useLoginEvents, useMe } from "@/lib/hooks";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";
import type { AlertItem, AlertSection, AlertSettings } from "@/lib/types";

const when = (d: string) => new Date(d).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" });
const DAYS: MessageKey[] = ["day.0", "day.1", "day.2", "day.3", "day.4", "day.5", "day.6"];

function Toggle({ label, checked, onChange, disabled, children }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-line py-3 last:border-0">
      <label className="flex items-center gap-3">
        <input type="checkbox" className="size-5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="font-semibold">{label}</span>
      </label>
      {checked && children && <div className="flex flex-wrap items-end gap-2 ps-8">{children}</div>}
    </div>
  );
}

function Num({ label, value, onChange, disabled, min = 1, max = 200 }: { label: string; value: number; onChange: (n: number) => void; disabled?: boolean; min?: number; max?: number }) {
  return (
    <Input label={label} type="number" min={min} max={max} step={1} dir="ltr" value={String(value)} disabled={disabled} className="w-32"
      onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0))))} />
  );
}

function AlertsForm({ initial, admin }: { initial: AlertSettings; admin: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [s, setS] = useState(initial);
  const [steps, setSteps] = useState(initial.creditSteps.join(", "));
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof AlertSettings>(k: K) => (v: AlertSettings[K]) => setS((x) => ({ ...x, [k]: v }));
  const ro = !admin;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setStatus(null);
    try {
      const creditSteps = [...new Set(steps.split(/[,،\s]+/).map(Number).filter((n) => n > 0 && n <= 200))];
      await api("/alerts/settings", { method: "PUT", body: { alerts: { ...s, creditSteps } } });
      qc.invalidateQueries({ queryKey: ["alerts"] });
      setStatus({ ok: true, text: t("saved") });
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    }
  };
  return (
    <form onSubmit={save} className="flex flex-col">
      {ro && <Notice tone="info">{t("alertsAdminOnly")}</Notice>}
      <Toggle label={t("alert.digest")} checked={s.digestEnabled} onChange={set("digestEnabled")} disabled={ro}>
        <Input label={t("time")} type="time" value={s.digestTime} onChange={(e) => set("digestTime")(e.target.value)} disabled={ro} dir="ltr" className="w-36" />
        <div className="flex flex-wrap gap-1">
          {DAYS.map((d, i) => (
            <button key={d} type="button" disabled={ro}
              className={clsx("min-h-10 rounded-lg px-3 text-sm", s.digestDays.includes(i) ? "bg-brand-700 text-white" : "bg-canvas text-muted")}
              onClick={() => set("digestDays")(s.digestDays.includes(i) ? s.digestDays.filter((x) => x !== i) : [...s.digestDays, i])}>
              {t(d)}
            </button>
          ))}
        </div>
      </Toggle>
      <Toggle label={t("alert.credit")} checked={s.credit} onChange={set("credit")} disabled={ro}>
        <Input label={t("creditSteps")} hint="%" value={steps} onChange={(e) => setSteps(e.target.value)} disabled={ro} dir="ltr" className="w-40" />
        <Num label={t("instantCreditPct")} value={s.instantCreditPct} onChange={set("instantCreditPct")} disabled={ro} min={0} />
      </Toggle>
      <Toggle label={t("alert.cheques")} checked={s.cheques} onChange={set("cheques")} disabled={ro}>
        <Num label={t("daysBefore")} value={s.chequeDaysBefore} onChange={set("chequeDaysBefore")} disabled={ro} min={0} max={60} />
      </Toggle>
      <Toggle label={t("alert.bounced")} checked={s.instantBounced} onChange={set("instantBounced")} disabled={ro} />
      <Toggle label={t("alert.guaranteeExpiring")} checked={s.guaranteeExpiring} onChange={set("guaranteeExpiring")} disabled={ro}>
        <Num label={t("daysBefore")} value={s.guaranteeExpiryDays} onChange={set("guaranteeExpiryDays")} disabled={ro} max={180} />
      </Toggle>
      <Toggle label={t("alert.guaranteeOld")} checked={s.guaranteeOld} onChange={set("guaranteeOld")} disabled={ro} />
      <Toggle label={t("alert.awaitingReplacement")} checked={s.awaitingReplacement} onChange={set("awaitingReplacement")} disabled={ro} />
      <Toggle label={t("alert.lc")} checked={s.lcAttention} onChange={set("lcAttention")} disabled={ro} />
      <Toggle label={t("alert.overdue")} checked={s.overdue} onChange={set("overdue")} disabled={ro} />
      <Toggle label={t("alert.confirmations")} checked={s.balanceConfirmation} onChange={set("balanceConfirmation")} disabled={ro}>
        <Num label={t("monthsOld")} value={s.balanceConfirmationMonths} onChange={set("balanceConfirmationMonths")} disabled={ro} max={24} />
      </Toggle>
      <Toggle label={t("alert.staleOrders")} checked={s.staleOrders} onChange={set("staleOrders")} disabled={ro}>
        <Num label={t("afterDays")} value={s.staleOrderDays} onChange={set("staleOrderDays")} disabled={ro} max={60} />
      </Toggle>
      <Toggle label={t("alert.quotes")} checked={s.quoteFollowUp} onChange={set("quoteFollowUp")} disabled={ro}>
        <Num label={t("afterDays")} value={s.quoteFollowUpDays} onChange={set("quoteFollowUpDays")} disabled={ro} max={60} />
      </Toggle>
      {status && <Notice tone={status.ok ? "ok" : "danger"}>{status.text}</Notice>}
      {admin && <div className="pt-3"><Button type="submit">{t("save")}</Button></div>}
    </form>
  );
}

function itemText(i: AlertItem, t: (k: MessageKey, v?: Record<string, string | number>) => string) {
  const amount = i.amount !== null ? isolate(formatMoney(i.amount)) : "";
  const date = i.date ? isolate(i.date) : "";
  switch (i.section) {
    case "credit": return t("ai.credit", { pct: i.pct ?? 0, amount });
    case "cheques": return i.kind === "CHEQUE_OVERDUE" ? t("ai.chequeLate", { date, days: i.days ?? 0, amount }) : t("ai.chequeDue", { date, amount });
    case "bounced": return t("ai.bounced", { amount });
    case "guarantees": return i.kind === "EXPIRING" ? t("ai.expiring", { date, amount }) : i.kind === "OLD" ? t("ai.old", { date }) : t("ai.replacement");
    case "lc": return t("ai.lc", { date, days: i.days ?? 0, amount });
    case "overdue": return t("ai.overdue", { days: i.days ?? 0, amount });
    case "staleOrders": return t("ai.stale", { label: isolate(i.ref?.label ?? ""), days: i.days ?? 0 });
    case "quotes": return t("ai.quote", { label: isolate(i.ref?.label ?? ""), days: i.days ?? 0 });
    case "confirmations": return i.kind === "OLD" ? t("ai.confirmationOld", { date, amount }) : t("ai.confirmationNone", { amount });
  }
}

function Today() {
  const { t } = useI18n();
  const { data: items = [], isLoading } = useAlertsToday();
  const [sent, setSent] = useState<string | null>(null);
  const send = async () => {
    try {
      const r = await api<{ sent: boolean; items: number }>("/alerts/digest", { method: "POST" });
      setSent(r.sent ? t("digestSent", { count: r.items }) : t("emailFailed"));
    } catch (err) {
      setSent((err as Error).message);
    }
  };
  if (isLoading) return <Muted>{t("loading")}</Muted>;
  const groups = (["bounced", "credit", "overdue", "cheques", "lc", "guarantees", "confirmations", "staleOrders", "quotes"] as AlertSection[])
    .map((section) => ({ section, items: items.filter((i) => i.section === section) }))
    .filter((g) => g.items.length);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{t("todayHint")}</p>
        <Button variant="secondary" onClick={send}>{t("sendDigestNow")}</Button>
      </div>
      {sent && <Notice tone="info">{sent}</Notice>}
      {groups.length === 0 ? <Muted>{t("nothingToday")}</Muted> : groups.map((g) => (
        <div key={g.section} className="flex flex-col gap-1">
          <h3 className="font-bold">{t(`section.${g.section}`)} <span className="text-muted">({g.items.length})</span></h3>
          <ul className="divide-y divide-line rounded-xl bg-canvas">
            {g.items.map((i, n) => (
              <li key={n} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span><b>{i.clientName}</b> · {itemText(i, t)}</span>
                <Link className="text-xs text-brand-700 underline" href={i.ref ? `/${i.ref.type === "order" ? "orders" : "quotations"}/${i.ref.id}` : `/clients/${i.clientId}`}>{t("open")}</Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function EmailLog() {
  const { t } = useI18n();
  const { data: log = [] } = useEmailLog();
  if (!log.length) return <Muted>{t("empty")}</Muted>;
  return (
    <ul className="divide-y divide-line text-sm">
      {log.map((l) => (
        <li key={l.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
          <div className="flex flex-col">
            <span className="font-semibold">{t(`emailKind.${l.kind}`)} · <bdi className="font-normal">{l.kind === "LOGIN_CODE" ? "••••••" : l.subject}</bdi></span>
            <span className="text-xs text-muted"><bdi>{l.to}</bdi> · <bdi>{when(l.createdAt)}</bdi></span>
            {l.error && <span className="text-xs text-danger"><bdi>{l.error}</bdi></span>}
          </div>
          <Badge tone={l.status === "SENT" ? "ok" : "danger"}>{t(`emailStatus.${l.status}`)}</Badge>
        </li>
      ))}
    </ul>
  );
}

function SignIns() {
  const { t } = useI18n();
  const { data: events = [] } = useLoginEvents(true);
  return (
    <ul className="divide-y divide-line text-sm">
      {events.map((e) => (
        <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
          <span>
            <span className={e.outcome === "OK" || e.outcome === "CODE_SENT" ? "" : "font-semibold text-danger"}>{t(`loginOutcome.${e.outcome}`)}</span>
            {" · "}{e.user?.name ?? <bdi>{e.identifier}</bdi>}
          </span>
          <bdi className="text-xs text-muted">{when(e.createdAt)} · {e.ip}</bdi>
        </li>
      ))}
    </ul>
  );
}

export default function SettingsPage() {
  const { t } = useI18n();
  const { data: me } = useMe();
  const { data } = useAlertSettings();
  const [tab, setTab] = useState<"today" | "alerts" | "log" | "signins">("today");
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  if (!me || !data) return <Muted>{t("loading")}</Muted>;
  const admin = me.role === "ADMIN";
  const sendTest = async () => {
    setTest(null);
    try {
      const r = await api<{ configured: boolean }>("/alerts/test", { method: "POST" });
      setTest(r.configured ? { ok: true, text: t("testSent", { email: me.email ?? "" }) } : { ok: false, text: t("testOnlyLogged") });
    } catch (err) {
      setTest({ ok: false, text: (err as Error).message });
    }
  };
  const tabs = [
    ["today", "alertsToday"],
    ["alerts", "alertSettings"],
    ["log", "emailLog"],
    ...(admin ? [["signins", "signInLog"]] : []),
  ] as [typeof tab, MessageKey][];
  return (
    <>
      <PageHeader title={t("settings")} />
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="font-semibold">{t("emailSending")}</span>
          <span className="text-sm text-muted">
            {data.mail.configured ? t("mailReady", { provider: data.mail.provider, from: data.mail.from ?? "" }) : t("mailNotReady")}
          </span>
        </div>
        <Button variant="secondary" onClick={sendTest}>{t("sendTestEmail")}</Button>
        {test && <div className="w-full"><Notice tone={test.ok ? "ok" : "danger"}>{test.text}</Notice></div>}
      </Card>
      <nav role="tablist" className="flex gap-1 overflow-x-auto rounded-xl bg-white p-1 shadow-sm">
        {tabs.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={clsx("min-h-10 flex-1 whitespace-nowrap rounded-lg px-3 text-sm font-semibold", tab === key ? "bg-brand-700 text-white" : "text-muted hover:bg-brand-50")}>
            {t(label)}
          </button>
        ))}
      </nav>
      <Card>
        {tab === "today" && <Today />}
        {tab === "alerts" && <AlertsForm initial={data.alerts} admin={admin} />}
        {tab === "log" && <EmailLog />}
        {tab === "signins" && admin && <SignIns />}
      </Card>
    </>
  );
}
