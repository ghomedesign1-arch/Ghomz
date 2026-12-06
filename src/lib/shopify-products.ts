import "server-only";
import { HttpError } from "@/lib/rbac";
import { API_VERSION, getShopifyToken } from "@/lib/shopify";

/** Read-only helpers for Shopify products (GraphQL Admin API). */

/** Uses the same saved store connection as the Shopify orders page. */
async function shopifyClient() {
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
      nodes { id title sku price selectedOptions { value } }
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
        selectedOptions?: { value: string }[];
      }) => ({
        id: v.id,
        title: v.title,
        sku: v.sku?.trim() || null,
        price: v.price,
        options: (v.selectedOptions ?? []).map((o) => o.value),
      }),
    ),
  };
}
