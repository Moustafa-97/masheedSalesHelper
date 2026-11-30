"use client";

import Link from "next/link";
import { isolate, UsageBar } from "@/components/credit-panel";
import { Stat, StatusBadge } from "@/components/order-bits";
import { Badge, Card, Muted, PageHeader } from "@/components/ui";
import { usePortalOrders, usePortalSummary } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";

const CHEQUE_TONE = { PENDING: "warn", RECEIVED: "ok", BOUNCED: "danger", RETURNED: "neutral" } as const;

/** The client's home: their credit, what is due, their cheques, and their latest orders. */
export default function PortalHome() {
  const { t } = useI18n();
  const { data: s } = usePortalSummary();
  const { data: orders = [] } = usePortalOrders();
  if (!s) return <Muted>{t("loading")}</Muted>;
  return (
    <>
      <PageHeader title={s.client.name} subtitle={t("portalWelcome")} />
      <Card className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label={t("creditLimit")}>{formatMoney(s.creditLimit)}</Stat>
          <Stat label={t("portalUsed")}>{formatMoney(s.used)}</Stat>
          <Stat label={t("available")} strong>{formatMoney(s.available)}</Stat>
          <Stat label={t("overdueAmount")}>
            <span className={s.overdue > 0 ? "text-danger" : ""}>{formatMoney(s.overdue)}</span>
          </Stat>
        </div>
        <UsageBar pct={s.usagePct} />
        <p className="text-xs text-muted">{t("portalTerms", { days: s.client.paymentTermsDays })}</p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">{t("portalDues")}</h2>
          {s.dues.length === 0 ? (
            <Muted>{t("portalNoDues")}</Muted>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {s.dues.map((d, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <b>{d.opening ? t("openingBalance") : <bdi>{d.reference}</bdi>}</b>
                    <span className="text-xs text-muted"> · {t("dueOn", { date: isolate(d.dueDate) })}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {d.daysOverdue > 0 && <Badge tone="danger">{t("lateDays", { days: d.daysOverdue })}</Badge>}
                    <bdi className="font-semibold">{formatMoney(d.outstanding)}</bdi>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">{t("portalCheques")}</h2>
          {s.cheques.length === 0 ? (
            <Muted>{t("empty")}</Muted>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {s.cheques.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <bdi className="font-semibold">{c.reference ?? "—"}</bdi>
                    <span className="text-xs text-muted"> · {c.bank ?? ""} · {t("dueOn", { date: isolate(c.dueDate ?? c.date) })}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={CHEQUE_TONE[c.status]}>{t(`payStatus.${c.status}`)}</Badge>
                    <bdi className="font-semibold">{formatMoney(c.amount)}</bdi>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="font-bold">{t("latestOrders")}</h2>
          <Link href="/portal/orders" className="text-sm text-brand-700 underline">{t("viewAll")}</Link>
        </div>
        <ul className="divide-y divide-line text-sm">
          {orders.slice(0, 5).map((o) => (
            <li key={o.id}>
              <Link href={`/portal/orders/${o.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2 hover:bg-canvas">
                <span><bdi className="font-semibold">{o.number}</bdi> <span className="text-xs text-muted">· <bdi>{o.orderDate}</bdi>{o.project && ` · ${o.project}`}</span></span>
                <span className="flex items-center gap-2"><StatusBadge status={o.status} /><bdi>{formatMoney(o.total)}</bdi></span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
