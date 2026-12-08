"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Hit {
  id: string;
  title: string;
  variantsCount: number;
  erpId: string | null;
}

const CATEGORIES: { value: string; label: string }[] = [
  { value: "KIDS_BED", label: "Kids Bed" },
  { value: "L_SHAPE_SOFA", label: "L-Shape Sofa" },
  { value: "MODULAR_SOFA", label: "Modular Sofa" },
  { value: "SOFA_3_SEAT", label: "3-Seat Sofa" },
  { value: "SOFA_2_SEAT", label: "2-Seat Sofa" },
  { value: "CHAIR", label: "Chair" },
  { value: "OTTOMAN", label: "Ottoman" },
  { value: "BEAN_SEAT", label: "Bean Seat" },
  { value: "OUTDOOR", label: "Outdoor" },
  { value: "OTHER", label: "Other" },
];

/** Products page: create an ERP product (sizes, prices, links) from Shopify. */
export function ImportShopifyButton() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [category, setCategory] = React.useState("KIDS_BED");
  const [results, setResults] = React.useState<Hit[] | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy("search");
    try {
      const res = await fetch(`/api/shopify/products?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Search failed");
      setResults(data.results);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Search failed");
    } finally {
      setBusy(null);
    }
  }

  async function importOne(hit: Hit) {
    setBusy(hit.id);
    try {
      const res = await fetch("/api/shopify/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shopifyProductId: hit.id, category }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Import failed");
      toast.success(
        data.sizes.length
          ? `"${hit.title}" imported with sizes ${data.sizes.join(", ")} — fill in its Bed and Mattress BOMs`
          : `"${hit.title}" imported — fill in its BOM`,
      );
      setOpen(false);
      router.push(`/products/${data.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Download className="h-4 w-4" /> Import from Shopify
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import from Shopify</DialogTitle>
            <DialogDescription>
              Creates the product with its name, photo, sizes, prices and Shopify links.
              Nothing changes on Shopify. You fill in the materials (BOM) after.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={search} className="flex gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Nest" className="h-9" />
            <Button type="submit" variant="outline" disabled={busy !== null}>
              {busy === "search" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Search
            </Button>
          </form>
          <label className="flex items-center gap-2 text-sm">
            Category
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="h-9 rounded-md border bg-background px-2 text-sm"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {results && results.length === 0 && <p className="text-sm text-muted-foreground">No products found.</p>}
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {results?.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 rounded border px-3 py-2 text-sm">
                <span>
                  {r.title} <span className="text-muted-foreground">· {r.variantsCount} variants</span>
                </span>
                {r.erpId ? (
                  <Link href={`/products/${r.erpId}`} className="text-xs font-medium text-emerald-700 underline">
                    Already in ERP
                  </Link>
                ) : (
                  <Button size="sm" disabled={busy !== null} onClick={() => importOne(r)}>
                    {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    Import
                  </Button>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
