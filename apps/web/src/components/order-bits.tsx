"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { api } from "@/lib/api";
import { categoryName, DEFAULT_ZONE, zoneName, zonesOf } from "@/lib/catalogue";
import { useI18n } from "@/lib/i18n";
import { similarity } from "@/lib/fuzzy";
import { statusTone } from "@/lib/orders";
import type { ClientProject, OrderStatus, Unit, Variant } from "@/lib/types";
import { Badge, Button, Input, Notice, Select, Textarea } from "./ui";

export function StatusBadge({ status }: { status: OrderStatus }) {
  const { t } = useI18n();
  return <Badge tone={statusTone(status)}>{t(`orderStatus.${status}`)}</Badge>;
}

/** A button that asks for a reason inline before doing something that is kept on record (remove, cancel). */
export function ReasonAction({
  label,
  onConfirm,
  variant = "ghost",
  className,
}: {
  label: string;
  onConfirm: (reason: string) => Promise<unknown>;
  variant?: "ghost" | "danger" | "secondary";
  className?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <Button type="button" variant={variant} className={className} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setOpen(false);
      setReason("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex w-full flex-wrap items-end gap-2 rounded-xl bg-canvas p-2">
      <Input
        label={t("reason")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        required
        minLength={2}
        autoFocus
        className="min-w-48 flex-1"
      />
      <Button type="submit" variant="danger" disabled={busy}>{t("confirm")}</Button>
      <Button type="button" variant="secondary" onClick={() => setOpen(false)}>{t("cancel")}</Button>
      {error && <div className="w-full"><Notice>{error}</Notice></div>}
    </form>
  );
}

/** Add or edit a client's project (site): name, Google Maps link, contacts. */
export function ProjectForm({
  clientId,
  project,
  onDone,
}: {
  clientId: string;
  project?: ClientProject;
  onDone: (p: ClientProject) => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [mapsUrl, setMapsUrl] = useState(project?.mapsUrl ?? "");
  const [contacts, setContacts] = useState(project?.contacts ?? "");
  const save = useMutation({
    mutationFn: () =>
      api<ClientProject>(project ? `/clients/${clientId}/projects/${project.id}` : `/clients/${clientId}/projects`, {
        method: project ? "PATCH" : "POST",
        body: { name, mapsUrl: mapsUrl.trim() || null, contacts: contacts.trim() || null },
      }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["projects", clientId] });
      onDone(p);
    },
  });
  return (
    // A group, not a <form>: it is also used inside the new-order form, and forms can't nest.
    <div role="group" className="flex flex-col gap-2 rounded-xl border border-line p-3">
      {save.error && <Notice>{save.error.message}</Notice>}
      <Input label={t("projectName")} value={name} onChange={(e) => setName(e.target.value)} required />
      <Input
        label={t("mapsUrl")}
        value={mapsUrl}
        onChange={(e) => setMapsUrl(e.target.value)}
        type="url"
        dir="ltr"
        placeholder="https://maps.app.goo.gl/…"
      />
      <Textarea
        label={t("siteContacts")}
        value={contacts}
        onChange={(e) => setContacts(e.target.value)}
        placeholder="م. أحمد 0551234567"
        rows={3}
      />
      <div className="flex gap-2">
        <Button type="button" disabled={save.isPending || !name.trim()} onClick={() => save.mutate()}>
          {t("save")}
        </Button>
      </div>
    </div>
  );
}

const UNITS: Unit[] = ["TON", "BAG", "PIECE", "M3", "M2", "KG", "METER", "GALLON", "TRAILER"];
const label = (v: Variant) => [v.product.name, v.spec, v.brand?.name].filter(Boolean).join(" — ");

/**
 * An item that isn't in the list, typed in an order or quotation: first the closest items already in
 * the catalogue, to pick if it's one of them; otherwise it's added under the brand "Others" with the
 * category and unit chosen here.
 */
function AddTypedItem({
  typed,
  variants,
  onPicked,
  onClose,
}: {
  typed: string;
  variants: Variant[];
  onPicked: (variantId: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(typed.trim());
  const [spec, setSpec] = useState("");
  const [category, setCategory] = useState("");
  const [unit, setUnit] = useState<Unit | "">("");
  const categories = useMemo(() => [...new Set(variants.map((v) => v.product.category))].sort(), [variants]);
  const similar = useMemo(
    () =>
      variants
        .map((v) => ({ v, score: similarity(`${name} ${spec}`, `${v.product.name} ${v.product.nameEn ?? ""} ${v.spec} ${v.erpName ?? ""} ${v.brand?.name ?? ""}`) }))
        .filter((x) => x.score >= 0.45)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6),
    [variants, name, spec],
  );
  const add = useMutation({
    mutationFn: () => api<Variant & { created: boolean }>("/variants/quick", { method: "POST", body: { name, spec, category, unit } }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: ["variants"] });
      onPicked(v.id);
    },
  });

  return (
    <div
      className="col-span-2 flex flex-col gap-3 rounded-xl border border-line bg-canvas p-3 lg:col-span-4"
      // Enter here mustn't submit the order or quotation around it.
      onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.preventDefault()}
    >
      {similar.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold">{t("isItOneOfThese")}</p>
          {similar.map(({ v }) => (
            <button
              key={v.id}
              type="button"
              onClick={() => onPicked(v.id)}
              className="flex min-h-10 items-center justify-between gap-2 rounded-lg bg-surface px-3 text-start text-sm hover:bg-brand-50"
            >
              <span>{label(v)}</span>
              <span className="text-xs font-semibold text-brand-700">{t("yesThisOne")}</span>
            </button>
          ))}
        </div>
      )}
      {/* Not a <form>: the picker sits inside the order or quotation form. */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <p className="col-span-2 text-sm font-semibold lg:col-span-4">
          {similar.length ? t("noItsNew") : t("newItem")} · <span className="font-normal text-muted">{t("brand")}: Others</span>
        </p>
        <Input label={t("itemName")} value={name} onChange={(e) => setName(e.target.value)} className="col-span-2" />
        <Input label={t("sizeOptional")} value={spec} onChange={(e) => setSpec(e.target.value)} />
        <Select label={t("unit")} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
          <option value="">—</option>
          {UNITS.map((u) => <option key={u} value={u}>{t(`unit.${u}`)}</option>)}
        </Select>
        <Select label={t("category")} value={category} onChange={(e) => setCategory(e.target.value)} className="col-span-2">
          <option value="">{t("chooseCategory")}</option>
          {categories.map((c) => <option key={c} value={c}>{categoryName(c, locale)}</option>)}
        </Select>
        <div className="col-span-2 flex items-end gap-2">
          <Button type="button" disabled={add.isPending || name.trim().length < 2 || !unit || !category} onClick={() => add.mutate()}>
            {t("addItem")}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>{t("cancel")}</Button>
        </div>
        {add.error && <div className="col-span-2 lg:col-span-4"><Notice>{add.error.message}</Notice></div>}
      </div>
    </div>
  );
}

/** Region → category → brand → item, with search; the same filters as the products page. */
export function ItemPicker({
  variants,
  value,
  onChange,
  required = false,
}: {
  variants: Variant[];
  value: string;
  onChange: (variantId: string) => void;
  /** Only where the picker is the form's own field (not in the new-order form, which adds lines from it). */
  required?: boolean;
}) {
  const { t, locale } = useI18n();
  const zones = useMemo(() => zonesOf(variants), [variants]);
  const [zone, setZone] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [brand, setBrand] = useState("");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const activeZone = zone ?? (zones.includes(DEFAULT_ZONE) ? DEFAULT_ZONE : "");

  const inZone = variants.filter((v) => !activeZone || !v.zones.length || v.zones.some((z) => z.zone === activeZone));
  const categories = [...new Set(inZone.map((v) => v.product.category))].sort();
  const activeCategory = categories.includes(category) ? category : "";
  const inCategory = inZone.filter((v) => !activeCategory || v.product.category === activeCategory);
  const brands = [...new Set(inCategory.map((v) => v.brand?.name ?? ""))].filter(Boolean).sort();
  const activeBrand = brands.includes(brand) ? brand : "";
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const options = inCategory
    .filter((v) => !activeBrand || v.brand?.name === activeBrand)
    .filter((v) => {
      const text = `${v.product.name} ${v.erpName ?? ""} ${v.brand?.name ?? ""} ${v.spec}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => a.product.name.localeCompare(b.product.name, undefined, { numeric: true }));
  const selected = variants.find((v) => v.id === value);

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Select label={t("region")} value={activeZone} onChange={(e) => setZone(e.target.value)}>
        <option value="">{t("allRegions")}</option>
        {zones.map((z) => <option key={z} value={z}>{zoneName(z, locale)}</option>)}
      </Select>
      <Select label={t("category")} value={activeCategory} onChange={(e) => setCategory(e.target.value)}>
        <option value="">{t("allCategories")}</option>
        {categories.map((c) => <option key={c} value={c}>{categoryName(c, locale)}</option>)}
      </Select>
      <Select label={t("brand")} value={activeBrand} onChange={(e) => setBrand(e.target.value)}>
        <option value="">{t("allBrands")}</option>
        {brands.map((b) => <option key={b} value={b}>{b}</option>)}
      </Select>
      <Input label={t("search")} value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder={t("searchProducts")} />
      <Select
        label={t("item")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        className="col-span-2 lg:col-span-4"
      >
        <option value="">{`${t("chooseItem")} (${options.length})`}</option>
        {selected && !options.includes(selected) && (
          <option value={selected.id}>{`${selected.product.name} — ${selected.brand?.name ?? ""}`}</option>
        )}
        {options.map((v) => (
          <option key={v.id} value={v.id}>
            {label(v)}
          </option>
        ))}
      </Select>
      {!adding && q.trim().length >= 2 && (
        <button type="button" onClick={() => setAdding(true)} className="col-span-2 justify-self-start text-sm font-semibold text-brand-700 underline lg:col-span-4">
          {t("notInList", { name: q.trim() })}
        </button>
      )}
      {adding && (
        <AddTypedItem
          typed={q}
          variants={variants}
          onClose={() => setAdding(false)}
          onPicked={(id) => {
            setAdding(false);
            setQ("");
            setCategory("");
            setBrand("");
            onChange(id);
          }}
        />
      )}
    </div>
  );
}

/** Small "label: value" pair used in summaries. */
export function Stat({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={strong ? "text-lg font-bold" : "font-semibold"}>
        <bdi>{children}</bdi>
      </dd>
    </div>
  );
}
