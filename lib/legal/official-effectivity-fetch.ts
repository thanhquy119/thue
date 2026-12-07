import { unstable_cache } from "next/cache";
import {
  inactiveLegalStatus,
  knownInactiveLegalNumber,
  legalStatusOnDate,
  type OfficialEffectivity,
} from "./legal-effectivity.ts";
import { parseOfficialEffectivityPage, parseRegistryExactRecord, registryDetailUrl, registryResultUrls, REGISTRY_ORIGINS } from "./official-effectivity-pages.ts";
import type { DocumentDetail, SearchCandidate } from "./types.ts";

const TIMEOUT_MS = 3_000;

function allowedMetadataPage(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (
      (url.hostname === "congbao.chinhphu.vn" && url.pathname.startsWith("/van-ban/")) ||
      (url.hostname === "vanban.chinhphu.vn" && url.searchParams.has("docid"))
    );
  } catch {
    return false;
  }
}

async function fetchMetadataPage(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "text/html", "accept-language": "vi-VN,vi;q=0.9" },
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("html")) return "";
  const html = await response.text();
  return html.length <= 2_500_000 ? html : "";
}

async function readRegistryRecords(number: string) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const query = new URLSearchParams({ type: "0", s: "0", SearchIn: "Title,Title1", Keyword: number });
  const matches = (await Promise.all(REGISTRY_ORIGINS.map(async (origin) => {
    const html = await fetchMetadataPage(`${origin}/pages/vbpq-timkiem.aspx?${query}`, signal).catch(() => "");
    const urls = registryResultUrls(html, number, origin);
    return Promise.all(urls.map((url) => fetchMetadataPage(url, signal)
      .then((page) => parseRegistryExactRecord(page, number, url)).catch(() => null)));
  }))).flat();
  return matches.filter((record) => record != null);
}

async function readOfficialPage(number: string, url: string) {
  if (!allowedMetadataPage(url) && !registryDetailUrl(url)) return null;
  const html = await fetchMetadataPage(url, AbortSignal.timeout(TIMEOUT_MS));
  return parseOfficialEffectivityPage(html, number, url);
}

const CACHE_OPTIONS = { revalidate: 300, tags: ["official-legal-effectivity"] };
const cachedRegistry = unstable_cache(readRegistryRecords, ["tax-registry-record-v2"], CACHE_OPTIONS);

export async function findOfficialRegistryRecords(number: string) {
  if (!/^\d{1,7}(?:\.\d+)?\/(?:\d{4}\/)?[A-ZĐ][A-ZĐ0-9-]{1,50}$/iu.test(number.replace(/\s+/g, ""))) return [];
  return cachedRegistry(number).catch((error: unknown) =>
    missingCache(error) ? readRegistryRecords(number).catch(() => []) : []);
}
const cachedPage = unstable_cache(readOfficialPage, ["tax-page-effectivity-v1"], CACHE_OPTIONS);

export async function readEffectivity(number: string, url = "") {
  if (!/^\d{1,7}(?:\.\d+)?\/(?:\d{4}\/)?[A-ZĐ][A-ZĐ0-9-]{1,50}$/iu.test(number.replace(/\s+/g, ""))) return null;
  const registryUrl = registryDetailUrl(url);
  const lookupNumber = number.replace(/\s+/g, "").toLocaleUpperCase("vi");
  const pageUrl = registryUrl ?? url;
  const page = (allowedMetadataPage(pageUrl) || registryUrl)
    ? cachedPage(lookupNumber, pageUrl).catch((error: unknown) =>
      missingCache(error) ? readOfficialPage(lookupNumber, pageUrl).catch(() => null) : null)
    : null;
  const registry = findOfficialRegistryRecords(lookupNumber).then((records) => records.map((record) => record.effectivity));
  const [pageStatus, registryStatuses] = await Promise.all([page, registry]);
  const reads = [pageStatus, ...registryStatuses].filter((status) => status && (status.status !== "unknown" || status.endDate));
  return reads.find((entry) => entry && inactiveLegalStatus(legalStatusOnDate(entry))) ??
    reads.find((entry) => entry?.status === "partially_effective") ?? reads[1] ?? reads[0] ?? null;
}

function missingCache(error: unknown) {
  return error instanceof Error && /incrementalcache\s+missing|incremental cache missing/iu.test(error.message);
}

export async function checkDocumentEffectivity(document: DocumentDetail, officialPage = document.source_url) {
  if (knownInactiveLegalNumber(document.number)) return { ...document, status: "expired" as const };
  if (inactiveLegalStatus(document.status) || document.status_source_url) return document;
  const verified = await readEffectivity(document.number, officialPage);
  if (!verified) return { ...document, status: legalStatusOnDate({ status: document.status, effectiveDate: document.effective_date, endDate: null }) };
  return {
    ...document,
    effective_date: verified.effectiveDate ?? document.effective_date,
    status: legalStatusOnDate(verified),
    status_source_url: verified.sourceUrl,
  };
}

export async function checkCandidateEffectivity(candidate: SearchCandidate) {
  if (knownInactiveLegalNumber(candidate.number)) return { ...candidate, status: "expired" as const };
  if (candidate.status_source_url || inactiveLegalStatus(candidate.status)) return candidate;
  const verified = await readEffectivity(candidate.number, candidate.action_url || candidate.source_url);
  if (!verified) return candidate;
  return { ...candidate, status: legalStatusOnDate(verified), status_source_url: verified.sourceUrl };
}
