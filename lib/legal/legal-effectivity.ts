import { parseOfficialDate } from "./official-document-metadata.ts";
import type { EffectiveStatus } from "./types.ts";

export type OfficialEffectivity = {
  status: EffectiveStatus;
  effectiveDate: string | null;
  endDate: string | null;
  sourceUrl?: string;
};

export function vietnamLegalDate(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(now);
}

export function legalIdentifier(value: string) {
  return value.toUpperCase().replace(/Đ/g, "D").replace(/\s+/g, "");
}

export function inactiveLegalStatus(status?: EffectiveStatus) {
  return status === "expired" || status === "repealed" || status === "suspended";
}

export function legalStatusOnDate(
  { status, effectiveDate, endDate }: OfficialEffectivity,
  day = vietnamLegalDate(),
): EffectiveStatus {
  if (endDate && day >= endDate) return "expired";
  if (inactiveLegalStatus(status)) return status;
  if (effectiveDate && day < effectiveDate) return "upcoming";
  if (status === "upcoming" && effectiveDate) return "unknown";
  return status;
}

export function officialEffectivityFromFields(raw: string, sourceUrl?: string): OfficialEffectivity {
  const text = raw.replace(/\s+/gu, " ").trim();
  const statusText = text.match(
    /(?:^|\|)\s*(?:Tình trạng\s+(?:hiệu lực|hiệu lực thi hành)|Hiệu lực)\s*:?\s*(?:\|\s*)?([^|]{1,100})/giu,
  ) ?? [];
  let status: EffectiveStatus = "unknown";
  for (const value of statusText) {
    if (/hết hiệu lực một phần|hết hiệu lực 1 phần|ngưng hiệu lực một phần/iu.test(value)) status = "partially_effective";
    else if (/hết hiệu lực toàn bộ/iu.test(value)) return datedEffectivity("expired");
    else if (/đã bị bãi bỏ|bị bãi bỏ toàn bộ/iu.test(value)) return datedEffectivity("repealed");
    else if (/(?:tạm )?ngưng hiệu lực|đình chỉ thi hành/iu.test(value)) return datedEffectivity("suspended");
    else if (/chưa có hiệu lực|chưa hiệu lực/iu.test(value)) status = "upcoming";
    else if (/còn hiệu lực|đang có hiệu lực/iu.test(value) && status === "unknown") status = "effective";
  }
  return datedEffectivity(status);

  function datedEffectivity(value: EffectiveStatus): OfficialEffectivity {
    const date = (label: RegExp) => {
      const field = text.match(new RegExp(`(?:^|\\|)\\s*(?:${label.source})\\s*:?\\s*(?:\\|\\s*)?([^|]{1,90})`, "iu"));
      return parseOfficialDate(field?.[1] ?? "");
    };
    return {
      status: value,
      effectiveDate: date(/Ngày có hiệu lực|Ngày hiệu lực|Ngày bắt đầu hiệu lực/iu),
      endDate: value === "partially_effective" ? date(/Ngày hết hiệu lực toàn bộ/iu) : date(/Ngày hết hiệu lực(?: toàn bộ)?/iu),
      sourceUrl,
    };
  }
}

// Expiration dates confirmed in published replacement provisions and Ministry of Finance records.
const PUBLISHED_EXPIRATIONS: Readonly<Record<string, string>> = {
  "78/2006/QH11": "2020-07-01",
  "21/2012/QH13": "2020-07-01",
  "94/2019/QH14": "2023-07-01",
  // Article 18 of 48/2024/QH15 and Articles 52–53 of 108/2025/QH15.
  "13/2008/QH12": "2025-07-01",
  "38/2019/QH14": "2026-07-01",
  // Clause 1, Article 38 of Circular 90/2026/TT-BTC.
  "86/2024/TT-BTC": "2026-07-01",
};

export function knownInactiveLegalNumber(number: string, day = vietnamLegalDate()) {
  const key = legalIdentifier(number);
  const endDate = PUBLISHED_EXPIRATIONS[key];
  // Preserves the previously reviewed exclusion used for searches of circular 89.
  return key === "89/2017/TT-BTC" || Boolean(endDate && day >= endDate);
}
