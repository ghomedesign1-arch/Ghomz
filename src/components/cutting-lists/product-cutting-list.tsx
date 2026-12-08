"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Scissors } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ProductFilesSection,
  type CuttingListFile,
} from "@/components/cutting-lists/product-files-section";

type Item = {
  id: string;
  name: string;
  note: string | null;
  files: CuttingListFile[];
};

/**
 * Cutting list of a product, read from the Sponge cutting lists section.
 * The product stores which item it uses; until one is chosen, an item with
 * the same name is shown.
 */
export function ProductCuttingList({
  productId,
  item,
  autoMatched,
  options,
  writeAccess,
}: {
  productId: string;
  item: Item | null;
  autoMatched: boolean;
  options: { id: string; name: string }[];
  writeAccess: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function link(itemId: string | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/products/${productId}/cutting-list`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Could not save");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Scissors className="h-4 w-4" /> Cutting list
          </CardTitle>
          <CardDescription>
            {item ? (
              <>
                From{" "}
                <Link href="/cutting-lists" className="underline underline-offset-2">
                  Sponge cutting lists
                </Link>{" "}
                · {item.name}
                {autoMatched && " (matched by name)"}
              </>
            ) : (
              "No cutting list linked to this product yet."
            )}
          </CardDescription>
        </div>
        {writeAccess && (
          <div className="flex items-center gap-2">
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={autoMatched ? "" : item?.id ?? ""}
              disabled={busy}
              onChange={(e) => link(e.target.value || null)}
            >
              <option value="">{autoMatched ? "Choose item…" : "— None —"}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            {autoMatched && item && (
              <button
                type="button"
                className="h-9 rounded-md border px-3 text-sm hover:bg-secondary"
                disabled={busy}
                onClick={() => link(item.id)}
              >
                Keep this
              </button>
            )}
          </div>
        )}
      </CardHeader>
      {(item || error) && (
        <CardContent className="space-y-4">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {item?.note && (
            <p className="whitespace-pre-wrap rounded-lg bg-secondary/60 p-3 text-sm">{item.note}</p>
          )}
          {item && item.files.length === 0 && (
            <p className="text-sm text-muted-foreground">
              This item has no files yet. Upload them in Sponge cutting lists.
            </p>
          )}
          {item && item.files.length > 0 && (
            <ProductFilesSection itemId={item.id} files={item.files} writeAccess={writeAccess} />
          )}
        </CardContent>
      )}
    </Card>
  );
}
