import { normalizeDocumentNumber, type DurableLegalSource } from "./durable-ingestion-types.ts";

const GAZETTE_DOWNLOAD = "https://g7.cdnchinhphu.vn/api/download/stream";

function download(id: string, filename: string) {
  return `${GAZETTE_DOWNLOAD}?${new URLSearchParams({ Url: id, file_name: filename })}`;
}

const reviewedPublications: DurableLegalSource[] = [
  {
    number: "109/2026/TT-BTC",
    title: "Quy định quản lý hoạt động kinh doanh dịch vụ làm thủ tục về thuế",
    type: "Thông tư",
    issuer: "Bộ Tài chính",
    issuedDate: "2026-07-24",
    effectiveDate: "2026-07-24",
    officialPageUrl: "https://congbao.chinhphu.vn/van-ban/thong-tu-so-109-2026-tt-btc-470212/67567.htm",
    sourceUrl: download("tm-8mq6BhNw0NbrKRhTDAaHMpvrqWaeHuYm7lW3HNfzTzww8Myg35dDL_fJB4izw3H79ZzmZhyvEebElL4Bx0gLA58flYR0XK4VJer_rAYUO-aOO2teIrH5GCEInsYNRCBCROuYd6OTIkxl3aMZEtQ~~", "2026_469_109/2026/TT-BTC.docx"),
    sourceLabel: "Công báo điện tử Chính phủ",
  },
  {
    number: "109/2026/TT-BTC",
    title: "Quy định quản lý hoạt động kinh doanh dịch vụ làm thủ tục về thuế",
    type: "Thông tư",
    issuer: "Bộ Tài chính",
    issuedDate: "2026-07-24",
    effectiveDate: "2026-07-24",
    officialPageUrl: "https://congbao.chinhphu.vn/van-ban/thong-tu-so-109-2026-tt-btc-470212/67567.htm",
    sourceUrl: download("tm-8mq6BhNw0NbrKRhTDAaHMpvrqWaeHuYm7lW3HNfzTzww8Myg35dDL_fJB4izw3H79ZzmZhyvEebElL4Bx0rtvFG_J-Sqw6NOV6IY5ZL5XDJSw_iwjHicmlKiutAOZ5DD1BEFbaCDvNvqLYOUALg~~", "2026_469_109/2026/TT-BTC.pdf"),
    sourceLabel: "Công báo điện tử Chính phủ",
  },
  {
    number: "179/2026/NĐ-CP",
    title: "Quy định chính sách học bổng cho người học các ngành khoa học cơ bản, kỹ thuật then chốt và công nghệ chiến lược",
    type: "Nghị định",
    issuer: "Chính phủ",
    issuedDate: "2026-05-20",
    effectiveDate: "2026-07-15",
    officialPageUrl: "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-179-2026-nd-cp-469620/65370.htm",
    sourceUrl: download("tm-8mq6BhNw0NbrKRhTDAaHMpvrqWaeHuYm7lW3HNfzTzww8Myg35dDL_fJB4izwE0e12fBo_Ezgj6cGvumK-TueULEhVxHfHiQ5soisc7D2mgzJW-c13Ayj4E7fV1w1YWpO0s7u_Iu5p5pGehbhBw~~", "2026_311_179/2026/NĐ-CP.docx"),
    sourceLabel: "Công báo điện tử Chính phủ",
  },
];

export function reviewedPublicationSources(number: string) {
  const key = normalizeDocumentNumber(number);
  const sources = reviewedPublications.filter((source) => normalizeDocumentNumber(source.number) === key);
  if (sources[0]) sources.push({ ...sources[0], sourceUrl: sources[0].officialPageUrl });
  return sources;
}
