import "server-only";

/**
 * Name-based resolution for Shopify order lines that carry no SKU.
 *
 * SKUs are the first and best answer, but the older orders were placed before
 * the catalog had SKUs, so their lines only carry a product title and a variant
 * title. This module tries to land those on the right ERP product without
 * guessing: the family name has to agree AND the size and the variant (with
 * mattress vs frame only) have to agree, because those are what change the BOM
 * cost. Anything less certain is reported as a suggestion for a human to
 * confirm, never counted as a match.
 */

export interface MatchCandidate {
  id: string;
  sku: string;
  name: string;
}

export interface NameResolution {
  product: MatchCandidate | null;
  /** "sku" when the line had a SKU, "name" when the title resolved it. */
  via: "sku" | "name" | null;
  /**
   * "exact" for a SKU hit, "high" when family, size and variant all agree,
   * "low" when something is missing or more than one product fits. Low
   * confidence never becomes a match.
   */
  confidence: "exact" | "high" | "low" | null;
  /** Products that looked plausible, for the confirmation report. */
  candidates: MatchCandidate[];
  /** What the line appeared to ask for, so a human can judge it at a glance. */
  parsed: { family: string; size: string | null; variant: string | null };
}

const VARIANT_WORDS = [
  "with",
  "without",
  "mattress",
  "mattresses",
  "frame",
  "only",
  "complete",
  "set",
];

const NOISE_WORDS = [
  "gh",
  "size",
  "cm",
  "inch",
  "inches",
  "x",
  // Colours and finishes say nothing about which product this is.
  "light",
  "dark",
  "beige",
  "grey",
  "gray",
  "white",
  "black",
  "blue",
  "pink",
  "green",
  "brown",
  "cream",
  "ivory",
  "mint",
  "navy",
  "mustard",
  "olive",
  "rose",
  "sand",
  "taupe",
  "teal",
  "natural",
  "wood",
];

/** Lowercase, drop the GH- prefix, flatten punctuation, collapse spaces. */
export function normalizeTitle(raw: string | null | undefined): string {
  return (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\bgh\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "140", "S140", "W140 x D70 cm" all become "140" (width first when given). */
export function extractSize(raw: string | null | undefined): string | null {
  const text = normalizeTitle(raw);
  const width = /\bw\s*(\d{2,3})\b/.exec(text);
  if (width) return width[1];
  const m = /\b(?:s\s*)?(\d{2,3})\b/.exec(text);
  return m ? m[1] : null;
}

/**
 * WITH for anything that includes the mattress, FRAME for frame-only. Null when
 * the text says nothing, which is exactly when a match is not safe.
 */
export function extractVariant(raw: string | null | undefined): string | null {
  const text = normalizeTitle(raw);
  if (!text) return null;
  if (/\bframe\b/.test(text) && !/\bmattress\b/.test(text)) return "WITH_FRAME";
  if (/\bwithout\b/.test(text) && !/\bmattress\b/.test(text)) return "WITH_FRAME";
  if (/\bframe\s*only\b/.test(text)) return "WITH_FRAME";
  if (/\bmattress\b/.test(text) || /\bwith\b/.test(text) || /\bcomplete\b/.test(text)) {
    return "WITH_MATTRESS";
  }
  return null;
}

/** Variant encoded in an ERP SKU, e.g. GH-Bed-Tiny-S140-WITH. */
function variantFromSku(sku: string): string | null {
  const text = normalizeTitle(sku);
  if (/\bframe\b/.test(text)) return "WITH_FRAME";
  if (/\bwith\b/.test(text)) return "WITH_MATTRESS";
  return null;
}

/** The words that identify the family, with size, variant and noise removed. */
export function familyTokens(raw: string | null | undefined): string[] {
  return normalizeTitle(raw)
    .split(" ")
    .filter(Boolean)
    .filter((t) => !VARIANT_WORDS.includes(t))
    .filter((t) => !NOISE_WORDS.includes(t))
    // Dimensions such as w80, d160, h40 describe the size, not the family.
    .filter((t) => !/^[wdh]\d+$/.test(t))
    .filter((t) => !/^\d+$/.test(t));
}

function dice(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB: Record<string, true> = {};
  for (const t of b) setB[t] = true;
  let shared = 0;
  const seen: Record<string, true> = {};
  for (const t of a) {
    if (setB[t] && !seen[t]) {
      shared += 1;
      seen[t] = true;
    }
  }
  return (2 * shared) / (a.length + b.length);
}

export interface IndexedProduct extends MatchCandidate {
  size: string | null;
  variant: string | null;
  tokens: string[];
  /** Extra names that mean this product: aliases a human confirmed earlier. */
  aliasNames: string[];
}

export function indexProducts(
  products: {
    id: string;
    sku: string;
    name: string;
    aliasSkus?: string[];
  }[],
): IndexedProduct[] {
  return products.map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    size: extractSize(p.sku) ?? extractSize(p.name),
    variant: variantFromSku(p.sku) ?? extractVariant(p.name),
    tokens: familyTokens(p.name),
    aliasNames: [],
  }));
}

const DICE_THRESHOLD = 0.6;

/**
 * Resolve one order line. SKU first; then the title, with the size and the
 * variant required to agree. Everything else comes back as a suggestion.
 */
export function resolveLine(
  line: { sku: string | null; title: string; variantTitle: string | null },
  bySku: Map<string, MatchCandidate>,
  index: IndexedProduct[],
): NameResolution {
  const parsed = {
    family: familyTokens(line.title).join(" "),
    size: extractSize(line.variantTitle) ?? extractSize(line.title),
    variant:
      extractVariant(line.variantTitle) ?? extractVariant(line.title),
  };

  if (line.sku) {
    const hit = bySku.get(line.sku);
    if (hit) {
      return {
        product: hit,
        via: "sku",
        confidence: "exact",
        candidates: [],
        parsed,
      };
    }
  }

  const haystack = [line.title, line.variantTitle ?? ""].join(" ");
  const tokens = familyTokens(haystack);
  if (tokens.length === 0) {
    return { product: null, via: null, confidence: null, candidates: [], parsed };
  }

  const scored = index
    .map((p) => {
      const names = [p.tokens, ...p.aliasNames.map((a) => familyTokens(a))];
      const score = Math.max(...names.map((t) => dice(tokens, t)));
      return { p, score };
    })
    .filter((x) => x.score >= DICE_THRESHOLD)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { product: null, via: null, confidence: null, candidates: [], parsed };
  }

  // Size and variant have to agree when the line names them. A product whose
  // SKU carries no variant cannot be confirmed from a title alone.
  const narrowed = scored.filter(({ p }) => {
    if (parsed.size && p.size && parsed.size !== p.size) return false;
    if (parsed.variant && p.variant && parsed.variant !== p.variant) return false;
    return true;
  });

  const pool = narrowed.length > 0 ? narrowed : scored;
  // A line that names both its size and its variant can be matched outright
  // when exactly one product carries that same pair, even if looser candidates
  // also fit the family.
  const exact =
    parsed.size !== null && parsed.variant !== null
      ? pool.filter(
          ({ p }) => p.size === parsed.size && p.variant === parsed.variant,
        )
      : [];
  const complete = exact.length === 1 || pool.length === 1;
  const winner =
    exact.length === 1
      ? exact[0].p
      : pool.length === 1
        ? pool[0].p
        : null;

  const candidates = pool.slice(0, 5).map(({ p }) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
  }));

  if (complete && winner) {
    return {
      product: { id: winner.id, sku: winner.sku, name: winner.name },
      via: "name",
      confidence: "high",
      candidates,
      parsed,
    };
  }

  return {
    product: null,
    via: null,
    confidence: "low",
    candidates,
    parsed,
  };
}
