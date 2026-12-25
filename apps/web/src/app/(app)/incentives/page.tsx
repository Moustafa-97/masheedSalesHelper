"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Stat } from "@/components/order-bits";
import { Button, Card, Input, Muted, Notice, PageHeader, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/orders";
import type { IncentiveRates, IncentiveReport, RepIncentive } from "@/lib/types";

const QUARTERS = [
  ["01-01", "03-31"],
  ["04-01", "06-30"],
  ["07-01", "09-30"],
  ["10-01", "12-31"],
] as const;

/** 0.002 -> "0.2" */
const asPct = (r: number) => String(Math.round(r * 100000) / 1000);

function RatesForm({ rates }: { rates: IncentiveRates }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [sales, setSales] = useState(asPct(rates.salesRate));
  const [steel, setSteel] = useState(asPct(rates.steelCollectionRate));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api("/incentives/rates", { method: "PUT", body: { salesRate: Number(sales) / 100, steelCollectionRate: Number(steel) / 100 } });
      setSaved(true);
      qc.invalidateQueries({ queryKey: ["incentives"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold text-brand-700">{t("incentiveRates")}</summary>
      <form onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-2">
        <Input label={t("rateNonSteelSales")} value={sales} onChange={(e) => (setSales(e.target.value), setSaved(false))} type="number" step="any" min={0} max={20} dir="ltr" className="w-48" />
        <Input label={t("rateSteelCollections")} value={steel} onChange={(e) => (setSteel(e.target.value), setSaved(false))} type="number" step="any" min={0} max={20} dir="ltr" className="w-48" />
        <Button type="submit" variant="secondary">{saved ? `✓ ${t("saved")}` : t("save")}</Button>
        {error && <Notice>{error}</Notice>}
      </form>
    </details>
  );
}

function RepCard({ r, rates }: { r: RepIncentive; rates: IncentiveRates }) {
  const { t } = useI18n();
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{r.rep.name}</h2>
        <div className="text-lg font-bold text-brand-800">
          {t("incentiveTotal")}: <bdi>{formatMoney(r.total)}</bdi>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={t("nonSteelSales")}>{formatMoney(r.nonSteelSales)}</Stat>
        <Stat label={`${t("incentive")} ${asPct(rates.salesRate)}%`} strong>{formatMoney(r.salesIncentive)}</Stat>
        <Stat label={t("steelCollections")}>{formatMoney(r.steelCollections)}</Stat>
        <Stat label={`${t("incentive")} ${asPct(rates.steelCollectionRate)}%`} strong>{formatMoney(r.collectionIncentive)}</Stat>
      </dl>
      {r.sales.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-brand-700">{t("nonSteelSales")} ({r.sales.length})</summary>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="px-2 py-1 text-start">{t("date")}</th><th className="px-2 py-1 text-start">{t("order")}</th><th className="px-2 py-1 text-start">{t("client")}</th><th className="px-2 py-1 text-end">{t("amountExVat")}</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.sales.map((s) => (
                  <tr key={s.orderId}>
                    <td className="px-2 py-1"><bdi>{s.date}</bdi></td>
                    <td className="px-2 py-1"><Link href={`/orders/${s.orderId}`} className="text-brand-700 underline"><bdi>{s.number}</bdi></Link></td>
                    <td className="px-2 py-1">{s.client}</td>
                    <td className="px-2 py-1 text-end"><bdi>{formatMoney(s.amount)}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {r.collections.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-brand-700">{t("steelCollections")} ({r.collections.length})</summary>
          <p className="mt-1 text-xs text-muted">{t("steelCollectionsHint")}</p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="px-2 py-1 text-start">{t("date")}</th><th className="px-2 py-1 text-start">{t("client")}</th><th className="px-2 py-1 text-end">{t("payment")}</th><th className="px-2 py-1 text-end">{t("steelPart")}</th><th className="px-2 py-1 text-end">{t("amountExVat")}</th><th className="px-2 py-1 text-start">{t("orders")}</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.collections.map((c) => (
                  <tr key={c.paymentId}>
                    <td className="px-2 py-1"><bdi>{c.date}</bdi></td>
                    <td className="px-2 py-1">{c.client}</td>
                    <td className="px-2 py-1 text-end"><bdi>{formatMoney(c.payment)}</bdi></td>
                    <td className="px-2 py-1 text-end"><bdi>{formatMoney(c.steel)}</bdi></td>
                    <td className="px-2 py-1 text-end font-semibold"><bdi>{formatMoney(c.steelExVat)}</bdi></td>
                    <td className="px-2 py-1 text-xs"><bdi>{c.orders.join("، ")}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Card>
  );
}

export default function IncentivesPage() {
  const { t } = useI18n();
  const { data: me } = useMe();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [quarter, setQuarter] = useState(Math.floor(now.getMonth() / 3)); // 0..3, or 4 for the whole year
  const from = `${year}-${quarter === 4 ? "01-01" : QUARTERS[quarter][0]}`;
  const to = `${year}-${quarter === 4 ? "12-31" : QUARTERS[quarter][1]}`;
  const { data, isLoading, error } = useQuery({
    queryKey: ["incentives", from, to],
    queryFn: () => api<IncentiveReport>(`/incentives?from=${from}&to=${to}`),
  });
  const years = Array.from({ length: 4 }, (_, i) => now.getFullYear() - 2 + i);
  const total = data?.reps.reduce((s, r) => s + r.total, 0) ?? 0;

  return (
    <>
      <PageHeader title={t("incentives")} subtitle={t("incentivesHint")} />
      <Card className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Select label={t("year")} value={year} onChange={(e) => setYear(Number(e.target.value))} className="w-32">
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
          <div className="flex gap-1 rounded-xl bg-canvas p-1">
            {[0, 1, 2, 3, 4].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setQuarter(q)}
                className={`min-h-9 rounded-lg px-3 text-sm ${quarter === q ? "bg-brand-700 font-semibold text-white" : "text-muted"}`}
              >
                {q === 4 ? t("wholeYear") : `Q${q + 1}`}
              </button>
            ))}
          </div>
          {me?.role === "ADMIN" && data && data.reps.length > 1 && (
            <div className="ms-auto text-lg font-bold">
              {t("incentiveTotal")}: <bdi>{formatMoney(total)}</bdi>
            </div>
          )}
        </div>
        {me?.role === "ADMIN" && data && <RatesForm key={`${data.rates.salesRate}-${data.rates.steelCollectionRate}`} rates={data.rates} />}
      </Card>
      {isLoading && <Muted>{t("loading")}</Muted>}
      {error && <Notice>{(error as Error).message}</Notice>}
      <div className="flex flex-col gap-4">
        {data?.reps.map((r) => <RepCard key={r.rep.id} r={r} rates={data.rates} />)}
        {data && !data.reps.length && <Muted>{t("empty")}</Muted>}
      </div>
    </>
  );
}
