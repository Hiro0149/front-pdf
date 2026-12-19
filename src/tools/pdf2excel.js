/*
 * PDF → Excel 変換エンジン（データ優先 / 見た目優先）
 * 依存: pdf.js 3.x (pdfjsLib), ExcelJS 4.x
 * すべてブラウザ内で処理し、外部への通信はしない。
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------
  // 定数・設定
  // ---------------------------------------------------------------
  const PX = 0.75;              // 1px = 0.75pt（96dpi）
  const MDW = 8;                // 標準フォント(游ゴシック 11)の最大数字幅 px（lib の ExcelJS を修正して固定）
  const EMU_PER_PT = 12700;
  const CFG = {
    padX: 2.25,                 // Excel のセル内左右余白(pt)
    bigGapEm: 1.6,              // これ以上の空白で別の文字列として分ける(em)
    clusterTol: 0.8,            // 境界線をまとめる許容差(pt)
    whiteLevel: 0xF8,           // これ以上明るい塗りは「白」とみなす
    renderScale: 2,             // 図形を画像化するときの解像度倍率
    jointTol: 1.5,              // 縦線と横線が交わるとみなす許容差(pt)
    coordTol: 1.0,              // 交点の座標を同じ列・行とみなす許容差(pt)
  };

  // ---------------------------------------------------------------
  // 行列・色などの小物
  // ---------------------------------------------------------------
  const mul = (a, b) => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const h2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

  function colorFromArgs(args) {
    if (!args || !args.length) return '000000';
    if (typeof args[0] === 'string') return args[0].replace('#', '').toUpperCase().slice(0, 6);
    return (h2(args[0]) + h2(args[1]) + h2(args[2])).toUpperCase();
  }
  function isWhite(hex) {
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    return r >= CFG.whiteLevel && g >= CFG.whiteLevel && b >= CFG.whiteLevel;
  }
  function colName(n) { // 1 → A
    let s = '';
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  // ---------------------------------------------------------------
  // フォント名の変換と、Excel で文字が欠けない行の高さ
  // （係数は Excel 16 の行の高さの自動調整で実測した値）
  // ---------------------------------------------------------------
  const FONT_MAP = [
    [/MS-?PGothic|MSPGothic|ＭＳ\s?Ｐゴシック/i, 'ＭＳ Ｐゴシック'],
    [/MS-?UI-?Gothic|MS UI Gothic/i, 'MS UI Gothic'],
    [/MS-?Gothic|ＭＳ\s?ゴシック/i, 'ＭＳ ゴシック'],
    [/MS-?PMincho|ＭＳ\s?Ｐ明朝/i, 'ＭＳ Ｐ明朝'],
    [/MS-?Mincho|ＭＳ\s?明朝/i, 'ＭＳ 明朝'],
    [/YuGothic-?UI|Yu Gothic UI/i, 'Yu Gothic UI'],
    [/YuGo|Yu ?Gothic|游ゴシック/i, '游ゴシック'],
    [/YuMin|Yu ?Mincho|游明朝/i, '游明朝'],
    [/Meiryo-?UI|Meiryo UI/i, 'Meiryo UI'],
    [/Meiryo|メイリオ/i, 'メイリオ'],
    [/BIZ.?UDPGothic|BIZ ?UDPゴシック/i, 'BIZ UDPゴシック'],
    [/BIZ.?UDGothic|BIZ ?UDゴシック/i, 'BIZ UDゴシック'],
    [/BIZ.?UDPMincho|BIZ ?UDP明朝/i, 'BIZ UDP明朝 Medium'],
    [/BIZ.?UDMincho|BIZ ?UD明朝/i, 'BIZ UD明朝 Medium'],
    [/HG.?Maru.?Gothic|HG丸ｺﾞｼｯｸ|HG丸ゴシック/i, 'HG丸ｺﾞｼｯｸM-PRO'],
    [/HG.?Soei.?Kaku.?Gothic|HG創英角ｺﾞｼｯｸ/i, 'HG創英角ｺﾞｼｯｸUB'],
    [/HG.?Gothic.?E|HGｺﾞｼｯｸE/i, 'HGｺﾞｼｯｸE'],
    [/HG.?Gothic.?M|HGｺﾞｼｯｸM/i, 'HGｺﾞｼｯｸM'],
    [/HG.?Mincho.?E|HG明朝E/i, 'HG明朝E'],
    [/HG.?Mincho.?B|HG明朝B/i, 'HG明朝B'],
    [/HG.?Seikai|HG正楷書/i, 'HG正楷書体-PRO'],
    [/HG.?Kyokasho|HG教科書/i, 'HG教科書体'],
    [/Calibri/i, 'Calibri'], [/Cambria/i, 'Cambria'],
    [/Century.?Gothic/i, 'Century Gothic'], [/Century/i, 'Century'],
    [/Arial|Helvetica/i, 'Arial'], [/Times/i, 'Times New Roman'],
    [/Courier/i, 'Courier New'], [/Verdana/i, 'Verdana'], [/Tahoma/i, 'Tahoma'],
    [/Segoe/i, 'Segoe UI'],
  ];
  const SERIF_RE = /Mincho|Ming|Serif|明朝|Song|KozMin|HiraMin|Hiragino.?Mincho|Times|Roman/i;

  function decodeFontName(name) {
    if (!name) return '';
    name = String(name).replace(/^[A-Z]{6}\+/, '');
    if (/[\x80-\xff]/.test(name) && !/[^\x00-\xff]/.test(name)) {
      const bytes = Uint8Array.from(name, (c) => c.charCodeAt(0));
      for (const enc of ['utf-8', 'shift_jis']) {
        try { return new TextDecoder(enc, { fatal: true }).decode(bytes); } catch (e) { /* 次を試す */ }
      }
    }
    return name;
  }
  function mapFontName(raw) { return matchFontName(raw) || (SERIF_RE.test(decodeFontName(raw)) ? 'ＭＳ Ｐ明朝' : 'ＭＳ Ｐゴシック'); }
  // HG フォント（P＝プロポーショナル、S＝かなプロポーショナル の種類あり）
  const HG_MAP = [
    [/Mincho-?B/i, '明朝B'], [/Mincho-?E/i, '明朝E'], [/Gothic-?E/i, 'ｺﾞｼｯｸE'], [/Gothic-?M/i, 'ｺﾞｼｯｸM'],
    [/SoeiKakugothic/i, '創英角ｺﾞｼｯｸUB'], [/SoeiKakupop/i, '創英角ﾎﾟｯﾌﾟ体'], [/SoeiPresence/i, '創英ﾌﾟﾚｾﾞﾝｽEB'],
    [/Kyokasho/i, '教科書体'], [/Gyosho/i, '行書体'],
  ];
  function matchFontName(raw) {
    const n = decodeFontName(raw);
    const hg = /HG(P|S)?([A-Z][A-Za-z-]*)/.exec(n);
    if (hg && !/Maru|Seikai/i.test(hg[2])) {
      for (const [re, jp] of HG_MAP) if (re.test(hg[2])) return 'HG' + (hg[1] || '') + jp;
    }
    for (const [re, excel] of FONT_MAP) if (re.test(n)) return excel;
    return null;
  }

  // 名前のわからないフォント（例: CIDFont+F1）は、文字幅を各フォントと比べて推定する
  const GUESS_CANDIDATES = [
    ['ＭＳ Ｐゴシック', 'MS PGothic'], ['ＭＳ ゴシック', 'MS Gothic'], ['ＭＳ Ｐ明朝', 'MS PMincho'], ['ＭＳ 明朝', 'MS Mincho'],
    ['游ゴシック', 'Yu Gothic'], ['游明朝', 'Yu Mincho'], ['メイリオ', 'Meiryo'], ['Meiryo UI', 'Meiryo UI'],
    ['BIZ UDPゴシック', 'BIZ UDPGothic'], ['BIZ UDゴシック', 'BIZ UDGothic'], ['HG丸ｺﾞｼｯｸM-PRO', 'HGMaruGothicMPRO'],
    ['Calibri', 'Calibri'], ['Arial', 'Arial'], ['Century', 'Century'], ['Times New Roman', 'Times New Roman'],
  ];
  let measureCtx = null;
  const installedCache = new Map();
  function getMeasureCtx() {
    if (measureCtx) return measureCtx;
    if (typeof document === 'undefined') return null;
    measureCtx = document.createElement('canvas').getContext('2d');
    return measureCtx;
  }
  function isInstalled(css) {
    if (installedCache.has(css)) return installedCache.get(css);
    const ctx = getMeasureCtx();
    const probe = 'mmmmWWWwwiil1あいう漢字０１';
    let found = false;
    for (const fb of ['monospace', 'serif', 'sans-serif']) {
      ctx.font = `72px ${fb}`; const a = ctx.measureText(probe).width;
      ctx.font = `72px "${css}", ${fb}`; const b = ctx.measureText(probe).width;
      if (Math.abs(a - b) > 0.5) { found = true; break; }
    }
    installedCache.set(css, found);
    return found;
  }
  function guessFont(samples) {
    const ctx = getMeasureCtx();
    if (!ctx || samples.length < 3) return null;
    let best = null, bestErr = Infinity;
    const hasCJK = samples.some((s) => s.u.charCodeAt(0) >= 0x3000);
    for (const [excel, css] of GUESS_CANDIDATES) {
      if (hasCJK && !/[^\x00-\x7f]/.test(excel) && excel !== 'Meiryo UI') continue; // 和文があれば和文フォントだけ
      if (!isInstalled(css)) continue;
      ctx.font = `100px "${css}"`;
      let err = 0;
      for (const s of samples) err += Math.abs(ctx.measureText(s.u).width / 100 - s.w);
      err /= samples.length;
      if (err < bestErr) { bestErr = err; best = excel; }
    }
    return bestErr <= 0.04 ? best : null;
  }
  // 文字（gjpqy の下側や上の点まで）が欠けずに表示される行の高さ ÷ フォントサイズ。
  // Excel 16 で 36pt の文字を行の高さを変えて PDF に書き出し、目で確認した値。
  // （行の高さの自動調整の値はもっと大きいが、そこまでなくても欠けない）
  function lineFactor(font) {
    if (/^メイリオ/.test(font)) return 1.3;
    if (/^游|Yu Gothic UI|Meiryo UI|Segoe UI|Century Gothic/.test(font)) return 1.22;
    if (/Calibri|Times|Courier|Arial|Century|Verdana|Tahoma|Cambria/.test(font)) return 1.18;
    return 1.12; // ＭＳ系・HG系・BIZ UD系
  }
  /** そのフォント・サイズの文字が欠けずに収まる行の高さ(pt) */
  function requiredHeight(font, size) {
    return Math.ceil((size * lineFactor(font)) / PX - 0.05) * PX;
  }

  /** 埋め込みフォント（TrueType/OpenType）の name テーブルからフォント名を取り出す */
  function sfntNames(data) {
    const out = [];
    try {
      if (!data || data.length < 12) return out;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const numTables = dv.getUint16(4);
      for (let i = 0; i < numTables; i++) {
        const rec = 12 + i * 16;
        const tag = String.fromCharCode(data[rec], data[rec + 1], data[rec + 2], data[rec + 3]);
        if (tag !== 'name') continue;
        const off = dv.getUint32(rec + 8);
        const count = dv.getUint16(off + 2), strOff = off + dv.getUint16(off + 4);
        for (let k = 0; k < count; k++) {
          const r = off + 6 + k * 12;
          const pid = dv.getUint16(r), eid = dv.getUint16(r + 2), nid = dv.getUint16(r + 6);
          const len = dv.getUint16(r + 8), so = dv.getUint16(r + 10);
          if (![1, 4, 6, 16].includes(nid)) continue;
          const bytes = data.subarray(strOff + so, strOff + so + len);
          let s = '';
          if (pid === 3 || pid === 0) s = new TextDecoder('utf-16be').decode(bytes);
          else if (pid === 1 && eid === 1) s = new TextDecoder('shift_jis').decode(bytes);
          else if (pid === 1) s = String.fromCharCode(...bytes);
          if (s) out.push(s);
        }
      }
    } catch (e) { /* 読めなければ空 */ }
    return out;
  }
  /** Excel のフォントサイズ（0.5 刻み） */
  const excelSize = (s) => Math.max(1, Math.round(s * 2) / 2);

  // ---------------------------------------------------------------
  // 1) ページ解析: 描画命令をたどって 文字・罫線・塗り・図形 を取り出す
  // ---------------------------------------------------------------
  async function analyzePage(page) {
    const OPS = pdfjsLib.OPS;
    const viewport = page.getViewport({ scale: 1 });
    const VT = viewport.transform;
    const opList = await page.getOperatorList();
    const fnArray = opList.fnArray, argsArray = opList.argsArray;

    // 使われているフォントを先に読み込む
    const fontIds = new Set();
    for (let i = 0; i < fnArray.length; i++) {
      if (fnArray[i] === OPS.setFont) fontIds.add(argsArray[i][0]);
      else if (fnArray[i] === OPS.setGState) {
        for (const [k, v] of argsArray[i][0] || []) if (k === 'Font' && v) fontIds.add(v[0]);
      }
    }
    const fonts = {};
    await Promise.all([...fontIds].map((id) => new Promise((res) => {
      const t = setTimeout(res, 3000);
      try { page.commonObjs.get(id, (f) => { fonts[id] = f; clearTimeout(t); res(); }); } catch (e) { clearTimeout(t); res(); }
    })));
    const fontInfo = {};
    for (const id of Object.keys(fonts)) {
      const f = fonts[id] || {};
      let raw = decodeFontName(f.name || f.fallbackName || '');
      // 名前でわからないときは、埋め込まれたフォント本体の名前を見る
      if (!matchFontName(raw)) {
        const inner = sfntNames(f.data).find((n) => matchFontName(n));
        if (inner) raw = `${raw}[${inner}]`;
      }
      fontInfo[id] = {
        excel: mapFontName(raw), raw, matched: !!matchFontName(raw), samples: new Map(),
        bold: !!f.bold || /Bold|Black|Heavy|W[6-9]\b|Semibold|Demi|-B\b|UB\b/i.test(raw),
        italic: !!f.italic || /Italic|Oblique/i.test(raw),
        ascent: clamp(typeof f.ascent === 'number' && f.ascent > 0 ? f.ascent : 0.88, 0.6, 1.1),
        descent: clamp(typeof f.descent === 'number' && f.descent < 0 ? f.descent : -0.12, -0.4, 0),
        fontMatrix: f.fontMatrix || [0.001, 0, 0, 0.001, 0, 0],
        vertical: !!f.vertical,
      };
    }

    const glyphs = [], hSegs = [], vSegs = [], fills = [], dots = [], vectorBoxes = [], rasterBoxes = [];
    const newState = () => ({
      ctm: [1, 0, 0, 1, 0, 0], fill: '000000', stroke: '000000', fillPattern: false, lw: 1, dash: [], clip: null,
      font: null, size: 0, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, mode: 0,
      tm: [1, 0, 0, 1, 0, 0], tx: 0, ty: 0, lx: 0, ly: 0,
    });
    let st = newState();
    const stack = [];
    let path = [];          // サブパスの配列
    let cur = null;         // 現在のサブパス
    let seq = 0;

    const save = () => stack.push({ ...st, ctm: st.ctm.slice(), dash: st.dash.slice(), tm: st.tm.slice() });
    const restore = () => { if (stack.length) st = stack.pop(); };

    // 座標は 0.001pt に丸める。pdf.js 4.x 以降は座標を Float32 で渡すため、3.x との誤差（1e-6pt 程度）が
    // 線をまとめる・列を分けるしきい値をまたいで結果が揺れないようにする（印刷には影響しない細かさ）
    const q3 = (v) => Math.round(v * 1000) / 1000;
    function newSub(x, y) { cur = { pts: [[x, y]], types: [], closed: false, rect: false }; path.push(cur); }

    function constructPath(ops, coords) {
      let j = 0;
      for (const op of ops) {
        switch (op) {
          case OPS.moveTo: newSub(q3(coords[j++]), q3(coords[j++])); break;
          case OPS.lineTo: {
            const x = q3(coords[j++]), y = q3(coords[j++]);
            if (!cur) newSub(x, y); else { cur.pts.push([x, y]); cur.types.push('L'); }
            break;
          }
          case OPS.curveTo: case OPS.curveTo2: case OPS.curveTo3: {
            const n = op === OPS.curveTo ? 6 : 4;
            const c = Array.from(coords.slice(j, j + n), q3); j += n;
            if (!cur) newSub(c[n - 2], c[n - 1]);
            cur.pts.push([c[n - 2], c[n - 1]]); cur.types.push('C');
            cur.ctrl = (cur.ctrl || []).concat(c);
            break;
          }
          case OPS.closePath: if (cur) { cur.closed = true; } break;
          case OPS.rectangle: {
            const x = coords[j++], y = coords[j++], w = coords[j++], h = coords[j++];
            const x0 = q3(x), y0 = q3(y), x1 = q3(x + w), y1 = q3(y + h);
            path.push({ pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], types: ['L', 'L', 'L'], closed: true, rect: true });
            cur = null;
            break;
          }
          default: break;
        }
      }
    }

    // pdf.js 4.x 以降の形式: constructPath の引数は [塗り/線の命令, [Float32Array], minMax]。
    // データは DrawOPS（0=moveTo 1=lineTo 2=curveTo 3=quadraticCurveTo 4=closePath）と座標の並び。
    // 四角形（re）も moveTo/lineTo×3/closePath に展開されて届く。
    function constructPathDraw(data) {
      if (!data) return;
      let j = 0;
      const n = data.length;
      while (j < n) {
        switch (data[j++]) {
          case 0: newSub(q3(data[j++]), q3(data[j++])); break;
          case 1: {
            const x = q3(data[j++]), y = q3(data[j++]);
            if (!cur) newSub(x, y); else { cur.pts.push([x, y]); cur.types.push('L'); }
            break;
          }
          case 2: case 3: {
            const k = data[j - 1] === 2 ? 6 : 4;
            const c = Array.from(data.subarray ? data.subarray(j, j + k) : data.slice(j, j + k), q3); j += k;
            if (!cur) newSub(c[k - 2], c[k - 1]);
            cur.pts.push([c[k - 2], c[k - 1]]); cur.types.push('C');
            cur.ctrl = (cur.ctrl || []).concat(c);
            break;
          }
          case 4:
            if (cur) {
              cur.closed = true;
              // 軸に沿った4点の閉じた形は、旧形式の rectangle と同じ扱いにする
              const p = cur.pts;
              if (p.length === 4 && cur.types.every((t) => t === 'L') &&
                  ((p[0][1] === p[1][1] && p[1][0] === p[2][0] && p[2][1] === p[3][1] && p[3][0] === p[0][0]) ||
                   (p[0][0] === p[1][0] && p[1][1] === p[2][1] && p[2][0] === p[3][0] && p[3][1] === p[0][1]))) cur.rect = true;
            }
            break;
          default: j = n; break; // 想定外のデータは読み飛ばす
        }
      }
    }

    // 切り抜き（クリップ）の範囲。見えない所に描かれた文字（Word の印刷でページからはみ出した行など）を拾わないため。
    // pdf.js 3.x は 形 → clip → endPath、4.x 以降は clip → constructPath（形）の順に来る
    let pendingClip = false;
    function applyClip() {
      const M = mul(VT, st.ctm); const pts = [];
      for (const sp of path) for (const p of sp.pts) pts.push(apply(M, p[0], p[1]));
      if (!pts.length) return;
      const b = bboxOf(pts), c = st.clip;
      st.clip = c ? { x0: Math.max(c.x0, b.x0), y0: Math.max(c.y0, b.y0), x1: Math.min(c.x1, b.x1), y1: Math.min(c.y1, b.y1) } : b;
    }
    function onClip() { if (path.length) applyClip(); else pendingClip = true; }

    function paintOp(op) {
      switch (op) {
        case OPS.stroke: case OPS.closeStroke: paintPath(true, false); break;
        case OPS.fill: case OPS.eoFill: paintPath(false, true); break;
        case OPS.fillStroke: case OPS.eoFillStroke: case OPS.closeFillStroke: case OPS.closeEOFillStroke: paintPath(true, true); break;
        case OPS.endPath: path = []; cur = null; break;
        default: break;
      }
    }

    function bboxOf(pts) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      return { x0, y0, x1, y1 };
    }

    function addRuleSeg(a, b, width, color, dash) {
      const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
      const dashed = dash && dash.length > 0 && dash.some((d) => d > 0);
      const dotted = dashed && Math.max(...dash) <= 2;
      if (dy < 0.4 && dx > 0.3) {
        hSegs.push({ c: (a[1] + b[1]) / 2, a0: Math.min(a[0], b[0]), a1: Math.max(a[0], b[0]), w: width, color, dashed, dotted, pieces: 1, pieceLen: dx });
      } else if (dx < 0.4 && dy > 0.3) {
        vSegs.push({ c: (a[0] + b[0]) / 2, a0: Math.min(a[1], b[1]), a1: Math.max(a[1], b[1]), w: width, color, dashed, dotted, pieces: 1, pieceLen: dy });
      } else if (dx > 0.3 || dy > 0.3) {
        return false; // 斜めの線
      }
      return true;
    }

    function addFillRect(bb, color) {
      const w = bb.x1 - bb.x0, h = bb.y1 - bb.y0;
      if (w <= 0.05 && h <= 0.05) return;
      if (w <= 2.6 && h <= 2.6) { dots.push({ ...bb, color }); return; }
      if (h <= 2.6 && w > h * 2) { hSegs.push({ c: (bb.y0 + bb.y1) / 2, a0: bb.x0, a1: bb.x1, w: h, color, dashed: false, dotted: false, pieces: 1, pieceLen: w }); return; }
      if (w <= 2.6 && h > w * 2) { vSegs.push({ c: (bb.x0 + bb.x1) / 2, a0: bb.y0, a1: bb.y1, w, color, dashed: false, dotted: false, pieces: 1, pieceLen: h }); return; }
      fills.push({ ...bb, color, seq: seq++ });
    }

    function paintPath(doStroke, doFill) {
      const M = mul(VT, st.ctm);
      const scale = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
      const lw = Math.max(st.lw * scale, 0.25);
      for (const sp of path) {
        const pts = sp.pts.map((p) => apply(M, p[0], p[1]));
        const hasCurve = sp.types.includes('C');
        // 直線部分が軸に沿っているか
        const segs = [];
        for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i], sp.types[i - 1]]);
        if (sp.closed && pts.length > 2) segs.push([pts[pts.length - 1], pts[0], 'L']);
        let axisLines = 0, diagonal = false, curveSize = 0;
        for (const [a, b, t] of segs) {
          if (t === 'C') { const bb = bboxOf([a, b]); curveSize = Math.max(curveSize, bb.x1 - bb.x0, bb.y1 - bb.y0); continue; }
          const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
          if (dx < 0.4 || dy < 0.4) { if (dx + dy > 0.3) axisLines++; } else diagonal = true;
        }
        const bb = bboxOf(pts);
        const bw = bb.x1 - bb.x0, bh = bb.y1 - bb.y0;
        // 角丸の四角形: 直線＋小さな曲線 → 四角形として扱う
        const roundedRect = hasCurve && !diagonal && axisLines >= 2 && curveSize <= Math.max(14, 0.25 * Math.min(bw, bh));
        const rectLike = (sp.rect || (!hasCurve && !diagonal && sp.closed && pts.length <= 5) || roundedRect);

        if (doFill && !st.fillPattern) {
          if (rectLike) addFillRect(bb, st.fill);
          else if (bw > 1 && bh > 1) vectorBoxes.push(bb);
        }
        if (doStroke) {
          if (hasCurve && !roundedRect) { vectorBoxes.push(bb); }
          for (const [a, b, t] of segs) {
            if (t === 'C') continue;
            const ok = addRuleSeg(a, b, lw, st.stroke, st.dash);
            if (!ok) vectorBoxes.push(bboxOf([a, b]));
          }
        }
      }
      path = []; cur = null;
    }

    function showText(glyphArr) {
      const fi = fontInfo[st.font] || { excel: 'ＭＳ Ｐゴシック', raw: '', bold: false, italic: false, ascent: 0.88, descent: -0.12, fontMatrix: [0.001, 0, 0, 0.001, 0, 0], vertical: false };
      const size = st.size, hs = st.hs, fm0 = fi.fontMatrix[0] || 0.001;
      const M = mul(mul(VT, st.ctm), st.tm);
      const devSize = size * Math.hypot(M[2], M[3]);
      const angle = Math.round((Math.atan2(M[1], M[0]) * 180) / Math.PI);
      const invisible = st.mode === 3 || st.mode === 7;
      const color = (st.mode === 1 || st.mode === 5) ? st.stroke : st.fill;
      const bold = fi.bold || st.mode === 2 || st.mode === 6;
      let x = 0;
      for (const g of glyphArr) {
        if (typeof g === 'number') { x += (fi.vertical ? 1 : -1) * g * size / 1000; continue; }
        if (!g) continue;
        const spacing = (g.isSpace ? st.ws : 0) + st.cs;
        let gx0, gx1, gy0, gy1, adv;
        if (fi.vertical) {
          adv = (g.vmetric ? -g.vmetric[0] * fm0 * size : size) + spacing;
          gx0 = st.tx - size / 2; gx1 = st.tx + size / 2;
          gy1 = st.ty - x; gy0 = gy1 - Math.abs(adv - spacing);
        } else {
          const w = (g.width || 0) * fm0 * size;
          adv = w + spacing;
          gx0 = st.tx + x * hs; gx1 = gx0 + w * hs;
          gy0 = st.ty + st.rise + fi.descent * size; gy1 = st.ty + st.rise + fi.ascent * size;
        }
        const u = g.unicode || '';
        if (fi.samples && !fi.matched && !fi.vertical && u.length === 1 && !g.isSpace && g.width > 0 && fi.samples.size < 400) {
          fi.samples.set(u, g.width * fm0);
        }
        if (!invisible && u !== '' && devSize > 0.5) {
          const c = [apply(M, gx0, gy0), apply(M, gx1, gy0), apply(M, gx1, gy1), apply(M, gx0, gy1)];
          const bb = bboxOf(c), mx = (bb.x0 + bb.x1) / 2, my = (bb.y0 + bb.y1) / 2, cl = st.clip;
          // 文字の中心が、ページの外か切り抜きの外にあるものは見えないので拾わない
          if (mx < 0 || my < 0 || mx > viewport.width || my > viewport.height || (cl && (mx < cl.x0 || mx > cl.x1 || my < cl.y0 || my > cl.y1))) { x += adv; continue; }
          const o = apply(M, gx0, fi.vertical ? gy1 : st.ty + st.rise);
          glyphs.push({
            u, space: !!g.isSpace || /^\s+$/.test(u), ...bb, ox: o[0], oy: o[1],
            size: devSize, angle, vertical: fi.vertical, color, bold, italic: fi.italic,
            fontId: st.font, font: fi.excel, rawFont: fi.raw, seq: seq++,
          });
        }
        x += adv;
      }
      if (fi.vertical) st.ty -= x; else st.tx += x * hs;
    }

    function imageBox(src) {
      const M = mul(VT, st.ctm);
      // src: 画像そのもの（XObject の id か、インライン画像のデータ）。貼るときにページではなく画像だけを描くのに使う
      rasterBoxes.push({ ...bboxOf([apply(M, 0, 0), apply(M, 1, 0), apply(M, 1, 1), apply(M, 0, 1)]), M, src: src || null });
    }

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i], a = argsArray[i];
      switch (fn) {
        case OPS.save: save(); break;
        case OPS.restore: restore(); break;
        case OPS.transform: st.ctm = mul(st.ctm, a); break;
        case OPS.paintFormXObjectBegin: save(); if (a[0]) st.ctm = mul(st.ctm, a[0]); break;
        case OPS.paintFormXObjectEnd: restore(); break;
        case OPS.beginAnnotation: save(); if (a[2]) st.ctm = mul(st.ctm, a[2]); if (a[3]) st.ctm = mul(st.ctm, a[3]); break;
        case OPS.endAnnotation: restore(); break;
        case OPS.setLineWidth: st.lw = a[0]; break;
        case OPS.setDash: st.dash = (a[0] || []).slice(); break;
        case OPS.setGState:
          for (const [k, v] of a[0] || []) {
            if (k === 'LW') st.lw = v;
            else if (k === 'D') st.dash = (v && v[0]) ? v[0].slice() : [];
            else if (k === 'Font' && v) { st.font = v[0]; st.size = v[1]; }
          }
          break;
        case OPS.setFillRGBColor: st.fill = colorFromArgs(a); st.fillPattern = false; break;
        case OPS.setStrokeRGBColor: st.stroke = colorFromArgs(a); break;
        case OPS.setFillColorN: st.fillPattern = true; break;
        case OPS.constructPath:
          if (typeof a[0] === 'number') { constructPathDraw(a[1] && a[1][0]); if (pendingClip) { applyClip(); pendingClip = false; } paintOp(a[0]); } // pdf.js 4.x 以降
          else constructPath(a[0], a[1]);                                                    // pdf.js 3.x
          break;
        case OPS.stroke: case OPS.closeStroke: case OPS.fill: case OPS.eoFill:
        case OPS.fillStroke: case OPS.eoFillStroke: case OPS.closeFillStroke: case OPS.closeEOFillStroke:
        case OPS.endPath: paintOp(fn); break;
        case OPS.setFillTransparent: st.fillPattern = true; break;   // 4.x 以降: 塗りなし（Pattern /None など）
        case OPS.clip: case OPS.eoClip: onClip(); break;
        case OPS.beginText: st.tm = [1, 0, 0, 1, 0, 0]; st.tx = st.ty = st.lx = st.ly = 0; break;
        case OPS.setTextMatrix: {
          const m = a.length === 1 ? a[0] : a;
          st.tm = Array.from(m); st.tx = st.ty = st.lx = st.ly = 0; break;
        }
        case OPS.moveText: st.lx += a[0]; st.ly += a[1]; st.tx = st.lx; st.ty = st.ly; break;
        case OPS.setLeadingMoveText: st.lead = a[1]; st.lx += a[0]; st.ly += a[1]; st.tx = st.lx; st.ty = st.ly; break;
        case OPS.setLeading: st.lead = -a[0]; break;
        case OPS.nextLine: st.ly += st.lead; st.tx = st.lx; st.ty = st.ly; break;
        case OPS.setCharSpacing: st.cs = a[0]; break;
        case OPS.setWordSpacing: st.ws = a[0]; break;
        case OPS.setHScale: st.hs = a[0] / 100; break;
        case OPS.setTextRise: st.rise = a[0]; break;
        case OPS.setTextRenderingMode: st.mode = a[0]; break;
        case OPS.setFont: st.font = a[0]; st.size = a[1]; break;
        case OPS.showText: showText(a[0]); break;
        case OPS.paintImageXObject: imageBox(typeof a[0] === 'string' ? { id: a[0] } : null); break;
        case OPS.paintInlineImageXObject: imageBox(a[0] && (a[0].data || a[0].bitmap) ? { img: a[0] } : null); break;
        case OPS.paintImageMaskXObject: case OPS.paintImageXObjectRepeat: case OPS.paintSolidColorImageMask:
          imageBox(); break;
        default: break;
      }
    }

    // 名前でわからなかったフォントを文字幅から推定
    for (const fi of Object.values(fontInfo)) {
      if (fi.matched || !fi.samples.size) continue;
      const g = guessFont([...fi.samples].map(([u, w]) => ({ u, w })));
      if (g) { fi.excel = g; fi.guessed = true; }
    }
    for (const g of glyphs) {
      const fi = fontInfo[g.fontId];
      if (fi) { g.font = fi.excel; if (fi.guessed) g.rawFont = `${fi.raw}(推定)`; }
    }

    return {
      width: viewport.width, height: viewport.height,
      glyphs, hSegs, vSegs, fills, dots, vectorBoxes, rasterBoxes,
    };
  }

  // ---------------------------------------------------------------
  // 2) 罫線の整理: 同じ直線上の細かい線をつなぐ／点線を見つける
  // ---------------------------------------------------------------
  function mergeRules(segs) {
    segs = segs.filter((s) => s.a1 - s.a0 > 0.2);
    segs.sort((p, q) => p.c - q.c || p.a0 - q.a0);
    // 同じ座標・太さ・色のグループに分ける
    const groups = [];
    for (const s of segs) {
      let g = null;
      for (let k = groups.length - 1; k >= 0 && k >= groups.length - 30; k--) {
        const G = groups[k];
        if (Math.abs(G.c - s.c) <= 0.6 && Math.abs(G.w - s.w) <= 0.6 && G.color === s.color && G.dashed === s.dashed) { g = G; break; }
      }
      if (!g) { g = { c: s.c, w: s.w, color: s.color, dashed: s.dashed, items: [] }; groups.push(g); }
      g.items.push(s);
    }
    const out = [];
    for (const g of groups) {
      g.items.sort((p, q) => p.a0 - q.a0);
      let curr = null;
      for (const s of g.items) {
        if (curr) {
          const gap = s.a0 - curr.a1;
          const shortPieces = (s.a1 - s.a0) <= 8 && curr.lastLen <= 8;
          // 2pt 程度までの途切れ（太い線と交わる所で切れている等）はつなぐ
          if (gap <= 0.8 || (gap <= 2.6 && !shortPieces)) { curr.a1 = Math.max(curr.a1, s.a1); curr.lastLen = s.a1 - s.a0; curr.pieces += 1; curr.len += s.a1 - s.a0; continue; }
          if (gap <= 6 && shortPieces) { curr.a1 = Math.max(curr.a1, s.a1); curr.lastLen = s.a1 - s.a0; curr.pieces += 1; curr.len += s.a1 - s.a0; curr.gapped = true; continue; }
          out.push(curr);
        }
        curr = { c: g.c, a0: s.a0, a1: s.a1, w: g.w, color: g.color, dashed: s.dashed, dotted: s.dotted, pieces: 1, len: s.a1 - s.a0, lastLen: s.a1 - s.a0, gapped: false };
      }
      if (curr) out.push(curr);
    }
    for (const r of out) {
      if (r.gapped) { r.dashed = true; r.dotted = r.len / r.pieces <= 2.2; }
    }
    return out.filter((r) => r.a1 - r.a0 >= 2.5);
  }

  // ---------------------------------------------------------------
  // 文字で描いた罫線（+---+ と | 、┌─┬─┐ と │ など）を本物の罫線にする。
  // 行ごとに「何番目の縦棒か」で列を対応づけ、列幅はいちばん広い行に合わせる。
  // （文字幅が文字ごとに違うフォントで縦棒がずれていても、まっすぐな表になる）
  // ---------------------------------------------------------------
  const TR_BAR = new Set(['|', '｜', '│', '┃', '║', '¦']);
  const TR_DASH = new Set(['-', '－', '=', '＝', '─', '━', '═', '―', '—', '╌', '╍', '┄', '┅', '┈', '┉']);
  const TR_JUNC = new Set(['+', '＋', ...'┌┐└┘├┤┬┴┼┏┓┗┛┣┫┳┻╋╔╗╚╝╠╣╦╩╬╭╮╯╰┠┨┯┷┿┝┥┰┸╂']);
  function trKind(u) {
    if (TR_BAR.has(u)) return 'bar';
    if (TR_DASH.has(u)) return 'dash';
    if (TR_JUNC.has(u)) return 'junc';
    return null;
  }
  function textRules(glyphs) {
    const h = [], v = [];
    const remove = new Set();
    const hz = glyphs.filter((g) => g.angle === 0 && !g.vertical).sort((a, b) => a.oy - b.oy);
    const lines = [];
    for (const g of hz) {
      const L = lines[lines.length - 1];
      if (L && Math.abs(g.oy - L.oy) <= 0.25 * Math.max(g.size, L.size)) { L.gs.push(g); L.size = Math.max(L.size, g.size); }
      else lines.push({ oy: g.oy, size: g.size, gs: [g] });
    }
    const cx = (g) => (g.x0 + g.x1) / 2;
    for (const L of lines) {
      L.gs.sort((a, b) => a.x0 - b.x0);
      const solid = L.gs.filter((g) => !g.space);
      L.solid = solid;
      if (!solid.length) continue;
      L.cy = solid.reduce((s, g) => s + (g.y0 + g.y1) / 2, 0) / solid.length;
      L.top = Math.min(...solid.map((g) => g.y0)); L.bot = Math.max(...solid.map((g) => g.y1));
      const kinds = solid.map((g) => trKind(g.u));
      const dashes = kinds.filter((k) => k === 'dash').length;
      L.isSep = dashes >= 3 && solid.every((g, i) => kinds[i] || g.u === ':');
      L.bounds = solid.filter((g, i) => kinds[i] === 'bar' || (L.isSep && kinds[i] === 'junc'));
      L.isTable = L.isSep || L.bounds.length >= 2;
    }
    const ok = lines.filter((L) => L.solid && L.solid.length);
    // 隣り合う「表の行」をまとめて 1 つの表にする
    const tables = [];
    let curT = null;
    for (let i = 0; i < ok.length; i++) {
      const L = ok[i];
      if (!L.isTable) { curT = null; continue; }
      const prev = curT && curT[curT.length - 1];
      if (prev && L.cy - prev.cy <= 2.8 * Math.max(L.size, prev.size)) curT.push(L);
      else { curT = [L]; tables.push(curT); }
    }
    for (const T of tables) {
      // 1 行だけで区切り線もないもの（例: 「A | B | C」）は表とみなさない
      if (T.length < 2 && !T[0].isSep) continue;
      const counts = new Map();
      for (const L of T) if (L.bounds.length >= 2) counts.set(L.bounds.length, (counts.get(L.bounds.length) || 0) + 1);
      let m = 0, best = 0;
      for (const [n, c] of counts) if (c > best || (c === best && n > m)) { m = n; best = c; }
      const structured = T.filter((L) => m >= 2 && L.bounds.length === m);
      // 列の境界: 左端はいちばん左、各列の幅はいちばん広い行に合わせる
      const X = [];
      if (structured.length) {
        X.push(Math.min(...structured.map((L) => cx(L.bounds[0]))));
        for (let k = 0; k < m - 1; k++) X.push(X[k] + Math.max(...structured.map((L) => cx(L.bounds[k + 1]) - cx(L.bounds[k]))));
      }
      T.forEach((L, t) => {
        const color = (L.bounds[0] || L.solid[0]).color;
        const heavy = L.solid.some((g) => /[━┃┏┓┗┛┣┫┳┻╋]/.test(g.u));
        const w = heavy ? 1.5 : 0.75;
        const top = t === 0 ? (L.isSep ? L.cy : L.top) : (T[t - 1].cy + L.cy) / 2;
        const bot = t === T.length - 1 ? (L.isSep ? L.cy : L.bot) : (L.cy + T[t + 1].cy) / 2;
        const isStructured = structured.includes(L);
        if (isStructured) {
          // 文字をそれぞれの列の中へ移す
          for (const g of L.gs) {
            if (L.bounds.includes(g)) continue;
            const gx = cx(g);
            let k = 0;
            while (k < m - 1 && cx(L.bounds[k + 1]) <= gx) k++;
            const d = X[k] - cx(L.bounds[k]);
            g.x0 += d; g.x1 += d; g.ox += d;
          }
          for (let k = 0; k < m; k++) v.push({ c: X[k], a0: top, a1: bot, w, color, dashed: false, dotted: false, pieces: 1 });
          if (L.isSep) h.push({ c: L.cy, a0: X[0], a1: X[m - 1], w, color, dashed: false, dotted: false, pieces: 1 });
        } else {
          for (const b of L.bounds) v.push({ c: cx(b), a0: top, a1: bot, w, color, dashed: false, dotted: false, pieces: 1 });
          if (L.isSep) {
            const first = L.solid[0], last = L.solid[L.solid.length - 1];
            const a0 = trKind(first.u) === 'dash' ? first.x0 : cx(first), a1 = trKind(last.u) === 'dash' ? last.x1 : cx(last);
            h.push({ c: L.cy, a0, a1, w, color, dashed: false, dotted: false, pieces: 1 });
          }
        }
        for (const g of L.bounds) remove.add(g);
        if (L.isSep) for (const g of L.gs) remove.add(g);
      });
    }
    return { glyphs: glyphs.filter((g) => !remove.has(g)), h, v, tables: tables.filter((T) => T.length >= 2 || T[0].isSep).length };
  }

  /** 罫線の端を、交わる（突き当たる）線の中心にそろえる。細い行・列ができるのを防ぐ */
  function snapRules(hRules, vRules) {
    const snap = (rules, others) => {
      for (const r of rules) {
        for (const k of ['a0', 'a1']) {
          let best = null, bd = Infinity;
          for (const o of others) {
            const d = Math.abs(o.c - r[k]);
            if (d <= o.w / 2 + 1.6 && o.a0 - 2 <= r.c && r.c <= o.a1 + 2 && d < bd) { bd = d; best = o; }
          }
          if (best) r[k] = best.c;
        }
      }
    };
    snap(hRules, vRules);
    snap(vRules, hRules);
  }

  // ---------------------------------------------------------------
  // 交点からセル（罫線で囲まれた最小の長方形）と表のまとまりを作る。
  // pdfplumber の table.py（edges_to_intersections / intersections_to_cells /
  // cells_to_tables、MIT License, Copyright (c) 2015, Jeremy Singer-Vine）を
  // JavaScript に移植し、pdf2excel の罫線の形 {c, a0, a1} に合わせて変更した。
  // 出典とライセンス全文は THIRD_PARTY_NOTICES.md を参照。
  // ---------------------------------------------------------------
  /**
   * 近い位置の線を 1 つにまとめ、線の位置 → まとめた位置 の対応を返す（pdfplumber の cluster_list と同じ連鎖のまとめ方）。
   * pdfplumber は平均の位置にするが、ここではいちばん長い線の位置にする
   * （平均だと実在しない位置になり、方眼に余分な行・列ができるため）
   */
  function clusterCoords(rules, tol) {
    const rs = rules.slice().sort((a, b) => a.c - b.c);
    const map = new Map();
    let group = [];
    const flush = () => {
      const main = group.reduce((m, r) => (r.a1 - r.a0 > m.a1 - m.a0 ? r : m), group[0]);
      for (const r of group) map.set(r.c, main.c);
      group = [];
    };
    for (const r of rs) {
      if (group.length && r.c > group[group.length - 1].c + tol) flush();
      group.push(r);
    }
    if (group.length) flush();
    return map;
  }

  function findCells(hRules, vRules) {
    const tol = CFG.jointTol;
    const vx = clusterCoords(vRules, CFG.coordTol);
    const hy = clusterCoords(hRules, CFG.coordTol);
    const key = (x, y) => x + '|' + y;
    // 交点: 縦線と横線が tol 以内で交わる点。その点を通る線の番号を覚えておく
    const pts = new Map();
    vRules.forEach((v, vi) => {
      hRules.forEach((h, hi) => {
        if (v.a0 <= h.c + tol && v.a1 >= h.c - tol && v.c >= h.a0 - tol && v.c <= h.a1 + tol) {
          const x = vx.get(v.c), y = hy.get(h.c), k = key(x, y);
          let p = pts.get(k);
          if (!p) { p = { x, y, v: new Set(), h: new Set() }; pts.set(k, p); }
          p.v.add(vi); p.h.add(hi);
        }
      });
    });
    const share = (a, b) => { for (const i of a) if (b.has(i)) return true; return false; };
    // 2 つの交点が同じ 1 本の線でつながっているか
    const connects = (p, q) => (p.x === q.x && share(p.v, q.v)) || (p.y === q.y && share(p.h, q.h));
    const points = [...pts.values()].sort((a, b) => a.x - b.x || a.y - b.y);
    const byX = new Map(), byY = new Map();
    for (const p of points) {
      if (!byX.has(p.x)) byX.set(p.x, []); byX.get(p.x).push(p); // y の小さい順
      if (!byY.has(p.y)) byY.set(p.y, []); byY.get(p.y).push(p); // x の小さい順
    }
    // 各交点を左上の角として、右・下・右下の角が線でつながる最小のセルを探す
    const cells = [];
    for (const p of points) {
      const below = byX.get(p.x).filter((q) => q.y > p.y);
      const right = byY.get(p.y).filter((q) => q.x > p.x);
      search: for (const b of below) {
        if (!connects(p, b)) continue;
        for (const r of right) {
          if (!connects(p, r)) continue;
          const br = pts.get(key(r.x, b.y));
          if (br && connects(br, r) && connects(br, b)) { cells.push({ L: p.x, T: p.y, R: r.x, B: b.y }); break search; }
        }
      }
    }
    const tables = cellsToTables(cells);
    for (const c of cells) c.table = -1;
    tables.forEach((t, i) => { for (const c of t) c.table = i; });
    return { cells, tables, joints: pts.size };
  }

  /** 角を共有するセルどうしを 1 つの表にまとめる（セルが 1 つだけのものは表としない） */
  function cellsToTables(cells) {
    const corners = (c) => [c.L + '|' + c.T, c.L + '|' + c.B, c.R + '|' + c.T, c.R + '|' + c.B];
    let remaining = cells.slice();
    const tables = [];
    let cur = [], curCorners = new Set();
    while (remaining.length) {
      const before = cur.length;
      for (const cell of remaining.slice()) {
        const cs = corners(cell);
        if (!cur.length || cs.some((k) => curCorners.has(k))) {
          for (const k of cs) curCorners.add(k);
          cur.push(cell);
          remaining = remaining.filter((c) => c !== cell);
        }
      }
      if (cur.length === before) { tables.push(cur); cur = []; curCorners = new Set(); }
    }
    if (cur.length) tables.push(cur);
    const top = (t) => t.reduce((m, c) => (c.T < m.T || (c.T === m.T && c.L < m.L) ? c : m), t[0]);
    return tables.filter((t) => t.length > 1).sort((a, b) => top(a).T - top(b).T || top(a).L - top(b).L);
  }

  /** 小さな点の並び → 点線 */
  function dotsToRules(dots, hSegs, vSegs) {
    const byY = new Map(), byX = new Map();
    for (const d of dots) {
      const cy = Math.round((d.y0 + d.y1) / 2 * 2) / 2, cx = Math.round((d.x0 + d.x1) / 2 * 2) / 2;
      if (!byY.has(cy)) byY.set(cy, []); byY.get(cy).push(d);
      if (!byX.has(cx)) byX.set(cx, []); byX.get(cx).push(d);
    }
    for (const [y, list] of byY) if (list.length >= 3) for (const d of list) hSegs.push({ c: y, a0: d.x0, a1: d.x1, w: Math.max(0.5, d.y1 - d.y0), color: d.color, dashed: false, dotted: false, pieces: 1 });
    for (const [x, list] of byX) if (list.length >= 3) for (const d of list) vSegs.push({ c: x, a0: d.y0, a1: d.y1, w: Math.max(0.5, d.x1 - d.x0), color: d.color, dashed: false, dotted: false, pieces: 1 });
  }

  /** 図形の箱を、重なるものどうしでまとめる */
  function unionBoxes(boxes, pad) {
    const bs = boxes.map((b) => ({ x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad }));
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
        const a = bs[i], b = bs[j];
        if (a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1) {
          a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1);
          bs.splice(j, 1); j--; changed = true;
        }
      }
    }
    return bs;
  }

  // ---------------------------------------------------------------
  // 3) 文字をまとまり（セルに入れる単位）にする
  // ---------------------------------------------------------------
  function buildTextItems(glyphs, vRules) {
    const items = [];
    const horiz = glyphs.filter((g) => g.angle === 0 && !g.vertical);
    const others = glyphs.filter((g) => !(g.angle === 0 && !g.vertical));

    // ベースラインで行にまとめる
    horiz.sort((a, b) => a.oy - b.oy);
    const lines = [];
    for (const g of horiz) {
      const L = lines.length ? lines[lines.length - 1] : null;
      if (L && Math.abs(g.oy - L.oy) <= 0.25 * Math.max(g.size, L.size)) { L.gs.push(g); L.size = Math.max(L.size, g.size); }
      else lines.push({ oy: g.oy, size: g.size, gs: [g] });
    }

    const crossesRule = (xa, xb, y) => vRules.some((r) => r.c > xa && r.c < xb && r.a0 <= y + 0.5 && r.a1 >= y - 0.5);

    for (const L of lines) {
      // 描かれた順にたどって切り分ける（重なった文字列が混ざらないように）
      L.gs.sort((a, b) => a.seq - b.seq);
      const segs = [];
      let segGlyphs = [];
      let last = null; // 直前の空白でない文字
      const flush = () => { if (segGlyphs.some((g) => !g.space)) segs.push(segGlyphs); segGlyphs = []; last = null; };
      for (const g of L.gs) {
        if (g.space) { if (last) segGlyphs.push(g); continue; }
        if (last) {
          const gap = g.x0 - last.x1;
          const em = Math.max(g.size, last.size);
          const midY = (g.y0 + g.y1) / 2;
          if (gap > CFG.bigGapEm * em || gap < -0.3 * em || crossesRule(last.x1 - 0.3, g.x0 + 0.3, midY)) flush();
        }
        segGlyphs.push(g); last = g;
      }
      flush();
      // 左右に隣り合う断片はつなぐ（1文字ずつ描く PDF 対策）
      const solidX = (s, first) => { const xs = s.filter((g) => !g.space); return first ? xs[0] : xs[xs.length - 1]; };
      segs.sort((a, b) => solidX(a, true).x0 - solidX(b, true).x0);
      const mergedSegs = [];
      for (const s of segs) {
        const p = mergedSegs[mergedSegs.length - 1];
        if (p) {
          const a = solidX(p, false), b = solidX(s, true);
          const gap = b.x0 - a.x1, em = Math.max(a.size, b.size);
          const overlapsOther = segs.some((o) => o !== s && o !== p && solidX(o, true).x0 < b.x0 && solidX(o, false).x1 > a.x1);
          if (gap >= -0.15 * em && gap <= 0.35 * em && !overlapsOther && !crossesRule(a.x1 - 0.3, b.x0 + 0.3, (b.y0 + b.y1) / 2)) {
            mergedSegs[mergedSegs.length - 1] = p.concat(s);
            continue;
          }
        }
        mergedSegs.push(s);
      }
      for (const s of mergedSegs) items.push(makeItem(s));
    }

    // 回転・縦書きの文字は、描画順にまとめる
    others.sort((a, b) => a.seq - b.seq);
    let run = [];
    const flushRun = () => { if (run.some((g) => !g.space)) items.push(makeItem(run, true)); run = []; };
    for (const g of others) {
      const p = run[run.length - 1];
      if (p && (p.angle !== g.angle || p.vertical !== g.vertical || Math.hypot(g.x0 - p.x1, g.y0 - p.y1) > 3 * g.size)) flushRun();
      run.push(g);
    }
    flushRun();
    return items;
  }

  function makeItem(gs, rotated) {
    while (gs.length && gs[gs.length - 1].space) gs.pop();
    // 文字列を組み立てる（空白の文字がないのに隙間がある場合は空白を補う）
    let text = '';
    const runs = [];
    let prev = null;
    for (const g of gs) {
      if (prev && !g.space && !prev.space && !rotated) {
        const gap = g.x0 - prev.x1;
        if (gap > 0.3 * g.size) {
          const full = Math.floor(gap / g.size + 0.15);
          const half = Math.round((gap - full * g.size) / (0.5 * g.size));
          const sp = '　'.repeat(full) + ' '.repeat(Math.max(0, half));
          text += sp; appendRun(runs, sp, prev);
        }
      }
      text += g.u; appendRun(runs, g.u, g);
      prev = g;
    }
    const solid = gs.filter((g) => !g.space);
    const bb = {
      x0: Math.min(...solid.map((g) => g.x0)), x1: Math.max(...solid.map((g) => g.x1)),
      y0: Math.min(...solid.map((g) => g.y0)), y1: Math.max(...solid.map((g) => g.y1)),
    };
    // 代表スタイル（文字数の多いもの）
    const tally = new Map();
    for (const g of solid) { const k = styleKey(g); tally.set(k, (tally.get(k) || 0) + g.u.length); }
    const mainKey = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const main = solid.find((g) => styleKey(g) === mainKey);
    const size = main.size;
    return {
      text, runs: runs.length > 1 ? runs : null,
      ...bb, cx: (bb.x0 + bb.x1) / 2, cy: (bb.y0 + bb.y1) / 2,
      size, font: main.font, bold: main.bold, italic: main.italic, color: main.color,
      angle: main.angle, vertical: main.vertical, rotated: !!rotated,
      req: requiredHeight(main.font, excelSize(size)),
    };
  }
  function styleKey(g) { return [g.font, excelSize(g.size), g.color, g.bold, g.italic].join('|'); }
  function appendRun(runs, s, g) {
    const k = styleKey(g);
    const last = runs[runs.length - 1];
    if (last && last.key === k) last.text += s;
    else runs.push({ key: k, text: s, g });
  }

  // ---------------------------------------------------------------
  // 4) 方眼（マス目）を作り、Excel のシートに書き出す
  // ---------------------------------------------------------------
  function makeAxis(cands, tol) {
    snapSoft(cands);
    return clusterAxis(cands, tol);
  }
  /** 罫線のすぐ近く（3pt 以内）の境界は罫線にそろえる（細い列・行は Excel で罫線が消える原因になる） */
  function snapSoft(cands) {
    // cands: {v, hard}
    const hardVals = cands.filter((c) => c.hard).map((c) => c.v).sort((a, b) => a - b);
    for (const c of cands) {
      if (c.hard || !hardVals.length) continue;
      let best = null, bd = 3;
      for (const h of hardVals) { const d = Math.abs(h - c.v); if (d < bd) { bd = d; best = h; } }
      if (best !== null) c.v = best;
    }
  }
  function clusterAxis(cands, tol) {
    cands.sort((a, b) => a.v - b.v);
    const out = [];
    let cl = [];
    const flush = () => {
      if (!cl.length) return;
      const hard = cl.filter((c) => c.hard);
      const v = hard.length ? hard.reduce((s, c) => s + c.v, 0) / hard.length : cl.reduce((s, c) => s + c.v, 0) / cl.length;
      out.push(v); cl = [];
    };
    for (const c of cands) {
      if (cl.length && c.v - cl[0].v > tol) flush();
      cl.push(c);
    }
    flush();
    return out;
  }

  /** 境界を px に丸め、重複を除いた軸を作る */
  function pixelAxis(vals, origin) {
    const px = [];
    for (const v of vals) {
      const p = Math.round((v - origin) / PX);
      if (!px.length || p > px[px.length - 1]) px.push(p);
    }
    return px;
  }
  function nearestIndex(px, origin, v) {
    const p = (v - origin) / PX;
    let lo = 0, hi = px.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (px[m] <= p) lo = m; else hi = m; }
    return Math.abs(px[lo] - p) <= Math.abs(px[hi] - p) ? lo : hi;
  }

  function borderStyle(rule) {
    const w = rule.w;
    if (rule.dashed) {
      if (rule.dotted) return w >= 1.6 ? 'mediumDashDotDot' : 'dotted';
      return w >= 1.6 ? 'mediumDashed' : 'dashed';
    }
    if (w < 1.15) return 'thin';
    if (w < 2.0) return 'medium';
    return 'thick';
  }
  const BORDER_RANK = { hair: 1, dotted: 2, dashed: 3, thin: 4, mediumDashDotDot: 5, mediumDashed: 6, medium: 7, thick: 8, double: 9 };

  function classifyItems(items, cells) {
    for (const it of items) {
      it.box = null;
      if (it.rotated) continue;
      // 文字の中心を含むいちばん小さいセル（findCells で作ったもの）
      let best = null;
      for (const c of cells) {
        if (c.L <= it.cx && it.cx <= c.R && c.T <= it.cy && it.cy <= c.B && (!best || (c.R - c.L) * (c.B - c.T) < (best.R - best.L) * (best.B - best.T))) best = c;
      }
      if (!best) continue;
      const { L, R, T, B } = best;
      // 縦の罫線をまたぐ文字は枠に入れない。上下は、文字の高さの 6 割以上が枠の中にあればよい
      // （2 行目が下の線に少しかかっている見出しなど）
      if (it.x0 < L - 1 || it.x1 > R + 1) continue;
      if (Math.min(it.y1, B) - Math.max(it.y0, T) < 0.6 * (it.y1 - it.y0)) continue;
      it.box = { L, R, T, B, table: best.table, key: `${L.toFixed(1)},${T.toFixed(1)},${R.toFixed(1)},${B.toFixed(1)}` };
    }
    const byBox = new Map();
    for (const it of items) if (it.box) { if (!byBox.has(it.box.key)) byBox.set(it.box.key, []); byBox.get(it.box.key).push(it); }

    for (const it of items) {
      it.hAlign = 'left'; it.anchorX = it.x0 - CFG.padX; it.mergeX = null; it.cellMode = false;
      if (!it.box) continue;
      const { L, R, T, B } = it.box;
      const lg = it.x0 - L, rg = R - it.x1;
      const near = CFG.padX + Math.max(2.5, 0.45 * it.size);
      if (lg <= near) { it.hAlign = 'left'; it.mergeX = [L, R]; }
      else if (rg <= near) { it.hAlign = 'right'; it.mergeX = [L, R]; }
      else if (Math.abs(lg - rg) <= Math.max(2, 0.08 * (R - L))) { it.hAlign = 'center'; it.mergeX = [L, R]; }
      else if (rg < lg) {
        it.hAlign = 'right';
        it.mergeX = [L, rg <= CFG.padX + 2.5 ? R : it.x1 + CFG.padX];
      } else {
        it.hAlign = 'left';
        it.mergeX = [lg <= CFG.padX + 2.5 ? L : it.x0 - CFG.padX, R];
      }
      const group = byBox.get(it.box.key);
      if (group.length === 1 && (B - T) <= Math.max(2.4 * it.req, it.req + 2 * it.size)) {
        it.cellMode = true;
        const tg = it.y0 - T, bg = B - it.y1;
        it.vAlign = Math.abs(tg - bg) <= Math.max(1.5, 0.25 * (B - T)) ? 'middle' : (tg < bg ? 'top' : 'bottom');
      }
    }
    // 同じ箱・同じ高さに複数の文字がある場合は、横の結合をやめる
    for (const group of byBox.values()) {
      if (group.length < 2) continue;
      for (const a of group) for (const b of group) {
        if (a !== b && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0) { a.mergeX = null; a.hAlign = 'left'; a.anchorX = a.x0 - CFG.padX; }
      }
    }
    // 数値は隣のセルにはみ出せない（### になる）ので、幅ぶん結合して右寄せにする
    for (const it of items) {
      if (!it.mergeX && !it.rotated && !it.runs && parseNumber(it.text)) {
        it.hAlign = 'right';
        it.mergeX = [it.x0 - CFG.padX - 0.6 * it.size, it.x1 + CFG.padX];
        it.anchorX = it.mergeX[0];
      }
    }
  }

  function buildBands(items, hardYs) {
    const list = items.filter((it) => !it.cellMode).sort((a, b) => a.cy - b.cy);
    const bands = [];
    for (const it of list) {
      let band = null;
      for (let k = bands.length - 1; k >= 0 && k >= bands.length - 6; k--) {
        const b = bands[k];
        const ov = Math.min(b.gB, it.y1) - Math.max(b.gT, it.y0);
        if (ov > 0.5 * Math.min(b.gB - b.gT, it.y1 - it.y0)) { band = b; break; }
      }
      if (!band) { band = { gT: it.y0, gB: it.y1, req: it.req, items: [] }; bands.push(band); }
      band.gT = Math.min(band.gT, it.y0); band.gB = Math.max(band.gB, it.y1); band.req = Math.max(band.req, it.req);
      band.items.push(it); it.band = band;
    }
    bands.sort((a, b) => a.gT - b.gT);
    for (const b of bands) {
      const c = (b.gT + b.gB) / 2, H = Math.max(b.req, b.gB - b.gT);
      b.top = c - H / 2; b.bot = c + H / 2;
      // 硬い境界（罫線など）でクリップ
      for (const y of hardYs) {
        if (y > b.top && y <= b.gT + 0.3) b.top = y;
        if (y < b.bot && y >= b.gB - 0.3) b.bot = y;
      }
    }
    for (let i = 1; i < bands.length; i++) {
      const p = bands[i - 1], q = bands[i];
      if (p.bot > q.top) { const m = clamp((p.gB + q.gT) / 2, Math.min(p.gB, q.gT), Math.max(p.gB, q.gT)); p.bot = Math.max(m, p.top + 0.75); q.top = Math.min(m, q.bot - 0.75); }
    }
    return bands;
  }

  // ---------------------------------------------------------------
  // データ優先: 結合なし・1行＝PDFの1行・1列＝表の1列 で値だけを書き出す
  // ---------------------------------------------------------------
  function dispWidth(s) { let w = 0; for (const ch of s) w += /[\u0000-ÿ｡-ﾟ]/.test(ch) ? 1 : 2; return w; }
  /** ctx: { rowBase: 書き始める前の行数, widths: 列幅（複数ページで共有） }。使った行数を返す */
  function buildDataSheet(ws, items, name, report, model, tr, vRules, ctx) {
    const list = items.filter((it) => it.text.trim());
    const med = list.length ? list.map((it) => it.size).sort((a, b) => a - b)[list.length >> 1] : 10;
    const tol = Math.max(3, 0.5 * med);
    // 文字の左右に縦線があれば、左の縦線をその列の位置とする（上下が閉じていない表も扱える）
    for (const it of list) {
      it.colRule = null;
      if (it.box) continue;
      let L = -Infinity, hasR = false;
      for (const r of vRules) {
        if (r.a0 - 1 > it.cy || r.a1 + 1 < it.cy) continue;
        if (r.c <= it.x0 + 1 && r.c > L) L = r.c;
        if (r.c >= it.x1 - 1) hasR = true;
      }
      if (Number.isFinite(L) && hasR) it.colRule = L;
    }
    const inTable = (it) => !!(it.box || it.colRule !== null);
    // 行: 文字の高さの中心が近いものを同じ行にする
    const sorted = list.slice().sort((a, b) => a.cy - b.cy);
    const rows = [];
    for (const it of sorted) {
      const R = rows[rows.length - 1];
      if (R && Math.abs(it.cy - R.cy) <= 0.45 * Math.max(it.size, R.size)) { R.items.push(it); R.size = Math.max(R.size, it.size); }
      else rows.push({ cy: it.cy, size: it.size, items: [it] });
    }
    // 表の外で 1 行に 1 つだけの文字（見出し・注記）は A 列に置き、列の位置決めには使わない
    for (const R of rows) for (const it of R.items) it.solo = R.items.length === 1 && !inTable(it);
    // 列: 罫線の枠・縦線の左端と、表の外の左寄せの文字の書き出し位置
    const keyOf = (it) => (it.box ? it.box.L : it.colRule !== null ? it.colRule : (it.hAlign === 'left' && !parseNumber(it.text) ? it.x0 : null));
    // 罫線の表があるページでは、表の列だけを基準にする（表の外の文字で余分な列を作らない）
    const tableItems = list.filter(inTable);
    const basis = tableItems.length >= 4 ? tableItems : list.filter((it) => !it.solo);
    let starts = basis.map(keyOf).filter((v) => v !== null).sort((a, b) => a - b);
    if (!starts.length) starts = list.map((it) => it.x0).sort((a, b) => a - b);
    const S = [];
    for (const v of starts) if (!S.length || v - S[S.length - 1] > tol) S.push(v);
    const colOf = (it) => {
      if (it.solo) return -1;
      const k = keyOf(it) !== null ? keyOf(it) : it.cx;
      let c = 0; for (let i = 0; i < S.length; i++) if (S[i] <= k + tol) c = i;
      return c;
    };
    // 離れたまとまりの間には空行を 1 行入れる（見出しと表の区切りがわかるように）。表の中の行どうしには入れない
    const out = [];
    rows.forEach((R, i) => {
      const P = rows[i - 1];
      const bothTable = P && R.items.some(inTable) && P.items.some(inTable);
      if (P && !bothTable && R.cy - P.cy > 2.6 * Math.max(R.size, P.size)) out.push(null);
      out.push(R);
    });
    const used = new Set();
    const grid = out.map((R) => {
      if (!R) return null;
      const cells = new Map();
      for (const it of R.items.sort((a, b) => a.x0 - b.x0)) {
        const c = colOf(it);
        used.add(c);
        const t = it.text.replace(/^[\s　]+|[\s　]+$/g, '');
        const prev = cells.get(c);
        cells.set(c, prev ? { t: prev.t + ' ' + t, it: prev.it } : { t, it });
      }
      return cells;
    });
    // 使われなかった列を詰める
    const usedSorted = [...used].filter((c) => c >= 0).sort((a, b) => a - b);
    const colMap = new Map(usedSorted.map((c, i) => [c, i]));
    if (!colMap.size) colMap.set(0, 0);
    colMap.set(-1, 0);
    const widths = ctx.widths;
    for (let i = 0; i < colMap.size; i++) if (widths[i] === undefined) widths[i] = 4;
    grid.forEach((cells, r) => {
      if (!cells) return;
      for (const [c, { t, it }] of cells) {
        const cc = colMap.get(c);
        const cell = ws.getCell(ctx.rowBase + r + 1, cc + 1);
        const num = it.runs ? null : parseNumber(t);
        cell.value = num ? num.value : t;
        const style = {};
        if (num && num.numFmt) style.numFmt = num.numFmt;
        if (it.bold || (it.color && it.color !== '000000')) {
          style.font = { name: '游ゴシック', size: 11 };
          if (it.bold) style.font.bold = true;
          if (it.color && it.color !== '000000') style.font.color = { argb: 'FF' + it.color };
        }
        if (Object.keys(style).length) cell.style = style;
        // 見出し・注記（A 列の 1 行 1 つの文字）は右へはみ出してよいので列幅に数えない
        if (c >= 0) widths[cc] = Math.max(widths[cc], Math.min(60, dispWidth(t) * 1.05 + 2));
      }
    });
    report.pages.push({
      name, cols: colMap.size, rows: grid.length, texts: list.length, merges: 0, images: 0, textTables: tr.tables,
      fonts: [...new Set(model.glyphs.map((g) => `${g.rawFont} → ${g.font}`))],
    });
    if (!model.glyphs.length && (model.rasterBoxes.length || model.vectorBoxes.length || model.fills.length)) report.warnings.push(`${name}: 文字のデータがありません（文字が画像や図形として描かれているため、取り出せません。スキャンした PDF や、DocuWorks などで文字を図形にした PDF がこれにあたります）`);
    return Math.max(1, grid.length);
  }

  /** 両モード共通: 罫線・塗り・文字のまとまりを取り出す */
  function preparePage(model) {
    const W = model.width, H = model.height;

    // 図形（曲線・斜線）の範囲 → 画像として貼る
    const vecRegions = unionBoxes(model.vectorBoxes.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) > 4 || (b.x1 - b.x0) > 6 || (b.y1 - b.y0) > 6), 1.5);
    // 画像: データを取り出せるものは 1 枚ずつ（画像だけを描く）、それ以外はまとめてページから切り出す
    const rb = model.rasterBoxes.filter((b) => (b.x1 - b.x0) > 2 && (b.y1 - b.y0) > 2);
    const rasterRegions = rb.filter((b) => b.src).concat(unionBoxes(rb.filter((b) => !b.src), 0));
    const inside = (o, r) => o.x0 >= r.x0 - 0.5 && o.x1 <= r.x1 + 0.5 && o.y0 >= r.y0 - 0.5 && o.y1 <= r.y1 + 0.5;

    // 文字で描いた罫線を本物の罫線に置きかえる
    const tr = textRules(model.glyphs);
    model.glyphs = tr.glyphs;
    for (const s of tr.h) model.hSegs.push(s);
    for (const s of tr.v) model.vSegs.push(s);
    dotsToRules(model.dots, model.hSegs, model.vSegs);
    const hRules = mergeRules(model.hSegs).filter((r) => !vecRegions.some((g) => inside({ x0: r.a0, x1: r.a1, y0: r.c, y1: r.c }, g)));
    const vRules = mergeRules(model.vSegs).filter((r) => !vecRegions.some((g) => inside({ x0: r.c, x1: r.c, y0: r.a0, y1: r.a1 }, g)));
    const pageArea = W * H;
    snapRules(hRules, vRules);
    const fills = model.fills.filter((f) => (f.x1 - f.x0) * (f.y1 - f.y0) < 0.9 * pageArea && !vecRegions.some((g) => inside(f, g)));
    // 塗りの端も近くの罫線にそろえる
    const snapTo = (v, rules) => { for (const r of rules) if (Math.abs(r.c - v) <= r.w / 2 + 1.6) return r.c; return v; };
    for (const f of fills) { f.x0 = snapTo(f.x0, vRules); f.x1 = snapTo(f.x1, vRules); f.y0 = snapTo(f.y0, hRules); f.y1 = snapTo(f.y1, hRules); }

    let items = buildTextItems(model.glyphs, vRules);
    items = items.filter((it) => !vecRegions.some((g) => g.x0 <= it.cx && it.cx <= g.x1 && g.y0 <= it.cy && it.cy <= g.y1));
    const grid = findCells(hRules, vRules);
    classifyItems(items, grid.cells);
    return { W, H, tr, hRules, vRules, fills, items, vecRegions, rasterRegions, grid };
  }

  /** PDF の画像そのもの（pdf.js の画像オブジェクト）を取り出す */
  function getImageObj(page, src) {
    if (src.img) return Promise.resolve(src.img);
    const objs = src.id.startsWith('g_') ? page.commonObjs : page.objs;
    return new Promise((res) => { const t = setTimeout(() => res(null), 3000); try { objs.get(src.id, (o) => { clearTimeout(t); res(o); }); } catch (e) { clearTimeout(t); res(null); } });
  }
  /** 画像オブジェクトを canvas に描ける形（ImageBitmap か canvas）にする */
  function imageSource(o) {
    if (!o) return null;
    if (o.bitmap) return o.bitmap;
    const { width: w, height: h, data, kind } = o;
    if (!data || !w || !h) return null;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'), id = ctx.createImageData(w, h), d = id.data;
    if (kind === 3) d.set(data.subarray(0, d.length));                       // RGBA
    else if (kind === 2) { for (let i = 0, j = 0; i < w * h; i++) { d[j++] = data[i * 3]; d[j++] = data[i * 3 + 1]; d[j++] = data[i * 3 + 2]; d[j++] = 255; } } // RGB
    else if (kind === 1) { const rb = (w + 7) >> 3; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = data[y * rb + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0, j = (y * w + x) * 4; d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255; } } // 1bit
    else return null;
    ctx.putImageData(id, 0, 0); return c;
  }
  /** 画像だけを描き、透明な余白を切り落とす。全部透明なら null */
  async function drawImageRegion(page, g, W, H) {
    const img = imageSource(await getImageObj(page, g.src));
    if (!img) return undefined; // 取り出せない → ページから切り出す
    const s = CFG.renderScale, x0 = clamp(g.x0, 0, W), y0 = clamp(g.y0, 0, H), x1 = clamp(g.x1, 0, W), y1 = clamp(g.y1, 0, H);
    if (x1 - x0 < 1 || y1 - y0 < 1) return null;
    const cw = Math.max(1, Math.round((x1 - x0) * s)), ch = Math.max(1, Math.round((y1 - y0) * s));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    // 画像の画素 → PDF の単位正方形（上下反転）→ ページ → この canvas
    const iw = img.width, ih = img.height, M = mul(g.M, [1 / iw, 0, 0, -1 / ih, 0, 1]);
    ctx.setTransform(s * M[0], s * M[1], s * M[2], s * M[3], s * (M[4] - x0), s * (M[5] - y0));
    ctx.drawImage(img, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const a = ctx.getImageData(0, 0, cw, ch).data;
    let ax0 = cw, ay0 = ch, ax1 = -1, ay1 = -1;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (a[(y * cw + x) * 4 + 3] > 8) { if (x < ax0) ax0 = x; if (x > ax1) ax1 = x; if (y < ay0) ay0 = y; if (y > ay1) ay1 = y; }
    if (ax1 < 0) return null;
    const tw = ax1 - ax0 + 1, th = ay1 - ay0 + 1, c2 = document.createElement('canvas'); c2.width = tw; c2.height = th;
    c2.getContext('2d').drawImage(c, ax0, ay0, tw, th, 0, 0, tw, th);
    return { x0: x0 + ax0 / s, y0: y0 + ay0 / s, x1: x0 + (ax1 + 1) / s, y1: y0 + (ay1 + 1) / s, b64: c2.toDataURL('image/png').split(',')[1] };
  }

  /** 図形・画像の範囲を PNG にする（画像は画像だけ、図形はページから切り出す） */
  async function renderRegions(page, regions, W, H, name, report) {
    const out = [];
    if (!regions.length || typeof document === 'undefined') return out;
    const rest = [];
    for (const g of regions) {
      if (!g.src) { rest.push(g); continue; }
      try { const r = await drawImageRegion(page, g, W, H); if (r === undefined) rest.push(g); else if (r) out.push(r); }
      catch (e) { rest.push(g); }
    }
    regions = rest;
    if (!regions.length) return out;
    try {
      const s = CFG.renderScale;
      const vp = page.getViewport({ scale: s });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      for (const g of regions) {
        const x0 = clamp(g.x0, 0, W), y0 = clamp(g.y0, 0, H), x1 = clamp(g.x1, 0, W), y1 = clamp(g.y1, 0, H);
        if (x1 - x0 < 1 || y1 - y0 < 1) continue;
        const cw = Math.round((x1 - x0) * s), ch = Math.round((y1 - y0) * s);
        const c2 = document.createElement('canvas'); c2.width = cw; c2.height = ch;
        c2.getContext('2d').drawImage(canvas, Math.round(x0 * s), Math.round(y0 * s), cw, ch, 0, 0, cw, ch);
        out.push({ x0, y0, x1, y1, b64: c2.toDataURL('image/png').split(',')[1] });
      }
    } catch (e) {
      report.warnings.push(`${name}: 図形の画像化に失敗しました (${e.message})`);
    }
    return out;
  }

  /** 見た目優先: 1 ページ分の方眼の材料を作る（横の境界は候補のまま返し、複数ページで共通の列にできるようにする） */
  async function planLayout(page, model, name, report) {
    const { W, H, tr, hRules, vRules, fills, items, vecRegions, rasterRegions, grid } = preparePage(model);
    const images = await renderRegions(page, vecRegions.concat(rasterRegions), W, H, name, report); // ページを手放す前に PNG にする

    // ---- 内容の範囲（余白をそのまま Excel の余白にする）
    let cx0 = Infinity, cy0 = Infinity, cx1 = -Infinity, cy1 = -Infinity;
    const ext = (x0, y0, x1, y1) => { cx0 = Math.min(cx0, x0); cy0 = Math.min(cy0, y0); cx1 = Math.max(cx1, x1); cy1 = Math.max(cy1, y1); };
    for (const r of hRules) ext(r.a0, r.c, r.a1, r.c);
    for (const r of vRules) ext(r.c, r.a0, r.c, r.a1);
    for (const f of fills) if (!isWhite(f.color)) ext(f.x0, f.y0, f.x1, f.y1);
    // 枠の外の文字は、フォントの違いで少し長くなっても印刷範囲から切れないよう余裕をとる
    for (const it of items) ext(it.anchorX, it.y0, it.x1 + CFG.padX + (it.box ? 0 : 0.06 * (it.x1 - it.x0) + it.size), it.y1);
    for (const g of images) ext(g.x0, g.y0, g.x1, g.y1);   // 画像は透明な余白を切り落とした後の範囲
    if (!Number.isFinite(cx0)) { cx0 = 0; cy0 = 0; cx1 = 10; cy1 = 10; }
    cx0 = Math.max(0, cx0); cy0 = Math.max(0, cy0); cx1 = Math.min(W, cx1); cy1 = Math.min(H, cy1);

    // ---- 縦方向の境界
    const hardYs = [];
    for (const r of hRules) hardYs.push(r.c);
    for (const r of vRules) hardYs.push(r.a0, r.a1);
    for (const f of fills) hardYs.push(f.y0, f.y1);
    const bands = buildBands(items, hardYs);
    const yC = hardYs.map((v) => ({ v, hard: true }));
    for (const b of bands) { yC.push({ v: b.top, hard: false }, { v: b.bot, hard: false }); }
    yC.push({ v: cy0, hard: false }, { v: cy1, hard: false });
    for (const it of items) if (it.cellMode) { yC.push({ v: it.box.T, hard: true }, { v: it.box.B, hard: true }); }
    const originY = Math.min(cy0, ...yC.map((c) => c.v));

    // ---- 横方向の境界
    const xC = [];
    for (const r of vRules) xC.push({ v: r.c, hard: true });
    for (const r of hRules) xC.push({ v: r.a0, hard: true }, { v: r.a1, hard: true });
    for (const f of fills) xC.push({ v: f.x0, hard: true }, { v: f.x1, hard: true });
    for (const it of items) {
      if (it.mergeX) xC.push({ v: it.mergeX[0], hard: false }, { v: it.mergeX[1], hard: false });
      else xC.push({ v: it.anchorX, hard: false });
    }
    xC.push({ v: cx0, hard: false }, { v: cx1, hard: false });
    const originX = Math.min(cx0, ...xC.map((c) => c.v));

    snapSoft(xC); // 罫線へのそろえはページの中だけで行う
    return { name, W, H, tr, hRules, vRules, fills, items, grid, xC, yC, originX, originY, images, nImages: images.length, model };
  }

  /** 見た目優先: 1 枚のシートに 1 ページ以上を書き出す（列の境界は全ページ共通、ページの間で改ページ） */
  function writeLayout(wb, ws, plans, report) {
    const originX = Math.min(...plans.map((p) => p.originX));
    const xVals = clusterAxis(plans.flatMap((p) => p.xC), CFG.clusterTol);
    const xPx = pixelAxis([originX, ...xVals], originX);
    const nCols = Math.max(1, xPx.length - 1);
    if (xPx.length < 2) xPx.push(xPx[0] + 10);
    const colAt = (x) => nearestIndex(xPx, originX, x);
    const colW = []; for (let c = 0; c < nCols; c++) colW.push(xPx[c + 1] - xPx[c]);
    for (let c = 0; c < nCols; c++) ws.getColumn(c + 1).width = Math.max(colW[c], 0) / MDW;

    const top = Math.min(...plans.map((p) => p.originY));
    let rowBase = 0;
    const heights = [];
    plans.forEach((plan, i) => {
      // 上の余白がほかのページより広いページは、その差を空の行で埋める
      const gap = Math.round((plan.originY - top) / PX) * PX;
      if (gap >= PX) { ws.getRow(rowBase + 1).height = gap; rowBase++; }
      const res = writeLayoutPage(wb, ws, plan, report, { rowBase, xPx, originX, nCols, colAt, colW });
      heights.push((gap >= PX ? gap : 0) + res.height);
      rowBase += res.rows;
      if (i < plans.length - 1) ws.getRow(rowBase).addPageBreak();
    });

    // ---- 印刷設定（PDF と同じ用紙・余白。1 枚目のページに合わせる）
    const { W, H } = plans[0];
    if (plans.some((p) => paperSize(p.W, p.H) !== paperSize(W, H) || (p.W > p.H) !== (W > H))) {
      report.warnings.push('用紙の大きさや向きが違うページがあります。印刷の設定は 1 ページ目に合わせました');
    }
    const inch = (pt) => Math.max(0, pt / 72);
    const totalW = xPx[xPx.length - 1] * PX, maxH = Math.max(...heights);
    // 印刷では列が 2% ほど広くなる（標準フォント 游ゴシック 11 の実測）。
    // それでもはみ出すときだけ縮める（不要に指定すると Excel が数 % 縮める）
    const overW = originX + totalW * 1.03 > W - 2, overH = top + maxH > H - 2;
    let fit = { fitToPage: false, scale: 100 };
    if (overW || overH) {
      if (plans.length === 1) fit = { fitToPage: true, fitToWidth: 1, fitToHeight: 1 };
      else {
        // 改ページで区切った各ページが 1 枚に収まる倍率
        const s = Math.min((W - originX - 2) / (totalW * 1.03), (H - top - 2) / maxH);
        fit = { fitToPage: false, scale: clamp(Math.floor(s * 100), 10, 100) };
      }
    }
    ws.pageSetup = {
      paperSize: paperSize(W, H), orientation: W > H ? 'landscape' : 'portrait',
      ...fit,
      horizontalCentered: false, verticalCentered: false,
      // 右・下は内容にぴったり合わせると、印刷時のわずかな誤差で 2 ページに分かれるので小さめにする
      margins: {
        left: inch(originX), top: inch(top),
        right: inch(clamp(W - originX - totalW * 1.03 - 2, 0, 14)), bottom: inch(clamp(H - top - maxH - 2, 0, 14)),
        header: 0, footer: 0,
      },
      printArea: `A1:${colName(nCols)}${Math.max(1, rowBase)}`,
    };
  }

  /** 1 ページ分を rowBase 行目の下から書く。{ rows, height } を返す */
  function writeLayoutPage(wb, ws, plan, report, g) {
    const { name, W, H, tr, hRules, vRules, fills, items, grid, yC, originY, model } = plan;
    const { rowBase, xPx, originX, nCols, colAt, colW } = g;
    const yVals = makeAxis(yC.filter((c) => c.v >= originY - 0.01), CFG.clusterTol);
    const yPx = pixelAxis([originY, ...yVals], originY);
    const nRows = Math.max(1, yPx.length - 1);
    if (yPx.length < 2) yPx.push(yPx[0] + 10);
    const rowAt = (y) => nearestIndex(yPx, originY, y);
    const rowH = []; for (let r = 0; r < nRows; r++) rowH.push((yPx[r + 1] - yPx[r]) * PX);

    // ---- セルの情報
    const cells = new Map(); // key r*100000+c
    const cellOf = (r, c) => { const k = r * 100000 + c; let o = cells.get(k); if (!o) { o = { r, c }; cells.set(k, o); } return o; };
    const owner = new Map();
    const merges = [];
    const free = (r0, c0, r1, c1) => { for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (owner.has(r * 100000 + c)) return false; return true; };
    const claim = (r0, c0, r1, c1, id) => { for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) owner.set(r * 100000 + c, id); };

    // 塗りつぶし（描いた順）
    for (const f of fills) {
      const c0 = colAt(f.x0), c1 = colAt(f.x1) - 1, r0 = rowAt(f.y0), r1 = rowAt(f.y1) - 1;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        if (r < 0 || c < 0 || r >= nRows || c >= nCols) continue;
        cellOf(r, c).fill = isWhite(f.color) ? null : f.color;
      }
    }
    // 罫線
    const setBorder = (r, c, side, rule) => {
      if (r < 0 || c < 0 || r >= nRows || c >= nCols) return;
      const o = cellOf(r, c); o.border = o.border || {};
      const style = borderStyle(rule);
      const prev = o.border[side];
      if (!prev || BORDER_RANK[style] >= BORDER_RANK[prev.style]) o.border[side] = { style, color: { argb: 'FF' + rule.color } };
    };
    for (const r of hRules) {
      const rb = rowAt(r.c), c0 = colAt(r.a0), c1 = colAt(r.a1) - 1;
      for (let c = c0; c <= c1; c++) { if (rb < nRows) setBorder(rb, c, 'top', r); if (rb > 0) setBorder(rb - 1, c, 'bottom', r); }
    }
    for (const r of vRules) {
      const cb = colAt(r.c), r0 = rowAt(r.a0), r1 = rowAt(r.a1) - 1;
      for (let rr = r0; rr <= r1; rr++) { if (cb < nCols) setBorder(rr, cb, 'left', r); if (cb > 0) setBorder(rr, cb - 1, 'right', r); }
    }

    // 文字の配置（結合が大きいものから）
    const placed = [];
    const order = items.slice().sort((a, b) => (b.cellMode - a.cellMode) || ((b.mergeX ? 1 : 0) - (a.mergeX ? 1 : 0)));
    let id = 0;
    for (const it of order) {
      id++;
      let r0, r1, c0, c1;
      if (it.cellMode) { r0 = rowAt(it.box.T); r1 = rowAt(it.box.B) - 1; }
      else if (it.band) { r0 = rowAt(it.band.top); r1 = rowAt(it.band.bot) - 1; }
      else { r0 = rowAt(it.y0); r1 = rowAt(it.y1) - 1; }
      if (it.mergeX) { c0 = colAt(it.mergeX[0]); c1 = colAt(it.mergeX[1]) - 1; }
      else { c0 = colAt(it.anchorX); c1 = c0; }
      r0 = clamp(r0, 0, nRows - 1); r1 = clamp(Math.max(r1, r0), 0, nRows - 1);
      c0 = clamp(c0, 0, nCols - 1); c1 = clamp(Math.max(c1, c0), 0, nCols - 1);
      // 縦に結合が必要なのに横の結合幅がない場合は、文字の幅まで広げる
      if (r1 > r0 && c1 === c0 && !it.mergeX) {
        let k = c0; while (k < nCols - 1 && originX + xPx[k + 1] * PX < it.x1 + CFG.padX) k++;
        c1 = k;
      }
      if (!free(r0, c0, r1, c1)) {
        // 結合できない → 中心の行の 1 セルに置く
        const rc = clamp(rowAt(it.cy) - (originY + yPx[rowAt(it.cy)] * PX > it.cy ? 1 : 0), 0, nRows - 1);
        r0 = r1 = rc; c1 = c0;
        if (!free(r0, c0, r1, c1)) { report.warnings.push(`${name}: 「${it.text.slice(0, 20)}」の置き場所が重なりました`); continue; }
      }
      claim(r0, c0, r1, c1, id);
      if (r1 > r0 || c1 > c0) merges.push([r0, c0, r1, c1]);
      placed.push({ it, r0, r1, c0, c1 });
    }

    // 罫線で囲まれた空の枠も 1 つのセルに結合する
    // （入力しやすく、また Excel は結合していない枠の縦線を PDF 書き出しで落とすことがあるため）
    // 枠は findCells で交点から作ったセルを使う。中に別の罫線が通っている枠は結合しない
    {
      const hasB = (r, c, side) => { const o = cells.get(r * 100000 + c); return !!(o && o.border && o.border[side]); };
      const inner = (r0, c0, r1, c1) => {
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          if (c < c1 && (hasB(r, c, 'right') || hasB(r, c + 1, 'left'))) return true;
          if (r < r1 && (hasB(r, c, 'bottom') || hasB(r + 1, c, 'top'))) return true;
        }
        return false;
      };
      for (const cl of grid.cells) {
        const r0 = clamp(rowAt(cl.T), 0, nRows - 1), r1 = clamp(rowAt(cl.B) - 1, 0, nRows - 1);
        const c0 = clamp(colAt(cl.L), 0, nCols - 1), c1 = clamp(colAt(cl.R) - 1, 0, nCols - 1);
        if (r1 < r0 || c1 < c0 || (r0 === r1 && c0 === c1)) continue;
        if (!free(r0, c0, r1, c1) || inner(r0, c0, r1, c1)) continue;
        claim(r0, c0, r1, c1, -1);
        merges.push([r0, c0, r1, c1]);
      }
    }

    // 文字が欠けないよう行の高さを確保
    let grown = 0;
    for (const p of placed) {
      const have = rowH.slice(p.r0, p.r1 + 1).reduce((s, v) => s + v, 0);
      const need = p.it.rotated ? 0 : p.it.req;
      if (have + 0.01 < need) {
        let k = p.r0; for (let r = p.r0; r <= p.r1; r++) if (rowH[r] > rowH[k]) k = r;
        const add = Math.ceil((need - have) / PX) * PX;
        rowH[k] += add; grown += add;
      }
    }

    // ---- シートへ書き出し
    for (let r = 0; r < nRows; r++) ws.getRow(rowBase + r + 1).height = clamp(rowH[r], 0, 409);

    for (const m of merges) ws.mergeCellsWithoutStyle(rowBase + m[0] + 1, m[1] + 1, rowBase + m[2] + 1, m[3] + 1);

    for (const p of placed) {
      const it = p.it, o = cellOf(p.r0, p.c0);
      o.item = it; o.merged = p.r1 > p.r0 || p.c1 > p.c0;
    }
    for (const o of cells.values()) {
      const cell = ws.getCell(rowBase + o.r + 1, o.c + 1);
      const style = {};
      if (o.border) style.border = o.border;
      if (o.fill) style.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + o.fill } };
      if (o.item) {
        const it = o.item;
        style.font = fontStyle(it.font, it.size, it.bold, it.italic, it.color);
        const al = { horizontal: it.hAlign, vertical: it.cellMode ? it.vAlign : 'middle' };
        if (o.merged) al.shrinkToFit = true;
        if (it.rotated) {
          if (it.vertical) al.textRotation = 'vertical';
          else al.textRotation = clamp(-it.angle, -90, 90);
        }
        style.alignment = al;
        const { value, numFmt } = cellValue(it);
        cell.value = value;
        if (numFmt) style.numFmt = numFmt;
      }
      cell.style = style;
    }

    // ---- 図形・画像を貼る（切り出しは planLayout で済ませてある）
    for (const img of plan.images) {
      const imgId = wb.addImage({ base64: img.b64, extension: 'png' });
      ws.addImage(imgId, { tl: anchorFor(img.x0, img.y0), br: anchorFor(img.x1, img.y1), editAs: 'oneCell' });
    }
    function anchorFor(x, y) {
      // 行の高さを広げた分も考慮して位置を求める
      const c = clamp(colAt(x) - (originX + xPx[colAt(x)] * PX > x ? 1 : 0), 0, nCols - 1);
      const r = clamp(rowAt(y) - (originY + yPx[rowAt(y)] * PX > y ? 1 : 0), 0, nRows - 1);
      const offX = clamp(x - (originX + xPx[c] * PX), 0, colW[c] * PX);
      const offY = clamp(y - (originY + yPx[r] * PX), 0, rowH[r]);
      return { nativeCol: c, nativeColOff: Math.round(offX * EMU_PER_PT), nativeRow: rowBase + r, nativeRowOff: Math.round(offY * EMU_PER_PT) };
    }
    if (report.debug) {
      const f = (v) => Math.round(v * 10) / 10;
      report.debugPages = report.debugPages || [];
      report.debugPages.push({
        name, W, H, originX: f(originX), originY: f(originY),
        yHard: yC.filter((c) => c.hard).map((c) => f(c.v)).sort((a, b) => a - b), yVals: yVals.map(f),
        hRules: hRules.map((r) => [f(r.c), f(r.a0), f(r.a1), f(r.w)]),        vRules: vRules.map((r) => [f(r.c), f(r.a0), f(r.a1), f(r.w), r.color, r.dashed ? 'd' : '']),
        placed: placed.map((p) => ({ t: p.it.text, x0: f(p.it.x0), x1: f(p.it.x1), y0: f(p.it.y0), y1: f(p.it.y1), box: p.it.box && p.it.box.key, mx: p.it.mergeX && p.it.mergeX.map(f), cm: p.it.cellMode, al: p.it.hAlign, rc: [p.r0, p.c0, p.r1, p.c1] })),
      });
    }
    report.pages.push({
      name, W: Math.round(W), H: Math.round(H), cols: nCols, rows: nRows, texts: placed.length, merges: merges.length,
      hRules: hRules.length, vRules: vRules.length, fills: fills.length, images: plan.nImages, textTables: tr.tables,
      cells: grid.cells.length, tables: grid.tables.length, boxed: items.filter((it) => it.box).length,
      grownPt: Math.round(grown * 100) / 100,
      fonts: [...new Set(model.glyphs.map((g) => `${g.rawFont} → ${g.font}`))],
    });
    if (!model.glyphs.length && (model.rasterBoxes.length || model.vectorBoxes.length || model.fills.length)) report.warnings.push(`${name}: 文字のデータがありません（文字が画像や図形として描かれているため、取り出せません。スキャンした PDF や、DocuWorks などで文字を図形にした PDF がこれにあたります）`);
    return { rows: nRows, height: rowH.reduce((s, v) => s + v, 0) };
  }

  function fontStyle(font, size, bold, italic, color) {
    const f = { name: font, size: excelSize(size) };
    if (bold) f.bold = true;
    if (italic) f.italic = true;
    if (color && color !== '000000') f.color = { argb: 'FF' + color };
    return f;
  }

  function cellValue(it) {
    const t = it.text;
    if (it.runs) {
      return {
        value: {
          richText: it.runs.map((r) => ({ text: r.text, font: fontStyle(r.g.font, r.g.size, r.g.bold, r.g.italic, r.g.color) })),
        },
      };
    }
    const n = parseNumber(t);
    return n || { value: t };
  }

  /** 半角数字だけの文字列なら数値と表示形式を返す（先頭0や全角はそのまま文字にする） */
  function parseNumber(t) {
    const s = t.trim();
    const m = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/.exec(s);
    if (!m || (m[2].length > 1 && m[2][0] === '0' && !m[2].includes(','))) return null;
    const num = Number(m[1] + m[2].replace(/,/g, '') + (m[3] || ''));
    if (!Number.isFinite(num) || Math.abs(num) >= 1e15) return null;
    const dec = m[3] ? m[3].length - 1 : 0;
    const base = m[2].includes(',') ? '#,##0' : '0';
    return { value: num, numFmt: dec ? base + '.' + '0'.repeat(dec) : (base === '0' ? undefined : base) };
  }

  function paperSize(w, h) {
    const a = Math.min(w, h), b = Math.max(w, h);
    const near = (x, y) => Math.abs(a - x) < 6 && Math.abs(b - y) < 6;
    if (near(595, 842)) return 9;     // A4
    if (near(842, 1191)) return 8;    // A3
    if (near(420, 595)) return 11;    // A5
    if (near(729, 1032)) return 12;   // B4 (JIS)
    if (near(516, 729)) return 13;    // B5 (JIS)
    if (near(612, 792)) return 1;     // Letter
    if (near(612, 1008)) return 5;    // Legal
    return 9;
  }

  // ---------------------------------------------------------------
  // 公開 API
  // ---------------------------------------------------------------
  async function convert(data, opts = {}) {
    const onProgress = opts.onProgress || (() => {});
    const task = pdfjsLib.getDocument({
      data, isEvalSupported: false, useSystemFonts: true, fontExtraProperties: true,
      ...(opts.cMapUrl ? { cMapUrl: opts.cMapUrl, cMapPacked: true } : {}),
      ...(opts.pdfOptions || {}),   // 組み込み先（Front PDF）の設定: 埋め込み CMap など
    });
    const pdf = await task.promise;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'PDF2Excel';
    const report = { pages: [], warnings: [], debug: !!opts.debug };
    const mode = opts.mode === 'data' ? 'data' : 'layout';
    // pages: 'sheets' = ページごとにシートを分ける / 'single' = 1 枚のシートに改ページで区切って並べる
    const single = opts.pages === 'single' && pdf.numPages > 1;
    const view = { views: [{ showGridLines: mode === 'data', zoomScale: 100 }] };
    const one = single ? wb.addWorksheet('全ページ', view) : null;
    const plans = [];
    const dataCtx = { rowBase: 0, widths: [] };
    for (let p = 1; p <= pdf.numPages; p++) {
      onProgress(p, pdf.numPages);
      const page = await pdf.getPage(p);
      const model = await analyzePage(page);
      const name = `P${p}`;
      if (mode === 'data') {
        const ws = one || wb.addWorksheet(name, view);
        const ctx = one ? dataCtx : { rowBase: 0, widths: [] };
        const P = preparePage(model);
        ctx.rowBase += buildDataSheet(ws, P.items, name, report, model, P.tr, P.vRules, ctx);
        Object.assign(report.pages[report.pages.length - 1], { cells: P.grid.cells.length, tables: P.grid.tables.length, boxed: P.items.filter((it) => it.box).length });
        if (one && p < pdf.numPages) ws.getRow(ctx.rowBase).addPageBreak();
        if (!one) ctx.widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
      } else {
        const plan = await planLayout(page, model, name, report);
        if (one) plans.push(plan);
        else writeLayout(wb, wb.addWorksheet(name, view), [plan], report);
      }
      page.cleanup();
    }
    if (one && mode === 'data') dataCtx.widths.forEach((w, i) => { one.getColumn(i + 1).width = w; });
    if (one && mode === 'layout') writeLayout(wb, one, plans, report);
    const buffer = await wb.xlsx.writeBuffer();
    await (typeof pdf.destroy === 'function' ? pdf.destroy() : task.destroy()); // 6.x は読み込みタスク側で破棄
    return { buffer, report };
  }

  global.PDF2Excel = { convert, analyzePage, CFG, requiredHeight, mapFontName };
})(typeof window !== 'undefined' ? window : globalThis);
