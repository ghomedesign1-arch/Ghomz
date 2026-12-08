import "server-only";
import { HttpError } from "@/lib/rbac";
import { API_VERSION, getShopifyToken } from "@/lib/shopify";

/** Read-only helpers for Shopify products (GraphQL Admin API). */

/** Uses the same saved store connection as the Shopify orders page. */
export async function shopifyClient() {
  const conn = await getShopifyToken();
  if (!conn) throw new HttpError(503, "Shopify is not connected. Connect it from Settings first.");
  return async (query: string, variables: Record<string, unknown>) => {
    const res = await fetch(`https://${conn.shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": conn.token },
      body: JSON.stringify({ query, variables }),
    });
    const result = await res.json().catch(() => null);
    if (!res.ok || !result || result.errors?.length || !result.data) {
      const msg = result?.errors?.[0]?.message ?? `HTTP ${res.status}`;
      throw new HttpError(502, `Shopify request failed: ${msg}`);
    }
    return result.data;
  };
}

export interface ShopifyProductHit {
  id: string;
  title: string;
  variantsCount: number;
}

export interface ShopifyVariantRow {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  options: string[];
}

const SEARCH = `query Search($q: String!) {
  products(first: 15, query: $q) {
    nodes { id title variantsCount { count } }
  }
}`;

const VARIANTS = `query Variants($id: ID!) {
  product(id: $id) {
    id title
    variants(first: 250) {
      nodes { id title sku price compareAtPrice selectedOptions { value } }
    }
  }
}`;

export async function searchShopifyProducts(q: string): Promise<ShopifyProductHit[]> {
  const client = await shopifyClient();
  const data = await client(SEARCH, { q: q.trim() ? `title:*${q.trim()}*` : "" });
  return (data.products?.nodes ?? []).map(
    (n: { id: string; title: string; variantsCount?: { count: number } }) => ({
      id: n.id,
      title: n.title,
      variantsCount: n.variantsCount?.count ?? 0,
    }),
  );
}

export async function getShopifyProduct(
  id: string,
): Promise<{ id: string; title: string; variants: ShopifyVariantRow[] } | null> {
  const client = await shopifyClient();
  const data = await client(VARIANTS, { id });
  const p = data.product;
  if (!p) return null;
  return {
    id: p.id,
    title: p.title,
    variants: (p.variants?.nodes ?? []).map(
      (v: {
        id: string;
        title: string;
        sku: string | null;
        price: string;
        compareAtPrice?: string | null;
        selectedOptions?: { value: string }[];
      }) => ({
        id: v.id,
        title: v.title,
        sku: v.sku?.trim() || null,
        price: v.price,
        compareAtPrice: v.compareAtPrice ?? null,
        options: (v.selectedOptions ?? []).map((o) => o.value),
      }),
    ),
  };
}

// ---------------------------------------------------------------------------
// Colour availability: mark every variant of one colour sold out / available
// without deleting it, so its photos and prices stay on the product.
// ---------------------------------------------------------------------------

export const COLOUR_SCOPES = ["write_products", "read_inventory", "write_inventory"];

const SCOPES_QUERY = `query { currentAppInstallation { accessScopes { handle } } }`;

const STOCK_QUERY = `query Stock($id: ID!) {
  product(id: $id) {
    id
    variants(first: 250) {
      nodes {
        id
        inventoryPolicy
        selectedOptions { name value }
        inventoryItem {
          id
          tracked
          inventoryLevels(first: 10) {
            nodes { location { id } quantities(names: ["available"]) { quantity } }
          }
        }
      }
    }
  }
}`;

const BULK_UPDATE = `mutation Avail($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
    userErrors { field message }
  }
}`;

const ADJUST = `mutation Zero($input: InventoryAdjustQuantitiesInput!) {
  inventoryAdjustQuantities(input: $input) { userErrors { field message } }
}`;

interface StockVariant {
  id: string;
  inventoryPolicy: "DENY" | "CONTINUE";
  selectedOptions: { name: string; value: string }[];
  inventoryItem: {
    id: string;
    tracked: boolean;
    inventoryLevels: {
      nodes: { location: { id: string }; quantities: { quantity: number }[] }[];
    };
  };
}

export interface ColourStatus {
  name: string;
  variants: number;
  sellable: number;
}

const SIZE_RE = /(^|\s)W\s*\d{2,3}|\d{2,3}\s*[x×]\s*\d{2,3}/i;
const MATTRESS_RE = /^(with|without)(\s+matt?ress)?$/i;

/** Which option (by name) holds the colour. */
function colourOption(variants: StockVariant[]): string | null {
  const names = Array.from(new Set(variants.flatMap((v) => v.selectedOptions.map((o) => o.name))));
  const byName = names.find((n) => /colou?r|لون/i.test(n));
  if (byName) return byName;
  return (
    names.find((n) =>
      variants.every((v) => {
        const val = v.selectedOptions.find((o) => o.name === n)?.value ?? "";
        return !SIZE_RE.test(val) && !MATTRESS_RE.test(val.trim());
      }),
    ) ?? null
  );
}

const available = (v: StockVariant) =>
  v.inventoryItem.inventoryLevels.nodes.reduce((s, l) => s + (l.quantities[0]?.quantity ?? 0), 0);

const sellable = (v: StockVariant) =>
  !v.inventoryItem.tracked || v.inventoryPolicy === "CONTINUE" || available(v) > 0;

/** Scopes this connection is missing for the colour feature. */
export async function missingColourScopes(): Promise<string[]> {
  const client = await shopifyClient();
  const data = await client(SCOPES_QUERY, {});
  const have = new Set(
    (data.currentAppInstallation?.accessScopes ?? []).map((s: { handle: string }) => s.handle),
  );
  return COLOUR_SCOPES.filter((s) => !have.has(s));
}

async function loadStock(productId: string) {
  const client = await shopifyClient();
  const data = await client(STOCK_QUERY, { id: productId });
  if (!data.product) throw new HttpError(404, "Shopify product not found");
  const variants = data.product.variants.nodes as StockVariant[];
  const option = colourOption(variants);
  if (!option) throw new HttpError(422, "Couldn't find the colour option on this Shopify product");
  const colourOf = (v: StockVariant) => v.selectedOptions.find((o) => o.name === option)?.value ?? "—";
  return { client, variants, colourOf };
}

export async function getColourStatus(productId: string): Promise<ColourStatus[]> {
  const { variants, colourOf } = await loadStock(productId);
  const map = new Map<string, ColourStatus>();
  for (const v of variants) {
    const name = colourOf(v);
    const row = map.get(name) ?? { name, variants: 0, sellable: 0 };
    row.variants++;
    if (sellable(v)) row.sellable++;
    map.set(name, row);
  }
  return Array.from(map.values());
}

/**
 * Sold out: track stock, stop selling at 0 and zero any positive stock.
 * Available: keep selling when out of stock (made to order).
 */
export async function setColourAvailability(
  productId: string,
  colour: string,
  makeAvailable: boolean,
): Promise<ColourStatus[]> {
  const { client, variants, colourOf } = await loadStock(productId);
  const targets = variants.filter((v) => colourOf(v) === colour);
  if (targets.length === 0) throw new HttpError(404, `Colour "${colour}" not found`);

  const res = await client(BULK_UPDATE, {
    productId,
    variants: targets.map((v) =>
      makeAvailable
        ? { id: v.id, inventoryPolicy: "CONTINUE" }
        : { id: v.id, inventoryPolicy: "DENY", inventoryItem: { tracked: true } },
    ),
  });
  const errs = res.productVariantsBulkUpdate?.userErrors ?? [];
  if (errs.length) throw new HttpError(422, `Shopify: ${errs[0].message}`);

  if (!makeAvailable) {
    const changes = targets.flatMap((v) =>
      v.inventoryItem.inventoryLevels.nodes
        .map((l) => ({ q: l.quantities[0]?.quantity ?? 0, locationId: l.location.id }))
        .filter((l) => l.q > 0)
        .map((l) => ({ delta: -l.q, inventoryItemId: v.inventoryItem.id, locationId: l.locationId })),
    );
    if (changes.length) {
      const adj = await client(ADJUST, {
        input: { name: "available", reason: "correction", changes },
      });
      const e2 = adj.inventoryAdjustQuantities?.userErrors ?? [];
      if (e2.length) throw new HttpError(422, `Shopify stock: ${e2[0].message}`);
    }
  }
  return getColourStatus(productId);
}

const PRICE_UPDATE = `mutation Prices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
    productVariants { id price }
    userErrors { field message }
  }
}`;

/** Sets variant prices on one Shopify product; returns the prices Shopify saved. */
export async function updateVariantPrices(
  productId: string,
  prices: { id: string; price: string }[],
): Promise<Map<string, string>> {
  const client = await shopifyClient();
  const data = await client(PRICE_UPDATE, { productId, variants: prices });
  const errs = data.productVariantsBulkUpdate?.userErrors ?? [];
  if (errs.length) throw new HttpError(422, `Shopify: ${errs[0].message}`);
  return new Map(
    (data.productVariantsBulkUpdate?.productVariants ?? []).map((v: { id: string; price: string }) => [v.id, v.price]),
  );
}

const SKU_UPDATE = `mutation Skus($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
    productVariants { id sku }
    userErrors { field message }
  }
}`;

/** Sets variant SKUs on one Shopify product; returns the SKUs Shopify saved. */
export async function updateVariantSkus(
  productId: string,
  skus: { id: string; sku: string }[],
): Promise<Map<string, string>> {
  const client = await shopifyClient();
  const data = await client(SKU_UPDATE, {
    productId,
    variants: skus.map((v) => ({ id: v.id, inventoryItem: { sku: v.sku } })),
  });
  const errs = data.productVariantsBulkUpdate?.userErrors ?? [];
  if (errs.length) throw new HttpError(422, `Shopify: ${errs[0].message}`);
  return new Map(
    (data.productVariantsBulkUpdate?.productVariants ?? []).map((v: { id: string; sku: string | null }) => [v.id, v.sku ?? ""]),
  );
}

const IMAGE_QUERY = `query Img($id: ID!) { product(id: $id) { featuredImage { url } } }`;

/** The product's main image URL on Shopify's CDN, if any. */
export async function getShopifyProductImage(id: string): Promise<string | null> {
  const client = await shopifyClient();
  const data = await client(IMAGE_QUERY, { id });
  return data.product?.featuredImage?.url ?? null;
}
