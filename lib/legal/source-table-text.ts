export function decodeLegalEntities(value: string) {
  const names: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", ndash: "–", mdash: "—" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (raw, entity: string) => {
    const code = entity.toLowerCase();
    if (!code.startsWith("#")) return names[code] ?? raw;
    const point = code.startsWith("#x") ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : raw;
  });
}

export function encodeLegalTableCell(value: string) {
  return value.trim().replace(/\\/gu, "\\\\").replace(/\|/gu, "\\|")
    .replace(/[^\S\n]+/gu, " ").replace(/ *\n+ */gu, "\\n");
}

function plainText(html: string) {
  return decodeLegalEntities(html
    .replace(/<\/(?:p|div|h[1-6])\s*>/giu, "\n\n")
    .replace(/<(?:br\b[^>]*|\/(?:p|div|li|h[1-6]|td|th|tr)\s*)>/giu, "\n")
    .replace(/<[^>]*>/gu, ""))
    .replace(/[\t\u00a0 ]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .trim();
}

function spanOf(attributes: string, name: "colspan" | "rowspan") {
  const value = attributes.match(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, "iu"))?.[1];
  return Math.max(1, Math.min(100, Number(value) || 1));
}

function serializeTable(table: string) {
  const grids: string[][] = [];
  const headerIndexes: number[] = [];
  const occupiedUntil: number[] = [];
  const spans: string[] = [];
  for (const match of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells = [...match[1].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/giu)];
    if (!cells.length) continue;
    const index = grids.length;
    const row: string[] = [];
    let column = 0;
    for (const cell of cells) {
      while ((occupiedUntil[column] ?? 0) > index) column += 1;
      const colSpan = spanOf(cell[2], "colspan");
      const rowSpan = spanOf(cell[2], "rowspan");
      row[column] = plainText(cell[3]);
      if (colSpan > 1 || rowSpan > 1) spans.push([index, column, rowSpan, colSpan].join(","));
      for (let offset = 0; offset < colSpan; offset += 1) occupiedUntil[column + offset] = index + rowSpan;
      column += colSpan;
    }
    row.length = Math.max(column, occupiedUntil.length);
    grids.push(row);
    if (cells.every((cell) => cell[1].toLowerCase() === "th")) headerIndexes.push(index);
  }
  const width = grids.reduce((max, row) => Math.max(max, row.length), 0);
  const flattened = grids.flatMap((row) => row.filter(Boolean)).join("\n\n");
  // Word also represents document letterheads and signature/recipient columns as tables.
  const formSigning = /\(\s*Ký(?=[\s,])/iu.test(flattened);
  if ((width < 2 && !(grids.length === 1 && formSigning)) || !flattened
    || /CỘNG\s+H[ÒO][AÀ]\s+XÃ\s+HỘI\s+CHỦ\s+NGHĨA|^Nơi\s+nhận\s*:/imu.test(flattened)
    || (!formSigning && /^(?:TM|KT|TL|TUQ)\.\s*[\p{Lu}]/mu.test(flattened))) {
    return flattened || plainText(table);
  }
  const headerCount = headerIndexes.findIndex((value, index) => value !== index);
  const headers = headerCount < 0 ? headerIndexes.length : headerCount;
  const lines = grids.map((row) => `| ${Array.from({ length: width }, (_, index) => encodeLegalTableCell(row[index] ?? "")).join(" | ")} |`);
  if (headers) lines.splice(headers, 0, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
  const caption = table.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/iu)?.[1];
  const spanLine = spans.length ? `[SPANS ${spans.join(";")}]\n` : "";
  return [caption ? plainText(caption) : "", `[TABLE]\n${spanLine}${lines.join("\n")}\n[/TABLE]`].filter(Boolean).join("\n\n");
}

export function legalSourceHtmlToText(html: string) {
  const sanitized = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, "");
  // Only serialize complete top-level tables. Nested tables retain their text in the
  // containing cell rather than having their rows interleaved with the outer table.
  const chunks: string[] = [];
  let depth = 0;
  let tableStart = 0;
  let previous = 0;
  for (const tag of sanitized.matchAll(/<\/?table\b[^>]*>/giu)) {
    const index = tag.index ?? 0;
    if (!tag[0].startsWith("</")) {
      if (depth === 0) tableStart = index;
      depth += 1;
    } else if (depth > 0 && --depth === 0) {
      const end = index + tag[0].length;
      const table = sanitized.slice(tableStart, end);
      const nested = [...table.matchAll(/<table\b/giu)].length > 1;
      chunks.push(plainText(sanitized.slice(previous, tableStart)), nested ? plainText(table) : serializeTable(table));
      previous = end;
    }
  }
  chunks.push(plainText(sanitized.slice(previous)));
  return chunks.filter(Boolean).join("\n\n").replace(/\n{3,}/gu, "\n\n").trim();
}
