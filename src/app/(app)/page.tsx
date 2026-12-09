import { Suspense } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Banknote,
  Factory,
  Layers,
  PackageCheck,
  ShoppingBag,
  ShoppingCart,
  TrendingUp,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { KpiCard } from "@/components/dashboard/kpi-card";
import { RevenueChart } from "@/components/dashboard/revenue-chart";
import { MaterialMixChart } from "@/components/dashboard/material-mix-chart";
import { FabricUsageChart } from "@/components/dashboard/fabric-usage-chart";
import { KpiRangePicker } from "@/components/dashboard/kpi-range-picker";
import { PageHeader } from "@/components/layout/page-header";
import { getDashboardData } from "@/lib/dashboard-data";
import {
  buildSalesSummary,
  loadCatalogCostRows,
  parseSalesWindow,
  SALES_WINDOWS,
  type SalesSummary,
} from "@/lib/sales-data";
import {
  DEFAULT_ORDER_META,
  fetchRecentAndActiveOrders,
  getOrdersMeta,
  getShopifyToken,
} from "@/lib/shopify";
import { formatLE } from "@/lib/costing";
import { cn, formatNumber, pct } from "@/lib/utils";

export const dynamic = "force-dynamic";

function parseMonthKey(raw: string | undefined, fallbackOffset = 0) {
  const now = new Date();
  if (raw && /^\d{4}-\d{1,2}$/.test(raw)) {
    const [y, m] = raw.split("-").map(Number);
    if (!isNaN(y) && m >= 0 && m <= 11) return { year: y, month: m, key: raw };
  }
  const d = new Date(now.getFullYear(), now.getMonth() + fallbackOffset, 1);
  return { year: d.getFullYear(), month: d.getMonth(), key: `${d.getFullYear()}-${d.getMonth()}` };
}

export default async function DashboardHome({
  searchParams,
}: {
  searchParams?: {
    kpiFrom?: string;
    kpiTo?: string;
    kpiMonth?: string;
    days?: string;
  };
}) {
  const now = new Date();
  const defaultKey = `${now.getFullYear()}-${now.getMonth()}`;

  // Support both old single-month (?kpiMonth=) and new range (?kpiFrom=&kpiTo=)
  const rawFrom = searchParams?.kpiFrom ?? searchParams?.kpiMonth;
  const rawTo   = searchParams?.kpiTo   ?? searchParams?.kpiMonth;

  const from = parseMonthKey(rawFrom);
  const to   = parseMonthKey(rawTo);

  // Ensure from <= to
  const fromDate = new Date(from.year, from.month, 1);
  const toDate   = new Date(to.year,   to.month,   1);
  const [kpiStart, kpiEnd] = fromDate <= toDate
    ? [fromDate, new Date(to.year, to.month + 1, 1)]
    : [toDate,   new Date(from.year, from.month + 1, 1)];

  const rangeValue = fromDate <= toDate
    ? { from: from.key, to: to.key }
    : { from: to.key,   to: from.key };

  const days = parseSalesWindow(searchParams?.days);

  const [data, catalog] = await Promise.all([
    getDashboardData(6, undefined, undefined, kpiStart, kpiEnd),
    // Catalog costs are a bonus on this page: never let a BOM walk take the
    // whole dashboard down.
    loadCatalogCostRows().catch(() => ({ rows: [], uncosted: 0 })),
  ]);

  // ── Sales: real Shopify orders joined to ERP BOM cost ─────────────────────
  // Started here, awaited inside its own Suspense boundary below, so a slow
  // Shopify call or a long BOM walk can never hold up the rest of the page.
  const salesPromise = loadSales(days);

  const windowQuery = (d: number) => {
    const params = new URLSearchParams();
    if (searchParams?.kpiFrom) params.set("kpiFrom", searchParams.kpiFrom);
    if (searchParams?.kpiTo) params.set("kpiTo", searchParams.kpiTo);
    if (searchParams?.kpiMonth) params.set("kpiMonth", searchParams.kpiMonth);
    params.set("days", String(d));
    return `/?${params.toString()}`;
  };

  const topProducts = catalog.rows.slice(0, 5);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Welcome back, Ahmed"
        description="Live snapshot of G-Homz sales, production, material consumption and product profitability."
        actions={
          !data.ready && (
            <div className="flex flex-col items-end gap-1">
              <Badge variant="warning" className="gap-1.5">
                <AlertTriangle className="h-3 w-3" /> Demo mode (no DB connected)
              </Badge>
              {data.dbError && (
                <span className="max-w-sm truncate text-right text-[10px] text-destructive" title={data.dbError}>
                  Error: {data.dbError}
                </span>
              )}
            </div>
          )
        }
      />

      {/* ── Money, from Shopify orders ─────────────────────────────────────── */}
      <Suspense fallback={<SalesFallback />}>
        <SalesSection promise={salesPromise} days={days} windowQuery={windowQuery} />
      </Suspense>

      <Separator />

      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          Production and purchases ·{" "}
          <span className="font-medium text-foreground">{data.kpiMonthLabel}</span>
        </p>
        <Suspense>
          <KpiRangePicker value={rangeValue} />
        </Suspense>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard
          index={0}
          label={`Purchases · ${data.kpiMonthLabel}`}
          value={formatLE(data.kpis.materialCostMTD)}
          icon={<ShoppingCart className="h-5 w-5" />}
          hint={`${data.kpis.purchaseCountMTD} purchase order${data.kpis.purchaseCountMTD === 1 ? "" : "s"}`}
        />
        <KpiCard
          index={1}
          label="Open orders"
          value={formatNumber(data.kpis.openOrders)}
          icon={<PackageCheck className="h-5 w-5" />}
          hint="Production tickets and custom orders in progress"
        />
        <KpiCard
          index={2}
          label="Active products"
          value={formatNumber(data.kpis.activeProducts)}
          icon={<Factory className="h-5 w-5" />}
          hint={`${data.kpis.lowStockCount} low-stock alerts`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-start justify-between space-y-0">
            <div className="space-y-1">
              <CardTitle>Production tickets vs material purchases</CardTitle>
              <CardDescription>
                Ticket value (selling price after discount) against what was spent restocking
                materials. Not sales: sales are the tiles above.
              </CardDescription>
            </div>
            <div className="flex gap-2 text-xs">
              <Legend dot="hsl(var(--chart-1))" label="Tickets" />
              <Legend dot="hsl(var(--chart-3))" label="Purchases" />
            </div>
          </CardHeader>
          <CardContent>
            <RevenueChart data={data.revenueByMonth} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Purchase mix</CardTitle>
            <CardDescription>Restocking spend by material kind</CardDescription>
          </CardHeader>
          <CardContent>
            <MaterialMixChart data={data.materialMix} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Most profitable products</CardTitle>
            <CardDescription>
              Retail price against the product&apos;s BOM cost, catalog-wide and at today&apos;s
              cost. Margin is profit / retail.
              {catalog.uncosted > 0
                ? ` ${catalog.uncosted} product${catalog.uncosted === 1 ? "" : "s"} have no cost yet and are not ranked.`
                : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  {/* Retail + Unit cost are reference numbers — hide on
                   *  mobile so Product / Profit / Margin stay fully visible
                   *  without the user having to swipe-scroll the table. */}
                  <TableHead className="hidden text-right sm:table-cell">Retail</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Unit cost</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="text-right">Margin</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {topProducts.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <div className="font-medium">{p.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {p.sku}
                      </div>
                      {/* On mobile, fold Retail + Unit cost into a small
                       *  secondary line under the SKU so the data isn't lost. */}
                      <div className="mt-1 flex gap-3 text-[11px] text-muted-foreground sm:hidden">
                        <span>Retail {formatLE(p.retail)}</span>
                        <span>Cost {formatLE(p.cost ?? 0)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {formatLE(p.retail)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                      {formatLE(p.cost ?? 0)}
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums font-semibold"
                      style={{
                        color: (p.marginPct ?? 0) < 20 ? "#dc2626"
                          : (p.marginPct ?? 0) < 30 ? "#d97706"
                          : "#16a34a",
                      }}
                    >
                      {formatLE(p.profit ?? 0)}
                    </TableCell>
                    <TableCell className="text-right">
                      <span
                        className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold"
                        style={{
                          background: (p.marginPct ?? 0) < 20 ? "#fee2e2"
                            : (p.marginPct ?? 0) < 30 ? "#fef3c7"
                            : "#dcfce7",
                          color: (p.marginPct ?? 0) < 20 ? "#dc2626"
                            : (p.marginPct ?? 0) < 30 ? "#d97706"
                            : "#16a34a",
                        }}
                      >
                        {pct(p.marginPct ?? 0)}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Low stock alerts
            </CardTitle>
            <CardDescription>Items below reorder threshold</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.lowStock.length === 0 ? (
              <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                <PackageCheck className="h-4 w-4" />
                Inventory is healthy across all SKUs.
              </div>
            ) : (
              data.lowStock.map((item) => (
                <div
                  key={`${item.kind}-${item.name}`}
                  className="flex items-center justify-between rounded-xl border p-3"
                >
                  <div>
                    <div className="text-sm font-medium">{item.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {item.kind}
                    </div>
                  </div>
                  <Badge variant="warning">{item.left}</Badge>
                </div>
              ))
            )}
            <Separator />
            <p className="text-xs text-muted-foreground">
              Thresholds: sponges ≤ 3 blocks · fabrics & bulk ≤ reorder level.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Fabric stock on hand</CardTitle>
          <CardDescription>
            Meters available across active collections
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FabricUsageChart data={data.fabricUsage} />
        </CardContent>
      </Card>
    </div>
  );
}

function Legend({ dot, label }: { dot: string; label: string }) {
  return (
    <div className="flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 text-muted-foreground">
      <span
        className="h-2 w-2 rounded-full"
        style={{ background: dot }}
      />
      {label}
    </div>
  );
}

type SalesResult = {
  sales: SalesSummary | null;
  salesError: string | null;
};

/** Shopify orders joined to BOM cost. Never throws: the tiles explain a failure. */
async function loadSales(days: number): Promise<SalesResult> {
  try {
    const connection = await getShopifyToken();
    if (!connection) {
      return {
        sales: null,
        salesError: "Shopify is not connected, so there are no order figures yet.",
      };
    }
    const orders = await fetchRecentAndActiveOrders(days);
    const meta = await getOrdersMeta(orders.map((o) => o.id));
    const sales = await buildSalesSummary(
      orders,
      (o) => meta.get(o.id) ?? DEFAULT_ORDER_META,
      days,
    );
    return { sales, salesError: null };
  } catch (err) {
    return {
      sales: null,
      salesError:
        err instanceof Error
          ? `Orders could not be read from Shopify: ${err.message}`
          : "Orders could not be read from Shopify.",
    };
  }
}

async function SalesSection({
  promise,
  days,
  windowQuery,
}: {
  promise: Promise<SalesResult>;
  days: number;
  windowQuery: (d: number) => string;
}) {
  const { sales, salesError } = await promise;
  const coverage =
    sales && sales.totalUnits > 0 ? sales.costedUnits / sales.totalUnits : 0;
  // A margin built on a handful of costed units is not a margin. Below half the
  // units having a real cost, the tile says so instead of printing a number.
  const marginShown = !!sales && sales.costedUnits > 0 && coverage >= 0.5;
  const excludedNames = (sales?.excludedOrders ?? []).map((o) => o.orderName);
  const unmatchedBySku = new Map<string, { label: string; quantity: number }>();
  for (const u of sales?.unmatched ?? []) {
    const key = u.sku ?? "__no_sku__";
    const cur = unmatchedBySku.get(key) ?? { label: u.sku ?? "no SKU", quantity: 0 };
    cur.quantity += u.quantity;
    unmatchedBySku.set(key, cur);
  }
  const topUnmatched = Array.from(unmatchedBySku.values())
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5);
  return (
    <>
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-semibold tracking-tight">Sales</h2>
            <p className="text-sm text-muted-foreground">
              Shopify orders from the last {days} days, cancelled and refunded excluded, joined
              to the BOM cost of each product.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-input p-1 text-xs">
            {SALES_WINDOWS.map((d) => (
              <Link
                key={d}
                href={windowQuery(d)}
                className={cn(
                  "rounded px-2 py-1 font-medium",
                  d === days
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-secondary",
                )}
              >
                {d}d
              </Link>
            ))}
          </div>
        </div>

        {sales ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiCard
                index={0}
                label="Orders"
                value={formatNumber(sales.orderCount)}
                icon={<ShoppingBag className="h-5 w-5" />}
                hint={`${formatNumber(sales.totalUnits)} units · last ${sales.windowDays} days`}
              />
              <KpiCard
                index={1}
                label="Sold for"
                value={formatLE(sales.soldFor)}
                icon={<Banknote className="h-5 w-5" />}
                hint={`Items after discounts · ${formatLE(sales.collected)} collected`}
              />
              <KpiCard
                index={2}
                label="BOM cost"
                value={formatLE(sales.cost)}
                icon={<Layers className="h-5 w-5" />}
                hint={`Cost known for ${formatNumber(sales.costedUnits)} of ${formatNumber(sales.totalUnits)} units`}
              />
              <KpiCard
                index={3}
                label="Estimated margin"
                value={marginShown ? pct(sales.marginPct) : "—"}
                icon={<TrendingUp className="h-5 w-5" />}
                hint={
                  marginShown
                    ? `${formatLE(sales.margin)} from ${formatLE(sales.marginSoldFor)} of costed lines · before shipping, fees and tax`
                    : `Not shown: cost is known for only ${formatNumber(sales.costedUnits)} of ${formatNumber(sales.totalUnits)} units`
                }
                highlight={
                  marginShown
                    ? sales.marginPct >= 25
                      ? "green"
                      : sales.marginPct >= 15
                        ? "amber"
                        : "red"
                    : undefined
                }
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <KpiCard
                index={4}
                label="Collected"
                value={formatLE(sales.collections.collected)}
                icon={<Banknote className="h-5 w-5" />}
                hint={`of ${formatLE(sales.collections.orderTotal)} owed on these orders, shipping included`}
              />
              <KpiCard
                index={5}
                label="Still to collect"
                value={formatLE(sales.collections.outstanding)}
                icon={<AlertTriangle className="h-5 w-5" />}
                hint={
                  sales.collections.owingOrders.length === 0
                    ? "every order in this window is fully paid"
                    : `on ${formatNumber(sales.collections.owingOrders.length)} orders, ${formatLE(sales.collections.productOutstanding)} of it for the products themselves`
                }
                highlight={sales.collections.outstanding > 0 ? "amber" : "green"}
              />
            </div>

            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">How these numbers are made:</span>{" "}
              orders and money come from Shopify, with the ERP&apos;s own line edits and order
              discount applied. Cost is each product&apos;s current BOM cost × quantity, so it is
              today&apos;s material and labour cost, not the cost on the day of the sale, and it
              excludes shipping, payment fees and Shopify fees. Margin is an estimate:{" "}
              {sales.unmatchedUnits > 0
                ? `${formatNumber(sales.unmatchedUnits)} of ${formatNumber(sales.totalUnits)} units match no ERP product and carry no cost. `
                : "Every unit on these orders matched an ERP product. "}
              Of the matched units, {formatNumber(sales.costedUnits)}{" "}
              {sales.costedUnits === 1 ? "has" : "have"} a real cost and{" "}
              {formatNumber(sales.matchedUnits - sales.costedUnits)} do not
              {sales.uncosted.noBom + sales.uncosted.budget + sales.uncosted.error > 0
                ? ` (${[
                    sales.uncosted.noBom > 0
                      ? `${formatNumber(sales.uncosted.noBom)} with no BOM rows`
                      : null,
                    sales.uncosted.budget > 0
                      ? `${formatNumber(sales.uncosted.budget)} not priced yet`
                      : null,
                    sales.uncosted.error > 0
                      ? `${formatNumber(sales.uncosted.error)} that failed to resolve`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")})`
                : ""}
              .{" "}
              {formatNumber(sales.matchedBySku)} of the matched units came from a SKU and{" "}
              {formatNumber(sales.matchedByName)} from the product name.
              {excludedNames.length > 0 ? (
                <>
                  {" "}
                  The margin counts only lines with a known cost, so{" "}
                  {excludedNames.length === 1
                    ? "1 order is"
                    : `${formatNumber(excludedNames.length)} orders are`}{" "}
                  left out of it: {excludedNames.slice(0, 12).join(", ")}
                  {excludedNames.length > 12 ? ` and ${excludedNames.length - 12} more` : ""}.
                </>
              ) : null}
            </p>

            <Card>
              <CardHeader>
                <CardTitle>Orders still owing</CardTitle>
                <CardDescription>
                  Money not yet collected on the orders in this window. Shopify does not see most of
                  these payments, so what counts as collected is the payment recorded on each order
                  in the ERP.
                </CardDescription>
              </CardHeader>
              <CardContent className="px-0">
                {sales.collections.owingOrders.length === 0 ? (
                  <p className="px-6 pb-4 text-sm text-muted-foreground">
                    Nothing outstanding in this window.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Order</TableHead>
                        <TableHead className="hidden sm:table-cell">Date</TableHead>
                        <TableHead>Payment</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="hidden text-right sm:table-cell">Paid</TableHead>
                        <TableHead className="text-right">Owing</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sales.collections.owingOrders.slice(0, 12).map((o) => (
                        <TableRow key={o.orderName}>
                          <TableCell className="font-medium">{o.orderName}</TableCell>
                          <TableCell className="hidden text-muted-foreground sm:table-cell">
                            {new Date(o.createdAt).toLocaleDateString("en-GB", {
                              day: "2-digit",
                              month: "short",
                            })}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">
                              {o.paymentMode === "DEPOSIT"
                                ? "deposit taken"
                                : o.paymentMode === "UNPAID"
                                  ? "unpaid"
                                  : o.paymentMode === "FULL"
                                    ? "paid"
                                    : "no payment recorded"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatLE(o.orderTotal)}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                            {formatLE(o.paid)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-semibold">
                            {formatLE(o.outstanding)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
                {sales.collections.owingOrders.length > 12 && (
                  <p className="px-6 pt-3 text-xs text-muted-foreground">
                    Showing the 12 largest of{" "}
                    {formatNumber(sales.collections.owingOrders.length)} orders that still owe money.
                  </p>
                )}
                {sales.collections.noPaymentRecord.count > 0 && (
                  <p className="px-6 pt-3 text-xs text-muted-foreground">
                    {formatNumber(sales.collections.noPaymentRecord.count)}{" "}
                    {sales.collections.noPaymentRecord.count === 1 ? "order has" : "orders have"} no
                    payment recorded at all, worth{" "}
                    {formatLE(sales.collections.noPaymentRecord.amount)}. Nobody marked them paid or
                    deposited and Shopify saw no payment either, so they are counted as unpaid here.
                    If the money came in cash, recording it on the order will move it to collected.
                  </p>
                )}
              </CardContent>
            </Card>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Products sold</CardTitle>
                  <CardDescription>
                    Every product sold in this window, with its BOM cost and margin.
                  </CardDescription>
                </CardHeader>
                <CardContent className="px-0">
                  {sales.products.length === 0 ? (
                    <p className="px-6 pb-4 text-sm text-muted-foreground">
                      No order lines in this window matched an ERP product.
                    </p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Product</TableHead>
                          <TableHead className="text-right">Units</TableHead>
                          <TableHead className="text-right">Sold for</TableHead>
                          <TableHead className="hidden text-right sm:table-cell">Cost</TableHead>
                          <TableHead className="text-right">Margin</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sales.products.map((p) => (
                          <TableRow key={p.productId}>
                            <TableCell>
                              <div className="font-medium">{p.name}</div>
                              <div className="text-xs text-muted-foreground">{p.sku}</div>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatNumber(p.units)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatLE(p.soldFor)}
                            </TableCell>
                            <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                              {p.costKnown
                                ? formatLE(p.cost)
                                : p.costReason === "no-bom"
                                  ? "no BOM cost"
                                  : "not priced yet"}
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="tabular-nums font-semibold">
                                {p.costKnown ? pct(p.marginPct) : "—"}
                              </span>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    Not matched to a product
                  </CardTitle>
                  <CardDescription>
                    Lines whose SKU is missing or unknown to the ERP. Their revenue is counted;
                    their cost is not.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {topUnmatched.length > 0 && (
                    <div className="rounded-xl border border-dashed p-2.5">
                      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Most units without a match
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {topUnmatched.map((s) => (
                          <Badge key={s.label} variant="warning">
                            {s.label} ×{s.quantity}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                  {sales.unmatched.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                      <PackageCheck className="h-4 w-4" />
                      Every line on these orders matched a product.
                    </div>
                  ) : (
                    <>
                      {sales.unmatched.slice(0, 8).map((u, i) => (
                        <div
                          key={`${u.orderName}-${u.sku ?? u.title}-${i}`}
                          className="flex items-start justify-between gap-2 rounded-xl border p-2.5 text-sm"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{u.title}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {u.sku ? `SKU ${u.sku}` : "no SKU"} · {u.orderName}
                            </div>
                            {u.guess ? (
                              <div className="truncate text-xs text-amber-600 dark:text-amber-400">
                                looks like {u.guess.name} ({u.guess.sku})
                              </div>
                            ) : (
                              <div className="truncate text-xs text-muted-foreground">
                                no ERP product looks like this
                              </div>
                            )}
                            <div className="truncate text-xs text-muted-foreground">
                              {u.variantTitle ? `variant: ${u.variantTitle}` : "no variant text"}
                            </div>
                          </div>
                          <Badge variant="warning">×{u.quantity}</Badge>
                        </div>
                      ))}
                      {sales.unmatched.length > 8 && (
                        <p className="text-xs text-muted-foreground">
                          +{sales.unmatched.length - 8} more unmatched line
                          {sales.unmatched.length - 8 === 1 ? "" : "s"}
                        </p>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          </>
        ) : (
          <Card>
            <CardContent className="px-6 py-6 text-sm text-muted-foreground">
              {salesError ?? "No order figures available."}
            </CardContent>
          </Card>
        )}
      </section>
    </>
  );
}

function SalesFallback() {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-display text-lg font-semibold tracking-tight">Sales</h2>
        <p className="text-sm text-muted-foreground">
          Reading Shopify orders and the BOM cost of each product...
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i}>
            <CardContent className="px-6 py-6 text-sm text-muted-foreground">
              Loading...
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}
