"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Preview {
  count: number;
  ownBom: number;
  productionLogs: number;
  usedAsPart: number;
}

/** Deletes every variant of a base product after showing what it affects. */
export function RemoveVariantsButton({
  productId,
  variantCount,
}: {
  productId: string;
  variantCount: number;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function openDialog() {
    setOpen(true);
    setPreview(null);
    const res = await fetch(`/api/products/${productId}/variants`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(data.error ?? "Could not load variants");
      setOpen(false);
      return;
    }
    setPreview(data);
  }

  async function remove() {
    setBusy(true);
    try {
      const res = await fetch(`/api/products/${productId}/variants`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Delete failed");
        return;
      }
      toast.success(`${data.removed} variants deleted — base product kept`);
      setOpen(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={openDialog}>
        <Trash2 className="h-4 w-4" /> Remove variants ({variantCount})
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete all variants?</DialogTitle>
            <DialogDescription>
              Only the base product stays. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          {!preview ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking…
            </div>
          ) : (
            <ul className="list-disc space-y-1.5 pl-5 text-sm">
              <li>
                <b>{preview.count}</b> variants will be deleted.
              </li>
              <li>
                Their SKUs are added to the base product, so Shopify orders for
                any size / colour still match it.
              </li>
              {preview.productionLogs > 0 && (
                <li>
                  <b>{preview.productionLogs}</b> production runs move to the base
                  product (history kept).
                </li>
              )}
              {preview.usedAsPart > 0 && (
                <li>
                  <b>{preview.usedAsPart}</b> bundles that use a variant will use
                  the base product instead.
                </li>
              )}
              {preview.ownBom > 0 ? (
                <li className="font-medium text-rose-700">
                  {preview.ownBom} variants have their own BOM (different
                  materials). That BOM is deleted — every size will use the
                  base product&apos;s BOM and cost.
                </li>
              ) : (
                <li>No variant has its own BOM — costs don&apos;t change.</li>
              )}
            </ul>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!preview || busy || preview.count === 0}
              onClick={remove}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Delete {preview?.count ?? ""} variants
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
