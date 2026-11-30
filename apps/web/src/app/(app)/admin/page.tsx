"use client";

import Link from "next/link";
import { useState } from "react";
import { Stat } from "@/components/order-bits";
import { Button, Card, Muted, PageHeader } from "@/components/ui";
import { useAdminDashboard } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";
import type { AdminDashboard } from "@/lib/types";

const compact = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n)));
const pctText = (p: number | null) => (p === null ? "—" : `${p}%`);

/** Monthly sales: one series, so one colour and no legend; the exact figure on hover and in the table. */
function SalesChart({ months }: { months: AdminDashboard["months"] }) {
  const { t } = useI18n();
  const max = Math.max(...months.map((m) => m.sales), 1);
  return (
    <div className="flex flex-col gap-2" role="img" aria-label={t("salesByMonth")}>
      <div className="flex h-48 items-end gap-2 border-b border-line" dir="ltr">
        {months.map((m) => (
          <div key={m.month} className="group relative flex h-full flex-1 flex-col justify-end">
            <div
              className="rounded-t bg-brand-700 transition-colors group-hover:bg-brand-900"
              style={{ height: `${(m.sales / max) * 100}%`, minHeight: m.sales ? 2 : 0 }}
            />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2 py-1 text-xs text-white group-hover:block">
              {m.month} · {formatMoney(m.sales)}
            </div>
          </div>
        ))}
      </div>
      <div className="flex gap-2 text-[10px] text-muted" dir="ltr">
        {months.map((m) => (
          <span key={m.month} className="flex-1 text-center">{m.month.slice(2)}</span>
        ))}
      </div>
    </div>
  );
}

export default function AdminDashboardPage() {
  const { t } = useI18n();
  const [months, setMonths] = useState(12);
  const { data: d, isLoading } = useAdminDashboard(months);
  return (
    <>
      <PageHeader
        title={t("adminDashboard")}
        subtitle={t("exclVatNote")}
        actions={
          <div className="flex gap-1">
            {[3, 6, 12].map((m) => (
              <Button key={m} variant={m === months ? "primary" : "secondary"} onClick={() => setMonths(m)}>{t("lastMonths", { count: m })}</Button>
            ))}
          </div>
        }
      />
      {isLoading || !d ? (
        <Muted>{t("loading")}</Muted>
      ) : (
        <>
          <Card className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label={t("sales")} strong>{compact(d.totals.sales)}</Stat>
            <Stat label={t("marginLabel")}>{compact(d.totals.margin)} <span className="text-xs text-muted">({pctText(d.totals.marginPct)})</span></Stat>
            <Stat label={t("collected")}>{compact(d.totals.collected)}</Stat>
            <Stat label={t("receivablesNow")}>{compact(d.receivables.balance)}</Stat>
            <Stat label={t("overdueAmount")}><span className={d.receivables.overdue > 0 ? "text-danger" : ""}>{compact(d.receivables.overdue)}</span></Stat>
          </Card>
          {d.totals.costCoveragePct !== null && d.totals.costCoveragePct < 100 && (
            <p className="text-xs text-muted">{t("marginCoverage", { pct: d.totals.costCoveragePct })}</p>
          )}

          <Card className="flex flex-col gap-3">
            <h2 className="font-bold">{t("salesByMonth")}</h2>
            <SalesChart months={d.months} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-1 text-start">{t("month")}</th>
                    <th className="py-1 text-end">{t("ordersCount")}</th>
                    <th className="py-1 text-end">{t("sales")}</th>
                    <th className="py-1 text-end">{t("marginLabel")}</th>
                    <th className="py-1 text-end">{t("collected")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {[...d.months].reverse().map((m) => (
                    <tr key={m.month}>
                      <td className="py-1"><bdi>{m.month}</bdi></td>
                      <td className="py-1 text-end">{m.orders}</td>
                      <td className="py-1 text-end"><bdi>{formatMoney(m.sales)}</bdi></td>
                      <td className="py-1 text-end"><bdi>{formatMoney(m.margin)}</bdi> <span className="text-xs text-muted">{pctText(m.marginPct)}</span></td>
                      <td className="py-1 text-end"><bdi>{formatMoney(m.collected)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            {([["topBySales", d.topBySales], ["topByMargin", d.topByMargin]] as const).map(([key, rows]) => (
              <Card key={key} className="flex flex-col gap-2">
                <h2 className="font-bold">{t(key)}</h2>
                {rows.length === 0 ? <Muted>{t("empty")}</Muted> : (
                  <ul className="divide-y divide-line text-sm">
                    {rows.map((c) => (
                      <li key={c.clientId}>
                        <Link href={`/clients/${c.clientId}`} className="flex flex-wrap justify-between gap-2 py-1.5 hover:bg-canvas">
                          <span>{c.name} <span className="text-xs text-muted">· {c.rep}</span></span>
                          <span>
                            <bdi className="font-semibold">{formatMoney(key === "topBySales" ? c.sales : c.margin)}</bdi>
                            <span className="text-xs text-muted"> {key === "topBySales" ? `· ${c.orders}` : pctText(c.marginPct)}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col gap-2">
              <h2 className="font-bold">{t("nearLimit")}</h2>
              {d.risk.nearLimit.length === 0 ? <Muted>{t("empty")}</Muted> : (
                <ul className="divide-y divide-line text-sm">
                  {d.risk.nearLimit.map((c) => (
                    <li key={c.clientId}><Link href={`/clients/${c.clientId}`} className="flex justify-between gap-2 py-1.5 hover:bg-canvas"><span>{c.clientName}</span><b>{c.usagePct}%</b></Link></li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="flex flex-col gap-2">
              <h2 className="font-bold">{t("overdueClients")}</h2>
              {d.risk.overdue.length === 0 ? <Muted>{t("empty")}</Muted> : (
                <ul className="divide-y divide-line text-sm">
                  {d.risk.overdue.map((c) => (
                    <li key={c.clientId}>
                      <Link href={`/clients/${c.clientId}`} className="flex justify-between gap-2 py-1.5 hover:bg-canvas">
                        <span>{c.clientName} <span className="text-xs text-muted">· {t("lateDays", { days: c.maxDaysOverdue })}</span></span>
                        <bdi className="font-semibold text-danger">{formatMoney(c.overdue)}</bdi>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card className="flex flex-col gap-2">
            <h2 className="font-bold">{t("teamResults")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-1 text-start">{t("rep")}</th>
                    <th className="py-1 text-end">{t("clients")}</th>
                    <th className="py-1 text-end">{t("sales")}</th>
                    <th className="py-1 text-end">{t("marginLabel")}</th>
                    <th className="py-1 text-end">{t("collected")}</th>
                    <th className="py-1 text-end">{t("winRate")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.reps.map((r) => (
                    <tr key={r.repId}>
                      <td className="py-1">{r.name}</td>
                      <td className="py-1 text-end">{r.clients}</td>
                      <td className="py-1 text-end"><bdi>{formatMoney(r.sales)}</bdi></td>
                      <td className="py-1 text-end"><bdi>{formatMoney(r.margin)}</bdi> <span className="text-xs text-muted">{pctText(r.marginPct)}</span></td>
                      <td className="py-1 text-end"><bdi>{formatMoney(r.collected)}</bdi></td>
                      <td className="py-1 text-end">{pctText(r.winRate)} <span className="text-xs text-muted">({r.won}/{r.won + r.lost})</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
