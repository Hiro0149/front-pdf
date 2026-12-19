/* ===== Excel の印刷イメージ（デスクのサムネイル・プレビュー用） =====
   Excel2Plain で「印刷範囲・見えている行と列・値と書式」だけにしたブックを、用紙の上に描く。
   - 用紙の大きさ・向き・余白・拡大縮小（「1ページに収める」を含む）・改ページ・タイトル行・中央揃え・ヘッダー/フッター
   - 列幅・行の高さ・塗り・罫線・文字（表示形式・フォント・配置・折り返し・はみ出し・縦書き）・セル結合・画像
   本物の Excel とは文字の幅などが少し違う（あくまで確認用の見本）。
   使い方: const v = await XlsView.open(bytes, {name}); if (v.noArea) …; v.pages; const canvas = await v.render(0, 幅px);
   依存: Excel2Plain（excel2plain.js）, ExcelJS 4.x */
(function (global) {
  'use strict';

  /* ---------- 色 ---------- */
  const INDEXED = ['000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF', '000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF', '800000008000000080808000800080008080C0C0C0808080',
    '9999FF993366FFFFCCCCFFFF660066FF80800066CCCCCCFF', '000080FF00FFFFFF0000FFFF8000808000000080800000FF', '00CCFFCCFFFFCCFFCCFFFF9999CCFFFF99CCCC99FFFFCC99',
    '3366FF33CCCC99CC00FFCC00FF9900FF6600666699969696', '003366339966003300333300993300993366333399333333'].join('').match(/.{6}/g);
  const DEF_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
  function themeColors(xml) {
    if (!xml) return DEF_THEME;
    const get = (k) => { const m = xml.match(new RegExp('<a:' + k + '>([\\s\\S]*?)</a:' + k + '>')); if (!m) return null; const v = m[1].match(/(?:val|lastClr)="([0-9A-Fa-f]{6})"/g); return v ? v[v.length - 1].slice(-7, -1) : null; };
    const keys = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
    return keys.map((k, i) => get(k) || DEF_THEME[i]);
  }
  function tint(hex, t) {
    if (!t) return hex;
    let r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
    l = t < 0 ? l * (1 + t) : l * (1 - t) + t;
    const f = (p, q, x) => { if (x < 0) x += 1; if (x > 1) x -= 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; };
    if (!s) r = g = b = l; else { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3); }
    return [r, g, b].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  }
  function colorOf(c, theme, def) {
    if (!c) return def;
    let hex = null;
    if (c.argb) hex = c.argb.length === 8 ? c.argb.slice(2) : c.argb;
    else if (c.theme != null) hex = theme[c.theme] || null;
    else if (c.indexed != null) hex = c.indexed === 64 ? '000000' : c.indexed === 65 ? 'FFFFFF' : INDEXED[c.indexed] || null;
    if (!hex) return def;
    return '#' + tint(hex, c.tint);
  }

  /* ---------- 表示形式 ---------- */
  const NAMED = { Black: '#000', Blue: '#00f', Cyan: '#0ff', Green: '#0a0', Magenta: '#f0f', Red: '#f00', White: '#fff', Yellow: '#ff0', 黒: '#000', 青: '#00f', 赤: '#f00', 緑: '#0a0' };
  const BUILTIN = { 'mm-dd-yy': 'yyyy/m/d', 'm/d/yy h:mm': 'yyyy/m/d h:mm', 'd-mmm-yy': 'd-mmm-yy', 'mmm-yy': 'mmm-yy', 'General': '' };
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], JDAY = '日月火水木金土';
  function splitSections(f) { const out = []; let cur = '', q = false, b = false; for (let i = 0; i < f.length; i++) { const ch = f[i]; if (ch === '"' && !b) q = !q; else if (!q && ch === '[') b = true; else if (!q && ch === ']') b = false; if (ch === '\\' && !q) { cur += ch + (f[++i] || ''); continue; } if (ch === ';' && !q && !b) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
  /** 角かっこの指定（色・通貨記号・条件）を取り出す */
  function bracket(sec) {
    let color = null, cond = null;
    const s = sec.replace(/\[([^\]]*)\]/g, (m, x) => {
      const nk = Object.keys(NAMED).find((n) => n.toLowerCase() === x.toLowerCase()); if (nk) { color = NAMED[nk]; return ''; }
      if (/^Color\s*\d+$/i.test(x)) { color = '#' + (INDEXED[+x.replace(/\D/g, '') + 7] || '000000'); return ''; }
      if (/^\$/.test(x)) { const sym = x.slice(1).split('-')[0]; return sym ? '"' + sym + '"' : ''; }
      if (/^[<>=]/.test(x)) { cond = x; return ''; }
      if (/^(h+|m+|s+)$/i.test(x)) return m;       // 経過時間 [h]
      return '';                                    // [DBNum1] など
    });
    return { s, color, cond };
  }
  const stripLit = (s) => s.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/_./g, '').replace(/\*./g, '');
  const isDateFmt = (s) => { const t = stripLit(s).replace(/\[(h+|m+|s+)\]/gi, 'h'); return /[ymdhs]|g|e(?!\+|-)|aaa/i.test(t.replace(/General/gi, '').replace(/AM\/PM|A\/P/gi, '')) && !/[0#?]/.test(t.replace(/\.0+/, '')); };
  function eraParts(d) {
    try { const p = new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { era: 'long', year: 'numeric', timeZone: 'UTC' }).formatToParts(d); return { era: (p.find((x) => x.type === 'era') || {}).value || '', year: +((p.find((x) => x.type === 'year') || {}).value || '').replace(/\D/g, '') || d.getUTCFullYear() }; }
    catch (e) { return { era: '', year: d.getUTCFullYear() }; }
  }
  const ERA_ABC = { 明治: 'M', 大正: 'T', 昭和: 'S', 平成: 'H', 令和: 'R' };
  function fmtDate(d, s, serial) {
    const toks = []; let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') { const j = s.indexOf('"', i + 1); toks.push({ lit: s.slice(i + 1, j < 0 ? s.length : j) }); i = j < 0 ? s.length : j + 1; continue; }
      if (ch === '\\') { toks.push({ lit: s[i + 1] || '' }); i += 2; continue; }
      if (ch === '_') { toks.push({ lit: ' ' }); i += 2; continue; }
      if (ch === '*') { i += 2; continue; }
      const m = s.slice(i).match(/^(\[h+\]|\[m+\]|\[s+\]|AM\/PM|am\/pm|A\/P|a\/p|午前\/午後|y+|m+|d+|h+|s+|g+|e+|a{3,4}|\.0+)/i);
      if (m) { toks.push({ k: m[1] }); i += m[1].length; continue; }
      toks.push({ lit: ch }); i++;
    }
    const ampm = toks.some((t) => t.k && /\//.test(t.k));
    // m / mm は、時の後か秒の前なら「分」
    toks.forEach((t, k) => {
      if (!t.k || !/^m{1,2}$/i.test(t.k)) return;
      let prev = null, next = null;
      for (let j = k - 1; j >= 0; j--) if (toks[j].k) { prev = toks[j].k; break; }
      for (let j = k + 1; j < toks.length; j++) if (toks[j].k) { next = toks[j].k; break; }
      if ((prev && /^\[?h/i.test(prev)) || (next && /^\[?s/i.test(next))) t.min = true;
    });
    const Y = d.getUTCFullYear(), Mo = d.getUTCMonth(), D = d.getUTCDate(), wd = d.getUTCDay();
    let H = d.getUTCHours(); const Mi = d.getUTCMinutes(), S = d.getUTCSeconds();
    const p2 = (n) => String(n).padStart(2, '0');
    const era = eraParts(d);
    return toks.map((t) => {
      if (t.lit != null) return t.lit;
      const k = t.k, kl = k.toLowerCase();
      if (/^\[h+\]$/.test(kl)) return String(Math.floor(serial * 24));
      if (/^\[m+\]$/.test(kl)) return String(Math.floor(serial * 1440));
      if (/^\[s+\]$/.test(kl)) return String(Math.floor(serial * 86400));
      if (/\//.test(k)) { const pm = H >= 12; if (k === '午前/午後') return pm ? '午後' : '午前'; if (/^a\/p$/i.test(k)) return pm ? 'P' : 'A'; return pm ? 'PM' : 'AM'; }
      if (kl[0] === 'y') return kl.length <= 2 ? p2(Y % 100) : String(Y);
      if (kl[0] === 'm') { if (t.min) return kl.length === 1 ? String(Mi) : p2(Mi); return kl.length === 1 ? String(Mo + 1) : kl.length === 2 ? p2(Mo + 1) : kl.length === 3 ? MON[Mo].slice(0, 3) : kl.length === 5 ? MON[Mo][0] : MON[Mo]; }
      if (kl[0] === 'd') return kl.length === 1 ? String(D) : kl.length === 2 ? p2(D) : kl.length === 3 ? DAY[wd].slice(0, 3) : DAY[wd];
      if (kl[0] === 'h') { let h = H; if (ampm) { h = h % 12; if (!h) h = 12; } return kl.length === 1 ? String(h) : p2(h); }
      if (kl[0] === 's') return kl.length === 1 ? String(S) : p2(S);
      if (kl[0] === 'g') return kl.length >= 3 ? era.era : kl.length === 2 ? era.era.slice(0, 1) : (ERA_ABC[era.era] || '');
      if (kl[0] === 'e') return kl.length >= 2 ? p2(era.year) : String(era.year);
      if (kl === 'aaa') return JDAY[wd];
      if (kl === 'aaaa') return JDAY[wd] + '曜日';
      if (kl[0] === '.') return (serial % (1 / 86400) * 86400).toFixed(kl.length - 1).slice(1);
      return '';
    }).join('');
  }
  function fmtNumber(v, s) {
    // 書式を「文字」と「数字の場所」に分ける
    const toks = []; let i = 0, pct = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') { const j = s.indexOf('"', i + 1); toks.push({ lit: s.slice(i + 1, j < 0 ? s.length : j) }); i = j < 0 ? s.length : j + 1; continue; }
      if (ch === '\\') { toks.push({ lit: s[i + 1] || '' }); i += 2; continue; }
      if (ch === '_') { toks.push({ lit: ' ' }); i += 2; continue; }
      if (ch === '*') { i += 2; continue; }
      if (/[Ee]/.test(ch) && /[+-]/.test(s[i + 1] || '')) { toks.push({ exp: s[i + 1] }); i += 2; continue; }
      if ('0#?'.includes(ch)) { toks.push({ ph: ch }); i++; continue; }
      if (ch === '.' || ch === ',') { toks.push({ sep: ch }); i++; continue; }
      if (ch === '%') pct++;
      if (ch === '@') { toks.push({ lit: '' }); i++; continue; }
      toks.push({ lit: ch }); i++;
    }
    const phIdx = toks.map((t, k) => (t.ph ? k : -1)).filter((k) => k >= 0);
    if (!phIdx.length) return toks.map((t) => t.lit != null ? t.lit : t.sep || '').join('');
    const first = phIdx[0], last = phIdx[phIdx.length - 1];
    const expAt = toks.findIndex((t) => t.exp);
    const dotAt = toks.findIndex((t, k) => t.sep === '.' && k > first - 1 && k < (expAt >= 0 ? expAt : last + 1));
    let x = Math.abs(v) * Math.pow(100, pct);
    // 末尾のカンマ（千で割る）
    let k = last + 1; while (toks[k] && toks[k].sep === ',') { x /= 1000; toks[k].sep = ''; k++; }
    const intEnd = dotAt >= 0 ? dotAt : expAt >= 0 ? expAt : last + 1;
    const intPh = toks.slice(first, intEnd).filter((t) => t.ph), group = toks.slice(first, intEnd).some((t) => t.sep === ',');
    const decEnd = expAt >= 0 ? expAt : last + 1;
    const decPh = dotAt >= 0 ? toks.slice(dotAt + 1, decEnd).filter((t) => t.ph) : [];
    let expStr = '';
    if (expAt >= 0) {
      const expPh = toks.slice(expAt + 1).filter((t) => t.ph).length || 1;
      let e = x === 0 ? 0 : Math.floor(Math.log10(x)); const ip = Math.max(1, intPh.length);
      e = Math.floor(e / ip) * ip; if (ip > 1 && e < 0) e = 0;
      x = x / Math.pow(10, e);
      if (+x.toFixed(decPh.length) >= Math.pow(10, ip)) { x /= 10; e += 1; }
      expStr = 'E' + (e < 0 ? '-' : toks[expAt].exp === '+' ? '+' : '') + String(Math.abs(e)).padStart(expPh, '0');
    }
    const fixed = x.toFixed(decPh.length);
    let [ip, dp = ''] = fixed.split('.');
    if (ip === '0' && intPh.length && intPh.every((t) => t.ph !== '0')) ip = '';
    const minInt = intPh.filter((t) => t.ph === '0').length; ip = ip.padStart(minInt, '0');
    if (group) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    // 小数: 末尾の # は 0 を出さない、? は空白
    let dps = '';
    for (let j = 0; j < decPh.length; j++) dps += dp[j];
    for (let j = decPh.length - 1; j >= 0; j--) { if (dps[j] !== '0' || decPh[j].ph === '0') break; dps = dps.slice(0, j) + (decPh[j].ph === '?' ? ' ' : '') + dps.slice(j + 1); }
    const numStr = ip + (dotAt >= 0 ? '.' + dps : '') + expStr;
    let out = '', placed = false;
    toks.forEach((t, j) => {
      if (j >= first && j <= (expAt >= 0 ? toks.length - 1 : last)) { if (!placed) { out += numStr; placed = true; } if (t.lit != null && j > first && !(expAt >= 0 && j > expAt)) out += t.lit; return; }
      if (t.lit != null) out += t.lit; else if (t.sep) out += t.sep;
    });
    return out;
  }
  function general(v) {
    if (Number.isInteger(v) && Math.abs(v) < 1e11) return String(v);
    if (v !== 0 && (Math.abs(v) >= 1e11 || Math.abs(v) < 1e-9)) return v.toExponential(5).replace(/\.?0+e/, 'E').replace(/E\+?(-?)(\d)$/, 'E$1+0$2').replace('E+-', 'E-');
    return String(parseFloat(v.toPrecision(10)));
  }
  /** 値を表示形式どおりの文字に。{text, color, num}（num: 数値として右寄せ・はみ出さない） */
  function formatValue(v, fmt) {
    if (v == null) return null;
    if (typeof v === 'object' && !(v instanceof Date)) {
      if (v.richText) return { text: v.richText.map((r) => r.text).join(''), rich: v.richText };
      if (v.error) return { text: v.error, center: true };
      if (v.text != null) return { text: String(v.text) };
      return { text: String(v.result != null ? v.result : '') };
    }
    if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', center: true };
    fmt = fmt == null ? '' : String(fmt); if (BUILTIN[fmt] != null) fmt = BUILTIN[fmt];
    const secs = /^general$/i.test(fmt) || !fmt ? [] : splitSections(fmt);
    if (typeof v === 'string') {
      const sec = secs[3] != null ? secs[3] : secs.find((x) => x.includes('@'));
      if (sec == null) return { text: v };
      const b = bracket(sec); return { text: fmtNumber(0, b.s.replace(/@/g, '"' + v.replace(/"/g, '') + '"')).replace(/^0$/, v), color: b.color };
    }
    let num = v instanceof Date ? v.getTime() / 86400000 + 25569 : v;
    if (!secs.length) { if (v instanceof Date) return { text: fmtDate(v, num % 1 ? 'yyyy/m/d h:mm' : 'yyyy/m/d', num), num: true }; return { text: general(num), num: true, general: true }; }
    let sec = secs[0], neg = num < 0;
    if (secs.length >= 2 && num < 0) { sec = secs[1]; neg = false; } else if (secs.length >= 3 && num === 0) sec = secs[2];
    const b = bracket(sec);
    if (!stripLit(b.s).trim() && !/"/.test(b.s)) return { text: '', num: true };
    if (isDateFmt(b.s)) {
      if (num < 0) return { text: '#'.repeat(8), num: true };
      const d = v instanceof Date ? v : new Date(Math.round((num - 25569) * 86400000));
      return { text: fmtDate(d, b.s, num), color: b.color, num: true };
    }
    if (/^general$/i.test(b.s.trim())) return { text: (neg ? '-' : '') + general(Math.abs(num)), color: b.color, num: true, general: true };
    const t = fmtNumber(num, b.s.replace(/General/gi, '#'));
    return { text: (neg && /[1-9]/.test(t) ? '-' : '') + t, color: b.color, num: true };
  }

  /* ---------- フォント ---------- */
  const ALIAS = { '游ゴシック': 'Yu Gothic', '游ゴシック Light': 'Yu Gothic Light', '游明朝': 'Yu Mincho', 'ＭＳ Ｐゴシック': 'MS PGothic', 'ＭＳ ゴシック': 'MS Gothic', 'ＭＳ 明朝': 'MS Mincho', 'ＭＳ Ｐ明朝': 'MS PMincho', 'メイリオ': 'Meiryo', 'ＭＳ UI Gothic': 'MS UI Gothic', 'BIZ UDPゴシック': 'BIZ UDPGothic', 'BIZ UDゴシック': 'BIZ UDGothic', 'BIZ UDP明朝': 'BIZ UDPMincho' };
  function family(name) {
    const n = name || '游ゴシック', serif = /明朝|Mincho|Times|Serif|Century/i.test(n);
    const list = [n]; if (ALIAS[n]) list.push(ALIAS[n]);
    if (/^游ゴシック$|^Yu Gothic$/.test(n)) list.splice(1, 0, 'Yu Gothic Medium');
    return list.map((x) => '"' + x.replace(/"/g, '') + '"').join(',') + (serif ? ',"Yu Mincho","MS Mincho",serif' : ',"Yu Gothic","Meiryo",sans-serif');
  }
  /** 1 行の高さ（文字の大きさに対する倍率）。Excel の標準の行の高さに近づける */
  const lineK = (name) => /游|Yu /.test(name || '游ゴシック') ? 1.7 : /メイリオ|Meiryo/.test(name) ? 1.6 : /ＭＳ|MS /.test(name) ? 1.23 : 1.33;

  /* ---------- 用紙 ---------- */
  const PAPER = { 1: [215.9, 279.4], 5: [215.9, 355.6], 8: [297, 420], 9: [210, 297], 11: [148, 210], 12: [257, 364], 13: [182, 257], 70: [105, 148], 43: [100, 148], 34: [250, 353] };
  const MM = 72 / 25.4;
  const BORDER_W = { thin: 0.75, hair: 0.5, dotted: 0.75, dashed: 0.75, dashDot: 0.75, dashDotDot: 0.75, slantDashDot: 1.5, medium: 1.5, mediumDashed: 1.5, mediumDashDot: 1.5, mediumDashDotDot: 1.5, thick: 2.25, double: 2.25 };
  const BORDER_D = { dotted: [0.75, 1.5], hair: [0.5, 1], dashed: [3, 1.5], mediumDashed: [4.5, 2], dashDot: [3, 1.5, 0.75, 1.5], mediumDashDot: [4.5, 2, 1.5, 2], dashDotDot: [3, 1.5, 0.75, 1.5, 0.75, 1.5], mediumDashDotDot: [4.5, 2, 1.5, 2, 1.5, 2], slantDashDot: [4.5, 1.5] };

  /* ---------- 1 枚のシートの割り付け ---------- */
  function layoutSheet(ws, ctx, defFont, opts) {
    const pa = (ws.pageSetup && ws.pageSetup.printArea || '').match(/^A1:([A-Z]+)(\d+)$/);
    if (!pa) return null;
    let nc = 0; for (const ch of pa[1]) nc = nc * 26 + ch.charCodeAt(0) - 64; const nr = +pa[2];
    // 列幅: Excel の「文字数」→ ピクセル（標準フォントの数字 0 の幅で決まる）→ ポイント
    ctx.font = (defFont.size * 96 / 72) + 'px ' + family(defFont.name);
    const mdw = Math.max(5, Math.round(ctx.measureText('0').width));
    const w2pt = (w) => Math.trunc(((256 * w + Math.trunc(128 / mdw)) / 256) * mdw) * 0.75;
    const defW = ws.properties.defaultColWidth ? w2pt(ws.properties.defaultColWidth) : (8 * mdw + 5) * 0.75;
    const colW = [0]; for (let c = 1; c <= nc; c++) { const w = ws.getColumn(c).width; colW.push(w ? w2pt(w) : defW); }
    const defH = ws.properties.defaultRowHeight || Math.round(defFont.size * lineK(defFont.name) * 4) / 4;
    const rowH = [0]; for (let r = 1; r <= nr; r++) { const h = ws.getRow(r).height; rowH.push(h != null ? h : defH); }
    const ps = ws.pageSetup || {}, mg = Object.assign({ left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 }, ps.margins || {});
    let [pw, ph] = (PAPER[ps.paperSize] || PAPER[9]).map((x) => x * MM);
    if (ps.orientation === 'landscape') [pw, ph] = [ph, pw];
    const aw = pw - (mg.left + mg.right) * 72, ah = ph - (mg.top + mg.bottom) * 72;
    const totW = colW.reduce((a, b) => a + b, 0), totH = rowH.reduce((a, b) => a + b, 0);
    const breaks = new Set((ws.rowBreaks || []).map((b) => b.id));
    let titles = null; if (ps.printTitlesRow) { const [a, b] = ps.printTitlesRow.split(':').map(Number); if (a && b) titles = [a, Math.min(b, nr)]; }
    const titleH = titles ? rowH.slice(titles[0], titles[1] + 1).reduce((a, b) => a + b, 0) : 0;
    let sc = (ps.scale || 100) / 100;
    if (ps.fitToPage) {
      const fw = ps.fitToWidth == null ? 1 : ps.fitToWidth, fh = ps.fitToHeight == null ? 1 : ps.fitToHeight;
      sc = Math.min(1, fw ? aw * fw / totW : 1, fh ? ah * fh / (totH + titleH * Math.max(0, fh - 1)) : 1);
      sc = Math.max(0.1, Math.floor(sc * 100) / 100);
    }
    // 横の割り付け（列）
    const colChunks = []; let c0 = 1, acc = 0;
    for (let c = 1; c <= nc; c++) { if (acc && (acc + colW[c]) * sc > aw + 0.01) { colChunks.push([c0, c - 1]); c0 = c; acc = 0; } acc += colW[c]; }
    colChunks.push([c0, nc]);
    // 縦の割り付け（行）。2 ページ目からはタイトル行を上に付ける
    const rowChunks = []; let rows = [], h = 0, firstPage = true;
    const start = () => { rows = []; h = 0; if (!firstPage && titles) for (let r = titles[0]; r <= titles[1]; r++) { rows.push(r); h += rowH[r]; } };
    start();
    for (let r = 1; r <= nr; r++) {
      if (rows.some((x) => x === r)) continue;
      const own = rows.filter((x) => !titles || x < titles[0] || x > titles[1] || firstPage).length;
      if (own && (h + rowH[r]) * sc > ah + 0.01) { rowChunks.push(rows); firstPage = false; start(); }
      rows.push(r); h += rowH[r];
      if (breaks.has(r) && r < nr) { rowChunks.push(rows); firstPage = false; start(); }
    }
    if (rows.length) rowChunks.push(rows);
    const pages = [];
    if (ps.pageOrder === 'overThenDown') rowChunks.forEach((rs) => colChunks.forEach((cs) => pages.push({ cs, rs })));
    else colChunks.forEach((cs) => rowChunks.forEach((rs) => pages.push({ cs, rs })));
    // セル結合
    const merges = [];
    for (const m of Object.values(ws._merges || {})) { const mm = m.range || m; const g = typeof mm === 'string' ? mm : mm.range; const p = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(String(g || '').replace(/\$/g, '')); if (!p) continue;
      const cn = (s) => { let n = 0; for (const ch of s) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
      merges.push({ c0: cn(p[1]), r0: +p[2], c1: cn(p[3]), r1: +p[4] }); }
    const mergeAt = new Map(); for (const m of merges) for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) mergeAt.set(r * 100000 + c, m);
    return { ws, nc, nr, colW, rowH, sc, pw, ph, aw, ah, mg, ps, pages, merges, mergeAt, mdw, grid: !!(ps.showGridLines) };
  }

  /* ---------- 描く ---------- */
  async function open(bytes, opts = {}) {
    const r = await Excel2Plain.convert(bytes, { keep: true });
    if (!r.workbook) return { noArea: true, warnings: r.warnings, noAreaSheets: r.noArea };
    const wb = r.workbook;
    const fx = r.font || '', fn = (fx.match(/<name\b[^>]*val="([^"]*)"/) || [])[1] || '游ゴシック', fs = +((fx.match(/<sz\b[^>]*val="([^"]*)"/) || [])[1] || 11);
    const defFont = { name: fn, size: fs };
    const theme = themeColors(r.source && r.source._themes && (r.source._themes.theme1 || Object.values(r.source._themes)[0]));
    const mc = document.createElement('canvas').getContext('2d');
    const sheets = wb.worksheets.map((ws) => layoutSheet(ws, mc, defFont, opts)).filter(Boolean);
    const pages = []; for (const L of sheets) L.pages.forEach((p, i) => pages.push({ L, p, no: i + 1, of: L.pages.length }));
    if (!pages.length) return { noArea: true, warnings: r.warnings, noAreaSheets: r.noArea };
    // 画像（先に読み込んでおく）
    const imgCache = new Map();
    async function bitmap(id) {
      if (imgCache.has(id)) return imgCache.get(id);
      const pr = (async () => { try { const m = wb.getImage(+id); if (!m || !m.buffer) return null; const ext = (m.extension || 'png').toLowerCase().replace('jpg', 'jpeg');
        return await createImageBitmap(new Blob([m.buffer], { type: 'image/' + ext })); } catch (e) { return null; } })();
      imgCache.set(id, pr); return pr;
    }
    const total = pages.length;
    async function render(i, widthPx) {
      const pg = pages[Math.max(0, Math.min(total - 1, i))], L = pg.L, k = widthPx / L.pw;
      const cv = document.createElement('canvas'); cv.width = Math.round(widthPx); cv.height = Math.round(L.ph * k);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await drawPage(ctx, k, pg, i);
      return cv;
    }
    async function drawPage(ctx, k, pg, idx) {
      const { L, p } = pg, { ws, colW, rowH, sc, mg } = L;
      const cs = []; for (let c = p.cs[0]; c <= p.cs[1]; c++) cs.push(c);
      const rs = p.rs;
      const cw = cs.reduce((a, c) => a + colW[c], 0) * sc, rh = rs.reduce((a, r) => a + rowH[r], 0) * sc;
      let ox = mg.left * 72, oy = mg.top * 72;
      if (L.ps.horizontalCentered) ox += Math.max(0, (L.aw - cw) / 2);
      if (L.ps.verticalCentered) oy += Math.max(0, (L.ah - rh) / 2);
      const X = new Map(), Y = new Map(); let x = 0; for (const c of cs) { X.set(c, x); x += colW[c]; } let y = 0; for (const r of rs) { Y.set(r, y); y += rowH[r]; }
      // 結合範囲の、このページでの四角（ページの外にはみ出す部分は列幅・行の高さで延ばす）
      const xOf = (c) => { if (X.has(c)) return X.get(c); if (c < cs[0]) { let v = 0; for (let j = c; j < cs[0]; j++) v -= colW[j]; return v; } let v = x; for (let j = cs[cs.length - 1] + 1; j < c; j++) v += colW[j]; return v; };
      const yOf = (r) => { if (Y.has(r)) return Y.get(r); if (r < rs[0]) { let v = 0; for (let j = r; j < rs[0]; j++) v -= rowH[j]; return v; } let v = y; for (let j = rs[rs.length - 1] + 1; j < r; j++) v += rowH[j]; return v; };
      const rectOf = (r, c) => { const m = L.mergeAt.get(r * 100000 + c); if (m) return { x: xOf(m.c0), y: yOf(m.r0), w: xOf(m.c1) + colW[m.c1] - xOf(m.c0), h: yOf(m.r1) + rowH[m.r1] - yOf(m.r0), m }; return { x: X.get(c), y: Y.get(r), w: colW[c], h: rowH[r] }; };
      ctx.save();
      ctx.setTransform(k * sc, 0, 0, k * sc, ox * k, oy * k);
      ctx.beginPath(); ctx.rect(0, 0, x, y); ctx.clip();
      const cellAt = (r, c) => ws.getRow(r).getCell(c);
      const done = new Set();
      // 1) 塗り
      for (const r of rs) for (const c of cs) {
        const m = L.mergeAt.get(r * 100000 + c); if (m) { if (done.has(m)) continue; done.add(m); }
        const st = (m ? cellAt(m.r0, m.c0) : cellAt(r, c)).style || {}, f = st.fill;
        if (!f || f.type !== 'pattern' || !f.pattern || f.pattern === 'none') continue;
        const col = colorOf(f.pattern === 'solid' ? f.fgColor : (f.bgColor || f.fgColor), theme, null) || colorOf(f.fgColor, theme, null); if (!col) continue;
        const R = rectOf(r, c); ctx.fillStyle = col; ctx.fillRect(R.x, R.y, R.w, R.h);
      }
      // 2) 印刷する枠線（「枠線を印刷する」の設定のとき）
      if (L.grid) {
        ctx.strokeStyle = '#c8c8c8'; ctx.lineWidth = 0.5; ctx.beginPath();
        for (const c of cs) { ctx.moveTo(X.get(c), 0); ctx.lineTo(X.get(c), y); } ctx.moveTo(x, 0); ctx.lineTo(x, y);
        for (const r of rs) { ctx.moveTo(0, Y.get(r)); ctx.lineTo(x, Y.get(r)); } ctx.moveTo(0, y); ctx.lineTo(x, y); ctx.stroke();
      }
      // 3) 文字
      const texts = [];
      done.clear();
      for (const r of rs) for (const c of cs) {
        const m = L.mergeAt.get(r * 100000 + c);
        if (m) { if (done.has(m)) continue; done.add(m); }   // 結合: このページで最初に出てくる所で 1 回だけ
        const cell = m ? cellAt(m.r0, m.c0) : cellAt(r, c);
        const fv = formatValue(cell.value, cell.style && cell.style.numFmt); if (!fv || fv.text === '') continue;
        texts.push({ r, c, m, fv, st: cell.style || {} });
      }
      const filled = (r, c) => { if (L.mergeAt.has(r * 100000 + c)) return true; const v = cellAt(r, c).value; return v != null && v !== ''; };
      for (const t of texts) drawText(ctx, t, rectOf(t.r, t.c), { X, cs, colW, filled, x });
      // 4) 罫線
      for (const r of rs) for (const c of cs) {
        const st = cellAt(r, c).style || {}, b = st.border; if (!b) continue;
        const R = { x: X.get(c), y: Y.get(r), w: colW[c], h: rowH[r] }, m = L.mergeAt.get(r * 100000 + c);
        const edge = (e, x1, y1, x2, y2) => { if (!e || !e.style) return; line(ctx, e, x1, y1, x2, y2); };
        if (!m || r === m.r0) edge(b.top, R.x, R.y, R.x + R.w, R.y);
        if (!m || r === m.r1) edge(b.bottom, R.x, R.y + R.h, R.x + R.w, R.y + R.h);
        if (!m || c === m.c0) edge(b.left, R.x, R.y, R.x, R.y + R.h);
        if (!m || c === m.c1) edge(b.right, R.x + R.w, R.y, R.x + R.w, R.y + R.h);
        if (b.diagonal && b.diagonal.style) { if (b.diagonal.down) line(ctx, b.diagonal, R.x, R.y, R.x + R.w, R.y + R.h); if (b.diagonal.up) line(ctx, b.diagonal, R.x, R.y + R.h, R.x + R.w, R.y); }
      }
      // 5) 画像
      for (const im of ws.getImages()) {
        const rg = im.range || {}, tl = rg.tl; if (!tl) continue;
        const ax = (a) => { const c = a.nativeCol + 1, r = a.nativeRow + 1; return { x: (c <= L.nc ? xOf(c) : xOf(L.nc) + colW[L.nc]) + (a.nativeColOff || 0) / 12700, y: (r <= L.nr ? yOf(r) : yOf(L.nr) + rowH[L.nr]) + (a.nativeRowOff || 0) / 12700 }; };
        const p0 = ax(tl); let p1;
        if (rg.br) p1 = ax(rg.br); else if (rg.ext) p1 = { x: p0.x + rg.ext.width * 0.75, y: p0.y + rg.ext.height * 0.75 }; else continue;
        if (p1.x < 0 || p1.y < 0 || p0.x > x || p0.y > y) continue;
        const bm = await bitmap(im.imageId); if (bm) ctx.drawImage(bm, p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
      }
      ctx.restore();
      // 6) ヘッダー・フッター
      const hf = ws.headerFooter || {};
      const first = pg.no === 1 && hf.differentFirst, even = pg.no % 2 === 0 && hf.differentOddEven;
      const head = first ? hf.firstHeader : even ? hf.evenHeader : hf.oddHeader, foot = first ? hf.firstFooter : even ? hf.evenFooter : hf.oddFooter;
      const vars = { P: pg.no, N: pg.of, A: ws.name, F: opts.name || '', D: new Date().toLocaleDateString('ja-JP'), T: new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) };
      ctx.save(); ctx.setTransform(k, 0, 0, k, 0, 0);
      if (head) drawHF(ctx, head, vars, L, (mg.header || 0.3) * 72, true);
      if (foot) drawHF(ctx, foot, vars, L, L.ph - (mg.footer || 0.3) * 72, false);
      ctx.restore();
    }
    function line(ctx, e, x1, y1, x2, y2) {
      ctx.save(); ctx.strokeStyle = colorOf(e.color, theme, '#000'); const w = BORDER_W[e.style] || 0.75;
      ctx.lineWidth = e.style === 'double' ? 0.6 : w; ctx.setLineDash(BORDER_D[e.style] || []);
      if (e.style === 'double') { const dx = y1 === y2 ? 0 : 0.9, dy = y1 === y2 ? 0.9 : 0; ctx.beginPath(); ctx.moveTo(x1 - dx, y1 - dy); ctx.lineTo(x2 - dx, y2 - dy); ctx.moveTo(x1 + dx, y1 + dy); ctx.lineTo(x2 + dx, y2 + dy); ctx.stroke(); }
      else { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
      ctx.restore();
    }
    function fontCss(f) { const sz = (f && f.size) || defFont.size; return { css: (f && f.italic ? 'italic ' : '') + (f && f.bold ? 'bold ' : '') + sz + 'px ' + family((f && f.name) || defFont.name), sz, name: (f && f.name) || defFont.name }; }
    function drawText(ctx, t, R, env) {
      const st = t.st, al = st.alignment || {}, fv = t.fv, font = st.font || {};
      const F = fontCss(font); const color = fv.color || colorOf(font.color, theme, '#000');
      const pad = 2 * 0.75, ind = (al.indent || 0) * 3 * L0mdw() * 0.75;
      let hz = al.horizontal || 'general'; if (hz === 'general') hz = fv.num ? 'right' : fv.center ? 'center' : 'left';
      if (hz === 'centerContinuous') hz = 'center'; if (hz === 'fill' || hz === 'justify' || hz === 'distributed') hz = hz === 'distributed' ? 'center' : 'left';
      const vt = al.vertical || 'bottom';
      const wrap = !!al.wrapText || al.horizontal === 'justify' || al.horizontal === 'distributed';
      const rot = al.textRotation, vertical = rot === 'vertical' || rot === 255;
      ctx.save(); ctx.font = F.css; ctx.fillStyle = color; ctx.textBaseline = 'middle';
      let sz = F.sz;
      const lh = () => sz * lineK(F.name) * 0.82 + 0; // 文字の行送り（行の高さより少し詰める）
      if (vertical) {
        const chars = [...fv.text]; const step = sz * 1.05; const totalH = chars.length * step;
        let y0 = vt === 'top' ? R.y + pad : vt === 'center' || vt === 'middle' ? R.y + (R.h - totalH) / 2 : R.y + R.h - pad - totalH;
        ctx.beginPath(); ctx.rect(R.x, R.y, R.w, R.h); ctx.clip(); ctx.textAlign = 'center';
        chars.forEach((ch, i) => ctx.fillText(ch, R.x + R.w / 2, y0 + step * (i + 0.5)));
        ctx.restore(); return;
      }
      if (typeof rot === 'number' && rot) {
        const ang = (rot > 90 ? 90 - rot : rot) * Math.PI / 180;
        ctx.beginPath(); ctx.rect(R.x, R.y, R.w, R.h); ctx.clip();
        ctx.translate(R.x + R.w / 2, R.y + R.h / 2); ctx.rotate(-ang); ctx.textAlign = 'center'; ctx.fillText(fv.text, 0, 0); ctx.restore(); return;
      }
      const avail = R.w - pad * 2 - ind;
      let lines;
      if (wrap) lines = wrapLines(ctx, fv.text, avail);
      else lines = fv.text.split(/\r?\n/).slice(0, 1);
      if (al.shrinkToFit && !wrap) { const w = ctx.measureText(lines[0]).width; if (w > avail && w > 0) { sz = Math.max(1, sz * avail / w); ctx.font = F.css.replace(/[\d.]+px/, sz + 'px'); } }
      // 数値が入りきらないときは ### にする
      if (fv.num && !wrap && ctx.measureText(lines[0]).width > R.w - pad) { if (fv.general && /\./.test(lines[0])) { let s = lines[0]; while (s.includes('.') && ctx.measureText(s).width > R.w - pad) s = s.replace(/\d(?=\D*$)/, '').replace(/\.$/, ''); lines[0] = s; } if (ctx.measureText(lines[0]).width > R.w - pad) { const n = Math.max(1, Math.floor((R.w - pad) / ctx.measureText('#').width)); lines[0] = '#'.repeat(n); } }
      // はみ出し: 折り返さない文字は、隣が空いていれば隣の列まで描く
      let clipL = R.x, clipR = R.x + R.w;
      if (!wrap && !t.m && !fv.num) {
        const w = ctx.measureText(lines[0]).width + pad * 2 + ind;
        if (w > R.w) {
          const i0 = env.cs.indexOf(t.c);
          if (hz === 'left' || hz === 'center') { let xr = R.x + R.w; for (let j = i0 + 1; j < env.cs.length && xr < R.x + w; j++) { if (env.filled(t.r, env.cs[j])) break; xr += env.colW[env.cs[j]]; } clipR = hz === 'center' ? Math.max(xr, clipR) : xr; }
          if (hz === 'right' || hz === 'center') { let xl = R.x; for (let j = i0 - 1; j >= 0 && xl > R.x + R.w - w; j--) { if (env.filled(t.r, env.cs[j])) break; xl -= env.colW[env.cs[j]]; } clipL = xl; }
        }
      }
      ctx.beginPath(); ctx.rect(clipL, R.y - 0.5, clipR - clipL, R.h + 1); ctx.clip();
      const L1 = lh(), th = L1 * lines.length;
      let cy = vt === 'top' ? R.y + pad / 2 + L1 / 2 : vt === 'center' || vt === 'middle' || vt === 'distributed' || vt === 'justify' ? R.y + (R.h - th) / 2 + L1 / 2 : R.y + R.h - pad / 2 - th + L1 / 2;
      if (!wrap && th > R.h) cy = vt === 'top' ? R.y + L1 / 2 : R.y + R.h - L1 / 2;
      const rich = !wrap && fv.rich && fv.rich.length > 1 ? fv.rich : null;
      for (const ln of lines) {
        if (rich) {
          const parts = rich.map((r) => { const f = fontCss(Object.assign({}, font, r.font || {})); ctx.font = f.css; return { t: r.text.split(/\r?\n/)[0], f, w: ctx.measureText(r.text.split(/\r?\n/)[0]).width, col: colorOf((r.font || {}).color, theme, color), font: Object.assign({}, font, r.font || {}) }; });
          const tw = parts.reduce((a, q) => a + q.w, 0);
          let xx = hz === 'right' ? R.x + R.w - pad - tw : hz === 'center' ? R.x + (R.w - tw) / 2 : R.x + pad + ind;
          for (const q of parts) { ctx.font = q.f.css; ctx.fillStyle = q.col; ctx.textAlign = 'left'; ctx.fillText(q.t, xx, cy); deco(ctx, q.font, xx, cy, q.w, q.f.sz, q.col); xx += q.w; }
        } else {
          const tw = ctx.measureText(ln).width;
          let xx = hz === 'right' ? R.x + R.w - pad - ind - tw : hz === 'center' ? R.x + (R.w - tw) / 2 : R.x + pad + ind;
          ctx.textAlign = 'left'; ctx.fillText(ln, xx, cy); deco(ctx, font, xx, cy, tw, sz, color);
        }
        cy += L1;
      }
      ctx.restore();
    }
    function L0mdw() { return sheets[0] ? sheets[0].mdw : 7; }
    function deco(ctx, f, x, y, w, sz, color) {
      if (!f || (!f.underline && !f.strike)) return;
      ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = Math.max(0.5, sz / 16); ctx.beginPath();
      if (f.underline) { const uy = y + sz * 0.5; ctx.moveTo(x, uy); ctx.lineTo(x + w, uy); if (f.underline === 'double' || f.underline === 'doubleAccounting') { ctx.moveTo(x, uy + sz * 0.12); ctx.lineTo(x + w, uy + sz * 0.12); } }
      if (f.strike) { ctx.moveTo(x, y); ctx.lineTo(x + w, y); }
      ctx.stroke(); ctx.restore();
    }
    function wrapLines(ctx, text, w) {
      const out = [];
      for (const para of String(text).split(/\r?\n/)) {
        let cur = '';
        const toks = para.match(/[A-Za-z0-9.,'"!?:;()\-]+\s*|\s+|./gu) || [''];
        for (const tk of toks) {
          if (ctx.measureText(cur + tk).width <= w || !cur) {
            if (!cur && ctx.measureText(tk).width > w) { for (const ch of tk) { if (cur && ctx.measureText(cur + ch).width > w) { out.push(cur); cur = ''; } cur += ch; } }
            else cur += tk;
          } else { out.push(cur.replace(/\s+$/, '')); cur = tk.replace(/^\s+/, ''); }
        }
        out.push(cur);
      }
      return out;
    }
    function drawHF(ctx, s, vars, L, y, top) {
      const secs = { L: '', C: '', R: '' }; let cur = 'C', i = 0, size = null;
      while (i < s.length) {
        const ch = s[i];
        if (ch !== '&') { secs[cur] += ch; i++; continue; }
        const n = s[i + 1] || '';
        if (n === 'L' || n === 'C' || n === 'R') { cur = n; i += 2; continue; }
        if (n === '&') { secs[cur] += '&'; i += 2; continue; }
        if (n === '"') { const j = s.indexOf('"', i + 2); i = j < 0 ? s.length : j + 1; continue; }
        if (/\d/.test(n)) { const m = s.slice(i + 1).match(/^\d+/); if (cur === 'C' || !size) size = +m[0]; i += 1 + m[0].length; continue; }
        if (n === 'K') { i += 8; continue; }
        if (vars[n] != null) { secs[cur] += String(vars[n]); i += 2; continue; }
        i += 2;   // &B &I &U &S &E &X &Y &G &Z など
      }
      const sz = size || defFont.size; ctx.font = sz + 'px ' + family(defFont.name); ctx.fillStyle = '#000';
      ctx.textBaseline = top ? 'top' : 'bottom';
      const xl = L.mg.left * 72, xr = L.pw - L.mg.right * 72;
      const rows = (t) => t.split(/\r?\n/);
      const put = (t, x, al) => { ctx.textAlign = al; const ls = rows(t); ls.forEach((ln, j) => ctx.fillText(ln, x, top ? y + j * sz * 1.25 : y - (ls.length - 1 - j) * sz * 1.25)); };
      if (secs.L) put(secs.L, xl, 'left'); if (secs.C) put(secs.C, L.pw / 2, 'center'); if (secs.R) put(secs.R, xr, 'right');
    }
    return { noArea: false, pages: total, warnings: r.warnings, noAreaSheets: r.noArea, sheetOf: (i) => pages[i] && pages[i].L.ws.name, render };
  }

  global.XlsView = { open, formatValue };
})(typeof window !== 'undefined' ? window : globalThis);
