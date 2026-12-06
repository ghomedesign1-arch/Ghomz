import "server-only";
import { shopifyClient } from "@/lib/shopify-price";

/** Read-only helpers for Shopify products (GraphQL Admin API). */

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
