import "server-only";
import { prisma } from "@/lib/prisma";
import { resolveProductCost } from "@/lib/product-cost";
import {
  effectiveLineItems,
  orderPayment,
  type ShopifyOrderMeta,
  type ShopifyOrderSummary,
} from "@/lib/shopify";
import {
  indexProducts,
  resolveLine,
  type MatchCandidate,
} from "@/lib/product-name-match";
import type { SkuProduct } from "@/lib/shopify-order-matching";

/**
 * Sales figures for the dashboard: real Shopify orders joined to ERP product
 * cost.
 *
 * Nothing here is stored. Orders are read from Shopify on each render, their
 * money comes from Shopify (with the ERP's own line edits and discount applied,
 * exactly as the orders page and the ticket do), and the cost comes from the
 * product BOM. Every number is therefore only as good as the order window and
 * the BOM, and the summary says so: `matchedUnits` against `totalUnits` and the
 * unmatched line list are part of the result, not a footnote.
 */

/** Windows the dashboard can show, in days. */
export const SALES_WINDOWS = [30, 90, 180, 365];

export function parseSalesWindow(raw: string | undefined): number {
  const n = Number(raw);
  return SALES_WINDOWS.includes(n) ? n : 30;
}

export interface UnmatchedLine {
  orderName: string;
  sku: string | null;
  title: string;
  variantTitle: string | null;
  quantity: number;
  /** The product this line most likely is, for a human to confirm. */
  guess?: MatchCandidate | null;
  candidates?: MatchCandidate[];
}

export interface SoldProductRow {
  productId: string;
  name: string;
  sku: string;
  units: number;
  soldFor: number;
  cost: number;
  margin: number;
  marginPct: number;
  /** false when the BOM could not be resolved, so cost and margin are 0. */
  costKnown: boolean;
  /** why the cost is unknown, so the table can say which case it is. */
  costReason?: "no-bom" | "budget" | "error";
}

/** One order that still owes money, as the collections table shows it. */
export interface OwingOrder {
  orderName: string;
  createdAt: string;
  /** What the customer owes for the whole order, shipping and tax included. */
  orderTotal: number;
  paid: number;
  outstanding: number;
  /** How the ERP records this order's payment: FULL, DEPOSIT, UNPAID or AUTO. */
  paymentMode: string;
  erpStatus: string;
  /** Shopify's own financial status, which is often still "pending" here. */
  shopifyStatus: string | null;
}

/**
 * Money in and money owed, kept apart from the sale itself. `soldFor` is what
 * was sold; these are what has been collected against it and what has not.
 */
export interface CollectionsSummary {
  /** What customers owe for these orders: product + shipping + tax. */
  orderTotal: number;
  /** The part of orderTotal that is not product money (shipping, tax). */
  shippingTax: number;
  /** Money recorded as received against these orders. */
  collected: number;
  /** Money still owed on them. */
  outstanding: number;
  /** The product-money share of each, so the two add up to soldFor. */
  productCollected: number;
  productOutstanding: number;
  owingOrders: OwingOrder[];
  /**
   * Orders nobody has marked paid or deposited, and where Shopify recorded no
   * payment either. The money may or may not have arrived; the system does not
   * know, so these are named rather than assumed either way.
   */
  noPaymentRecord: { count: number; amount: number };
  /** Deposits taken on part-paid orders, and what those orders still owe. */
  deposits: { count: number; collected: number; outstanding: number };
  /** Orders Shopify itself still shows as unpaid (it rarely sees these payments). */
  shopifyStillUnpaid: number;
}

export interface SalesSummary {
  windowDays: number;
  orderCount: number;
  /** Items after discounts, before shipping and tax. */
  soldFor: number;
  /** Money the ERP/Shopify say has been collected, including shipping and tax. */
  collected: number;
  collections: CollectionsSummary;
  cost: number;
  /** Revenue and cost of the lines that actually have a cost. Margin uses these. */
  marginSoldFor: number;
  marginCost: number;
  margin: number;
  marginPct: number;
  /** Orders holding at least one line whose cost is unknown. */
  excludedOrders: { orderName: string; items: string[] }[];
  matchedUnits: number;
  /** How those matched units were resolved. */
  matchedBySku: number;
  matchedByName: number;
  /** Units whose cost is actually known (a positive saved cost or BOM total). */
  costedUnits: number;
  totalUnits: number;
  unmatchedUnits: number;
  /** Why matched units still have no cost, counted in units. */
  uncosted: { noBom: number; budget: number; error: number };
  unmatched: UnmatchedLine[];
  products: SoldProductRow[];
  currency: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function num(...candidates: (string | number | null | undefined)[]): number {
  for (const c of candidates) {
    if (c === null || c === undefined || c === "") continue;
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/** Unit cost from the saved BOM cost, or a live resolve when it was never costed. */
type CostCache = NonNullable<Parameters<typeof resolveProductCost>[2]>;

type CostOutcome = {
  cost: number;
  known: boolean;
  /** Why a cost is unknown: no BOM rows, the time budget ran out, or a failure. */
  reason?: "no-bom" | "budget" | "error";
};

async function unitCostOf(
  product: SkuProduct,
  cache: CostCache,
  deadline = Number.POSITIVE_INFINITY,
): Promise<CostOutcome> {
  // A saved cost of zero is not a real cost: it means the product was never
  // costed. Only a positive number counts as known.
  const cached = product.cachedUnitCost;
  if (cached !== null && cached !== undefined && Number(cached) > 0) {
    return { cost: Number(cached), known: true };
  }
  // A live BOM walk costs several queries per product. Past the deadline we
  // stop resolving and report the cost as unknown, so one render can never walk
  // the whole catalog and leave the page hanging.
  if (Date.now() >= deadline) return { cost: 0, known: false, reason: "budget" };
  try {
    const { breakdown } = await resolveProductCost(
      product.id,
      new Set<string>(),
      cache,
    );
    const total = Number(breakdown.totalCost ?? 0);
    if (!Number.isFinite(total) || total <= 0) {
      return { cost: 0, known: false, reason: "no-bom" };
    }
    return { cost: total, known: true };
  } catch {
    return { cost: 0, known: false, reason: "error" };
  }
}

/**
 * Price several products at once. One BOM walk is several queries, so walking
 * products one after another is what made the sales section wait. Resolving a
 * few at a time overlaps that work without flooding the connection pool.
 */
async function priceProducts(
  products: SkuProduct[],
  cache: CostCache,
  deadline: number,
  concurrency = 12,
): Promise<Map<string, CostOutcome>> {
  const out = new Map<string, CostOutcome>();
  let next = 0;
  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(concurrency, products.length); w++) {
    workers.push(
      (async () => {
        while (next < products.length) {
          const product = products[next++];
          out.set(product.id, await unitCostOf(product, cache, deadline));
        }
      })(),
    );
  }
  await Promise.all(workers);
  return out;
}

export async function buildSalesSummary(
  orders: ShopifyOrderSummary[],
  metaFor: (order: ShopifyOrderSummary) => ShopifyOrderMeta,
  windowDays: number,
  budgetMs = 15000,
): Promise<SalesSummary> {
  const deadline = Date.now() + budgetMs;
  const active = orders.filter((o) => {
    const status = (o.financial_status ?? "").toLowerCase();
    if (status === "refunded" || status === "voided") return false;
    return metaFor(o).status !== "CANCELLED";
  });

  const catalog = await prisma.product.findMany({
    select: {
      id: true,
      sku: true,
      name: true,
      cachedUnitCost: true,
      aliasSkus: true,
    },
  });
  const bySku = new Map<string, SkuProduct>();
  const byId = new Map<string, SkuProduct>();
  for (const p of catalog) {
    const row: SkuProduct = {
      id: p.id,
      sku: p.sku,
      name: p.name,
      cachedUnitCost: p.cachedUnitCost,
    };
    byId.set(p.id, row);
    bySku.set(p.sku, row);
    for (const alias of p.aliasSkus) bySku.set(alias, row);
  }
  const nameIndex = indexProducts(catalog);
  const costCache: CostCache = new Map();
  const costByProduct = new Map<string, CostOutcome>();

  // Find every product that still needs a live BOM walk before pricing
  // anything, so the walks run side by side instead of one per sold line.
  const needPrice = new Map<string, SkuProduct>();
  for (const order of active) {
    const lines = effectiveLineItems(order, metaFor(order)).filter(
      (li) => li.quantity > 0,
    );
    for (const li of lines) {
      const resolution = resolveLine(
        { sku: li.sku, title: li.title, variantTitle: li.variantTitle },
        bySku,
        nameIndex,
      );
      const product = resolution.product
        ? byId.get(resolution.product.id)
        : undefined;
      if (!product) continue;
      const cached = product.cachedUnitCost;
      if (cached !== null && cached !== undefined && Number(cached) > 0) {
        continue;
      }
      needPrice.set(product.id, product);
    }
  }
  if (needPrice.size > 0) {
    const priced = await priceProducts(
      Array.from(needPrice.values()),
      costCache,
      deadline,
    );
    for (const entry of Array.from(priced.entries())) {
      costByProduct.set(entry[0], entry[1]);
    }
  }

  const rows = new Map<string, SoldProductRow>();
  const unmatched: UnmatchedLine[] = [];
  let soldFor = 0;
  let collected = 0;
  let collOrderTotal = 0;
  let collShippingTax = 0;
  let collProductCollected = 0;
  let collOutstanding = 0;
  let noPayCount = 0;
  let noPayAmount = 0;
  let depositCount = 0;
  let depositCollected = 0;
  let depositOutstanding = 0;
  let shopifyStillUnpaid = 0;
  const owingOrders: OwingOrder[] = [];
  let cost = 0;
  let matchedUnits = 0;
  let matchedBySku = 0;
  let matchedByName = 0;
  let costedUnits = 0;
  let marginSoldFor = 0;
  let marginCost = 0;
  const excludedOrders: { orderName: string; items: string[] }[] = [];
  let totalUnits = 0;
  const uncosted = { noBom: 0, budget: 0, error: 0 };
  let currency: string | null = null;

  for (const order of active) {
    const meta = metaFor(order);
    const lines = effectiveLineItems(order, meta).filter((li) => li.quantity > 0);
    if (lines.length === 0) continue;
    const orderUncosted: string[] = [];

    currency = currency ?? order.currency;

    // Shopify's subtotal is after line discounts; ERP line edits replace it
    // when present, and the ERP order discount comes off on top.
    const gross = lines.reduce((a, li) => a + li.lineTotal, 0);
    const hasOverrides = lines.some((li) => li.isCustom);
    const shopifySubtotal = num(
      order.current_subtotal_price,
      order.subtotal_price,
      gross,
    );
    const erpDiscount = Math.max(0, Number(meta.discount ?? 0));
    const orderSoldFor = Math.max(
      0,
      (hasOverrides ? gross : shopifySubtotal) - erpDiscount,
    );

    const payment = orderPayment(order, meta);
    soldFor += orderSoldFor;
    collected += payment.paid;

    // Collections: the same order, read for money received rather than money
    // sold. The product share is what the sale counted; the rest is shipping
    // and tax, which the customer pays but the margin never sees.
    const shippingTax = Math.max(0, payment.total - orderSoldFor);
    const productCollected = Math.min(payment.paid, orderSoldFor);
    collOrderTotal += payment.total;
    collShippingTax += shippingTax;
    collProductCollected += productCollected;
    collOutstanding += payment.remaining;
    if (payment.remaining > 0.009) {
      owingOrders.push({
        orderName: order.name,
        createdAt: order.created_at,
        orderTotal: round2(payment.total),
        paid: round2(payment.paid),
        outstanding: round2(payment.remaining),
        paymentMode: meta.paymentMode,
        erpStatus: meta.status,
        shopifyStatus: order.financial_status,
      });
    }
    if (meta.paymentMode === "AUTO" && payment.paid <= 0.009) {
      noPayCount += 1;
      noPayAmount += payment.total;
    }
    if (meta.paymentMode === "DEPOSIT") {
      depositCount += 1;
      depositCollected += payment.paid;
      depositOutstanding += payment.remaining;
    }
    if (Number(order.total_outstanding ?? 0) > 0.009) shopifyStillUnpaid += 1;
    // Spread the order-level discount over the lines in proportion to price so
    // the per-product rows add up to the order total.
    const factor = gross > 0 ? orderSoldFor / gross : 0;

    for (const li of lines) {
      totalUnits += li.quantity;
      const resolution = resolveLine(
        { sku: li.sku, title: li.title, variantTitle: li.variantTitle },
        bySku,
        nameIndex,
      );
      const product = resolution.product
        ? byId.get(resolution.product.id)
        : undefined;
      if (!product) {
        unmatched.push({
          orderName: order.name,
          sku: li.sku,
          title: li.title,
          variantTitle: li.variantTitle,
          quantity: li.quantity,
          guess: resolution.candidates[0] ?? null,
          candidates: resolution.candidates,
        });
        continue;
      }
      matchedUnits += li.quantity;
      if (resolution.via === "sku") matchedBySku += li.quantity;
      else matchedByName += li.quantity;

      let unit = costByProduct.get(product.id);
      if (!unit) {
        unit = await unitCostOf(product, costCache, deadline);
        costByProduct.set(product.id, unit);
      }
      if (unit.known) {
        costedUnits += li.quantity;
        // A line only counts towards the margin when its cost is known, so an
        // unpriced item can never read as profit.
        marginSoldFor += li.lineTotal * factor;
        marginCost += unit.cost * li.quantity;
      } else if (unit.reason === "budget") {
        uncosted.budget += li.quantity;
        orderUncosted.push(li.title);
      } else if (unit.reason === "no-bom") {
        uncosted.noBom += li.quantity;
        orderUncosted.push(li.title);
      } else {
        uncosted.error += li.quantity;
        orderUncosted.push(li.title);
      }

      const row =
        rows.get(product.id) ??
        {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          units: 0,
          soldFor: 0,
          cost: 0,
          margin: 0,
          marginPct: 0,
          costKnown: unit.known,
        };
      row.units += li.quantity;
      row.soldFor += li.lineTotal * factor;
      row.cost += unit.cost * li.quantity;
      if (!unit.known) {
        row.costKnown = false;
        row.costReason = unit.reason;
      }
      rows.set(product.id, row);
    }

    if (orderUncosted.length > 0) {
      excludedOrders.push({ orderName: order.name, items: orderUncosted });
    }
  }

  for (const row of Array.from(rows.values())) {
    row.soldFor = round2(row.soldFor);
    row.cost = round2(row.cost);
    row.margin = round2(row.soldFor - row.cost);
    row.marginPct = row.soldFor > 0 ? round2((row.margin / row.soldFor) * 100) : 0;
    if (row.costKnown) cost += row.cost;
  }

  const margin = round2(marginSoldFor - marginCost);

  return {
    windowDays,
    orderCount: active.length,
    soldFor: round2(soldFor),
    collected: round2(collected),
    collections: {
      orderTotal: round2(collOrderTotal),
      shippingTax: round2(collShippingTax),
      collected: round2(collected),
      outstanding: round2(collOutstanding),
      productCollected: round2(collProductCollected),
      productOutstanding: round2(soldFor - collProductCollected),
      owingOrders: owingOrders.sort((a, b) => b.outstanding - a.outstanding),
      noPaymentRecord: { count: noPayCount, amount: round2(noPayAmount) },
      deposits: {
        count: depositCount,
        collected: round2(depositCollected),
        outstanding: round2(depositOutstanding),
      },
      shopifyStillUnpaid,
    },
    cost: round2(cost),
    margin,
    marginSoldFor: round2(marginSoldFor),
    marginCost: round2(marginCost),
    marginPct: marginSoldFor > 0 ? round2((margin / marginSoldFor) * 100) : 0,
    excludedOrders,
    matchedUnits,
    matchedBySku,
    matchedByName,
    costedUnits,
    totalUnits,
    unmatchedUnits: totalUnits - matchedUnits,
    uncosted,
    unmatched,
    products: Array.from(rows.values()).sort((a, b) => b.soldFor - a.soldFor),
    currency,
  };
}

export interface CatalogCostRow {
  id: string;
  name: string;
  sku: string;
  retail: number;
  cost: number | null;
  profit: number | null;
  marginPct: number | null;
}

/**
 * Catalog products with their real BOM cost, for the "most profitable
 * products" table. Saved costs are used as-is; products that were never costed
 * are resolved live, up to `liveBudget` of them, so one dashboard render cannot
 * walk every BOM in the catalog. Nothing is written back.
 */
export async function loadCatalogCostRows(
  liveBudget = 12,
  budgetMs = 2500,
): Promise<{
  rows: CatalogCostRow[];
  uncosted: number;
}> {
  const deadline = Date.now() + budgetMs;
  const products = await prisma.product.findMany({
    select: {
      id: true,
      name: true,
      sku: true,
      retailPrice: true,
      cachedUnitCost: true,
    },
    orderBy: { retailPrice: "desc" },
  });

  const cache: CostCache = new Map();
  const rows: CatalogCostRow[] = [];
  let uncosted = 0;

  for (const p of products) {
    const retail = Number(p.retailPrice ?? 0);
    let cost = p.cachedUnitCost;
    if (cost === null || cost === undefined) {
      if (liveBudget <= 0 || Date.now() >= deadline) {
        uncosted++;
        continue;
      }
      liveBudget--;
      const resolved = await unitCostOf(
        { id: p.id, sku: p.sku, name: p.name, cachedUnitCost: null },
        cache,
      );
      if (!resolved.known) {
        uncosted++;
        continue;
      }
      cost = resolved.cost;
    }
    const profit = round2(retail - cost);
    rows.push({
      id: p.id,
      name: p.name,
      sku: p.sku,
      retail: round2(retail),
      cost: round2(cost),
      profit,
      marginPct: retail > 0 ? round2((profit / retail) * 100) : 0,
    });
  }

  rows.sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0));
  return { rows, uncosted };
}
