"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { useI18n } from "@/lib/i18n";
import type { Client } from "@/lib/types";
import { Button, Card, Input, Notice } from "./ui";

/** Admin: download the client's full backup, or delete the client with everything (its name typed to confirm). */
export function ClientDangerZone({ client }: { client: Client }) {
  const { t } = useI18n();
  const router = useRouter();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [deleting, setDeleting] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (me?.role !== "ADMIN") return null;

  const matches = typed.trim() === client.name.trim();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/clients/${client.id}`, { method: "DELETE", body: { confirmName: typed } });
      qc.removeQueries({ queryKey: ["client", client.id] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      router.replace("/clients");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-col gap-3 border border-red-200">
      <h2 className="font-bold">{t("backupAndDelete")}</h2>
      <p className="text-sm text-muted">{t("backupHint")}</p>
      <div className="flex flex-wrap gap-2">
        <a href={`/api/clients/${client.id}/backup`} download onClick={() => setDownloaded(true)}>
          <Button variant="secondary" type="button">{t("downloadBackup")}</Button>
        </a>
        {!deleting && <Button variant="danger" onClick={() => setDeleting(true)}>{t("deleteClient")}</Button>}
      </div>
      {deleting && (
        <form onSubmit={submit} className="flex flex-col gap-3 rounded-xl bg-red-50 p-3">
          <Notice>{t("deleteClientWarning")}</Notice>
          {!downloaded && <p className="text-sm font-semibold">{t("downloadFirst")}</p>}
          <Input
            label={t("typeClientName", { name: client.name })}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            required
          />
          {error && <Notice>{error}</Notice>}
          <div className="flex gap-2">
            <Button type="submit" variant="danger" disabled={!matches || busy}>{t("deleteForever")}</Button>
            <Button type="button" variant="ghost" onClick={() => (setDeleting(false), setTyped(""))}>{t("cancel")}</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

/** Admin: bring a deleted client back from its backup (.zip). */
export function RestoreClientButton() {
  const { t } = useI18n();
  const router = useRouter();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (me?.role !== "ADMIN") return null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const r = await api<{ id: string; restored: string }>("/clients/restore", { method: "POST", body });
      qc.invalidateQueries({ queryKey: ["clients"] });
      router.push(`/clients/${r.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => pick(e.target.files?.[0])} />
      <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? t("restoring") : t("restoreClient")}
      </Button>
      {error && <span className="max-w-xs text-xs text-red-700">{error}</span>}
    </div>
  );
}
