import { inactiveLegalStatus, vietnamLegalDate } from "./legal-effectivity.ts";
import type { TaxSearchResponse } from "./types.ts";

const SEARCH_CACHE_AGE_MS = 90_000;

export function canCacheSearchResult(response: TaxSearchResponse, now = new Date()) {
  const document = response.document;
  if (response.query_kind !== "document" || !document?.official_text.trim() || inactiveLegalStatus(document.status)) return false;
  const retrieved = new Date(response.retrieved_at);
  const age = now.getTime() - retrieved.getTime();
  return age >= 0 && age < SEARCH_CACHE_AGE_MS && vietnamLegalDate(retrieved) === vietnamLegalDate(now);
}
