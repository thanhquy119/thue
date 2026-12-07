import { allCapsDocumentHeading, likelySignerName } from "../transfer/document-semantics.ts";
import { splitLegalBlocks, type LegalBlock } from "./format.ts";

export type ReaderTable = {
  kind: "table";
  rows: string[][];
  headerRows: number;
  indexColumn: boolean;
  text: string;
};

type ReaderText = LegalBlock | {
  kind: "signature-role" | "signer" | "recipients" | "appendix-title" | "appendix-note" | "form-title";
  text: string;
};

export type ReaderBlock = ReaderTable | ReaderText;
export type ReaderSection = "body" | "signature" | "appendix";

export const SIGNATURE_ROLE_START = /^(?:(?:TM|KT|TL|TUQ|Q)\.\s+[\p{Lu}]|(?:BỘ TRƯỞNG|THỨ TRƯỞNG|THỦ TƯỚNG|PHÓ THỦ TƯỚNG|CHỦ TỊCH(?: QUỐC HỘI)?|PHÓ CHỦ TỊCH|CHÁNH ÁN|VIỆN TRƯỞNG|TỔNG KIỂM TOÁN NHÀ NƯỚC|TỔNG CỤC TRƯỞNG|CỤC TRƯỞNG|GIÁM ĐỐC)(?=\s*$|\s+[\p{Lu}]))/u;
const SIGNATURE_BOUNDARY = new RegExp(`(?:^|\\n|(?<=\\.\\/\\.)[ \\t]+)[ \\t]*(?=${SIGNATURE_ROLE_START.source.slice(1)}|Nơi\\s+nhận\\s*:)`, "mu");
const RECIPIENT_HEADING = /^Nơi\s+nhận\s*:/iu;
const INDEX_HEADER = /^(?:STT|S\.?\s*TT|Số\s+thứ\s+tự)(?:[.:])?(?=\s|$)/iu;
const SEPARATOR_CELL = /^:?-{3,}:?$/u;

export function signatureStart(text: string) {
  const candidates = [
    SIGNATURE_BOUNDARY.exec(text),
    /(?:^|\n|(?<=\.\/\.)[ \t]+)[ \t]*(?=Nơi\s+nhận\s*:)/imu.exec(text),
  ].flatMap((match) => match ? [match.index + match[0].length] : []);
  return candidates.length ? Math.min(...candidates) : -1;
}

const APPENDIX_PREFIX = /^Phụ\s+lục(?:\s+(?:số\s+)?([IVXLCDM]+|\d+[a-z]?)(?=\s|$|[.:–—-]))?(?:[ \t]*[:.–—-])?/iu;

export function appendixHeading(line: string) {
  const match = line.match(APPENDIX_PREFIX);
  if (!match) return null;
  const rest = line.slice(match[0].length).trim();
  const identifier = match[1] ? `Phụ lục ${match[1]}` : "Phụ lục";
  const headingOnSameLine = allCapsDocumentHeading(rest) || (Boolean(match[1]) && /[.:–—-]$/u.test(match[0])) || /^\(?\s*(?:Kèm theo|Ban hành kèm theo|DANH\s+(?:SÁCH|MỤC)|BIỂU\s+MẪU|BẢNG|HƯỚNG\s+DẪN|MẪU\s+SỐ)\b/iu.test(rest);
  if (rest && (!headingOnSameLine || /(?:được sửa đổi|được thay thế|được bãi bỏ|như sau)[.?:]?$/iu.test(rest))) return null;
  return { identifier, rest };
}

function cellsFrom(line: string) {
  if (line.includes("\t")) return line.split("\t").map((cell) => cell.trim());
  const value = line.trim();
  if (!value.includes("|")) return null;
  const source = value.replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "");
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "\\" && (next === "|" || next === "\\")) {
      cell += next;
      index += 1;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells.length > 1 ? cells : null;
}

function finishTable(rows: string[][], headerRows: number): ReaderTable {
  const indexColumn = INDEX_HEADER.test(rows[0]?.[0] ?? "");
  return {
    kind: "table",
    rows,
    headerRows: headerRows || Number(indexColumn),
    indexColumn,
    text: rows.map((row) => row.filter(Boolean).join(", ")).filter(Boolean).join(". "),
  };
}

function readExplicitTable(lines: string[], start: number) {
  const tagged = /^\[TABLE\]$/iu.test(lines[start].trim());
  const first = tagged ? null : cellsFrom(lines[start]);
  if (!tagged && !first) return null;
  const rows: string[][] = [];
  let headerRows = 0;
  let cursor = start + Number(tagged);
  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor].trim();
    if (tagged && /^\[\/TABLE\]$/iu.test(line)) break;
    if (!line && (tagged || cellsFrom(lines[cursor + 1] ?? ""))) continue;
    const cells = cellsFrom(lines[cursor]);
    if (!cells) break;
    if (cells.every((cell) => SEPARATOR_CELL.test(cell))) headerRows = rows.length;
    else rows.push(cells);
  }
  if (tagged && !/^\[\/TABLE\]$/iu.test(lines[cursor]?.trim() ?? "")) return null;
  if (!rows.length || (!tagged && rows.length < 2)) return null;
  if (!tagged && rows.some((row) => row.length !== rows[0].length)) return null;
  if (!tagged && lines[start].includes("\t") && !headerRows && !INDEX_HEADER.test(rows[0]?.[0] ?? "")) {
    const header = rows[0].join(" ");
    const familiarHeading = /(?:nhóm ngành|mã (?:ngành|số)|nội dung|ghi chú|mức (?:thu|chi)|đơn vị|tên (?:chỉ tiêu|ngành|mặt hàng))/iu.test(header);
    if (!familiarHeading && (rows[0].length < 3 || rows.length < 3)) return null;
    if (familiarHeading) headerRows = 1;
  }
  return { block: finishTable(rows, headerRows), end: cursor + Number(tagged) };
}

function readFlatIndexTable(lines: string[], start: number) {
  const heading = lines[start].trim().match(/^((?:STT|S\.?\s*TT|Số\s+thứ\s+tự)[:.]?)\s+(.+)$/iu);
  if (!heading || heading[2].length > 140) return null;
  const rows: string[][] = [[heading[1], heading[2]]];
  let previousNumber: number | null = null;
  let cursor = start + 1;
  let end = cursor;
  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor].trim();
    if (!line) continue;
    const row = line.match(/^(\d{1,4})\s+(\S.*)$/u);
    if (!row || (previousNumber != null && Number(row[1]) !== previousNumber + 1)) break;
    previousNumber = Number(row[1]);
    rows.push([row[1], row[2]]);
    end = cursor + 1;
  }
  return rows.length >= 3 ? { block: finishTable(rows, 1), end } : null;
}

function recipientLines(value: string) {
  return value.split(/\n+|(?<=;)\s+|\s+(?=[–—-]\s+(?:[\p{Lu}]|\d))|\s+(?=Lưu\s*:)/u)
    .map((line) => line.trim()).filter(Boolean);
}

function signatureBlocks(value: string): ReaderBlock[] {
  const parts = value
    .replace(/(?<=\S)[ \t]+(?=(?:Nơi\s+nhận\s*:|(?:KT|TM|TL|TUQ|Q)\.\s+[\p{Lu}]))/gu, "\n")
    .trim().split(/\n+/u).map((line) => line.trim()).filter(Boolean);
  const blocks: ReaderBlock[] = [];
  let recipients = false;
  for (const part of parts) {
    if (RECIPIENT_HEADING.test(part)) recipients = true;
    if (SIGNATURE_ROLE_START.test(part) || /^\(?Đã ký\)?$/iu.test(part)) {
      recipients = false;
      const roles = part.replace(/(?<=[\p{Lu}])\s+(?=(?:PHÓ THỦ TƯỚNG|THỨ TRƯỞNG|PHÓ CHỦ TỊCH)(?:\s|$))/gu, "\n").split("\n");
      for (const role of roles) {
        const name = role.match(/(?:^|\s)([\p{Lu}][\p{Ll}]+(?:\s+[\p{Lu}][\p{Ll}]+){1,6})$/u);
        if (name && likelySignerName(name[1]) && name.index) {
          blocks.push({ kind: "signature-role", text: role.slice(0, name.index).trim() });
          blocks.push({ kind: "signer", text: name[1] });
        } else blocks.push({ kind: "signature-role", text: role });
      }
    } else if (recipients) {
      blocks.push(...recipientLines(part).map((text) => ({ kind: "recipients" as const, text })));
    } else {
      blocks.push({ kind: "signer", text: part });
    }
  }
  return blocks;
}

export function buildLegalReaderBlocks(value: string, section: ReaderSection = "body"): ReaderBlock[] {
  if (section === "signature") return signatureBlocks(value);

  const lines = value.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: ReaderBlock[] = [];
  let body: string[] = [];
  let atAppendixOpening = section === "appendix";
  let formHeadingPending = false;
  const flush = () => {
    if (body.some((line) => line.trim())) blocks.push(...splitLegalBlocks(body.join("\n"), section === "body"));
    body = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) { body.push(""); continue; }
    const table = readExplicitTable(lines, index) ?? readFlatIndexTable(lines, index);
    if (table) {
      flush();
      blocks.push(table.block);
      atAppendixOpening = false;
      formHeadingPending = false;
      index = table.end - 1;
      continue;
    }
    if (section === "appendix") {
      if (/^[_─━–—-]{3,}$/u.test(line)) continue;
      if (/^Mẫu\s+số\s*[:.]?\s*[\d\p{Lu}]/iu.test(line) && line.length <= 180) {
        flush();
        blocks.push({ kind: "form-title", text: line });
        formHeadingPending = true;
        continue;
      }
      if (/^\(?\s*(?:Kèm theo|Ban hành kèm theo)\s+/iu.test(line)) {
        flush();
        let note = line;
        if (note.startsWith("(") && !note.includes(")")) {
          for (let count = 0; count < 5 && index + 1 < lines.length && lines[index + 1].trim(); count += 1) {
            const next = lines[index + 1].trim();
            if (INDEX_HEADER.test(next) || cellsFrom(next) || next.startsWith("[")) break;
            note += ` ${next}`;
            index += 1;
            if (next.includes(")")) break;
          }
        }
        blocks.push({ kind: "appendix-note", text: note });
        atAppendixOpening = false;
        continue;
      }
      const heading = /^(?:DANH\s+(?:SÁCH|MỤC)|BẢNG|BIỂU\s+MẪU|HƯỚNG\s+DẪN|BÁO\s+CÁO|ĐƠN)\b/iu.test(line);
      const openingTitle = atAppendixOpening && /^\p{Lu}/u.test(line) && !/[.;:]$/u.test(line) && line.length <= 240;
      if (openingTitle || (formHeadingPending && heading)) {
        flush();
        const [title, note] = line.split(/\s+(?=\(Kèm theo\s+)/iu, 2);
        blocks.push({ kind: "appendix-title", text: title });
        if (note) blocks.push({ kind: "appendix-note", text: note.replace(/\s+[_─━–—-]{3,}$/u, "") });
        atAppendixOpening = false;
        formHeadingPending = false;
        continue;
      }
      atAppendixOpening = false;
    }
    body.push(lines[index]);
  }
  flush();
  return blocks;
}
