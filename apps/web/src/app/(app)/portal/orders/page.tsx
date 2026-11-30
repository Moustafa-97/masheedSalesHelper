"use client";

import Link from "next/link";
import { isolate } from "@/components/credit-panel";
import { StatusBadge } from "@/components/order-bits";
import { Card, Muted, PageHeader } from "@/components/ui";
import { usePortalOrders } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";

export default function PortalOrders() {
  const { t } = useI18n();
  const { data: orders = [], isLoading } = usePortalOrders();
  return (
    <>
      <PageHeader title={t("orders")} />
      {isLoading ? (
        <Muted>{t("loading")}</Muted>
      ) : orders.length === 0 ? (
        <Muted>{t("empty")}</Muted>
      ) : (
        <ul className="flex flex-col gap-2">
          {orders.map((o) => (
            <li key={o.id}>
              <Link href={`/portal/orders/${o.id}`}>
                <Card className="flex flex-col gap-2 hover:ring-2 hover:ring-brand-100">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <bdi className="font-semibold">{o.number}</bdi>
                      <div className="text-xs text-muted"><bdi>{o.orderDate}</bdi>{o.project && ` · ${o.project}`} · {t("dueOn", { date: isolate(o.dueDate) })}</div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge status={o.status} />
                      <bdi className="font-bold">{formatMoney(o.total)}</bdi>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <div className="h-2 flex-1 rounded-full bg-canvas"><div className="h-2 rounded-full bg-brand-600" style={{ width: `${o.deliveredPct}%` }} /></div>
                    {t("deliveredPct", { n: o.deliveredPct })}
                  </div>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
