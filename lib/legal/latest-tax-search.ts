import { readFastTaxDiscoveryIndex } from "./fast-tax-discovery-store.ts";
import { unstable_cache } from "next/cache";
import { discoverBroadTaxDocuments } from "./recent-tax-discovery.ts";
import { inactiveLegalStatus, knownInactiveLegalNumber, legalIdentifier, vietnamLegalDate } from "./legal-effectivity.ts";
import { checkCandidateEffectivity } from "./official-effectivity-fetch.ts";
import { normalizeLegalQuery } from "./query.ts";
import type { SearchCandidate, TaxSearchResponse } from "./types.ts";

const recentDocuments = unstable_cache(discoverBroadTaxDocuments, ["tax-recent-publications-v1"], {
  revalidate: 120,
  tags: ["tax-recent-publications"],
});

export function isLatestTaxSearch(query: string) {
  return /^(?:(?:tim|tra cuu|xem) )?(?:van ban (?:phap luat )?(?:ve )?thue|van ban phap luat ve thue) (?:moi nhat|moi ban hanh|gan day)$/u
    .test(normalizeLegalQuery(query));
}

export async function latestTaxSearchResponse(query: string): Promise<TaxSearchResponse> {
  const today = vietnamLegalDate();
  const [fresh, previous] = await Promise.all([
    recentDocuments().catch(() => []),
    readFastTaxDiscoveryIndex().catch(() => null),
  ]);
  const indexed = Object.values(previous?.candidates ?? {});
  const unique = new Map([...indexed, ...fresh].map((document) => [legalIdentifier(document.number), document]));
  const documents = [...unique.values()].filter((document) =>
    document.issuedDate && document.issuedDate <= today && !knownInactiveLegalNumber(document.number),
  ).sort((left, right) => (right.issuedDate ?? "").localeCompare(left.issuedDate ?? ""));
  const candidates = await Promise.all(documents.slice(0, 12).map((document) => checkCandidateEffectivity({
    id: `latest-${document.number}`,
    number: document.number,
    title: document.title,
    type: document.type,
    issuer: document.issuer,
    issued_date: document.issuedDate,
    status: document.effectiveDate && document.effectiveDate > today ? "upcoming" : undefined,
    source_label: document.sourceLabel,
    source_url: document.officialPageUrl || document.sourceUrl,
    action_url: document.officialPageUrl || document.sourceUrl,
  } satisfies SearchCandidate)));
  const visible = candidates.filter((candidate) => !inactiveLegalStatus(candidate.status));
  return {
    query_normalized: normalizeLegalQuery(query),
    query_kind: "document",
    direct_answer: visible.length ? "Văn bản thuế mới nhất đã tìm thấy, xếp theo ngày ban hành." : "Chưa lấy được danh sách văn bản thuế mới từ các nguồn đang truy cập.",
    document: null,
    candidates: visible,
    warnings: !fresh.length && visible.length ? ["Nguồn trực tuyến đang phản hồi chậm. Danh sách hiện lấy từ lần phát hiện văn bản gần nhất."] : [],
    confidence: visible.length ? 0.85 : 0.25,
    retrieved_at: new Date().toISOString(),
  };
}
