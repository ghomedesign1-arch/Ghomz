import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AddProductButton } from "@/components/row-actions/add-buttons";
import { ProductRowActions } from "@/components/row-actions/product-row-actions";
import { ProductImageUpload } from "@/components/products/product-image-upload";
import { WarmCacheButton } from "@/components/products/warm-cache-button";
import { ImportShopifyButton } from "@/components/products/import-shopify-button";
import { canWrite, isAdmin } from "@/lib/rbac";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/layout/page-header";
import { getProducts, type ProductListItem, type SizeLine } from "@/lib/products-data";
import { formatLE } from "@/lib/costing";
import { pct } from "@/lib/utils";
import { GitBranch } from "lucide-react";

export const dynamic = "force-dynamic";

const CATEGORY_LABEL: Record<string, string> = {
  SOFA_2_SEAT:  "2-Seat Sofa",
  SOFA_3_SEAT:  "3-Seat Sofa",
  L_SHAPE_SOFA: "L-Shape Sofa",
  MODULAR_SOFA: "Modular Sofa",
  CHAIR:        "Chair",
  OUTDOOR:      "Outdoor",
  KIDS_BED:     "Kids Bed",
  OTTOMAN:      "Ottoman",
  BEAN_SEAT:    "Bean Seat",
  OTHER:        "Other",
};

/** Order and headings of the catalog sections. */
const CATEGORY_SECTIONS: { key: string; title: string }[] = [
  { key: "KIDS_BED", title: "Beds" },
  { key: "L_SHAPE_SOFA", title: "L-Shape sofas" },
  { key: "MODULAR_SOFA", title: "Modular sofas" },
  { key: "SOFA_3_SEAT", title: "3-Seat sofas" },
  { key: "SOFA_2_SEAT", title: "2-Seat sofas" },
  { key: "CHAIR", title: "Chairs" },
  { key: "OTTOMAN", title: "Ottomans" },
  { key: "BEAN_SEAT", title: "Bean seats" },
  { key: "OUTDOOR", title: "Outdoor" },
  { key: "OTHER", title: "Other" },
];

function MarginCell({
  unitCost,
  retailPrice,
  retailMarginPct,
  cached,
}: {
  unitCost: number;
  retailPrice: number;
  retailMarginPct: number;
  cached?: boolean;
}) {
  if (cached === false) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  return (
    <div className="space-y-0.5">
      <div
        className={`tabular-nums font-medium ${
          retailMarginPct >= 25
            ? "text-emerald-700 dark:text-emerald-300"
            : retailMarginPct >= 20
              ? "text-amber-700 dark:text-amber-300"
              : "text-destructive"
        }`}
      >
        {formatLE(retailPrice - unitCost)}
      </div>
      <div className="text-[10px] text-muted-foreground">
        {pct(retailMarginPct)}
      </div>
    </div>
  );
}

function marginTone(pctValue: number): string {
  return pctValue >= 25
    ? "text-emerald-700 dark:text-emerald-300"
    : pctValue >= 20
      ? "text-amber-700 dark:text-amber-300"
      : "text-destructive";
}

/** One block per size; inside it, bed only and with mattress together. */
function SizeGrid({ lines }: { lines: SizeLine[] }) {
  const sizes = Array.from(new Set(lines.map((l) => l.sizeCm))).sort((a, b) => a - b);
  return (
    <div className="flex flex-wrap justify-end gap-2 text-xs tabular-nums">
      {sizes.map((sz) => {
        const group = lines
          .filter((l) => l.sizeCm === sz)
          .sort((x, y) => Number(x.withMattress) - Number(y.withMattress));
        return (
          <div
            key={sz}
            className="overflow-hidden rounded-lg border border-[hsl(30_20%_88%)] bg-card"
          >
            <div className="bg-[hsl(36_25%_92%)] px-3 py-1 text-left font-semibold">
              {sz} cm
            </div>
            <table>
              <thead className="text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 pt-1.5 text-left font-medium" />
                  <th className="px-2 pt-1.5 text-right font-medium">Cost</th>
                  <th className="px-2 pt-1.5 text-right font-medium">Price</th>
                  <th className="px-3 pt-1.5 text-right font-medium">Margin</th>
                </tr>
              </thead>
              <tbody>
                {group.map((l) => (
                  <tr key={String(l.withMattress)}>
                    <td className="whitespace-nowrap px-3 py-1 text-left text-muted-foreground">
                      {l.withMattress ? "With mattress" : "Without"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-right text-muted-foreground">
                      {l.cached ? formatLE(l.unitCost) : "—"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-right font-medium">
                      {formatLE(l.retailPrice)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-1 text-right font-medium ${
                        l.cached ? marginTone(l.retailMarginPct) : "text-muted-foreground"
                      }`}
                    >
                      {l.cached
                        ? `${formatLE(l.retailPrice - l.unitCost)} · ${pct(l.retailMarginPct)}`
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="h-1" />
          </div>
        );
      })}
    </div>
  );
}

function ProductNameCell({ p, size = 40 }: { p: ProductListItem; size?: number }) {
  return (
    <div className="inline-flex items-center gap-3">
      <ProductImageUpload
        productId={p.id}
        imageUrl={p.imageUrl}
        size={size}
        initial={p.name.slice(0, 1)}
        editable={false}
      />
      <Link href={`/products/${p.id}`} className="group">
        <span className="font-medium group-hover:underline">
          {p.name}
          {p.variantName && (
            <span className="ml-1.5 text-muted-foreground font-normal">· {p.variantName}</span>
          )}
        </span>
        <span className="block text-xs text-muted-foreground">{p.sku}</span>
      </Link>
    </div>
  );
}

export default async function ProductsPage() {
  const [{ products }, writeAccess, adminAccess] = await Promise.all([
    getProducts(),
    canWrite(),
    isAdmin(),
  ]);

  // Group: parents (parentId = null) own their variants.
  // Variants (parentId != null) are nested under the parent row.
  const variantsByParent = new Map<string, ProductListItem[]>();
  const topLevel: ProductListItem[] = [];

  for (const p of products) {
    if (p.parentId) {
      const arr = variantsByParent.get(p.parentId) ?? [];
      arr.push(p);
      variantsByParent.set(p.parentId, arr);
    } else {
      topLevel.push(p);
    }
  }

  const known = new Set(CATEGORY_SECTIONS.map((c) => c.key));
  const sections = [
    ...CATEGORY_SECTIONS.map((c) => ({
      ...c,
      items: topLevel.filter((p) => p.category === c.key),
    })),
    { key: "__rest", title: "Uncategorised", items: topLevel.filter((p) => !known.has(p.category)) },
  ].filter((sec) => sec.items.length > 0);

  const totalSkus = products.length;
  const families  = topLevel.filter((p) => variantsByParent.has(p.id)).length;

  return (
    <div className="space-y-8">
      <PageHeader
        title="Products"
        description="Every product is computed live from its bill-of-materials: sponge cuts, fabric meters, fiber & packaging grams, and manufacturing lines."
        actions={
          <>
            <Button asChild variant="outline">
              <a href="/api/exports/products.xlsx" download>
                Export catalog
              </a>
            </Button>
            {writeAccess && (
              <Button asChild variant="outline">
                <a href="/products/dedupe">Dedupe variants</a>
              </Button>
            )}
            {writeAccess && (
              <Button asChild variant="outline">
                <a href="/products/color-merge">Merge colours</a>
              </Button>
            )}
            {adminAccess && <ImportShopifyButton />}
            {writeAccess && <WarmCacheButton />}
            {writeAccess && <AddProductButton />}
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Catalog</CardTitle>
          <CardDescription>
            {totalSkus} SKU{totalSkus !== 1 ? "s" : ""}
            {families > 0 && ` · ${families} product famil${families === 1 ? "y" : "ies"} with variants`}
            {" · "}Margin = retail price − unit cost
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                {/* On mobile, Category / Dimensions / Unit cost / Stock are
                 *  folded into a secondary line inside the Product cell so
                 *  Product · Retail · Margin · ⋯ fit cleanly on iPhone. */}
                <TableHead className="hidden sm:table-cell">Category</TableHead>
                <TableHead className="hidden text-right md:table-cell">Dimensions</TableHead>
                <TableHead className="hidden text-right md:table-cell">Unit cost</TableHead>
                <TableHead className="text-right">Retail</TableHead>
                <TableHead className="text-right">Margin</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Stock</TableHead>
                <TableHead className="w-px" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sections.map((sec) => (
                <React.Fragment key={sec.key}>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableCell colSpan={8} className="py-2">
                      <span className="font-semibold">{sec.title}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {sec.items.length} product{sec.items.length !== 1 ? "s" : ""}
                      </span>
                    </TableCell>
                  </TableRow>
              {sec.items.map((p) => {
                const variants = variantsByParent.get(p.id) ?? [];
                const isFamily = variants.length > 0;

                return (
                  <React.Fragment key={p.id}>
                    {/* ── Parent / standalone row ── */}
                    <TableRow className={isFamily ? "bg-muted/20" : undefined}>
                      <TableCell>
                        <div className="inline-flex items-center gap-3">
                          <ProductImageUpload
                            productId={p.id}
                            imageUrl={p.imageUrl}
                            size={40}
                            initial={p.name.slice(0, 1)}
                            editable={writeAccess}
                          />
                          <Link href={`/products/${p.id}`} className="group">
                            <span className="font-medium group-hover:underline">
                              {p.name}
                              {p.variantName && (
                                <span className="ml-1.5 text-muted-foreground font-normal">
                                  · {p.variantName}
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="text-xs text-muted-foreground">{p.sku}</span>
                              {isFamily && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-primary">
                                  <GitBranch className="h-2.5 w-2.5" />
                                  {variants.length} variant{variants.length !== 1 ? "s" : ""}
                                </span>
                              )}
                            </div>
                            {/* Mobile-only secondary line: cat · dims · cost · stock. */}
                            <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground sm:hidden">
                              <span>{CATEGORY_LABEL[p.category] ?? p.category}</span>
                              <span>·</span>
                              <span className="tabular-nums">
                                {p.widthCm}×{p.depthCm}×{p.heightCm} cm
                              </span>
                              <span>·</span>
                              <span className="tabular-nums">Cost {p.cached === false ? "—" : formatLE(p.unitCost)}</span>
                              <span>·</span>
                              <span className="tabular-nums">Stock {p.stockQty}</span>
                            </div>
                          </Link>
                        </div>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Badge variant="secondary">
                          {CATEGORY_LABEL[p.category] ?? p.category}
                        </Badge>
                      </TableCell>
                      {p.sizeRows ? (
                        <TableCell colSpan={4} className="py-3">
                          <SizeGrid lines={p.sizeRows} />
                        </TableCell>
                      ) : (
                        <>
                      <TableCell className="hidden text-right tabular-nums text-sm text-muted-foreground md:table-cell">
                        {p.widthCm} × {p.depthCm} × {p.heightCm} cm
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                        {p.cached === false ? "—" : formatLE(p.unitCost)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-medium">
                        {formatLE(p.retailPrice)}
                      </TableCell>
                      <TableCell className="text-right">
                        <MarginCell unitCost={p.unitCost} retailPrice={p.retailPrice} retailMarginPct={p.retailMarginPct} cached={p.cached} />
                      </TableCell>
                        </>
                      )}
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {p.stockQty}
                      </TableCell>
                      <TableCell className="text-right">
                        {writeAccess && (
                          <ProductRowActions
                            product={{ id: p.id, name: p.name }}
                            canDelete={adminAccess}
                          />
                        )}
                      </TableCell>
                    </TableRow>

                    {/* Variants are hidden from the catalog list to keep it
                     *  clean — the "N variants" badge above links to the
                     *  parent's detail page where every variant is listed. */}
                  </React.Fragment>
                );
              })}
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
