import Link from "next/link";
import { Printer } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/layout/page-header";
import { prisma } from "@/lib/prisma";
import {
  DUE_SOON_WINDOW_DAYS,
  cancelDeadline,
  effectiveDeliveryDate,
  effectiveLineItems,
  fetchRecentAndActiveOrders,
  getOrdersMeta,
  getShopifyToken,
  resolvePaymentKind,
  shopAdminOrderUrl,
  todayIsoDate,
  tomorrowIsoDate,
  type ShopifyOrderMeta,
  type ShopifyOrderStatus,
  type ShopifyOrderSummary,
} from "@/lib/shopify";
import {
  TomorrowQueue,
  type TomorrowOrderEntry,
} from "@/components/shopify/tomorrow-queue";
import { OrdersSection } from "@/components/shopify/shipped-section";
import { InvoiceBrandingDialog } from "@/components/shopify/invoice-branding-dialog";
import { NewOrdersWatcher } from "@/components/shopify/new-orders-watcher";
import type { ProductFilterOption } from "@/components/shopify/product-filter";
import { ProductSelectDropdown } from "@/components/shopify/product-select-dropdown";
import {
  FactoryWorkOrder,
  type ProductNameOption,
  type ProductSizeBreakdownRow,
} from "@/components/shopify/factory-work-order";
import { ShopifyOrderRow } from "@/components/shopify/order-row";
import { RevenueSummary } from "@/components/shopify/revenue-summary";
import type { ProductionQueueItem } from "@/components/shopify/production-queue";
import { getStockSummary, syncOrdersStock } from "@/lib/semi-stock";
import { SemiStockPanel } from "@/components/shopify/semi-stock-panel";
import { orderArea } from "@/lib/locations";
import {
  CancelAlerts,
  type CancelWatchEntry,
} from "@/components/shopify/cancel-countdown";

export const dynamic = "force-dynamic";

const TILE_CONFIG: {
  key: ShopifyOrderStatus | "OVERDUE" | "DUE_SOON" | "ALL";
  label: string;
  tone: string;
}[] = [
  { key: "ALL", label: "All", tone: "border-slate-300 bg-slate-100" },
  { key: "NEW", label: "New", tone: "border-slate-300 bg-slate-50" },
  { key: "SCHEDULED", label: "Scheduled", tone: "border-blue-200 bg-blue-50" },
  { key: "IN_PRODUCTION", label: "In production", tone: "border-amber-200 bg-amber-50" },
  { key: "READY", label: "Ready", tone: "border-emerald-200 bg-emerald-50" },
  { key: "SHIPPED", label: "Shipped", tone: "border-emerald-300 bg-emerald-100" },
  { key: "DUE_SOON", label: "Due soon", tone: "border-amber-300 bg-amber-100" },
  { key: "OVERDUE", label: "Overdue", tone: "border-rose-300 bg-rose-50" },
];

export default async function ShopifyOrdersPage({
  searchParams,
}: {
  searchParams?: {
    status?: string;
    q?: string;
    payment?: string;
    sort?: string;
    area?: string | string[];
    days?: string;
    products?: string;
    factoryProducts?: string;
    product?: string;
  };
}) {
  const connection = await getShopifyToken().catch(() => null);

  if (!connection) {
    return (
      <div className="space-y-8">
        <PageHeader
          title="Shopify orders"
          description="Orders synced from your Shopify storefront."
        />
        <Card>
          <CardContent className="space-y-3 px-6 py-8 text-sm">
            <div className="text-base font-medium">Not connected yet.</div>
            <p className="text-muted-foreground">
              Click Install below to grant the ERP read access to your Shopify
              orders.
            </p>
            <Link
              href="/api/shopify/install"
              className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
            >
              Install Shopify connection
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  // How far back to load. 30 by default; the "older orders" buttons under the
  // Shipped section switch to 90 / 180 / 365 days.
  const HISTORY_OPTIONS = [30, 90, 180, 365];
  const requestedDays = Number(searchParams?.days ?? 30);
  const historyDays = HISTORY_OPTIONS.includes(requestedDays) ? requestedDays : 30;

  let orders: ShopifyOrderSummary[] = [];
  let error: string | null = null;
  try {
    orders = await fetchRecentAndActiveOrders(historyDays);
  } catch (err) {
    error = err instanceof Error ? err.message : "Failed to load orders";
  }

  const metaMap = await getOrdersMeta(orders.map((o) => o.id));
  const users = await prisma.user.findMany({
    where: { role: { in: ["ADMIN", "MANAGER", "PRODUCTION"] } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const now = Date.now();
  const metaFor = (o: ShopifyOrderSummary): ShopifyOrderMeta =>
    metaMap.get(o.id) ?? {
      status: "NEW",
      priority: "NORMAL",
      assignedToId: null,
      deliveryDate: null,
      notes: null,
      productionLogId: null,
      paymentMode: "AUTO",
      depositAmount: null,
      discount: null,
      callAttempts: [],
      receipts: [],
      scheduledFor: null,
      confirmationSentAt: null,
      deliveryDateSentAt: null,
      depositRequestSentAt: null,
      cancellationSentAt: null,
      thanksSentAt: null,
      location: null,
      lineOverrides: {},
    };

  // Stock follows the normal 30-day view only; history views just display.
  if (historyDays === 30) await syncOrdersStock(orders, metaFor).catch((e) =>
    console.error("[semi-stock] sync failed", e),
  );
  const stockRows = await getStockSummary().catch(() => []);

  const cancelWatch: CancelWatchEntry[] = orders.flatMap((o) => {
    const deadline = cancelDeadline(o, metaFor(o));
    if (!deadline) return [];
    const customer =
      [o.customer?.first_name, o.customer?.last_name]
        .filter(Boolean)
        .join(" ")
        .trim() || "Guest";
    return [
      {
        id: o.id,
        name: o.name,
        customer,
        deadline: deadline.toISOString(),
        shopUrl: shopAdminOrderUrl(connection.shop, o.id),
      },
    ];
  });

  const tileCounts: Record<string, number> = {
    NEW: 0,
    SCHEDULED: 0,
    IN_PRODUCTION: 0,
    READY: 0,
    SHIPPED: 0,
    CANCELLED: 0,
    OVERDUE: 0,
    DUE_SOON: 0,
  };
  const activeOrders = orders.filter((o) => {
    const status = (o.financial_status ?? "").toLowerCase();
    return status !== "refunded" && status !== "voided";
  });
  const dueSoonCutoff = now + DUE_SOON_WINDOW_DAYS * 86_400_000;
  let revenueExpected = 0;
  let revenueCollected = 0;
  let revenueCurrency: string | null = null;
  const paymentCounts = { PAID: 0, DEPOSIT: 0, UNPAID: 0 } as Record<string, number>;
  for (const o of activeOrders) {
    const m = metaFor(o);
    tileCounts[m.status] = (tileCounts[m.status] ?? 0) + 1;
    if (m.status !== "SHIPPED" && m.status !== "CANCELLED") {
      const dueMs = effectiveDeliveryDate(o.created_at, m).getTime();
      if (dueMs < now) tileCounts.OVERDUE++;
      else if (dueMs <= dueSoonCutoff) tileCounts.DUE_SOON++;
    }
    if (m.status === "CANCELLED") continue;
    revenueCurrency = revenueCurrency ?? o.currency;
    const rawTotal = Number(o.current_total_price ?? o.total_price ?? 0);
    const erpDiscount = Math.max(0, Number(m.discount ?? 0));
    const total = Math.max(0, rawTotal - erpDiscount);
    revenueExpected += total;
    if (m.paymentMode === "FULL") {
      revenueCollected += total;
    } else if (m.paymentMode === "UNPAID") {
      // Nothing collected — ERP override says customer hasn't paid.
    } else if (m.paymentMode === "DEPOSIT") {
      revenueCollected += Math.min(total, Math.max(0, Number(m.depositAmount ?? 0)));
    } else {
      const paidFromShopify = Math.max(
        0,
        rawTotal - Number(o.total_outstanding ?? 0),
      );
      revenueCollected += Math.min(total, paidFromShopify);
    }
    const kind = resolvePaymentKind(o, m);
    if (kind === "paid") paymentCounts.PAID++;
    else if (kind === "deposit") paymentCounts.DEPOSIT++;
    else if (kind === "unpaid") paymentCounts.UNPAID++;
  }
  const revenueOutstanding = Math.max(0, revenueExpected - revenueCollected);

  // ── Production queue: aggregate line items from orders that still
  // need to be made (NEW / SCHEDULED / IN_PRODUCTION), grouping by
  // product + variant so Baby Blue vs Light Beige show separately.
  const productionAcc = new Map<string, ProductionQueueItem>();
  let productionUnits = 0;
  const today = todayIsoDate();
  const tomorrow = tomorrowIsoDate();
  const todayScheduled: TomorrowOrderEntry[] = [];
  const tomorrowScheduled: TomorrowOrderEntry[] = [];
  const allScheduled: (TomorrowOrderEntry & { scheduledFor: string })[] = [];
  for (const o of activeOrders) {
    const m = metaFor(o);
    // Shipped / cancelled orders don't need production work; everything else
    // (NEW, SCHEDULED, IN_PRODUCTION, READY) is fair game for scheduling.
    if (m.status === "SHIPPED" || m.status === "CANCELLED") {
      continue;
    }
    for (const li of o.line_items) {
      const qty = li.current_quantity ?? li.quantity ?? 0;
      if (qty <= 0) continue;
      const key = `${li.title}||${li.variant_title ?? ""}||${li.sku ?? ""}`;
      const existing = productionAcc.get(key);
      if (existing) {
        existing.quantity += qty;
        existing.orderCount += 1;
      } else {
        productionAcc.set(key, {
          title: li.title,
          variant: li.variant_title,
          sku: li.sku,
          quantity: qty,
          orderCount: 1,
        });
      }
      productionUnits += qty;
    }
    if (m.scheduledFor) {
      // ERP edits (renamed product, new size/color, quantity) win over Shopify.
      const items = effectiveLineItems(o, m)
        .map((li) => ({
          title: li.title,
          variant: li.variantTitle,
          sku: li.sku,
          quantity: li.quantity,
        }))
        .filter((i) => i.quantity > 0);
      const customer = (
        [o.customer?.first_name, o.customer?.last_name]
          .filter(Boolean)
          .join(" ") ||
        o.customer?.email ||
        "Guest"
      ).trim();
      const entry = { id: o.id, name: o.name, customer, items };
      allScheduled.push({ ...entry, scheduledFor: m.scheduledFor });
      if (m.scheduledFor === today) todayScheduled.push(entry);
      else if (m.scheduledFor === tomorrow) tomorrowScheduled.push(entry);
    }
  }
  const productionItems = Array.from(productionAcc.values()).sort(
    (a, b) => b.quantity - a.quantity,
  );

  const activeStatus = (searchParams?.status ?? "").toUpperCase();
  const activePayment = (searchParams?.payment ?? "").toUpperCase();
  const query = (searchParams?.q ?? "").trim().toLowerCase();
  const activeProductRaw = (searchParams?.product ?? "").trim();
  const activeProducts = new Set(
    activeProductRaw ? activeProductRaw.split("|").filter(Boolean) : [],
  );
  const productsRaw = (searchParams?.products ?? "").trim();
  const selectedProducts = new Set(
    productsRaw ? productsRaw.split("|").filter(Boolean) : [],
  );
  const productKey = (title: string, variant: string | null) =>
    `${title}||${variant ?? ""}`;

  // Aggregate every distinct {title + variant} across active orders for the
  // product filter tiles. Count = how many orders include that variant.
  const productCountMap = new Map<string, ProductFilterOption>();
  for (const o of activeOrders) {
    const seenInThisOrder = new Set<string>();
    for (const li of effectiveLineItems(o, metaFor(o))) {
      if (li.quantity <= 0) continue;
      const key = productKey(li.title, li.variantTitle);
      if (seenInThisOrder.has(key)) continue;
      seenInThisOrder.add(key);
      const existing = productCountMap.get(key);
      if (existing) existing.count++;
      else
        productCountMap.set(key, {
          key,
          title: li.title,
          variant: li.variantTitle,
          count: 1,
        });
    }
  }
  const productOptions: ProductFilterOption[] = Array.from(
    productCountMap.values(),
  ).sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));

  // ── Factory work-order aggregation (product-name tiles + size breakdown).
  // Only counts orders where the customer has paid at least a deposit.
  const factoryProductsRaw = (searchParams?.factoryProducts ?? "").trim();
  const factorySelected = new Set(
    factoryProductsRaw ? factoryProductsRaw.split("|").filter(Boolean) : [],
  );
  const factoryEligible = activeOrders.filter((o) => {
    const m = metaFor(o);
    if (m.status === "SHIPPED" || m.status === "CANCELLED") return false;
    return resolvePaymentKind(o, m) === "deposit";
  });
  const productNameOrdersMap = new Map<string, Set<number>>();
  for (const o of factoryEligible) {
    const seen = new Set<string>();
    // Use the ERP-effective (overridden) line items so custom edits (e.g.
    // product renamed from "The Nest Bed" to "The Nest Bed XL") are picked
    // up and the right order counts show on the tiles.
    for (const li of effectiveLineItems(o, metaFor(o))) {
      if (li.quantity <= 0) continue;
      if (seen.has(li.title)) continue;
      seen.add(li.title);
      if (!productNameOrdersMap.has(li.title))
        productNameOrdersMap.set(li.title, new Set());
      productNameOrdersMap.get(li.title)!.add(o.id);
    }
  }
  const productNameOptions: ProductNameOption[] = Array.from(
    productNameOrdersMap.entries(),
  )
    .map(([name, set]) => ({ name, orderCount: set.size }))
    .sort((a, b) => b.orderCount - a.orderCount || a.name.localeCompare(b.name));

  // Per selected product → (width, color) tally. Variant titles come as
  // "W120 x D230 cm / Baby Blue / Without" so we split on "/" and parse
  // the width from the first part and the color from the second part.
  const widthRegex = /W\s*(\d+)/i;
  const depthRegex = /D\s*(\d+)/i;
  // Shopify's variant string packs the option values in whatever order the
  // product defines them (e.g. "W120 x D230 cm / Baby Blue / Without" OR
  // "W120 x D230 cm / With / Light Beige"), so we can't rely on position.
  const WITH_WITHOUT = /^(with|without|yes|no|none)(\s|$)/i;
  const parseVariant = (
    variant: string | null,
  ): { width: string; depth: string | null; color: string | null } => {
    if (!variant) return { width: "—", depth: null, color: null };
    const parts = variant.split("/").map((s) => s.trim()).filter(Boolean);
    const dimPart = parts.find(
      (p) => widthRegex.test(p) || depthRegex.test(p),
    );
    const wMatch = dimPart ? widthRegex.exec(dimPart) : null;
    const dMatch = dimPart ? depthRegex.exec(dimPart) : null;
    const colorPart = parts.find(
      (p) =>
        !widthRegex.test(p) && !depthRegex.test(p) && !WITH_WITHOUT.test(p),
    );
    return {
      width: wMatch ? wMatch[1] : "—",
      depth: dMatch ? dMatch[1] : null,
      color: colorPart ?? null,
    };
  };
  // Distinct product names (any payment status) for the search dropdown.
  const allProductsSet = new Set<string>();
  for (const o of activeOrders) {
    for (const li of effectiveLineItems(o, metaFor(o))) {
      if (li.quantity > 0) allProductsSet.add(li.title);
    }
  }
  const allProductsList: { name: string; orderCount: number }[] = Array.from(
    allProductsSet,
  )
    .map((name) => ({
      name,
      orderCount: activeOrders.filter((o) =>
        effectiveLineItems(o, metaFor(o)).some(
          (li) => li.quantity > 0 && li.title === name,
        ),
      ).length,
    }))
    .sort((a, b) => b.orderCount - a.orderCount || a.name.localeCompare(b.name));

  // Per product → per size-key → { qty, orders: order-name set }.
  type SizeAgg = { qty: number; orders: Set<string> };
  const breakdownMap = new Map<string, Map<string, SizeAgg>>();
  for (const o of factoryEligible) {
    for (const li of effectiveLineItems(o, metaFor(o))) {
      if (!factorySelected.has(li.title)) continue;
      if (li.quantity <= 0) continue;
      const { width, depth, color } = parseVariant(li.variantTitle);
      const key = `${width}||${depth ?? ""}||${color ?? ""}`;
      const bucket = breakdownMap.get(li.title) ?? new Map<string, SizeAgg>();
      const agg = bucket.get(key) ?? { qty: 0, orders: new Set<string>() };
      agg.qty += li.quantity;
      agg.orders.add(o.name);
      bucket.set(key, agg);
      breakdownMap.set(li.title, bucket);
    }
  }
  const factoryBreakdown: ProductSizeBreakdownRow[] = Array.from(
    breakdownMap.entries(),
  )
    .map(([product, bucket]) => {
      const sizes = Array.from(bucket.entries())
        .map(([key, agg]) => {
          const [width, depth, color] = key.split("||");
          return {
            width,
            depth: depth || null,
            color: color || null,
            qty: agg.qty,
            orders: Array.from(agg.orders).sort(),
          };
        })
        .sort((a, b) => {
          const na = Number(a.width);
          const nb = Number(b.width);
          if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
          const da = Number(a.depth ?? 0);
          const db = Number(b.depth ?? 0);
          if (da !== db) return da - db;
          return (a.color ?? "").localeCompare(b.color ?? "");
        });
      const totalUnits = sizes.reduce((a, s) => a + s.qty, 0);
      return { product, sizes, totalUnits };
    })
    .sort(
      (a, b) =>
        b.totalUnits - a.totalUnits || a.product.localeCompare(b.product),
    );

  const NO_AREA = "__none";
  // Several areas can be picked: repeated ?area= params or a comma list.
  const activeAreas = new Set(
    ([] as string[])
      .concat(searchParams?.area ?? [])
      .flatMap((v) => v.split(","))
      .map((v) => v.trim())
      .filter(Boolean),
  );
  const activeArea = Array.from(activeAreas).join(",");
  const areaCounts = new Map<string, number>();
  let noAreaCount = 0;
  for (const o of activeOrders) {
    const a = orderArea(o, metaFor(o));
    if (a) areaCounts.set(a, (areaCounts.get(a) ?? 0) + 1);
    else noAreaCount++;
  }
  const areaOptions = Array.from(areaCounts.entries()).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const filtered = orders.filter((o) => {
    const status = (o.financial_status ?? "").toLowerCase();
    if (status === "refunded" || status === "voided") return false;
    const m = metaFor(o);
    if (activeStatus) {
      if (activeStatus === "OVERDUE" || activeStatus === "DUE_SOON") {
        if (m.status === "SHIPPED" || m.status === "CANCELLED") return false;
        const dueMs = effectiveDeliveryDate(o.created_at, m).getTime();
        if (activeStatus === "OVERDUE" && dueMs >= now) return false;
        if (
          activeStatus === "DUE_SOON" &&
          (dueMs < now || dueMs > dueSoonCutoff)
        )
          return false;
      } else if (m.status !== activeStatus) {
        return false;
      }
    }
    if (activeAreas.size > 0) {
      const a = orderArea(o, m);
      if (!activeAreas.has(a ?? NO_AREA)) return false;
    }
    if (activePayment) {
      const kind = resolvePaymentKind(o, m);
      if (activePayment === "PAID" && kind !== "paid") return false;
      if (activePayment === "DEPOSIT" && kind !== "deposit") return false;
      if (activePayment === "UNPAID" && kind !== "unpaid") return false;
    }
    if (activeProducts.size > 0) {
      const hasProduct = effectiveLineItems(o, m).some(
        (li) => li.quantity > 0 && activeProducts.has(li.title),
      );
      if (!hasProduct) return false;
    }
    if (selectedProducts.size > 0) {
      const hasMatch = effectiveLineItems(o, m).some(
        (li) =>
          li.quantity > 0 &&
          selectedProducts.has(productKey(li.title, li.variantTitle)),
      );
      if (!hasMatch) return false;
    }
    if (query) {
      const hay = [
        o.name,
        o.customer?.first_name,
        o.customer?.last_name,
        o.customer?.email,
        o.customer?.phone,
        o.shipping_address?.phone,
        o.billing_address?.phone,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      // Also strip spaces/dashes from phones so "+20 100 123 4567" matches a
      // raw digit search.
      const digits = hay.replace(/[^\d+]/g, "");
      const q = query.replace(/\s+/g, "").toLowerCase();
      if (!hay.includes(query) && !digits.includes(q)) return false;
    }
    return true;
  });

  const sort = (searchParams?.sort ?? "default").toLowerCase();
  filtered.sort((a, b) => {
    const ma = metaFor(a);
    const mb = metaFor(b);
    switch (sort) {
      case "newest":
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      case "oldest":
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      case "due":
        return (
          effectiveDeliveryDate(a.created_at, ma).getTime() -
          effectiveDeliveryDate(b.created_at, mb).getTime()
        );
      case "value": {
        const va = Number(a.current_total_price ?? a.total_price ?? 0);
        const vb = Number(b.current_total_price ?? b.total_price ?? 0);
        return vb - va;
      }
      case "unpaid": {
        const ka = resolvePaymentKind(a, ma);
        const kb = resolvePaymentKind(b, mb);
        const rank = (k: string) =>
          k === "unpaid" ? 0 : k === "deposit" ? 1 : k === "paid" ? 2 : 3;
        if (rank(ka) !== rank(kb)) return rank(ka) - rank(kb);
        return (
          effectiveDeliveryDate(a.created_at, ma).getTime() -
          effectiveDeliveryDate(b.created_at, mb).getTime()
        );
      }
      case "area": {
        const aa = orderArea(a, ma);
        const ab = orderArea(b, mb);
        if (aa !== ab) {
          if (!aa) return 1;
          if (!ab) return -1;
          return aa.localeCompare(ab);
        }
        return (
          effectiveDeliveryDate(a.created_at, ma).getTime() -
          effectiveDeliveryDate(b.created_at, mb).getTime()
        );
      }
      case "customer": {
        const na = (
          [a.customer?.first_name, a.customer?.last_name]
            .filter(Boolean)
            .join(" ") || a.customer?.email || ""
        ).toLowerCase();
        const nb = (
          [b.customer?.first_name, b.customer?.last_name]
            .filter(Boolean)
            .join(" ") || b.customer?.email || ""
        ).toLowerCase();
        return na.localeCompare(nb);
      }
      case "default":
      default:
        if (ma.priority !== mb.priority) {
          if (ma.priority === "URGENT") return -1;
          if (mb.priority === "URGENT") return 1;
        }
        return (
          effectiveDeliveryDate(a.created_at, ma).getTime() -
          effectiveDeliveryDate(b.created_at, mb).getTime()
        );
    }
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Shopify orders"
        description={`Last ${historyDays} days + older open orders from ${connection.shop} · ${activeOrders.length} order${activeOrders.length === 1 ? "" : "s"}`}
        actions={
          <div className="flex items-center gap-2">
            <Link
              href={`/print/shopify-tickets?ids=${filtered
                .filter((o) => {
                  const st = metaFor(o).status;
                  return st !== "SHIPPED" && st !== "CANCELLED";
                })
                .map((o) => o.id)
                .join(",")}`}
              target="_blank"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-sm hover:bg-secondary"
              title="Arabic tickets without prices, for the orders shown below"
            >
              <Printer className="h-4 w-4" /> طباعة التذاكر
            </Link>
            <InvoiceBrandingDialog />
          </div>
        }
      />

      <NewOrdersWatcher />

      <CancelAlerts entries={cancelWatch} />

      {error && (
        <Card>
          <CardContent className="px-6 py-6 text-sm text-destructive">
            Couldn&apos;t load orders: {error}
          </CardContent>
        </Card>
      )}

      <RevenueSummary
        expected={revenueExpected}
        collected={revenueCollected}
        outstanding={revenueOutstanding}
        currency={revenueCurrency}
        orderCount={activeOrders.filter((o) => metaFor(o).status !== "CANCELLED").length}
      />


      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {TILE_CONFIG.map((t) => {
          const count =
            t.key === "ALL" ? activeOrders.length : (tileCounts[t.key] ?? 0);
          const href = {
            pathname: "/shopify-orders",
            query: {
              ...(query ? { q: query } : {}),
              ...(activePayment ? { payment: activePayment.toLowerCase() } : {}),
              ...(productsRaw ? { products: productsRaw } : {}),
              ...(activeArea ? { area: activeArea } : {}),
              ...(historyDays !== 30 ? { days: String(historyDays) } : {}),
              ...(sort !== "default" ? { sort } : {}),
              ...(t.key === "ALL" ? {} : { status: t.key.toLowerCase() }),
            },
          };
          const active =
            t.key === "ALL" ? activeStatus === "" : activeStatus === t.key;
          return (
            <Link
              key={t.key}
              href={href}
              className={`rounded-xl border p-4 transition-colors ${t.tone} ${active ? "ring-2 ring-primary ring-offset-1" : "hover:brightness-95"}`}
            >
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t.label}
              </div>
              <div className="mt-1 font-display text-2xl font-semibold">
                {count}
              </div>
            </Link>
          );
        })}
      </div>

      {/* ── Payment filter tiles ──────────────────────────────── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            { key: "ALL", label: "All", tone: "border-slate-300 bg-slate-100 text-slate-900" },
            { key: "PAID", label: "Fully paid", tone: "border-emerald-200 bg-emerald-50 text-emerald-900" },
            { key: "DEPOSIT", label: "Deposit", tone: "border-amber-200 bg-amber-50 text-amber-900" },
            { key: "UNPAID", label: "Unpaid", tone: "border-rose-200 bg-rose-50 text-rose-900" },
          ] as const
        ).map((p) => {
          const active =
            p.key === "ALL" ? activePayment === "" : activePayment === p.key;
          const href = {
            pathname: "/shopify-orders",
            query: {
              ...(query ? { q: query } : {}),
              ...(activeStatus ? { status: activeStatus.toLowerCase() } : {}),
              ...(productsRaw ? { products: productsRaw } : {}),
              ...(activeArea ? { area: activeArea } : {}),
              ...(historyDays !== 30 ? { days: String(historyDays) } : {}),
              ...(sort !== "default" ? { sort } : {}),
              ...(p.key === "ALL" ? {} : { payment: p.key.toLowerCase() }),
            },
          };
          const count =
            p.key === "ALL"
              ? (paymentCounts.PAID ?? 0) +
                (paymentCounts.DEPOSIT ?? 0) +
                (paymentCounts.UNPAID ?? 0)
              : (paymentCounts[p.key] ?? 0);
          return (
            <Link
              key={p.key}
              href={href}
              className={`rounded-xl border p-3 text-left transition-colors ${p.tone} ${active ? "ring-2 ring-primary ring-offset-1" : "hover:brightness-95"}`}
            >
              <div className="text-xs font-medium uppercase tracking-wide opacity-70">
                {p.label}
              </div>
              <div className="mt-1 font-display text-xl font-semibold">
                {count}
              </div>
            </Link>
          );
        })}
      </div>

      <FactoryWorkOrder
        options={productNameOptions}
        breakdown={factoryBreakdown}
      />

      <TomorrowQueue
        todayDate={today}
        tomorrowDate={tomorrow}
        todayOrders={todayScheduled}
        tomorrowOrders={tomorrowScheduled}
        allScheduledOrders={allScheduled}
      />

      <SemiStockPanel rows={stockRows} />

      {(() => {
        const activeList = filtered.filter((o) => {
          const s = metaFor(o).status;
          return s !== "SHIPPED" && s !== "READY";
        });
        const readyList = filtered.filter((o) => metaFor(o).status === "READY");
        const shippedList = filtered.filter(
          (o) => metaFor(o).status === "SHIPPED",
        );

        return (
          <>
            {!error &&
              activeList.length === 0 &&
              readyList.length === 0 &&
              shippedList.length === 0 && (
                <Card>
                  <CardContent className="px-6 py-8 text-center text-sm text-muted-foreground">
                    {orders.length === 0
                      ? "No orders in the last 30 days."
                      : "No orders match the current filter."}
                  </CardContent>
                </Card>
              )}

            {readyList.length > 0 && (
              <OrdersSection
                variant="ready"
                count={readyList.length}
                defaultOpen={activeStatus === "READY"}
              >
                {readyList.map((o) => (
                  <ShopifyOrderRow
                    key={o.id}
                    order={o}
                    initialMeta={metaFor(o)}
                    shopUrl={shopAdminOrderUrl(connection.shop, o.id)}
                    users={users}
                  />
                ))}
              </OrdersSection>
            )}

            {shippedList.length > 0 && (
              <OrdersSection
                variant="shipped"
                count={shippedList.length}
                defaultOpen={activeStatus === "SHIPPED"}
              >
                {shippedList.map((o) => (
                  <ShopifyOrderRow
                    key={o.id}
                    order={o}
                    initialMeta={metaFor(o)}
                    shopUrl={shopAdminOrderUrl(connection.shop, o.id)}
                    users={users}
                  />
                ))}
              </OrdersSection>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>Older orders:</span>
              {HISTORY_OPTIONS.map((d) => {
                const params = new URLSearchParams();
                for (const [k, v] of Object.entries(searchParams ?? {})) {
                  if (k === "days" || v == null) continue;
                  for (const one of ([] as string[]).concat(v)) params.append(k, one);
                }
                if (d !== 30) params.set("days", String(d));
                const qs = params.toString();
                const active = d === historyDays;
                return (
                  <Link
                    key={d}
                    href={`/shopify-orders${qs ? `?${qs}` : ""}`}
                    className={`rounded-full border px-2.5 py-1 font-medium ${
                      active
                        ? "border-emerald-400 bg-emerald-100 text-emerald-900"
                        : "border-border bg-background hover:bg-secondary"
                    }`}
                  >
                    {d === 30 ? "Last 30 days" : d === 365 ? "Last year" : `Last ${d} days`}
                  </Link>
                );
              })}
            </div>

            <form
              className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
              method="get"
            >
              <div className="flex items-center gap-2 sm:flex-1">
                <input
                  type="text"
                  name="q"
                  defaultValue={query}
                  placeholder="Search order # · customer name · phone…"
                  className="h-9 min-w-[220px] flex-1 rounded-md border border-input bg-background px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <ProductSelectDropdown
                options={allProductsList}
                activeNames={Array.from(activeProducts)}
              />
              {activeStatus && (
                <input type="hidden" name="status" value={activeStatus.toLowerCase()} />
              )}
              {activePayment && (
                <input type="hidden" name="payment" value={activePayment.toLowerCase()} />
              )}
              {productsRaw && (
                <input type="hidden" name="products" value={productsRaw} />
              )}
              {historyDays !== 30 && (
                <input type="hidden" name="days" value={historyDays} />
              )}
              <details className="relative">
                <summary className="flex h-9 cursor-pointer list-none items-center gap-1 rounded-md border border-input bg-background px-3 text-sm shadow-sm">
                  📍{" "}
                  {activeAreas.size === 0
                    ? "All areas"
                    : activeAreas.size <= 2
                      ? Array.from(activeAreas)
                          .map((a) => (a === NO_AREA ? "No area" : a))
                          .join(", ")
                      : `${activeAreas.size} areas`}
                  <span className="text-xs opacity-60">▾</span>
                </summary>
                <div className="absolute left-0 z-20 mt-1 max-h-72 w-60 overflow-y-auto rounded-md border bg-popover p-2 shadow-lg">
                  <div className="px-1 pb-1 text-[11px] text-muted-foreground">
                    Tick areas, then press Apply
                  </div>
                  {areaOptions.map(([a, n]) => (
                    <label
                      key={a}
                      className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-secondary"
                    >
                      <input
                        type="checkbox"
                        name="area"
                        value={a}
                        defaultChecked={activeAreas.has(a)}
                      />
                      <span className="flex-1">{a}</span>
                      <span className="text-xs text-muted-foreground">{n}</span>
                    </label>
                  ))}
                  {noAreaCount > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-secondary">
                      <input
                        type="checkbox"
                        name="area"
                        value={NO_AREA}
                        defaultChecked={activeAreas.has(NO_AREA)}
                      />
                      <span className="flex-1">No area</span>
                      <span className="text-xs text-muted-foreground">
                        {noAreaCount}
                      </span>
                    </label>
                  )}
                </div>
              </details>
              <select
                name="sort"
                defaultValue={sort}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="default">Sort: Priority + due date</option>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="due">Earliest due date</option>
                <option value="value">Highest total first</option>
                <option value="unpaid">Unpaid first</option>
                <option value="customer">Customer A → Z</option>
                <option value="area">Area A → Z</option>
              </select>
              <button
                type="submit"
                className="h-9 rounded-md border border-input bg-secondary px-4 text-sm font-medium hover:bg-secondary/80"
              >
                Apply
              </button>
              {(query || activeStatus || activePayment || productsRaw || activeProductRaw || activeArea || sort !== "default") && (
                <Link
                  href="/shopify-orders"
                  className="h-9 rounded-md border border-input bg-background px-4 text-sm font-medium leading-9 text-muted-foreground hover:bg-secondary"
                >
                  Clear
                </Link>
              )}
            </form>

            {activeList.length > 0 && (
              <div className="space-y-3">
                {activeList.map((o) => (
                  <ShopifyOrderRow
                    key={o.id}
                    order={o}
                    initialMeta={metaFor(o)}
                    shopUrl={shopAdminOrderUrl(connection.shop, o.id)}
                    users={users}
                  />
                ))}
              </div>
            )}
          </>
        );
      })()}
    </div>
  );
}

