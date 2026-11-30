"use client";

import { useParams } from "next/navigation";
import { isolate } from "@/components/credit-panel";
import { Stat, StatusBadge } from "@/components/order-bits";
import { Button, Card, Muted, PageHeader } from "@/components/ui";
import { usePortalOrder } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney, formatQty } from "@/lib/orders";

export default function PortalOrderPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const { data: o, isLoading } = usePortalOrder(id);
  if (isLoading || !o) return <Muted>{t("loading")}</Muted>;
  return (
    <>
      <PageHeader title={o.number} subtitle={o.project ?? undefined} actions={<StatusBadge status={o.status} />} />
      <Card className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={t("orderDate")}>{o.orderDate}</Stat>
        <Stat label={t("dueDate")}>{o.dueDate}</Stat>
        <Stat label={t("subtotal")}>{formatMoney(o.totals.subtotal)}</Stat>
        <Stat label={t("total")} strong>{formatMoney(o.totals.total)}</Stat>
      </Card>

      <Card className="flex flex-col gap-2 p-0">
        <h2 className="px-4 pt-4 font-bold">{t("lines")}</h2>
        <ul className="divide-y divide-line text-sm">
          {o.lines.map((l) => (
            <li key={l.id} className="flex flex-col gap-1 px-4 py-3">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-semibold">{l.description}{l.color && <span className="text-xs text-muted"> · {l.color}</span>}</span>
                <bdi>{formatQty(l.qty)} {t(`unit.${l.unit}`)} × {formatMoney(l.unitPrice)} = <b>{formatMoney(l.total)}</b></bdi>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted">
                <div className="h-2 flex-1 rounded-full bg-canvas"><div className="h-2 rounded-full bg-brand-700" style={{ width: `${Math.min(100, (l.delivered / l.qty) * 100)}%` }} /></div>
                <bdi>{t("deliveredOf", { got: formatQty(l.delivered), of: formatQty(l.qty) })}</bdi>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">{t("documents")}</h2>
            {o.documents.length > 0 && (
              <a href={`/api/portal/orders/${o.id}/documents.zip`} download>
                <Button variant="secondary">{t("downloadAllZip")}</Button>
              </a>
            )}
          </div>
          {o.documents.length === 0 ? (
            <Muted>{t("noDocumentsYet")}</Muted>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {o.documents.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <b>{t(`docType.${d.type}`)}</b>
                    {d.reference && <bdi className="text-xs text-muted"> · {d.reference}</bdi>}
                    <bdi className="block text-xs text-muted">{d.name}</bdi>
                  </span>
                  <a className="text-brand-700 underline" href={`/api/portal/orders/${o.id}/documents/${d.id}`} target="_blank" rel="noopener noreferrer">{t("open")}</a>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">{t("deliveries")}</h2>
          {o.deliveries.length === 0 ? (
            <Muted>{t("noDeliveriesYet")}</Muted>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {o.deliveries.map((d) => (
                <li key={d.id} className="py-2">
                  <div className="font-semibold"><bdi>{d.date}</bdi>{d.reference && <bdi className="text-xs text-muted"> · {d.reference}</bdi>}</div>
                  {d.lines.map((l, i) => <div key={i} className="text-xs text-muted">{l.description}: <bdi>{formatQty(l.qty)}</bdi></div>)}
                </li>
              ))}
            </ul>
          )}
          {o.invoices.length > 0 && (
            <>
              <h3 className="pt-2 font-semibold">{t("salesInvoices")}</h3>
              {o.invoices.map((inv) => (
                <div key={inv.number} className="flex justify-between text-sm">
                  <bdi>{inv.number} · {isolate(inv.date)}</bdi>
                  <bdi className="font-semibold">{formatMoney(inv.amount)}</bdi>
                </div>
              ))}
            </>
          )}
        </Card>
      </div>
    </>
  );
}
