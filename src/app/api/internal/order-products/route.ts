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
  fetchRecentAndActiveOrders,
  fetchRecentOrders,
  getOrdersMeta,
  orderPayment,
  type ShopifyOrderSummary,
  type ShopifyOrderMeta,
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

interface ScanLine {
  id: number;
  sku: string | null;
  title: string;
  variantTitle: string | null;
  originalTitle: string;
  originalVariantTitle: string | null;
  originalQuantity: number;
  quantity: number;
  unitPrice: number;
  originalUnitPrice: number;
  edited: boolean;
  note: string | null;
  matchedProductSku: string | null;
  matchedProductName: string | null;
}

interface ScannedOrder {
  id: number;
  name: string;
  createdAt: string;
  financialStatus: string | null;
  erpStatus: string;
  discount: number | null;
  lines: ScanLine[];
}

async function loadContext(days: number, includeActive = false): Promise<{
  orders: ShopifyOrderSummary[];
  meta: Map<number, ShopifyOrderMeta>;
  bySku: Map<string, MatchCandidate>;
  index: IndexedProduct[];
}> {
  const orders = includeActive
    ? await fetchRecentAndActiveOrders(days)
    : await fetchRecentOrders(days);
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
  return { orders, meta, bySku, index: indexProducts(catalog) };
}

function scanOrder(
  order: ShopifyOrderSummary,
  orderMeta: ShopifyOrderMeta,
  bySku: Map<string, MatchCandidate>,
  index: IndexedProduct[],
): ScannedOrder {
  const lines = effectiveLineItems(order, orderMeta).map((li) => {
    const resolution = resolveLine(
      { sku: li.sku, title: li.title, variantTitle: li.variantTitle },
      bySku,
      index,
    );
    const matched = resolution.product && resolution.via ? resolution.product : null;
    return {
      id: li.id,
      sku: li.sku,
      title: li.title,
      variantTitle: li.variantTitle,
      originalTitle: li.original.title,
      originalVariantTitle: li.original.variantTitle,
      originalQuantity: li.original.quantity,
      quantity: li.quantity,
      unitPrice: li.unitPrice,
      originalUnitPrice: li.original.unitPrice,
      edited: li.isCustom,
      note: li.note,
      matchedProductSku: matched ? matched.sku : null,
      matchedProductName: matched ? matched.name : null,
    };
  });
  return {
    id: order.id,
    name: order.name,
    createdAt: order.created_at,
    financialStatus: order.financial_status,
    erpStatus: orderMeta.status,
    discount: orderMeta.discount,
    lines,
  };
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

/**
 * What is stored today: how many orders, and how many order lines carry a
 * product. `?unlinked=<days>` instead lists every order in the window that got
 * no link, with each line as Shopify sent it and as the ERP now has it.
 */
export const GET = withApi(async (request: Request) => {
  await requireRole("ADMIN", "MANAGER");
  const url = new URL(request.url);
  const unlinkedDays = Number(url.searchParams.get("unlinked") ?? "");
  const linesDays = Number(url.searchParams.get("lines") ?? "");

  if (Number.isFinite(linesDays) && linesDays > 0) {
    const days = Math.min(365, Math.max(1, Math.floor(linesDays)));
    const { orders, meta, bySku, index } = await loadContext(days);
    const out: {
      order: string;
      createdAt: string;
      title: string;
      variantTitle: string | null;
      shopifyTitle: string;
      shopifyVariantTitle: string | null;
      sku: string | null;
      quantity: number;
      unitPrice: number;
      shopifyUnitPrice: number;
      matchedSku: string | null;
      matchedName: string | null;
      edited: boolean;
    }[] = [];
    for (const order of orders) {
      const scanned = scanOrder(
        order,
        meta.get(order.id) ?? DEFAULT_ORDER_META,
        bySku,
        index,
      );
      for (const line of scanned.lines) {
        if (line.quantity <= 0) continue;
        out.push({
          order: scanned.name,
          createdAt: scanned.createdAt,
          title: line.title,
          variantTitle: line.variantTitle,
          shopifyTitle: line.originalTitle,
          shopifyVariantTitle: line.originalVariantTitle,
          sku: line.sku,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          shopifyUnitPrice: line.originalUnitPrice,
          matchedSku: line.matchedProductSku,
          matchedName: line.matchedProductName,
          edited: line.edited,
        });
      }
    }
    return Response.json({ days, lines: out });
  }

  const moneyDays = Number(url.searchParams.get("money") ?? "");

  if (Number.isFinite(moneyDays) && moneyDays > 0) {
    const days = Math.min(365, Math.max(1, Math.floor(moneyDays)));
    const { orders, meta } = await loadContext(days, true);
    const rows = orders.map((order) => {
      const m = meta.get(order.id) ?? DEFAULT_ORDER_META;
      const payment = orderPayment(order, m);
      const txs = (order.transactions ?? []).map((t) => ({
        kind: t.kind,
        status: t.status,
        amount: Number(t.amount),
        gateway: t.gateway ?? null,
      }));
      const lines = effectiveLineItems(order, m).filter((li) => li.quantity > 0);
      const gross = lines.reduce((a, li) => a + li.lineTotal, 0);
      const hasOverrides = lines.some((li) => li.isCustom);
      const shopifySubtotal = Number(
        order.current_subtotal_price ?? order.subtotal_price ?? gross,
      );
      const erpDiscount = Math.max(0, Number(m.discount ?? 0));
      const productTotal = Math.max(
        0,
        (hasOverrides ? gross : shopifySubtotal) - erpDiscount,
      );
      return {
        order: order.name,
        createdAt: order.created_at,
        financialStatus: order.financial_status,
        erpStatus: m.status,
        paymentMode: m.paymentMode,
        depositAmount: m.depositAmount,
        currency: order.currency,
        totalPrice: Number(order.total_price),
        currentTotalPrice: order.current_total_price == null ? null : Number(order.current_total_price),
        subtotal: shopifySubtotal,
        shipping: order.total_shipping == null ? null : Number(order.total_shipping),
        tax: order.current_total_tax == null ? null : Number(order.current_total_tax),
        discounts: Number(order.total_discounts ?? 0),
        totalOutstanding: order.total_outstanding == null ? null : Number(order.total_outstanding),
        transactions: txs,
        payment: {
          kind: payment.kind,
          total: payment.total,
          paid: payment.paid,
          remaining: payment.remaining,
        },
        productTotal,
        nonProduct: Math.max(0, payment.total - productTotal),
        hasOverrides,
      };
    });
    const sum = (fn: (r: (typeof rows)[number]) => number) =>
      Math.round(rows.reduce((a, r) => a + fn(r), 0) * 100) / 100;
    return Response.json({
      days,
      orders: rows.length,
      totals: {
        soldFor: sum((r) => r.productTotal),
        orderTotal: sum((r) => r.payment.total),
        paid: sum((r) => r.payment.paid),
        remaining: sum((r) => r.payment.remaining),
        shipping: sum((r) => r.shipping ?? 0),
        tax: sum((r) => r.tax ?? 0),
      },
      rows,
    });
  }

  if (Number.isFinite(unlinkedDays) && unlinkedDays > 0) {
    const days = Math.min(365, Math.max(1, Math.floor(unlinkedDays)));
    const { orders, meta, bySku, index } = await loadContext(days);
    const unlinked: ScannedOrder[] = [];
    for (const order of orders) {
      const scanned = scanOrder(
        order,
        meta.get(order.id) ?? DEFAULT_ORDER_META,
        bySku,
        index,
      );
      const linked = scanned.lines.filter(
        (l) => l.matchedProductSku && l.quantity > 0,
      );
      if (linked.length === 0) unlinked.push(scanned);
    }
    return Response.json({ days, scanned: orders.length, unlinked });
  }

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

  const { orders, meta, bySku, index } = await loadContext(days);

  let ordersWritten = 0;
  let linesLinked = 0;
  let linesUnmatched = 0;
  const now = new Date().toISOString();

  for (const order of orders) {
    const scanned = scanOrder(
      order,
      meta.get(order.id) ?? DEFAULT_ORDER_META,
      bySku,
      index,
    );
    const links: Record<string, StoredLink> = {};
    for (const line of scanned.lines) {
      if (line.quantity <= 0) continue;
      if (!line.matchedProductSku || !line.matchedProductName) {
        linesUnmatched += 1;
        continue;
      }
      const resolution = resolveLine(
        { sku: line.sku, title: line.title, variantTitle: line.variantTitle },
        bySku,
        index,
      );
      const product = resolution.product;
      if (!product) {
        linesUnmatched += 1;
        continue;
      }
      links[String(line.id)] = {
        productId: product.id,
        sku: product.sku,
        matchedBy: resolution.via === "sku" ? "sku" : "name",
      };
      linesLinked += 1;
    }
    if (Object.keys(links).length === 0) continue;
    const value = JSON.stringify({
      at: now,
      lines: links,
    } satisfies StoredOrderLinks);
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
