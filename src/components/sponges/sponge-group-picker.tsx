"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FolderPlus, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";

const NEW = "__new";
const NONE = "__none";

/** Small pill to move a sponge block into a group on the sponge page. */
export function SpongeGroupPicker({
  spongeId,
  group,
  groups,
}: {
  spongeId: string;
  group: string | null;
  groups: string[];
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  async function save(next: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/sponges/${spongeId}/group`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group: next }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Failed");
      toast.success(next ? `Moved to "${next}"` : "Removed from group");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  function onChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const v = e.target.value;
    e.target.value = group ?? NONE;
    if (v === NEW) {
      const name = window.prompt("New group name, e.g. Suger Snap")?.trim();
      if (name) save(name);
    } else if (v === NONE) {
      if (group) save("");
    } else if (v !== group) {
      save(v);
    }
  }

  return (
    <label className="relative inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted">
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <FolderPlus className="h-3 w-3" />}
      {group ? "Move" : "Group"}
      <select
        aria-label="Sponge group"
        className="absolute inset-0 cursor-pointer opacity-0"
        defaultValue={group ?? NONE}
        onChange={onChange}
        disabled={busy}
      >
        <option value={NONE}>No group</option>
        {groups.map((g) => (
          <option key={g} value={g}>
            {g}
          </option>
        ))}
        <option value={NEW}>+ New group…</option>
      </select>
    </label>
  );
}

/** Pencil next to a group heading: renames the group for all its blocks. */
export function RenameSpongeGroupButton({ group }: { group: string }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  async function rename() {
    const to = window.prompt("Rename group", group)?.trim();
    if (!to || to === group) return;
    setBusy(true);
    try {
      const res = await fetch("/api/sponges/groups", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: group, to }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Failed");
      toast.success(`Renamed to "${to}"`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={rename}
      disabled={busy}
      title="Rename group"
      className="ml-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 align-middle text-[11px] text-muted-foreground hover:bg-background"
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />}
      Rename
    </button>
  );
}
