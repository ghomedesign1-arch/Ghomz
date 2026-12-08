import { prisma } from "./prisma";
import { fastUnitCost } from "./product-cost-cache";

export type ProductListItem = {
  id: string;
  sku: string;
  name: string;
  category: string;
  widthCm: number;
  depthCm: number;
  heightCm: number;
  stockQty: number;
  retailPrice: number;
  wholesalePrice: number;
  unitCost: number;
  retailMarginPct: number;
  imageUrl: string | null;
  parentId: string | null;
  variantName: string | null;
  variantCount: number; // number of child variants (0 = standalone)
  /** true when unitCost came from the persistent cache. Rows where this
   *  is false are showing a placeholder (0) because the live BOM walk
   *  was skipped to keep the list page from timing out on a cold DB. */
  cached?: boolean;
  /** Base products with sizes: cost / price / margin per size, bed only and with mattress. */
  sizeRows?: SizeLine[];
};

export type SizeLine = {
  sizeCm: number;
  withMattress: boolean;
  unitCost: number;
  retailPrice: number;
  retailMarginPct: number;
  cached: boolean;
};

const DEMO_PRODUCTS: ProductListItem[] = [
  {
    id: "demo-1",
    sku: "GH-LSF-001",
    name: "Fluff L Shape Sofa",
    category: "L_SHAPE_SOFA",
    widthCm: 240,
    depthCm: 160,
    heightCm: 70,
    stockQty: 6,
    retailPrice: 18500,
    wholesalePrice: 14500,
    unitCost: 9600,
    retailMarginPct: 48.1,
    imageUrl: null,
    parentId: null,
    variantName: null,
    variantCount: 0,
  },
  {
    id: "demo-2",
    sku: "GH-CHR-001",
    name: "Fluff Chair",
    category: "CHAIR",
    widthCm: 90,
    depthCm: 90,
    heightCm: 70,
    stockQty: 14,
    retailPrice: 5400,
    wholesalePrice: 4100,
    unitCost: 2800,
    retailMarginPct: 48.2,
    imageUrl: null,
    parentId: null,
    variantName: null,
    variantCount: 0,
  },
  {
    id: "demo-3",
    sku: "GH-OTT-001",
    name: "Fluff Ottoman",
    category: "OTTOMAN",
    widthCm: 80,
    depthCm: 80,
    heightCm: 40,
    stockQty: 9,
    retailPrice: 2800,
    wholesalePrice: 2100,
    unitCost: 1450,
    retailMarginPct: 48.2,
    imageUrl: null,
    parentId: null,
    variantName: null,
    variantCount: 0,
  },
  {
    id: "demo-4",
    sku: "GH-BED-001",
    name: "Cloud Kids Bed",
    category: "BED",
    widthCm: 200,
    depthCm: 100,
    heightCm: 35,
    stockQty: 3,
    retailPrice: 9600,
    wholesalePrice: 7400,
    unitCost: 5100,
    retailMarginPct: 46.8,
    imageUrl: null,
    parentId: null,
    variantName: null,
    variantCount: 0,
  },
];

export async function getProducts(): Promise<{
  products: ProductListItem[];
  ready: boolean;
}> {
  try {
    const rows = await prisma.product.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { variants: true } } },
    });
    // Catalog list reads the cached cost column ONLY — no live fallback.
    // On a cold Neon pool, resolving every row's BOM in parallel was
    // dropping the connection; capped concurrency still blew the Vercel
    // 10 s function timeout. Rows without a cached cost render as `null`
    // (shown as "—" in the UI) and get warmed when the admin triggers
    // the Warm cache action or opens the product's detail page.
    const resolved: ProductListItem[] = await Promise.all(
      rows.map(async (p) => {
        const { unitCost, retailMarginPct } = await fastUnitCost(p, {
          allowLiveFallback: false,
        });
        return {
          id: p.id,
          sku: p.sku,
          name: p.name,
          category: p.category,
          widthCm: p.widthCm,
          depthCm: p.depthCm,
          heightCm: p.heightCm,
          stockQty: p.stockQty,
          retailPrice: p.retailPrice,
          wholesalePrice: p.wholesalePrice,
          unitCost,
          retailMarginPct,
          imageUrl: p.imageUrl ?? null,
          parentId: p.parentId ?? null,
          variantName: p.variantName ?? null,
          variantCount: p._count.variants,
          cached: p.cachedUnitCost !== null,
        };
      }),
    );
    // A base product with sizes has no BOM of its own: show one line per
    // size, bed only (FRAME) and with mattress (WITH_MATTRESS).
    type Parts = { frame?: number; mattress?: number; with?: number };
    const sizesByBase = new Map<string, Map<number, Parts>>();
    rows.forEach((r, idx) => {
      if (!r.sizeRole || !r.parentId || r.sizeCm == null) return;
      const bySize = sizesByBase.get(r.parentId) ?? new Map<number, Parts>();
      const parts = bySize.get(r.sizeCm) ?? {};
      if (r.sizeRole === "FRAME") parts.frame = idx;
      else if (r.sizeRole === "MATTRESS") parts.mattress = idx;
      else if (r.sizeRole === "WITH_MATTRESS") parts.with = idx;
      bySize.set(r.sizeCm, parts);
      sizesByBase.set(r.parentId, bySize);
    });
    const line = (sizeCm: number, withMattress: boolean, unitCost: number, retailPrice: number, cached: boolean): SizeLine => ({
      sizeCm,
      withMattress,
      unitCost,
      retailPrice,
      retailMarginPct: retailPrice > 0 ? ((retailPrice - unitCost) / retailPrice) * 100 : 0,
      cached,
    });
    resolved.forEach((item, baseIdx) => {
      const bySize = sizesByBase.get(item.id);
      if (!bySize) return;
      const mattressOnly = Boolean((rows[baseIdx] as { mattressOnly?: boolean }).mattressOnly);
      const lines: SizeLine[] = [];
      const sizesSorted = Array.from(bySize.keys()).sort((a, b) => a - b);
      for (let i = 0; i < sizesSorted.length; i++) {
        const sizeCm = sizesSorted[i];
        const parts = bySize.get(sizeCm)!;
        const frame = parts.frame != null ? resolved[parts.frame] : null;
        const mattress = parts.mattress != null ? resolved[parts.mattress] : null;
        const withRow = parts.with != null ? resolved[parts.with] : null;
        if (frame && !mattressOnly) {
          lines.push(line(sizeCm, false, frame.unitCost, frame.retailPrice, frame.cached !== false));
        }
        if (withRow) {
          // Prefer the composition's cached cost; otherwise bed + mattress.
          const sum = frame && mattress && frame.cached !== false && mattress.cached !== false
            ? frame.unitCost + mattress.unitCost
            : null;
          const cost = withRow.cached !== false ? withRow.unitCost : sum;
          lines.push(line(sizeCm, true, cost ?? 0, withRow.retailPrice, cost != null));
        }
      }
      if (lines.length > 0) {
        item.sizeRows = lines;
        const first = lines[0];
        item.unitCost = first.unitCost;
        item.retailPrice = first.retailPrice;
        item.retailMarginPct = first.retailMarginPct;
        item.cached = first.cached;
      }
    });
    return { products: resolved, ready: true };
  } catch {
    return { products: DEMO_PRODUCTS, ready: false };
  }
}
