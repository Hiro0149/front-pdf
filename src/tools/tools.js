/* ===== ツール（デスクから別ウインドウで開く： ?tool=<名前>&job=ID） =====
   1つのウインドウに、機能ごとのカード（ドロップ枠・オプション・変換ボタン）を並べる。機能は TL_TOOLS に足す。
   デスク側: dToolOpen() が選んだファイルのハンドルを IndexedDB で渡してウインドウを開く（開いていれば postMessage で渡す）。
             サムネイルをツールのウインドウの上へドラッグして離すと、そのファイルを渡す（dToolAt / dToolSend）。
   ツール側: 変換した結果は、どこから来たファイルでもダウンロードで保存する（フォルダには書き込まない）。 */

const XLSX_TYPE='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/* ---------- 機能の一覧（ここに足すと、カードが増える） ---------- */
const TL_TOOLS=[
  {id:'pdf2excel',from:['PDF','pdf'],to:['Excel','xls'],accept:/\.pdf$/i,acceptAttr:'application/pdf,.pdf',
   drop:'PDF をここへドロップ',go:'PDF → Excel 変換',
   opts:[{id:'mode',label:'変換のしかた',key:'p2x.mode',def:'data',items:[['data','データ優先（集計・貼り付け向け）'],['layout','見た目優先（印刷・原本どおり）']]},
         {id:'pages',label:'ページ',key:'p2x.pages',def:'sheets',items:[['sheets','ページごとにシートを分ける'],['single','1シートにまとめる']]}],
   prepare:()=>tlExcelJS(),
   outName:n=>n.replace(/\.pdf$/i,'')+'.xlsx',
   run:async(bytes,o,onProgress)=>{const {buffer,report}=await PDF2Excel.convert(bytes,{mode:o.mode,pages:o.pages,pdfOptions:PDFOPTS,onProgress});
     return {blob:new Blob([buffer],{type:XLSX_TYPE}),warnings:report.warnings};}},
  {id:'excel2plain',from:['Excel','xls'],to:['プレーン','pln'],accept:/\.(xlsx|xlsm)$/i,acceptAttr:'.xlsx,.xlsm',
   drop:'Excel をここへドロップ',sub:'エクスプローラーからドロップするか、［ファイルを選ぶ］で選んでください',go:'Excel → プレーン Excel 変換',
   note:'印刷範囲だけを、印刷したときの見た目のまま（値と書式だけ）にします。数式・リンク・非表示の行や列は残りません',
   opts:[],
   prepare:()=>tlExcelJS(),
   outName:n=>n.replace(/\.xls[xm]$/i,'')+'_プレーン.xlsx',
   run:async(bytes)=>{const r=await Excel2Plain.convert(bytes);
     const alert=r.noArea.length?(r.buffer?'印刷範囲がないため、出力しなかったシート：'+r.noArea.join('、'):'印刷範囲が設定されたシートがありません。Excel で印刷範囲を設定してから変換してください'):null;
     return {blob:r.buffer?new Blob([r.buffer],{type:XLSX_TYPE}):null,warnings:r.warnings,alert};}},
];
const TL_OLD=/\.xls$/i;   // 古い形式の Excel（ExcelJS では読めない）

/* ---------- デスク側 ---------- */
const DTOOLS=new Set();   // 開いているツールのウインドウ
function dToolReg(w){if(w)DTOOLS.add(w);}
function dToolWin(){for(const w of [...DTOOLS]){try{if(!w.closed&&w.document)return w;}catch(e){}DTOOLS.delete(w);}return null;}
function dToolFiles(items){return (items||[]).filter(i=>TL_TOOLS.some(t=>t.accept.test(i.name))).map(i=>({h:i.h,name:i.name,dir:DK.cur||null,dirName:(DK.path||[]).join(' / ')}));}
async function dToolOpen(tool,items){
  const files=dToolFiles(items),w=dToolWin();
  if(w){dToolSend(w,items);return;}
  const id='t'+Date.now();
  try{await dSet('tool.'+id,{files});}catch(e){dlog('ツールへの受け渡し失敗: '+e.message);}
  const W=Math.min(screen.availWidth,900),H=Math.min(screen.availHeight,640);
  const nw=window.open(location.pathname+'?tool='+(tool||'1')+'&job='+id,'fptool'+Date.now(),'width='+W+',height='+H+',left='+Math.max(0,(screen.availWidth-W)/2)+',top=60');
  if(!nw){dDel('tool.'+id);msg('ウインドウを開けません','ポップアップがブロックされました。ブラウザの設定で、このファイルのポップアップを許可してください。');return;}
  dToolReg(nw);
}
function dToolSend(w,items){const files=dToolFiles(items);
  try{if(files.length)w.postMessage({fpTool:'add',files},'*');w.focus();}catch(e){dlog('ツールへの受け渡し失敗: '+e.message);}
  if(!files.length&&items&&items.length)dmsg('ツールで使えるファイルではありません（PDF か Excel を選んでください）');}
// ドラッグ中のマウスがデスクの外に出て、ツールのウインドウの上にあるか（画面上の位置で比べる）
function dToolAt(e){if(!e||(e.clientX>=0&&e.clientY>=0&&e.clientX<innerWidth&&e.clientY<innerHeight))return null;
  for(const w of [...DTOOLS]){try{if(w.closed){DTOOLS.delete(w);continue;}
      if(e.screenX>=w.screenX&&e.screenX<w.screenX+w.outerWidth&&e.screenY>=w.screenY&&e.screenY<w.screenY+w.outerHeight)return w;}catch(_){DTOOLS.delete(w);}}
  return null;}
let dToolHov=null;
function dToolHover(w){if(w===dToolHov)return;try{if(dToolHov&&!dToolHov.closed)dToolHov.postMessage({fpTool:'hover',on:false},'*');}catch(e){}
  dToolHov=w;try{if(w)w.postMessage({fpTool:'hover',on:true},'*');}catch(e){}}
$('#dkToolBig').onclick=()=>dToolOpen('1',dSelItems());

/* ---------- ツール側 ---------- */
let tlXlP=null;   // ExcelJS（約 1MB）は、ツールで初めて使うときだけ読み込む
function tlExcelJS(){if(window.ExcelJS)return Promise.resolve();if(tlXlP)return tlXlP;
  tlXlP=new Promise((ok,ng)=>{const src=document.getElementById('exceljs');const s=document.createElement('script');const u=URL.createObjectURL(new Blob([src.textContent],{type:'text/javascript'}));
    s.src=u;s.onload=()=>{URL.revokeObjectURL(u);window.ExcelJS?ok():ng(new Error('ExcelJS を読み込めません'));};s.onerror=()=>{tlXlP=null;ng(new Error('ExcelJS を読み込めません'));};document.head.appendChild(s);});
  return tlXlP;}

const TL={cards:{}};
function tlEl(tag,cls,txt){const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;}

function tlCard(def){
  const c={def,items:[],busy:false,o:{}};
  const el=tlEl('section','tlCard');el.dataset.tool=def.id;
  const h=tlEl('h2');const fx=tlEl('span','fx');
  fx.append(tlEl('span','fi '+def.from[1],def.from[0]),' → ',tlEl('span','fi '+def.to[1],def.to[0]));h.append(fx);
  const dz=tlEl('div','tlDrop');dz.tabIndex=0;dz.title='クリックでファイルを選ぶ';
  const files=tlEl('div','files');
  const pick=tlEl('button','','ファイルを選ぶ');const clr=tlEl('button','clr','選び直す');clr.style.display='none';
  dz.append(tlEl('div','big',def.drop),tlEl('div','sub',def.sub||'デスクのサムネイルを、デスクの［ツール］ボタンに重ねても渡せます'),files,pick,clr);
  const opts=tlEl('div','tlOpts');
  for(const o of def.opts||[]){const lb=tlEl('label');const sel=tlEl('select');
    for(const [v,t] of o.items){const op=tlEl('option','',t);op.value=v;sel.appendChild(op);}
    sel.value=LS.get(o.key,o.def);if(!sel.value)sel.value=o.def;c.o[o.id]=sel.value;
    sel.onchange=()=>{c.o[o.id]=sel.value;LS.set(o.key,sel.value);};lb.append(tlEl('span','',o.label),sel);opts.appendChild(lb);}
  const go=tlEl('button','pri tlGo');go.appendChild(tlEl('b','',def.go));
  const prog=tlEl('div','tlProg');prog.appendChild(tlEl('i'));const res=tlEl('div','tlRes');
  const note=def.note?tlEl('div','tlNote',def.note):null;
  el.append(...[h,note,dz,opts,go,prog,res].filter(Boolean));$('#tlCards').appendChild(el);
  Object.assign(c,{el,dz,files,clr,go,prog,res});
  const choose=()=>{if(c.busy)return;const f=$('#tlFile');f.accept=def.acceptAttr;f.onchange=()=>{tlAdd(c,[...f.files].map(x=>({file:x,name:x.name})));f.value='';};f.click();};
  dz.onclick=e=>{if(e.target===clr)return;choose();};
  dz.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};
  clr.onclick=e=>{e.stopPropagation();if(c.busy)return;c.items=[];tlShow(c);tlRes(c,[]);};
  let depth=0;
  dz.addEventListener('dragenter',e=>{e.preventDefault();depth++;dz.classList.add('drop');});
  dz.addEventListener('dragleave',()=>{if(--depth<=0){depth=0;dz.classList.remove('drop');}});
  dz.addEventListener('drop',e=>{e.preventDefault();e.stopPropagation();depth=0;dz.classList.remove('drop');tlAdd(c,[...e.dataTransfer.files].map(x=>({file:x,name:x.name})));});
  go.onclick=()=>tlRun(c);
  TL.cards[def.id]=c;tlShow(c);return c;}

function tlShow(c){
  const n=c.items.length;
  c.files.textContent=n?(n===1?c.items[0].name:c.items[0].name+' ほか '+(n-1)+' 件'):'';
  c.files.title=c.items.map(i=>i.name).join('\n');
  c.clr.style.display=n&&!c.busy?'':'none';
  c.go.disabled=c.busy||!n;}

function tlAdd(c,list){if(c.busy||!list.length)return;let skip=0;
  if(list.some(it=>TL_OLD.test(it.name))&&c.def.id==='excel2plain')msg('古い形式の Excel','古い形式（.xls）は使えません。Excel で開いて「.xlsx」形式で保存し直してから変換してください。');
  for(const it of list){if(!c.def.accept.test(it.name)){skip++;continue;}
    if(c.items.some(x=>x.name===it.name&&x.dir===it.dir&&!x.file===!it.file))continue;c.items.push(it);}
  tlShow(c);tlRes(c,skip?[['warn','このツールで使えないファイルは除きました（'+skip+' 件）']]:[]);}
// どのカードか決めずに来たファイル（デスクから・カードの外へのドロップ）を、使えるカードへ振り分ける
function tlRoute(list){for(const c of Object.values(TL.cards))tlAdd(c,list.filter(it=>c.def.accept.test(it.name)));
  const old=list.filter(it=>TL_OLD.test(it.name));
  if(old.length)msg('古い形式の Excel','古い形式（.xls）は使えません。Excel で開いて「.xlsx」形式で保存し直してから変換してください。\n'+old.map(i=>i.name).join('\n'));
  const none=list.filter(it=>!TL_OLD.test(it.name)&&!TL_TOOLS.some(t=>t.accept.test(it.name)));
  if(none.length)msg('使えないファイル','このファイルは、いまのツールでは扱えません。\n'+none.map(i=>i.name).join('\n'));}

function tlRes(c,lines,warns){c.res.textContent='';
  for(const [cls,t] of lines)c.res.appendChild(tlEl('div',cls,t));
  if(warns&&warns.length){const det=tlEl('details');det.open=lines.some(l=>l[0]==='err');det.appendChild(tlEl('summary','','注意 '+warns.length+' 件'));
    for(const [n,w] of warns){const d=tlEl('div');const a=tlEl('span','',n);a.dataset.noi18n='';d.append(a,' ― ',tlEl('span','',w));det.appendChild(d);}c.res.appendChild(det);}}

async function tlRun(c){
  if(c.busy||LOCKED||!c.items.length)return;
  const todo=c.items.slice();c.busy=true;tlShow(c);
  const bar=c.prog.firstChild;c.prog.classList.add('on');bar.style.width='0';
  tlRes(c,[['','準備しています…']]);
  try{if(c.def.prepare)await c.def.prepare();}
  catch(e){c.busy=false;c.prog.classList.remove('on');tlShow(c);tlRes(c,[['err','失敗：'+e.message]]);return;}
  const downloaded=[],failed=[],warns=[],alerts=[];let notext=0;
  for(let k=0;k<todo.length;k++){const it=todo[k];
    try{
      tlRes(c,[['','変換中：'+it.name+'（'+(k+1)+'/'+todo.length+'）']]);
      const bytes=new Uint8Array(it.h?await dRetry(async()=>await (await it.h.getFile()).arrayBuffer(),'読み込み '+it.name):await it.file.arrayBuffer());
      const r=await c.def.run(bytes,c.o,(p,n)=>{bar.style.width=Math.round((k+(p-1)/n)/todo.length*100)+'%';});
      for(const w of r.warnings||[])warns.push([it.name,w]);
      if((r.warnings||[]).some(w=>/文字のデータがありません/.test(w)))notext++;
      if(r.alert)alerts.push(it.name+'\n　'+r.alert);
      if(!r.blob){failed.push([it.name,r.alert||'出力するものがありません']);continue;}
      const name=c.def.outName(it.name);
      const a=document.createElement('a');a.href=URL.createObjectURL(r.blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);downloaded.push(name);dlog('ツール '+c.def.id+': '+name);
    }catch(e){const pw=/password/i.test(String(e&&e.name)+String(e&&e.message));failed.push([it.name,pw?'パスワード付きの PDF は変換できません':String(e&&e.message||e)]);dlog('ツール 失敗: '+it.name+' '+(e&&e.message||e));}
    bar.style.width=Math.round((k+1)/todo.length*100)+'%';
  }
  c.items=[];c.busy=false;c.prog.classList.remove('on');tlShow(c);
  const lines=[];
  if(downloaded.length)lines.push(['ok','ダウンロードしました：'+downloaded.join('、')]);
  if(notext)lines.push(['warn','文字のデータがない PDF がありました（文字が画像や図形として描かれている PDF は、文字を取り出せません）']);
  if(failed.length)warns.unshift(...failed);if(failed.length)lines.push(['err','失敗 '+failed.length+' 件（下の「注意」をご覧ください）']);
  tlRes(c,lines,warns);
  if(alerts.length)msg('印刷範囲がありません',alerts.join('\n\n'));
}

async function tlBoot(tool,job){
  document.title=tr('ツール')+' ― Front PDF';
  for(const def of TL_TOOLS)tlCard(def);
  $('#tlToDesk').onclick=()=>{try{if(window.opener&&!window.opener.closed&&window.opener.DK){window.opener.focus();return;}}catch(e){}location.href=location.pathname;};
  // カードの外に落としたファイルも受け取る
  document.addEventListener('dragover',e=>{if(document.body.dataset.view==='tool')e.preventDefault();});
  document.addEventListener('drop',e=>{if(document.body.dataset.view!=='tool')return;e.preventDefault();tlRoute([...e.dataTransfer.files].map(x=>({file:x,name:x.name})));});
  // デスクからの受け渡し（ボタン・右クリック・サムネイルのドラッグ）
  window.addEventListener('message',e=>{const d=e.data;if(!d||!d.fpTool)return;
    let fromDesk=false;try{fromDesk=e.source===window.opener||!!(e.source&&e.source.DK);}catch(_){}if(!fromDesk)return;
    if(d.fpTool==='hover')Object.values(TL.cards).forEach(c=>c.dz.classList.toggle('drop',!!d.on));
    if(d.fpTool==='add')tlRoute(d.files||[]);});
  const reg=()=>{try{if(window.opener&&window.opener.dToolReg)window.opener.dToolReg(window);}catch(e){}};reg();window.addEventListener('focus',reg);
  if(job){try{const rec=await dGet('tool.'+job);dDel('tool.'+job);if(rec&&rec.files)tlRoute(rec.files);}catch(e){dlog('ツールの受け取り失敗: '+e.message);}}
}
