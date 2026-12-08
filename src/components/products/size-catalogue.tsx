import type { ProductCostBreakdown } from "@/lib/costing";
import type { ResolvedProduct } from "@/lib/product-cost";
import { CatalogueBreakdown } from "@/components/products/catalogue-breakdown";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Resolved = { product: ResolvedProduct; breakdown: ProductCostBreakdown };

export interface SizeSheet {
  sizeCm: number;
  frame: Resolved | null;
  mattress: Resolved | null;
  priceWithout: number;
  priceWith: number;
}

const COST_KEYS = [
  "spongeCost",
  "fabricCost",
  "fiberCost",
  "packagingCost",
  "extrasCost",
  "pocketCoilCost",
  "manufacturingCost",
  "totalCost",
] as const;

/** Bed + mattress as one sheet: their sponge/fabric rows and summed totals. */
function combine(bed: Resolved, mattress: Resolved | null, price: number): Resolved {
  if (!mattress) return { product: { ...bed.product, retailPrice: price }, breakdown: bed.breakdown };
  const breakdown = { ...bed.breakdown, compositionCost: 0 };
  for (const k of COST_KEYS) breakdown[k] = bed.breakdown[k] + mattress.breakdown[k];
  return {
    product: {
      ...bed.product,
      retailPrice: price,
      sponges: [...bed.product.sponges, ...mattress.product.sponges],
      fabrics: [...bed.product.fabrics, ...mattress.product.fabrics],
      manufacturing: [
        ...bed.product.manufacturing,
        ...mattress.product.manufacturing.map((m) => ({ ...m, label: `${m.label} (mattress)` })),
      ],
      compositions: [],
    },
    breakdown,
  };
}

/** Catalogue-style cost sheets for every size, bed only and with mattress. */
export function SizeCatalogue({
  name,
  sheets,
  mattressOnly = false,
}: {
  name: string;
  sheets: SizeSheet[];
  /** Sold only with mattress: skip the "bed only" sheets. */
  mattressOnly?: boolean;
}) {
  const tabs = sheets.flatMap((s) => {
    if (!s.frame) return [];
    const all = [
      {
        key: `${s.sizeCm}-without`,
        label: `${s.sizeCm} · bed only`,
        sheet: combine(s.frame, null, s.priceWithout),
        dims: `${s.sizeCm} cm · without mattress`,
      },
      {
        key: `${s.sizeCm}-with`,
        label: `${s.sizeCm} · with mattress`,
        sheet: combine(s.frame, s.mattress, s.priceWith),
        dims: `${s.sizeCm} cm · with mattress`,
      },
    ];
    return mattressOnly ? all.slice(1) : all;
  });
  if (tabs.length === 0) return null;
  return (
    <Tabs defaultValue={tabs[0].key}>
      <div className="-mx-4 overflow-x-auto px-4 scrollbar-thin sm:mx-0 sm:px-0">
        <TabsList className="inline-flex w-auto">
          {tabs.map((t) => (
            <TabsTrigger key={t.key} value={t.key}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((t) => (
        <TabsContent key={t.key} value={t.key}>
          <CatalogueBreakdown
            product={t.sheet.product}
            breakdown={t.sheet.breakdown}
            heading={name}
            dimsLabel={t.dims}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
