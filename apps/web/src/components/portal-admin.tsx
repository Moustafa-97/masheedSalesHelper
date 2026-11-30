"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useBalanceConfirmations, useMe, usePortalAccount } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney, today, uploadFile } from "@/lib/orders";
import type { PortalAccountStatus } from "@/lib/types";
import { isolate } from "./credit-panel";
import { ReasonAction } from "./order-bits";
import { Badge, Button, Card, Input, Muted, Notice } from "./ui";

const when = (d: string) => new Date(d).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" });

/** Admin: the client's single portal account (procurement), its invitation, and what it opened. */
export function PortalAccountCard({ clientId }: { clientId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const admin = me?.role === "ADMIN";
  const { data: s } = usePortalAccount(clientId, admin);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<PortalAccountStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!admin) return null;
  if (!s) return <Card><Muted>{t("loading")}</Muted></Card>;

  const invite = async (body: { name: string; email: string }) => {
    setError(null);
    try {
      const r = await api<PortalAccountStatus>(`/clients/${clientId}/portal-account/invite`, { method: "POST", body });
      setResult(r);
      setReplacing(false);
      qc.invalidateQueries({ queryKey: ["portal-account", clientId] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const submit = (e: FormEvent) => (e.preventDefault(), invite({ name, email }));
  const revoke = async () => {
    if (!window.confirm(t("revokeConfirm"))) return;
    await api(`/clients/${clientId}/portal-account`, { method: "DELETE" });
    setResult(null);
    qc.invalidateQueries({ queryKey: ["portal-account", clientId] });
  };
  const pending = s.invite && !s.invite.usedAt;
  const expired = pending && new Date(s.invite!.expiresAt) < new Date();

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-bold">{t("portalAccount")}</h2>
      <p className="text-xs text-muted">{t("portalAccountHint")}</p>
      {error && <Notice>{error}</Notice>}
      {result?.link ? (
        <Notice tone="warn">{t("inviteNotSent")} <bdi className="break-all" dir="ltr">{result.link}</bdi></Notice>
      ) : result?.sent ? (
        <Notice tone="ok">{t("inviteSent")}</Notice>
      ) : result ? (
        <Notice>{t("emailFailed")}</Notice>
      ) : null}
      {s.account && !replacing ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold">{s.account.name}</div>
              <bdi className="text-sm text-muted" dir="ltr">{s.account.email}</bdi>
            </div>
            {pending ? (
              <Badge tone={expired ? "danger" : "warn"}>{expired ? t("inviteExpired") : t("invitePending", { date: isolate(when(s.invite!.expiresAt)) })}</Badge>
            ) : (
              <Badge tone="ok">{s.lastSignIn ? `${t("lastSignIn")}: ${when(s.lastSignIn)}` : t("neverSignedIn")}</Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {pending && <Button variant="secondary" onClick={() => invite({ name: s.account!.name, email: s.account!.email! })}>{t("resendInvite")}</Button>}
            <Button variant="ghost" onClick={() => (setReplacing(true), setName(""), setEmail(""))}>{t("replaceAccount")}</Button>
            <Button variant="danger" onClick={revoke}>{t("revokeAccess")}</Button>
          </div>
          {s.views.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t("portalViews")}</h3>
              <ul className="max-h-48 overflow-y-auto text-xs">
                {s.views.map((v, i) => (
                  <li key={i} className="flex justify-between gap-2 py-0.5">
                    <span>{t(`view.${v.action}` as "view.SUMMARY")}{v.ref && <bdi className="text-muted"> · {v.ref}</bdi>}</span>
                    <bdi className="text-muted">{when(v.at)}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          {!s.account && <p className="w-full text-sm text-muted">{t("noPortalAccount")}</p>}
          <Input label={t("contactName")} value={name} onChange={(e) => setName(e.target.value)} required className="w-48" />
          <Input label={t("email")} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" className="w-64" />
          <Button type="submit">{t("sendInvite")}</Button>
          {replacing && <Button type="button" variant="ghost" onClick={() => setReplacing(false)}>{t("cancel")}</Button>}
        </form>
      )}
    </Card>
  );
}

/** The stamped balance confirmations handed over by the client, compared with our own balance. */
export function BalanceConfirmations({ clientId }: { clientId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: rows = [] } = useBalanceConfirmations(clientId);
  const [adding, setAdding] = useState(false);
  const [asOf, setAsOf] = useState("");
  const [balance, setBalance] = useState("");
  const [received, setReceived] = useState(today());
  const [file, setFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["balance-confirmations", clientId] });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const uploaded = await uploadFile(file);
      await api(`/clients/${clientId}/balance-confirmations`, {
        method: "POST",
        body: { asOfDate: asOf, balance: Number(balance), receivedDate: received, fileId: uploaded.id, notes: notes || null },
      });
      setAdding(false);
      setAsOf("");
      setBalance("");
      setFile(null);
      setNotes("");
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{t("balanceConfirmations")}</h2>
        {!adding && <Button variant="secondary" onClick={() => setAdding(true)}>+ {t("addConfirmation")}</Button>}
      </div>
      <p className="text-xs text-muted">{t("balanceConfirmationsHint")}</p>
      {adding && (
        <form onSubmit={submit} className="grid gap-2 rounded-xl bg-canvas p-3 md:grid-cols-2">
          <Input label={t("asOfDate")} type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} required />
          <Input label={t("confirmedBalance")} type="number" step="any" value={balance} onChange={(e) => setBalance(e.target.value)} required dir="ltr" />
          <Input label={t("receivedDate")} type="date" value={received} onChange={(e) => setReceived(e.target.value)} required />
          <Input label={t("stampedCopy")} type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          <Input label={t("notes")} hint={t("optional")} value={notes} onChange={(e) => setNotes(e.target.value)} className="md:col-span-2" />
          {error && <div className="md:col-span-2"><Notice>{error}</Notice></div>}
          <div className="flex gap-2 md:col-span-2">
            <Button type="submit" disabled={busy}>{t("save")}</Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>{t("cancel")}</Button>
          </div>
        </form>
      )}
      {rows.length === 0 ? (
        <Muted>{t("noConfirmations")}</Muted>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className={r.removedAt ? "py-2 opacity-60" : "py-2"}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <b>{t("asOfDate")} <bdi>{r.asOfDate}</bdi></b>
                  <span className="text-xs text-muted"> · {t("receivedDate")} <bdi>{r.receivedDate}</bdi> · {r.createdBy}</span>
                </span>
                <bdi className="font-bold">{formatMoney(r.balance)}</bdi>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  {r.difference === null ? (
                    r.removedReason && <span className="text-danger">{t("removedBecause", { reason: r.removedReason })}</span>
                  ) : r.difference === 0 ? (
                    <Badge tone="ok">{t("matches")}</Badge>
                  ) : (
                    <Badge tone="danger">{t("differenceOf", { amount: isolate(formatMoney(r.difference)) })}</Badge>
                  )}
                  {r.ourBalance !== null && <span className="text-muted"> · {t("ourBalanceThen")} <bdi>{formatMoney(r.ourBalance)}</bdi></span>}
                  {r.notes && <span className="text-muted"> · {r.notes}</span>}
                </span>
                <span className="flex items-center gap-2">
                  <a className="text-brand-700 underline" href={`/api/files/${r.file.id}`} target="_blank" rel="noopener noreferrer">{t("open")}</a>
                  {!r.removedAt && (
                    <ReasonAction label={t("remove")} onConfirm={async (reason) => {
                      await api(`/clients/${clientId}/balance-confirmations/${r.id}`, { method: "DELETE", body: { reason } });
                      refresh();
                    }} />
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
