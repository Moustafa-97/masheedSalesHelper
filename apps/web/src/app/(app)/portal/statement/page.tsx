"use client";

import { useState } from "react";
import { Button, Card, Input, Muted, PageHeader } from "@/components/ui";
import { usePortalStatement } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";

export default function PortalStatementPage() {
  const { t } = useI18n();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const { data: st, isLoading } = usePortalStatement({ from: from || undefined, to: to || undefined });
  const qs = new URLSearchParams(Object.entries({ from, to }).filter(([, v]) => v)).toString();
  return (
    <>
      <PageHeader
        title={t("statement")}
        subtitle={st?.client.name}
        actions={
          <div className="flex gap-2 print:hidden">
            <Button variant="secondary" onClick={() => window.print()}>{t("print")}</Button>
            <a href={`/api/portal/statement/export${qs ? `?${qs}` : ""}`} download><Button variant="secondary">Excel</Button></a>
          </div>
        }
      />
      <Card className="flex flex-wrap items-end gap-2 print:hidden">
        <Input label={t("from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-44" />
        <Input label={t("to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-44" />
      </Card>
      {isLoading || !st ? (
        <Muted>{t("loading")}</Muted>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="bg-canvas text-xs text-muted">
              <tr>
                <th className="px-3 py-2 text-start">{t("date")}</th>
                <th className="px-3 py-2 text-start">{t("reference")}</th>
                <th className="px-3 py-2 text-start">{t("description")}</th>
                <th className="px-3 py-2 text-end">{t("debit")}</th>
                <th className="px-3 py-2 text-end">{t("credit")}</th>
                <th className="px-3 py-2 text-end">{t("balance")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              <tr className="italic text-muted">
                <td className="px-3 py-2"><bdi>{st.from ?? ""}</bdi></td>
                <td className="px-3 py-2" colSpan={4}>{t("openingBalance")}</td>
                <td className="px-3 py-2 text-end"><bdi>{formatMoney(st.opening)}</bdi></td>
              </tr>
              {st.entries.map((e, i) => (
                <tr key={i}>
                  <td className="px-3 py-2"><bdi>{e.date}</bdi></td>
                  <td className="px-3 py-2"><bdi>{e.reference}</bdi></td>
                  <td className="px-3 py-2">{e.type === "ORDER" ? t("order") : e.description.startsWith("WRITE_OFF") ? t("method.WRITE_OFF") : t("payment")}{e.description && !e.description.startsWith("WRITE_OFF") && ` · ${e.description.split(" · ").map((x) => (["TRANSFER", "CASH", "CHEQUE", "LC"].includes(x) ? t(`method.${x as "CASH"}`) : x)).join(" · ")}`}</td>
                  <td className="px-3 py-2 text-end"><bdi>{e.debit ? formatMoney(e.debit) : ""}</bdi></td>
                  <td className="px-3 py-2 text-end"><bdi>{e.credit ? formatMoney(e.credit) : ""}</bdi></td>
                  <td className="px-3 py-2 text-end"><bdi>{formatMoney(e.balance)}</bdi></td>
                </tr>
              ))}
              <tr className="font-bold">
                <td className="px-3 py-2" colSpan={3}>{t("total")}</td>
                <td className="px-3 py-2 text-end"><bdi>{formatMoney(st.totalDebit)}</bdi></td>
                <td className="px-3 py-2 text-end"><bdi>{formatMoney(st.totalCredit)}</bdi></td>
                <td className="px-3 py-2 text-end"><bdi>{formatMoney(st.closing)}</bdi></td>
              </tr>
            </tbody>
          </table>
          {st.pending.length > 0 && (
            <div className="border-t border-line p-3 text-sm">
              <h3 className="font-semibold">{t("pendingCollection")}</h3>
              {st.pending.map((p, i) => (
                <div key={i} className="flex justify-between text-xs">
                  <bdi>{p.reference ?? "—"} · {p.bank ?? ""} · {p.dueDate ?? p.date}</bdi>
                  <bdi>{formatMoney(p.amount ?? 0)}</bdi>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </>
  );
}
