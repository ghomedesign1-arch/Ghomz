import { prisma } from "@/lib/prisma";
import {
  indexProducts,
  resolveLine,
  type IndexedProduct,
  type MatchCandidate,
} from "@/lib/product-name-match";
import { requireRole, withApi } from "@/lib/rbac";
import {
  DEFAULT_ORDER_META,
  effectiveLineItems,
  fetchRecentOrders,
  getOrdersMeta,
} from "@/lib/shopify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Which ERP product each Shopify order line belongs to, kept on the ERP's own
 * order record so an old order keeps its product instead of being matched again
 * on every render.
 *
 * One entry per order, keyed `shopify.orderline.<order id>`. It is deliberately
 * separate from the `shopify.order.<id>` entry that holds the order's status,
 * discount and per-line edits: any line edit makes the ERP treat that line as a
 * customised line, which changes how the order's subtotal, invoice and
 * production ticket are calculated. Nothing here is sent to Shopify, no order,
 * invoice or production ticket changes, and deleting these entries puts every
 * order back exactly as it was.
 */
const KEY_PREFIX = "shopify.orderline.";

interface StoredLink {
  productId: string;
  sku: string;
  matchedBy: "sku" | "name";
}

interface StoredOrderLinks {
  at: string;
  lines: Record<string, StoredLink>;
}

function parseLinks(value: string): StoredOrderLinks | null {
  try {
    const parsed = JSON.parse(value) as StoredOrderLinks;
    if (!parsed || typeof parsed !== "object" || !parsed.lines) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** What is stored today: how many orders, and how many order lines carry a product. */
export const GET = withApi(async () => {
  await requireRole("ADMIN", "MANAGER");
  const rows = await prisma.setting.findMany({
    where: { key: { startsWith: KEY_PREFIX } },
    select: { key: true, value: true },
  });
  let lines = 0;
  for (const row of rows) {
    const parsed = parseLinks(row.value);
    if (parsed) lines += Object.keys(parsed.lines).length;
  }
  return Response.json({ orders: rows.length, lines });
});

/** Write the link for every order in the window. Safe to run more than once. */
export const POST = withApi(async (request: Request) => {
  await requireRole("ADMIN", "MANAGER");
  const url = new URL(request.url);
  const rawDays = Number(url.searchParams.get("days") ?? 90);
  const days = Number.isFinite(rawDays)
    ? Math.min(365, Math.max(1, Math.floor(rawDays)))
    : 90;

  const orders = await fetchRecentOrders(days);
  const meta = await getOrdersMeta(orders.map((o) => o.id));

  const catalog = await prisma.product.findMany({
    select: { id: true, sku: true, name: true, aliasSkus: true },
  });
  const bySku = new Map<string, MatchCandidate>();
  for (const p of catalog) {
    bySku.set(p.sku, { id: p.id, sku: p.sku, name: p.name });
    for (const alias of p.aliasSkus) {
      bySku.set(alias, { id: p.id, sku: p.sku, name: p.name });
    }
  }
  const index: IndexedProduct[] = indexProducts(catalog);

  let ordersWritten = 0;
  let linesLinked = 0;
  let linesUnmatched = 0;
  const now = new Date().toISOString();

  for (const order of orders) {
    const lines = effectiveLineItems(
      order,
      meta.get(order.id) ?? DEFAULT_ORDER_META,
    ).filter((li) => li.quantity > 0);
    const links: Record<string, StoredLink> = {};
    for (const li of lines) {
      const resolution = resolveLine(
        { sku: li.sku, title: li.title, variantTitle: li.variantTitle },
        bySku,
        index,
      );
      if (!resolution.product || !resolution.via) {
        linesUnmatched += 1;
        continue;
      }
      links[String(li.id)] = {
        productId: resolution.product.id,
        sku: resolution.product.sku,
        matchedBy: resolution.via,
      };
      linesLinked += 1;
    }
    if (Object.keys(links).length === 0) continue;
    const value = JSON.stringify({ at: now, lines: links } satisfies StoredOrderLinks);
    const key = `${KEY_PREFIX}${order.id}`;
    await prisma.setting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
    ordersWritten += 1;
  }

  return Response.json({
    days,
    ordersScanned: orders.length,
    ordersWritten,
    linesLinked,
    linesUnmatched,
  });
});

/** Undo: remove every stored order-line link. */
export const DELETE = withApi(async () => {
  await requireRole("ADMIN", "MANAGER");
  const result = await prisma.setting.deleteMany({
    where: { key: { startsWith: KEY_PREFIX } },
  });
  return Response.json({ removed: result.count });
});
