/* ===== Excel → プレーン Excel（印刷したときのイメージだけを、値と書式で残す） =====
   - 印刷範囲だけを出す。印刷範囲のないシートは出さない（呼び出し側でお知らせする）
   - 非表示のシート・行・列（折りたたみを含む）は取り除く
   - 数式は計算結果の値に、リンクは文字に。名前の定義・入力規則・コメント・条件付き書式・マクロは持ち込まない
   - 書式（表示形式・フォント・塗り・罫線・配置）・セル結合・列幅・行の高さ・印刷設定・ヘッダー/フッター・画像は残す
   - グラフ・図形は ExcelJS で残せないので、数を数えて知らせる
   依存: ExcelJS 4.x（window.ExcelJS） */
(function (global) {
  'use strict';

  /* ---------- xlsx（zip）の中の XML を読む（印刷範囲の全部・グラフと図形の数を調べるため） ---------- */
  /** zip の中身の一覧。files[名前] = () => Promise<Uint8Array>（呼んだときに展開する） */
  function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = {}, order = [];
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Excel ファイル（.xlsx）として読めません');
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const td = new TextDecoder('utf-8');
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), loc = dv.getUint32(p + 42, true);
      const name = td.decode(bytes.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + elen + clen;
      const start = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true), raw = bytes.subarray(start, start + csize);
      files[name] = async () => (method === 0 ? raw.slice()
        : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
      order.push(name);
    }
    return { files, order };
  }
  /** xml・rels だけを文字で読む形にする */
  function unzipText(bytes) {
    const { files } = unzip(bytes), out = {}, td = new TextDecoder('utf-8');
    for (const [k, f] of Object.entries(files)) if (/\.(xml|rels)$/i.test(k)) out[k] = async () => td.decode(await f());
    return out;
  }
  /** zip を作る（中身は deflate で圧縮） */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (d) => { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  async function zip(entries) {
    const te = new TextEncoder(), parts = [], cen = []; let off = 0;
    for (const { name, data } of entries) {
      const nm = te.encode(name), dir = name.endsWith('/');
      const comp = dir ? new Uint8Array(0) : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
      const crc = dir ? 0 : crc32(data), method = dir ? 0 : 8;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
      h.setUint32(14, crc, true); h.setUint32(18, comp.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
      parts.push(new Uint8Array(h.buffer), nm, comp);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
      c.setUint32(16, crc, true); c.setUint32(20, comp.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
      cen.push(new Uint8Array(c.buffer), nm);
      off += 30 + nm.length + comp.length;
    }
    const csize = cen.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return new Uint8Array(await new Blob([...parts, ...cen, new Uint8Array(e.buffer)]).arrayBuffer());
  }

  /** Excel 以外のソフト（openpyxl など）が書く絶対パスの参照（Target="/xl/..."）を、ExcelJS が読める相対パスに直す */
  async function normalizeRels(bytes) {
    const { files, order } = unzip(bytes), td = new TextDecoder('utf-8'), te = new TextEncoder();
    const texts = {};
    let abs = false;
    for (const name of order) if (/\.rels$/i.test(name)) { texts[name] = td.decode(await files[name]()); if (/Target="\/(?!\/)/.test(texts[name])) abs = true; }
    if (!abs) return bytes;
    const rel = (from, to) => { const a = from.split('/').filter(Boolean), b = to.split('/').filter(Boolean); let i = 0; while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++; return '../'.repeat(a.length - i) + b.slice(i).join('/'); };
    const entries = [];
    for (const name of order) {
      let data;
      if (texts[name] !== undefined) {
        const dir = name.replace(/_rels\/[^/]*$/, '');   // この rels が属する部品のフォルダ
        data = te.encode(texts[name].replace(/<Relationship\b[^>]*>/g, (t) => /TargetMode="External"/.test(t) ? t : t.replace(/Target="\/([^"]*)"/, (m, path) => `Target="${rel(dir, path)}"`)));
      } else data = await files[name]();
      entries.push({ name, data });
    }
    return zip(entries);
  }


  /** 図（drawing）とコメントの部品を取り除く。ExcelJS がそれらの XML を読めないファイル（Excel 以外のソフトが作ったものなど）でも、表は変換できるように */
  async function stripDrawings(bytes) {
    const { files, order } = unzip(bytes), td = new TextDecoder('utf-8'), te = new TextEncoder(), entries = [];
    for (const name of order) {
      if (/^xl\/(drawings|comments)\//i.test(name) || /^xl\/comments\d*\.xml$/i.test(name)) continue;
      let data = await files[name]();
      if (/^xl\/worksheets\/_rels\/[^/]+\.rels$/i.test(name)) data = te.encode(td.decode(data).replace(/<Relationship\b[^>]*Type="[^"]*\/(drawing|comments|vmlDrawing)"[^>]*\/>/g, ''));
      else if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) data = te.encode(td.decode(data).replace(/<(drawing|legacyDrawing)\b[^>]*\/>/g, ''));
      entries.push({ name, data });
    }
    return zip(entries);
  }

  /** 出力の標準フォント（styles.xml の最初のフォント）を、元のファイルの標準フォントにする。列幅の単位が同じになる */
  async function useSourceDefaultFont(outBytes, srcFontXml) {
    if (!srcFontXml) return outBytes;
    const { files, order } = unzip(outBytes), td = new TextDecoder('utf-8'), te = new TextEncoder();
    const entries = [];
    for (const name of order) {
      let data = await files[name]();
      if (name === 'xl/styles.xml') {
        const x = td.decode(data), m = x.match(/(<fonts\b[^>]*>\s*)(<font\b[\s\S]*?<\/font>|<font\b[^>]*\/>)/);
        if (m) data = te.encode(x.slice(0, m.index + m[1].length) + srcFontXml + x.slice(m.index + m[0].length));
      }
      entries.push({ name, data });
    }
    return zip(entries);
  }
  const attr = (tag, a) => { const m = tag.match(new RegExp('\\b' + a + '="([^"]*)"')); return m ? m[1] : null; };
  const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const joinPath = (base, rel) => { if (rel.startsWith('/')) return rel.slice(1); const parts = base.split('/'); parts.pop(); for (const s of rel.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); } return parts.join('/'); };
  async function relsOf(files, part) {
    const rp = part.replace(/([^/]+)$/, '_rels/$1.rels'), out = {};
    if (!files[rp]) return out;
    for (const t of (await files[rp]()).match(/<Relationship\b[^>]*>/g) || []) out[attr(t, 'Id')] = { target: joinPath(part, attr(t, 'Target')), type: attr(t, 'Type') || '' };
    return out;
  }
  /** シートごとの印刷範囲（すべて）と、グラフ・図形の数 */
  async function inspect(bytes) {
    const files = unzipText(bytes), info = {};
    if (!files['xl/workbook.xml']) throw new Error('Excel ファイル（.xlsx）として読めません');
    const wbx = await files['xl/workbook.xml'](), wrels = await relsOf(files, 'xl/workbook.xml');
    // 標準フォント（styles.xml の最初のフォント）。テーマのフォント指定（scheme）は外して、名前で固定する
    let font = null;   // 標準フォント（styles.xml の最初のフォント）。テーマのフォント指定（scheme）は外して、名前で固定する
    if (files['xl/styles.xml']) { const sx = await files['xl/styles.xml'](), m = sx.match(/<fonts\b[^>]*>\s*(<font\b[\s\S]*?<\/font>)/); if (m) font = m[1].replace(/<scheme\b[^>]*\/>/g, ''); }
    const sheets = (wbx.match(/<sheet\b[^>]*>/g) || []).map((t) => ({ name: unxml(attr(t, 'name') || ''), rid: attr(t, 'r:id') }));
    sheets.forEach((s) => { info[s.name] = { areas: [], charts: 0, shapes: 0, noValue: new Set() }; });
    for (const m of wbx.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)) {
      if (attr(m[1], 'name') !== '_xlnm.Print_Area') continue;
      const id = attr(m[1], 'localSheetId'), sh = id != null ? sheets[+id] : null;
      for (const part of unxml(m[2]).split(',')) {
        const mm = part.match(/^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/);
        if (!mm) continue;
        const name = (mm[1] ? mm[1].replace(/''/g, "'") : mm[2]) || (sh && sh.name);
        if (info[name]) info[name].areas.push(`${mm[3]}${mm[4]}:${mm[5] || mm[3]}${mm[6] || mm[4]}`);
      }
    }
    for (const s of sheets) {
      const rel = wrels[s.rid]; if (!rel || !files[rel.target]) continue;
      // 計算結果（<v>）が記録されていない数式のセル。ExcelJS では「結果が空の文字」と区別できないので、XML を直接見る
      const sx = await files[rel.target]();
      // （値が空でも、型が文字 t="str" なら「結果が空の文字」なので数えない）
      for (const m of sx.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (!m[2] || !m[2].includes('<f') || /<v>[^<]+<\/v>/.test(m[2]) || attr(m[1], 't') === 'str') continue;
        const a = attr(m[1], 'r'); if (a) info[s.name].noValue.add(a);
      }
      const srels = await relsOf(files, rel.target);
      for (const r of Object.values(srels)) {
        if (!/\/drawing$/.test(r.type) || !files[r.target]) continue;
        const x = await files[r.target]();
        info[s.name].charts += (x.match(/<c:chart\b/g) || []).length;
        info[s.name].shapes += (x.match(/<xdr:sp\b/g) || []).length + (x.match(/<xdr:cxnSp\b/g) || []).length;
      }
    }
    return { sheets: info, font };
  }

  /* ---------- 変換 ---------- */
  const colNum = (s) => { let n = 0; for (const ch of s) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
  const parseRange = (a) => { const m = a.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/); return m ? { c0: colNum(m[1]), r0: +m[2], c1: colNum(m[3]), r1: +m[4] } : null; };
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  const PAGE_KEYS = ['paperSize', 'orientation', 'horizontalDpi', 'verticalDpi', 'fitToPage', 'fitToWidth', 'fitToHeight', 'scale', 'pageOrder',
    'blackAndWhite', 'draft', 'horizontalCentered', 'verticalCentered', 'showGridLines', 'showRowColHeaders', 'firstPageNumber', 'margins'];

  /** セルの値: 数式 → 計算結果、リンク → 文字。計算結果がなければ undefined */
  function plainValue(v) {
    if (v == null || typeof v !== 'object' || v instanceof Date) return v;
    if ('formula' in v || 'sharedFormula' in v) return v.result === undefined ? undefined : plainValue(v.result);
    if ('hyperlink' in v) return v.text;
    if (v.richText) return { richText: clone(v.richText) };
    if (v.error) return { error: v.error };
    return v;
  }


  /* ---------- 条件付き書式: 今の値で判定して、書式をセルに直接付ける（印刷したときの色を残す） ---------- */
  function cfConst(f) {
    if (f == null) return undefined;
    const t = String(f).trim();
    if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t)) return +t;
    const m = t.match(/^"((?:[^"]|"")*)"$/); if (m) return m[1].replace(/""/g, '"');
    return undefined;   // セルの参照や数式は判定できない
  }
  function cfTest(rule, v) {
    const num = typeof v === 'number' ? v : v instanceof Date ? NaN : (v != null && v !== '' && !isNaN(+v) ? +v : NaN);
    const str = v == null ? '' : v instanceof Date ? '' : typeof v === 'object' && v.richText ? v.richText.map((x) => x.text).join('') : String(v);
    if (rule.type === 'cellIs') {
      const a = cfConst(rule.formulae && rule.formulae[0]), b = cfConst(rule.formulae && rule.formulae[1]);
      if (a === undefined || (/between/i.test(rule.operator) && b === undefined)) return null;
      const cmp = (x) => (typeof x === 'number' ? (isNaN(num) ? NaN : num - x) : str.localeCompare(String(x)));
      const d = cmp(a);
      switch (rule.operator) {
        case 'greaterThan': return d > 0; case 'lessThan': return d < 0;
        case 'greaterThanOrEqual': return d >= 0; case 'lessThanOrEqual': return d <= 0;
        case 'equal': return d === 0; case 'notEqual': return d !== 0 && !Number.isNaN(d);
        case 'between': case 'notBetween': {   // a と b のどちらが大きくてもよい（Excel と同じ）
          const e = cmp(b); if (Number.isNaN(d) || Number.isNaN(e)) return false;
          const inside = (d >= 0 && e <= 0) || (d <= 0 && e >= 0);
          return rule.operator === 'between' ? inside : !inside;
        }
        default: return null;
      }
    }
    if (rule.type === 'containsText') {
      // 探す文字: ExcelJS は text 属性を読まないので、条件の数式（SEARCH("x",A1) / LEFT(A1,LEN("x"))="x" など）から取り出す
      let t = rule.text;
      if (t == null) { const m = String((rule.formulae && rule.formulae[0]) || '').match(/"((?:[^"]|"")*)"/); if (!m) return null; t = m[1].replace(/""/g, '"'); }
      const hay = str.toLowerCase(), nd = String(t).toLowerCase();   // Excel と同じく大文字・小文字は区別しない
      switch (rule.operator) {
        case 'containsText': return hay.includes(nd); case 'notContains': return !hay.includes(nd);
        case 'beginsWith': return hay.startsWith(nd); case 'endsWith': return hay.endsWith(nd);
        default: return null;
      }
    }
    return null;   // データバー・カラースケール・アイコン・数式など
  }
  function cfApply(style, st) {
    if (!st) return style;
    const out = clone(style) || {};
    if (st.fill) { const f = st.fill, color = f.bgColor || f.fgColor; out.fill = f.type === 'pattern' && color ? { type: 'pattern', pattern: f.pattern && f.pattern !== 'none' ? f.pattern : 'solid', fgColor: clone(color), bgColor: clone(f.bgColor || color) } : clone(f); }
    if (st.font) out.font = Object.assign({}, out.font || {}, clone(st.font));
    if (st.border) out.border = Object.assign({}, out.border || {}, clone(st.border));
    if (st.numFmt) out.numFmt = typeof st.numFmt === 'string' ? st.numFmt : st.numFmt.formatCode || out.numFmt;
    return out;
  }
  /** シートの条件付き書式を判定して、セルごとに付ける書式の一覧を作る。戻り値: { at(r,c) → 付ける書式, skipped } */
  function bakeCF(ws) {
    const map = new Map(); let skipped = 0;
    for (const cf of ws.conditionalFormattings || []) {
      const ranges = String(cf.ref || '').split(/\s+/).map((x) => parseRange(x.includes(':') ? x : x + ':' + x)).filter(Boolean);
      const rules = (cf.rules || []).slice().sort((a, b) => (b.priority || 0) - (a.priority || 0));   // 優先度の低いものから付け、高いもので上書き
      for (const rule of rules) {
        let ok = true;
        for (const g of ranges) for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) {
          const hit = cfTest(rule, plainValue(ws.getCell(r, c).value));
          if (hit === null) { ok = false; continue; }
          if (hit) { const k = r + ':' + c; map.set(k, [...(map.get(k) || []), rule.style]); }
        }
        if (!ok) skipped++;
      }
    }
    return { at: (r, c) => map.get(r + ':' + c), skipped };
  }

  async function convert(bytes, opts = {}) {
    if (typeof ExcelJS === 'undefined') throw new Error('ExcelJS を読み込めません');
    const { sheets: info, font: srcFont } = await inspect(bytes);
    const fixed = await normalizeRels(bytes);
    let src = new ExcelJS.Workbook(), noDrawings = false;
    try { await src.xlsx.load(fixed); }
    catch (e) { src = new ExcelJS.Workbook(); await src.xlsx.load(await stripDrawings(fixed)); noDrawings = true; }   // 図の XML が読めない → 図を外して読み直す
    const out = new ExcelJS.Workbook();
    out.creator = 'Front PDF';
    const warnings = [], noArea = [];
    let sheetsOut = 0;
    const used = new Set();
    const sheetName = (base, k) => { let n = k ? `${base.slice(0, 26)} (${k + 1})` : base; while (used.has(n)) n = n.slice(0, 28) + '_'; used.add(n); return n; };
    for (const ws of src.worksheets) {
      if (ws.state && ws.state !== 'visible') continue;                      // 非表示のシート
      const inf = info[ws.name] || { areas: [], charts: 0, shapes: 0 };
      const areas = (inf.areas.length ? inf.areas : (ws.pageSetup && ws.pageSetup.printArea ? ws.pageSetup.printArea.split('&&') : [])).map(parseRange).filter(Boolean);
      if (!areas.length) { noArea.push(ws.name); continue; }
      // 印刷範囲が複数: 列が同じなら 1 枚のシートに縦に並べて改ページ、列が違えば範囲ごとに別のシート（印刷では範囲ごとに別ページになるため）
      const sameCols = areas.every((a) => a.c0 === areas[0].c0 && a.c1 === areas[0].c1);
      const groups = sameCols ? [areas] : areas.map((a) => [a]);
      let missing = 0, cut = 0, images = 0, imgOut = 0;
      const imgList = ws.getImages(); images = imgList.length;
      const cf = bakeCF(ws);
      const placed = new Set();
      groups.forEach((grp, gi) => {
        const r = buildSheet(ws, grp, sheetName(ws.name, gi), imgList, placed, cf, inf.noValue || new Set());
        missing += r.missing; cut += r.cut;
      });
      imgOut = placed.size; sheetsOut += groups.length;
      const tag = `シート「${ws.name}」`;
      if (groups.length > 1) warnings.push(`${tag}: 列の違う印刷範囲が ${groups.length} か所あるので、範囲ごとに別のシートにしました`);
      if (missing) warnings.push(`${tag}: 計算結果が保存されていない数式が ${missing} 個あり、空のセルにしました（Excel で開いて保存し直すと、結果が入ります）`);
      if (inf.charts || inf.shapes) warnings.push(`${tag}: グラフ ${inf.charts} 個・図形 ${inf.shapes} 個は含まれません（この機能では残せません）`);
      if (images > imgOut) warnings.push(`${tag}: 印刷範囲の外か非表示の場所にある画像 ${images - imgOut} 個は含めませんでした`);
      if (cf.skipped) warnings.push(`${tag}: 条件付き書式のうち ${cf.skipped} 個は、色・書式を残せませんでした（データバー・カラースケール・アイコン・数式による条件など）`);
      if (cut) warnings.push(`${tag}: 印刷範囲の境目にかかるセル結合 ${cut} 個は、範囲の中だけで結合しました`);
    }

    /** 1 枚のシートを作る: areas は列が同じ印刷範囲（縦に並べる） */
    function buildSheet(ws, areas, name, imgList, placed, cf, noValue) {
      const ns = out.addWorksheet(name, { properties: { tabColor: clone(ws.properties.tabColor), defaultRowHeight: ws.properties.defaultRowHeight || 15 } });
      if (ws.properties.defaultColWidth) ns.properties.defaultColWidth = ws.properties.defaultColWidth;
      const v0 = (ws.views && ws.views[0]) || {};
      ns.views = [{ showGridLines: v0.showGridLines !== false, zoomScale: v0.zoomScale || 100 }];
      // 見えている列だけを左から詰める（非表示・折りたたみの列は除く）
      const cMin = areas[0].c0, cMax = areas[0].c1, colMap = new Map(); let nc = 0;
      for (let c = cMin; c <= cMax; c++) { const col = ws.getColumn(c); if (col.hidden) continue; colMap.set(c, ++nc); if (col.width) ns.getColumn(nc).width = col.width; }
      let nr = 0, missing = 0, cut = 0; const rowMaps = [];
      areas.forEach((a, ai) => {
        const rowMap = new Map();
        for (let r = a.r0; r <= a.r1; r++) {
          const row = ws.getRow(r); if (row.hidden) continue;                 // 非表示・折りたたみの行
          rowMap.set(r, ++nr);
          const nrow = ns.getRow(nr); if (row.height) nrow.height = row.height;
          for (let c = a.c0; c <= a.c1; c++) {
            const to = colMap.get(c); if (!to) continue;
            const cell = row.getCell(c), dst = nrow.getCell(to);
            const v = plainValue(cell.value);
            if (v === undefined) { if (noValue.has(cell.address)) missing++; } else if (v !== null) dst.value = v;   // 結果が空の文字の数式は、空のセルのまま
            let style = clone(cell.style);
            for (const st of cf.at(r, c) || []) style = cfApply(style, st);
            if (style) dst.style = style;
          }
        }
        rowMaps.push(rowMap);
        if (ai < areas.length - 1 && nr) ns.getRow(nr).addPageBreak();     // 範囲ごとに改ページ
      });
      // セル結合: 見えている部分だけで結合し直す（左上が隠れていたら、その値を新しい左上に入れる）
      for (const m of Object.values(ws._merges || {}).map((d) => d.range)) {
        const g = parseRange(m.replace(/\$/g, '')); if (!g) continue;
        areas.forEach((a, ai) => {
          const r0 = Math.max(g.r0, a.r0), r1 = Math.min(g.r1, a.r1), c0 = Math.max(g.c0, a.c0), c1 = Math.min(g.c1, a.c1);
          if (r0 > r1 || c0 > c1) return;
          const rows = [], cols = [];
          for (let r = r0; r <= r1; r++) if (rowMaps[ai].has(r)) rows.push(rowMaps[ai].get(r));
          for (let c = c0; c <= c1; c++) if (colMap.has(c)) cols.push(colMap.get(c));
          if (!rows.length || !cols.length) return;
          if (g.r0 < a.r0 || g.c0 < a.c0 || g.r1 > a.r1 || g.c1 > a.c1) cut++;
          const tl = ns.getCell(rows[0], cols[0]), master = ws.getCell(g.r0, g.c0);
          if (tl.value == null) { const v = plainValue(master.value); if (v != null) tl.value = v; tl.style = clone(master.style); }
          if (rows.length > 1 || cols.length > 1) { try { ns.mergeCells(rows[0], cols[0], rows[rows.length - 1], cols[cols.length - 1]); } catch (e) { /* 重なり */ } }
        });
      }
      // 画像: 左上がこのシートの見えている所にあるものを、同じ位置関係で貼る
      // 画像: 列番号・行番号と、その中のずれ（EMU）のまま移す。隠れた列・行にかかる端は、次の見えている列・行の頭にそろえる
      const lastC = nc, lastR = nr;
      const mapC = (n, off) => { const c = n + 1; if (colMap.has(c)) return { nativeCol: colMap.get(c) - 1, nativeColOff: off }; for (let k = c + 1; k <= cMax; k++) if (colMap.has(k)) return { nativeCol: colMap.get(k) - 1, nativeColOff: 0 }; return c > cMax ? { nativeCol: lastC, nativeColOff: 0 } : null; };
      const mapR = (n, off) => { const r = n + 1; for (const rm of rowMaps) if (rm.has(r)) return { nativeRow: rm.get(r) - 1, nativeRowOff: off }; for (let k = r + 1; k <= areas[areas.length - 1].r1; k++) for (const rm of rowMaps) if (rm.has(k)) return { nativeRow: rm.get(k) - 1, nativeRowOff: 0 }; return { nativeRow: lastR, nativeRowOff: 0 }; };
      imgList.forEach((im, k) => {
        if (placed.has(k)) return;
        const rg = im.range || {}, tl = rg.tl; if (!tl) return;
        const ic = tl.nativeCol + 1, ir = tl.nativeRow + 1;
        if (!areas.some((a) => a.c0 <= ic && ic <= a.c1 && a.r0 <= ir && ir <= a.r1)) return;   // 左上がこのシートの印刷範囲の中か
        if (!colMap.has(ic) || ![...rowMaps].some((rm) => rm.has(ir))) return;                     // 左上が隠れた列・行
        const media = src.getImage(+im.imageId); if (!media || !media.buffer) return;
        const id = out.addImage({ buffer: media.buffer, extension: media.extension || 'png' });
        const t0 = Object.assign(mapC(tl.nativeCol, tl.nativeColOff), mapR(tl.nativeRow, tl.nativeRowOff));
        if (rg.br) { const b0 = mapC(rg.br.nativeCol, rg.br.nativeColOff), b1 = mapR(rg.br.nativeRow, rg.br.nativeRowOff); if (b0) { ns.addImage(id, { tl: t0, br: Object.assign(b0, b1), editAs: rg.editAs || 'oneCell' }); placed.add(k); return; } }
        if (rg.ext) { ns.addImage(id, { tl: t0, ext: rg.ext, editAs: 'oneCell' }); placed.add(k); }
      });
      // 印刷の設定
      const ps = ws.pageSetup || {};
      for (const k of PAGE_KEYS) if (ps[k] !== undefined && ps[k] !== null) ns.pageSetup[k] = clone(ps[k]);
      ns.pageSetup.printArea = nr && nc ? `A1:${colLetter(nc)}${nr}` : undefined;
      if (ps.printTitlesRow) { const [t0, t1] = ps.printTitlesRow.split(':').map(Number); const rm = rowMaps[0], a = []; for (let r = t0; r <= t1; r++) if (rm.has(r)) a.push(rm.get(r)); if (a.length) ns.pageSetup.printTitlesRow = `${a[0]}:${a[a.length - 1]}`; }
      if (ws.headerFooter) ns.headerFooter = clone(ws.headerFooter);
      return { missing, cut };
    }
    if (noDrawings) warnings.unshift('このファイルの画像・図形の情報は読み込めなかったため、含めていません（表の部分は変換しました）');
    if (!sheetsOut) return { buffer: null, warnings, noArea };
    if (opts.keep) return { workbook: out, source: src, font: srcFont, warnings, noArea };   // 印刷イメージの表示用（xlsview.js）: 書き出さずに渡す
    // 標準フォントを元のファイルと同じにする（列幅の単位がそろう）
    const buffer = await useSourceDefaultFont(new Uint8Array(await out.xlsx.writeBuffer()), srcFont);
    return { buffer, warnings, noArea };
  }
  function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; }

  global.Excel2Plain = { convert, inspect };
})(typeof window !== 'undefined' ? window : globalThis);
