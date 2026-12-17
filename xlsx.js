"use strict";
/* 외부 라이브러리 없이 엑셀(xlsx)을 쓰고 읽는 작은 도구 */
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c; } return t; })();
function crc32(u) { let c = -1; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
const XE = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"}[c]));
const colName = i => { let s = ""; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };

async function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, data] of files) {
    const n = new TextEncoder().encode(name), raw = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(8, 8, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc32(raw), true); h.setUint32(18, z.length, true); h.setUint32(22, raw.length, true); h.setUint16(26, n.length, true);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true);
    new Uint8Array(c.buffer).set(new Uint8Array(h.buffer).subarray(4, 30), 6); c.setUint32(42, at, true);
    parts.push(h.buffer, n, z); dir.push(c.buffer, n); at += 30 + n.length + z.length;
  }
  const size = dir.reduce((a, b) => a + b.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  return new Blob([...parts, ...dir, e.buffer], {type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}

/* sheets: {name, widths, heights, cells:[[{v,s}]], merges, images, freeze, landscape, onePage, footer, area}
   s: {b 굵게, sz, fill, h 가로맞춤, wrap, l r t bt 테두리} */
async function writeXlsx(sheets) {
  const fonts = [""], fills = ["", ""], borders = [""], xfs = [""], F = {}, put = (a, x) => { let i = a.indexOf(x, 1); return i < 0 ? a.push(x) - 1 : i; };
  fonts[0] = `<font><sz val="11"/><name val="맑은 고딕"/></font>`; fills[0] = `<fill><patternFill patternType="none"/></fill>`; fills[1] = `<fill><patternFill patternType="gray125"/></fill>`;
  borders[0] = `<border><left/><right/><top/><bottom/><diagonal/></border>`; xfs[0] = `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`;
  const style = s => { if (!s) return 0; const k = JSON.stringify(s); if (F[k] !== undefined) return F[k];
    const side = (n, v) => v ? `<${n} style="${v}"><color auto="1"/></${n}>` : `<${n}/>`;
    const f = s.b || s.sz ? put(fonts, `<font>${s.b ? "<b/>" : ""}<sz val="${s.sz || 11}"/><name val="맑은 고딕"/></font>`) : 0;
    const i = s.fill ? put(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/></patternFill></fill>`) : 0;
    const b = s.l || s.r || s.t || s.bt ? put(borders, `<border>${side("left", s.l)}${side("right", s.r)}${side("top", s.t)}${side("bottom", s.bt)}<diagonal/></border>`) : 0;
    return F[k] = put(xfs, `<xf numFmtId="0" fontId="${f}" fillId="${i}" borderId="${b}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${s.h ? `horizontal="${s.h}" ` : ""}vertical="center"${s.wrap ? ' wrapText="1"' : ""}/></xf>`); };
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", PK = "http://schemas.openxmlformats.org/package/2006";
  const files = [], types = []; let pic = 0;
  sheets.forEach((s, n) => {
    n++;
    const rows = []; for (let r = 0; r < Math.max(s.cells.length, ...Object.keys(s.heights || {}).map(Number)); r++) {
      const cells = [...(s.cells[r] || [])].map((c, k) => { if (!c) return ""; const ref = colName(k) + (r + 1), st = style(c.s);
        return c.v === "" || c.v == null ? (st ? `<c r="${ref}" s="${st}"/>` : "") : typeof c.v === "number" ? `<c r="${ref}" s="${st}"><v>${c.v}</v></c>` : `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${XE(c.v)}</t></is></c>`; }).join("");
      const h = (s.heights || {})[r + 1]; if (cells || h) rows.push(`<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ""}>${cells}</row>`);
    }
    const im = s.images && s.images.length ? s.images : null;
    files.push([`xl/worksheets/sheet${n}.xml`, `${X}<worksheet ${NS}><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView ${n === 1 ? 'tabSelected="1" ' : ""}workbookViewId="0">${s.freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="16.5"/><cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData>${s.merges ? `<mergeCells count="${s.merges.length}">${s.merges.map(m => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}${s.onePage ? '<printOptions horizontalCentered="1"/><pageMargins left="0.25" right="0.25" top="0.35" bottom="0.35" header="0.15" footer="0.15"/>' : '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'}<pageSetup paperSize="9" orientation="${s.landscape ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="${s.onePage ? 1 : 0}"/>${s.footer ? `<headerFooter><oddFooter>&amp;C&amp;9 ${XE(s.footer.replace(/&/g, "&&"))}</oddFooter></headerFooter>` : ""}${im ? '<drawing r:id="rId1"/>' : ""}</worksheet>`]);
    types.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    if (!im) return;
    const rel = [], body = im.map((m, i) => { files.push([`xl/media/image${++pic}.png`, m.png]); rel.push(`<Relationship Id="rId${i + 1}" Type="${R}/image" Target="../media/image${pic}.png"/>`);
      return `<xdr:oneCellAnchor><xdr:from><xdr:col>${m.col}</xdr:col><xdr:colOff>${m.x * 9525}</xdr:colOff><xdr:row>${m.row}</xdr:row><xdr:rowOff>${m.y * 9525}</xdr:rowOff></xdr:from><xdr:ext cx="${m.w * 9525}" cy="${m.h * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="서명 ${i + 1}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${m.w * 9525}" cy="${m.h * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`; }).join("");
    files.push([`xl/drawings/drawing${n}.xml`, `${X}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R}">${body}</xdr:wsDr>`],
      [`xl/drawings/_rels/drawing${n}.xml.rels`, `${X}<Relationships xmlns="${PK}/relationships">${rel.join("")}</Relationships>`],
      [`xl/worksheets/_rels/sheet${n}.xml.rels`, `${X}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/drawing" Target="../drawings/drawing${n}.xml"/></Relationships>`]);
    types.push(`<Override PartName="/xl/drawings/drawing${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
  });
  const areas = sheets.map((s, i) => s.area ? `<definedName name="_xlnm.Print_Area" localSheetId="${i}">'${XE(s.name)}'!${s.area}</definedName>` : "").join("");
  const list = (tag, a) => `<${tag} count="${a.length}">${a.join("")}</${tag}>`;
  return zip([["[Content_Types].xml", `${X}<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types.join("")}</Types>`],
    ["_rels/.rels", `${X}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${X}<workbook ${NS}><sheets>${sheets.map((s, i) => `<sheet name="${XE(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${areas ? `<definedNames>${areas}</definedNames>` : ""}</workbook>`],
    ["xl/_rels/workbook.xml.rels", `${X}<Relationships xmlns="${PK}/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${list("fonts", fonts)}${list("fills", fills)}${list("borders", borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${list("cellXfs", xfs)}<cellStyles count="1"><cellStyle name="표준" xfId="0" builtinId="0"/></cellStyles></styleSheet>`], ...files]);
}

/* 시트 이름 → rows[행번호][열번호] = 글자. 행번호는 1부터. */
async function readXlsx(bytes) {
  const no = () => { throw new Error("엑셀 파일을 읽지 못했습니다. 암호가 없는 xlsx 파일인지 확인해 주세요."); };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), dir = {}; let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) no();
  try {
    let p = v.getUint32(e + 16, true), sum = 0;
    for (let i = v.getUint16(e + 10, true); i--;) {
      if (v.getUint32(p, true) !== 0x02014b50) no();
      const n = v.getUint16(p + 28, true); sum += v.getUint32(p + 24, true);
      dir[new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + n))] = {how: v.getUint16(p + 10, true), z: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true)};
      p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    if (sum > 3e7) throw new Error("big");
    const xml = async name => { const f = dir[name]; if (!f) return null;
      const s = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), raw = bytes.subarray(s, s + f.z); let out = raw;
      if (f.how === 8) { const rd = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), l = []; let len = 0;
        for (;;) { const {done, value} = await rd.read(); if (done) break; len += value.length; if (len > 3e7) { rd.cancel(); throw new Error("big"); } l.push(value); }
        out = new Uint8Array(await new Blob(l).arrayBuffer()); } else if (f.how) no();
      const d = new DOMParser().parseFromString(new TextDecoder().decode(out), "application/xml"); if (d.getElementsByTagName("parsererror").length) no(); return d; };
    const all = (n, t) => [...n.getElementsByTagNameNS("*", t)], words = n => all(n, "t").filter(t => t.parentNode.localName !== "rPh").map(t => t.textContent).join("");
    const ss = await xml("xl/sharedStrings.xml"), str = ss ? all(ss, "si").map(words) : [], wb = await xml("xl/workbook.xml"), rels = await xml("xl/_rels/workbook.xml.rels");
    if (!wb || !rels) no();
    const to = Object.fromEntries(all(rels, "Relationship").map(r => [r.getAttribute("Id"), r.getAttribute("Target")])), book = {};
    for (const sh of all(wb, "sheet")) {
      const id = [...sh.attributes].find(a => a.localName === "id" && a.prefix).value, t = to[id], d = await xml(t.startsWith("/") ? t.slice(1) : "xl/" + t), rows = []; if (!d) continue;
      let rn = 0;
      for (const r of all(d, "row")) { rn = +r.getAttribute("r") || rn + 1; if (rn > 20000) break; let cn = -1; const o = [];
        for (const c of all(r, "c")) { const ref = c.getAttribute("r"); cn = ref ? [...ref.replace(/\d/g, "")].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0) - 1 : cn + 1; if (cn > 50) break;
          const ty = c.getAttribute("t"), x = all(c, "v")[0], val = ty === "inlineStr" ? words(c) : !x ? "" : ty === "s" ? str[+x.textContent] || "" : x.textContent; o[cn] = val.replace(/[\x00-\x1f\x7f]/g, " ").trim(); }
        if (o.some(Boolean)) rows[rn] = o; }
      book[sh.getAttribute("name")] = rows;
    }
    return book;
  } catch (x) { if (x.message === "big") throw new Error("엑셀 파일이 너무 큽니다."); no(); }
}
