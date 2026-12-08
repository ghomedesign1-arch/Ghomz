"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Link2, Loader2, Pencil, Plus, Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { SizeRow } from "@/lib/product-sizes";

interface MatchRow {
  shopifyVariantId: string;
  title: string;
  sku: string | null;
  price: string;
  targetId: string | null;
  targetLabel: string | null;
  reason: string | null;
}

const fmt = (n: number) => n.toLocaleString("en-EG", { maximumFractionDigits: 0 });

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

/**
 * Size-based setup for a base product: one bed BOM + one mattress BOM per
 * size, two prices per size, and the link to its Shopify product.
 */
export function SizesPanel({
  productId,
  sizes,
  oldVariants,
  shopifyLinked,
  mattressOnly = false,
}: {
  productId: string;
  sizes: SizeRow[];
  oldVariants: number;
  shopifyLinked: boolean;
  /** Sold only with its mattress: no bed-only cost / price columns. */
  mattressOnly?: boolean;
}) {
  const router = useRouter();
  const [newSize, setNewSize] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);

  async function run(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  function addSize(e: React.FormEvent) {
    e.preventDefault();
    const sizeCm = Number(newSize);
    run(
      "add",
      async () => {
        await call(`/api/products/${productId}/sizes`, "POST", { sizeCm });
        setNewSize("");
      },
      `Size ${sizeCm} added — bed BOM copied from the base product`,
    );
  }

  function setMattressOnly(value: boolean) {
    run(
      "mattressOnly",
      () => call(`/api/products/${productId}/sizes`, "PATCH", { mattressOnly: value }),
      value
        ? "Sold only with mattress — check the Shopify variants and save the links again"
        : "Bed-only sales turned back on",
    );
  }

  function savePrice(variantId: string, value: string) {
    run(
      `price-${variantId}`,
      () => call(`/api/products/${productId}/sizes`, "PATCH", { variantId, retailPrice: Number(value) }),
      "Price saved",
    );
  }

  return (
    <Card>
      <CardContent className="space-y-4 p-5">
        <div>
          <h2 className="font-display text-lg font-semibold">Sizes &amp; Shopify</h2>
          <p className="text-sm text-muted-foreground">
            One bed BOM and one mattress BOM per size. Every colour in Shopify uses
            the BOM and price of its size — edit 120 once and all 120 colours change.
          </p>
        </div>

        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={mattressOnly}
            disabled={busy === "mattressOnly"}
            onChange={(e) => setMattressOnly(e.target.checked)}
            className="h-4 w-4"
          />
          Sold only with mattress (no bed-only option)
        </label>

        {oldVariants > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            This product still has <b>{oldVariants}</b> old colour variants. Use{" "}
            <b>Remove variants</b> at the top first — their Shopify SKUs are kept and
            then move to the right size here.
          </div>
        )}

        {sizes.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-3">Size</th>
                  <th className="py-2 pr-3">BOM</th>
                  <th className="py-2 pr-3 text-right">Cost without</th>
                  <th className="py-2 pr-3 text-right">Cost with</th>
                  <th className="py-2 pr-3">Price without</th>
                  <th className="py-2 pr-3">Price with</th>
                  <th className="py-2 text-right">Shopify variants</th>
                </tr>
              </thead>
              <tbody>
                {sizes.map((s) => (
                  <tr key={s.sizeCm} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-semibold">{s.sizeCm} cm</td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap gap-1.5">
                        {s.frame && (
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/products/${s.frame.id}/edit`}>
                              <Pencil className="h-3 w-3" /> Bed
                            </Link>
                          </Button>
                        )}
                        {s.mattress && (
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/products/${s.mattress.id}/edit`}>
                              <Pencil className="h-3 w-3" /> Mattress
                            </Link>
                          </Button>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {mattressOnly ? (
                        <span className="text-xs text-muted-foreground">bed {s.frame ? fmt(s.frame.cost) : "—"}</span>
                      ) : s.frame ? (
                        fmt(s.frame.cost)
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {s.withMattress ? fmt(s.withMattress.cost) : "—"}
                      {s.mattress && (
                        <div className="text-[11px] text-muted-foreground">
                          mattress {fmt(s.mattress.cost)}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {mattressOnly && <span className="text-xs text-muted-foreground">Not sold alone</span>}
                      {!mattressOnly && s.frame && (
                        <PriceInput
                          value={s.frame.price}
                          busy={busy === `price-${s.frame.id}`}
                          onSave={(v) => savePrice(s.frame!.id, v)}
                        />
                      )}
                      {!mattressOnly && s.frame && <Profit cost={s.frame.cost} price={s.frame.price} />}
                    </td>
                    <td className="py-2 pr-3">
                      {s.withMattress && (
                        <PriceInput
                          value={s.withMattress.price}
                          busy={busy === `price-${s.withMattress.id}`}
                          onSave={(v) => savePrice(s.withMattress!.id, v)}
                        />
                      )}
                      {s.withMattress && <Profit cost={s.withMattress.cost} price={s.withMattress.price} />}
                    </td>
                    <td className="py-2 text-right text-xs text-muted-foreground">
                      {(s.frame?.linked ?? 0) + (s.withMattress?.linked ?? 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form onSubmit={addSize} className="flex items-center gap-2">
          <Input
            value={newSize}
            onChange={(e) => setNewSize(e.target.value.replace(/\D/g, ""))}
            placeholder="Width, e.g. 120"
            className="h-9 w-40"
            inputMode="numeric"
          />
          <Button type="submit" variant="outline" disabled={!newSize || busy === "add"}>
            {busy === "add" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Add size
          </Button>
        </form>

        <ShopifyLink productId={productId} linked={shopifyLinked} hasSizes={sizes.length > 0} />

        {shopifyLinked && <PriceSync productId={productId} />}
        {shopifyLinked && <ColoursPanel productId={productId} />}
      </CardContent>
    </Card>
  );
}

/** Profit per unit and margin for one price, shown under the price box. */
function Profit({ cost, price }: { cost: number; price: number }) {
  if (price <= 0) return null;
  const profit = price - cost;
  const pct = (profit / price) * 100;
  const tone = profit < 0 ? "text-rose-700" : pct < 20 ? "text-amber-700" : "text-emerald-700";
  return (
    <div className={`mt-1 text-[11px] font-medium ${tone}`}>
      Profit {fmt(profit)} · {pct.toFixed(0)}%
    </div>
  );
}

function PriceInput({
  value,
  busy,
  onSave,
}: {
  value: number;
  busy: boolean;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  const dirty = Number(draft) !== value && draft !== "";
  return (
    <div className="flex items-center gap-1">
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.]/g, ""))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && dirty) onSave(draft);
        }}
        className="h-8 w-28"
        inputMode="decimal"
      />
      {dirty && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onSave(draft)} title="Save">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
        </Button>
      )}
    </div>
  );
}

function ShopifyLink({
  productId,
  linked,
  hasSizes,
}: {
  productId: string;
  linked: boolean;
  hasSizes: boolean;
}) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [results, setResults] = React.useState<{ id: string; title: string; variantsCount: number }[] | null>(null);
  const [preview, setPreview] = React.useState<{ title: string; rows: MatchRow[] } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [skuPlan, setSkuPlan] = React.useState<{ shopifyVariantId: string; title: string; sku: string }[] | null>(null);
  const base = `/api/products/${productId}/shopify-link`;

  async function wrap(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  if (!linked) {
    return (
      <div className="space-y-2 rounded-lg border p-3">
        <div className="text-sm font-medium">Link to a Shopify product</div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            wrap(async () => setResults((await call(`${base}?q=${encodeURIComponent(q)}`, "GET")).results));
          }}
        >
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Shopify, e.g. Suger" className="h-9" />
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Search
          </Button>
        </form>
        {results && results.length === 0 && <p className="text-sm text-muted-foreground">No products found.</p>}
        {results?.map((r) => (
          <div key={r.id} className="flex items-center justify-between rounded border px-3 py-2 text-sm">
            <span>
              {r.title} <span className="text-muted-foreground">· {r.variantsCount} variants</span>
            </span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                wrap(async () => {
                  await call(base, "POST", { shopifyProductId: r.id });
                  toast.success(`Linked to "${r.title}"`);
                  router.refresh();
                })
              }
            >
              <Link2 className="h-3.5 w-3.5" /> Link
            </Button>
          </div>
        ))}
      </div>
    );
  }

  const matched = preview?.rows.filter((r) => r.targetId) ?? [];
  const unmatched = preview?.rows.filter((r) => !r.targetId) ?? [];
  const noSku = preview?.rows.filter((r) => !r.sku).length ?? 0;
  const skuBase = `/api/products/${productId}/shopify-skus`;

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          <Link2 className="mr-1 inline h-4 w-4 text-emerald-600" />
          Linked to Shopify{preview ? `: ${preview.title}` : ""}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !hasSizes}
          onClick={() => wrap(async () => setPreview(await call(base, "GET")))}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Check Shopify variants
        </Button>
      </div>
      {!hasSizes && <p className="text-xs text-muted-foreground">Add the sizes first, then check the variants.</p>}
      {preview && (
        <div className="space-y-2 text-sm">
          <p>
            <b>{matched.length}</b> of {preview.rows.length} Shopify variants match a size.
          </p>
          <div className="max-h-72 overflow-y-auto rounded border">
            <table className="w-full text-xs">
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.shopifyVariantId} className="border-b last:border-0">
                    <td className="px-2 py-1">{r.title}</td>
                    <td className="px-2 py-1 font-mono text-muted-foreground">{r.sku ?? "—"}</td>
                    <td className={`px-2 py-1 ${r.targetId ? "text-emerald-700" : "text-rose-700"}`}>
                      {r.targetLabel ?? r.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {noSku > 0 && !skuPlan && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => wrap(async () => setSkuPlan((await call(skuBase, "GET")).proposals))}
            >
              Create SKUs for {noSku} variant{noSku === 1 ? "" : "s"}…
            </Button>
          )}
          {skuPlan && (
            <div className="space-y-2 rounded border border-amber-300 bg-amber-50/60 p-2">
              <p className="text-xs">
                These SKUs will be written to the variants <b>in Shopify</b> (only variants that have no SKU):
              </p>
              <div className="max-h-56 overflow-y-auto rounded border bg-background">
                <table className="w-full text-xs">
                  <tbody>
                    {skuPlan.map((p) => (
                      <tr key={p.shopifyVariantId} className="border-b last:border-0">
                        <td className="px-2 py-1">{p.title}</td>
                        <td className="px-2 py-1 font-mono">{p.sku}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy || skuPlan.length === 0}
                  onClick={() =>
                    wrap(async () => {
                      if (!window.confirm(`Write ${skuPlan.length} SKUs to Shopify?`)) return;
                      const res = await call(skuBase, "POST", {
                        expected: skuPlan.map((p) => ({ id: p.shopifyVariantId, sku: p.sku })),
                      });
                      toast.success(`${res.written} of ${res.total} SKUs saved in Shopify`);
                      setSkuPlan(null);
                      setPreview(await call(base, "GET"));
                    })
                  }
                >
                  <Check className="h-3.5 w-3.5" /> Write {skuPlan.length} SKUs to Shopify
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSkuPlan(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
          {unmatched.length > 0 && (
            <p className="text-xs text-rose-700">
              {unmatched.length} variants don&apos;t match — fix their name/SKU in Shopify or add the missing size.
            </p>
          )}
          <Button
            size="sm"
            disabled={busy || matched.length === 0}
            onClick={() =>
              wrap(async () => {
                const res = await call(base, "POST", { apply: true });
                toast.success(`${res.linked} Shopify variants linked to their size`);
                setPreview(null);
                router.refresh();
              })
            }
          >
            <Check className="h-3.5 w-3.5" /> Save links ({matched.length})
          </Button>
        </div>
      )}
    </div>
  );
}

interface ColourRow {
  name: string;
  variants: number;
  sellable: number;
}

/**
 * Sold out / available per colour on Shopify. Variants are never deleted,
 * so photos and prices stay; a sold-out colour just can't be ordered.
 */
function ColoursPanel({ productId }: { productId: string }) {
  const url = `/api/products/${productId}/shopify-colours`;
  const [colours, setColours] = React.useState<ColourRow[] | null>(null);
  const [missing, setMissing] = React.useState<string[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const data = await call(url, "GET");
      setMissing(data.missing ?? []);
      setColours(data.colours ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    }
  }, [url]);

  React.useEffect(() => {
    load();
  }, [load]);

  async function toggle(c: ColourRow, makeAvailable: boolean) {
    const msg = makeAvailable
      ? `Make "${c.name}" available again on Shopify (${c.variants} variants)?`
      : `Mark "${c.name}" as sold out on Shopify (${c.variants} variants)? Photos and prices stay.`;
    if (!window.confirm(msg)) return;
    setBusy(c.name);
    try {
      const data = await call(url, "POST", { colour: c.name, available: makeAvailable });
      setColours(data.colours);
      toast.success(makeAvailable ? `${c.name} is available on Shopify` : `${c.name} is sold out on Shopify`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="text-sm font-medium">Colours on Shopify</div>
      {error && <p className="text-sm text-rose-700">{error}</p>}
      {!error && colours === null && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading colours…
        </p>
      )}
      {missing.length > 0 && (
        <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            The Shopify connection needs permission to change stock ({missing.join(", ")}).
            Reconnect once and approve the new permissions in Shopify.
          </p>
          <a
            href="/api/shopify/install"
            className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"
          >
            Reconnect Shopify
          </a>
        </div>
      )}
      {colours && colours.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {colours.map((c) => {
            const soldOut = c.sellable === 0;
            const partial = c.sellable > 0 && c.sellable < c.variants;
            return (
              <div
                key={c.name}
                className={`flex items-center gap-2 rounded-full border py-1 pl-3 pr-1 text-sm ${
                  soldOut
                    ? "border-rose-200 bg-rose-50 text-rose-800"
                    : partial
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${soldOut ? "bg-rose-500" : partial ? "bg-amber-500" : "bg-emerald-500"}`} />
                <span className="font-medium">{c.name}</span>
                <span className="text-xs opacity-70">
                  {soldOut ? "sold out" : partial ? `${c.sellable}/${c.variants} available` : "available"}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-full bg-white px-2.5 text-xs"
                  disabled={busy !== null}
                  onClick={() => toggle(c, soldOut || partial)}
                >
                  {busy === c.name ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : soldOut || partial ? (
                    "Make available"
                  ) : (
                    "Mark sold out"
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface PriceChangeRow {
  shopifyVariantId: string;
  title: string;
  from: number;
  to: number;
  compareAtPrice: number | null;
}

/** Preview, then push the size prices to every matching Shopify variant. */
function PriceSync({ productId }: { productId: string }) {
  const url = `/api/products/${productId}/shopify-prices`;
  const [preview, setPreview] = React.useState<{
    changes: PriceChangeRow[];
    same: number;
    skipped: number;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function check() {
    setBusy(true);
    try {
      setPreview(await call(url, "GET"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!preview) return;
    if (!window.confirm(`Change ${preview.changes.length} prices on the live Shopify store?`)) return;
    setBusy(true);
    try {
      const res = await call(url, "POST", {
        expected: preview.changes.map((c) => ({ id: c.shopifyVariantId, from: c.from, to: c.to })),
      });
      toast.success(`${res.updated} prices updated on Shopify`);
      setPreview(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">Prices on Shopify</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={check}>
          {busy && !preview ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Check prices
        </Button>
      </div>
      {preview && preview.changes.length === 0 && (
        <p className="text-sm text-emerald-700">
          All {preview.same} Shopify prices already match the ERP. Nothing to send.
        </p>
      )}
      {preview && preview.changes.length > 0 && (
        <div className="space-y-2 text-sm">
          <p>
            <b>{preview.changes.length}</b> prices will change
            {preview.same > 0 && <> · {preview.same} already match</>}
            {preview.skipped > 0 && <> · {preview.skipped} skipped (not matched)</>}.
          </p>
          <div className="max-h-72 overflow-y-auto rounded border">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-2 py-1">Shopify variant</th>
                  <th className="px-2 py-1 text-right">Now</th>
                  <th className="px-2 py-1 text-right">New</th>
                </tr>
              </thead>
              <tbody>
                {preview.changes.map((c) => (
                  <tr key={c.shopifyVariantId} className="border-b last:border-0">
                    <td className="px-2 py-1">
                      {c.title}
                      {c.compareAtPrice != null && c.compareAtPrice <= c.to && (
                        <span className="ml-1 text-amber-700">
                          (compare-at price {fmt(c.compareAtPrice)} is not above the new price — fix it in Shopify)
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1 text-right text-muted-foreground line-through">{fmt(c.from)}</td>
                    <td className={`px-2 py-1 text-right font-semibold ${c.to > c.from ? "text-emerald-700" : "text-rose-700"}`}>
                      {fmt(c.to)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button size="sm" disabled={busy} onClick={send}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            Send {preview.changes.length} prices to Shopify
          </Button>
        </div>
      )}
    </div>
  );
}
