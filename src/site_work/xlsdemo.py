# -*- coding: utf-8 -*-
"""公式ページ用：デスクに並べる見本の Excel（架空のデータ）を作る。
使い方: python xlsdemo.py <出力フォルダ>
  見積書_ABC商事.xlsx / 売上集計_2026年11月.xlsx / 勤務表_12月.xlsx（どれも印刷範囲あり）
  LibreOffice があれば開いて保存し直し、計算結果を入れる（無ければ openpyxl のまま）"""
import os, sys, subprocess, shutil, tempfile
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.page import PageMargins

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
F = '游ゴシック'
thin = Side(style='thin', color='7F7F7F'); med = Side(style='medium', color='1F4E79')
B = Border(left=thin, right=thin, top=thin, bottom=thin)
HEAD = PatternFill('solid', fgColor='1F4E79'); BAND = PatternFill('solid', fgColor='EAF1F8'); SUM = PatternFill('solid', fgColor='FFF2CC')
def font(**k): return Font(name=F, size=k.pop('size', 11), **k)
def setup(ws, area, land=False, fit=True):
    ws.print_area = area; ws.page_setup.paperSize = 9; ws.page_setup.orientation = 'landscape' if land else 'portrait'
    if fit: ws.page_setup.fitToWidth = 1; ws.page_setup.fitToHeight = 0; ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_margins = PageMargins(left=0.6, right=0.6, top=0.7, bottom=0.7); ws.print_options.horizontalCentered = True

# ---- 見積書 ----
wb = Workbook(); ws = wb.active; ws.title = '見積書'
for c, w in zip('ABCDEF', (4, 30, 8, 7, 11, 17)): ws.column_dimensions[c].width = w
ws.merge_cells('A1:F1'); ws['A1'] = '御 見 積 書'; ws['A1'].font = font(size=22, bold=True, color='1F4E79'); ws['A1'].alignment = Alignment(horizontal='center')
ws.row_dimensions[1].height = 40
ws['A3'] = 'ABC商事株式会社 御中'; ws['A3'].font = font(size=14, bold=True, underline='single')
ws['E3'] = '見積番号'; ws['F3'] = 'Q-2026-1219'; ws['E4'] = '発行日'; ws['F4'] = '2026年12月19日'
ws['E6'] = 'フロント物産株式会社'; ws['E6'].font = font(bold=True); ws['E7'] = '営業部　山田 太郎'
ws['A6'] = '下記のとおりお見積り申し上げます。'
ws['A8'] = '御見積金額（税込）'; ws['A8'].font = font(bold=True, size=13); ws.merge_cells('C8:D8')
ws['C8'] = '=F23'; ws['C8'].number_format = '"¥"#,##0'; ws['C8'].font = font(bold=True, size=16, color='1F4E79')
for c in 'ABCD': ws[c + '8'].border = Border(bottom=med)
hdr = ['No', '品名・仕様', '数量', '単位', '単価', '金額']
for i, h in enumerate(hdr):
    c = ws.cell(10, i + 1, h); c.font = font(bold=True, color='FFFFFF'); c.fill = HEAD; c.alignment = Alignment(horizontal='center'); c.border = B
items = [('コピー用紙 A4（500枚×5冊）', 20, '箱', 2380), ('トナーカートリッジ 黒', 6, '本', 8900), ('クリアファイル A4 100枚', 10, '袋', 1280),
         ('ボールペン 0.5mm 黒（10本）', 15, '箱', 980), ('付箋 75×75mm（20冊）', 8, '箱', 1650), ('ファイルボックス A4', 12, '個', 760), ('配送料', 1, '式', 1500)]
for k in range(10):
    r = 11 + k
    for col in range(1, 7): ws.cell(r, col).border = B; ws.cell(r, col).font = font()
    if k % 2: [setattr(ws.cell(r, col), 'fill', BAND) for col in range(1, 7)]
    if k < len(items):
        n, q, u, p = items[k]; ws.cell(r, 1, k + 1).alignment = Alignment(horizontal='center'); ws.cell(r, 2, n); ws.cell(r, 3, q); ws.cell(r, 4, u).alignment = Alignment(horizontal='center')
        ws.cell(r, 5, p).number_format = '#,##0'; ws.cell(r, 6, f'=C{r}*E{r}').number_format = '#,##0'
for r, (lbl, f) in zip((21, 22, 23), (('小計', '=SUM(F11:F20)'), ('消費税（10%）', '=ROUNDDOWN(F21*0.1,0)'), ('合計', '=F21+F22'))):
    ws.merge_cells(f'D{r}:E{r}'); ws[f'D{r}'] = lbl; ws[f'D{r}'].alignment = Alignment(horizontal='center'); ws[f'F{r}'] = f; ws[f'F{r}'].number_format = '"¥"#,##0'
    for col in 'DEF': ws[f'{col}{r}'].border = B; ws[f'{col}{r}'].font = font(bold=(r == 23))
    if r == 23: [setattr(ws[f'{col}{r}'], 'fill', SUM) for col in 'DEF']
ws['A25'] = '備考'; ws['A25'].font = font(bold=True)
ws['A26'] = '・有効期限：お見積り日より30日間　・納期：ご注文後 5 営業日'; ws['A27'] = '・お支払い：月末締め翌月末払い'
setup(ws, 'A1:F27'); wb.save(os.path.join(out, '見積書_ABC商事.xlsx'))

# ---- 売上集計（非表示の作業列あり：印刷イメージには出ない） ----
wb = Workbook(); ws = wb.active; ws.title = '11月'
ws.merge_cells('A1:H1'); ws['A1'] = '支店別 売上集計（2026年11月）'; ws['A1'].font = font(size=16, bold=True); ws.row_dimensions[1].height = 30
ws['H2'] = '単位：千円'; ws['H2'].alignment = Alignment(horizontal='right'); ws['H2'].font = font(size=9, color='595959')
cols = ['支店', '1週', '2週', '3週', '4週', '合計', '前年比', '達成']
for c, w in zip('ABCDEFGH', (12, 11, 11, 11, 11, 12, 10, 8)): ws.column_dimensions[c].width = w
for i, h in enumerate(cols):
    c = ws.cell(3, i + 1, h); c.font = font(bold=True, color='FFFFFF'); c.fill = HEAD; c.alignment = Alignment(horizontal='center'); c.border = B
data = [('東京', 1820, 1955, 2010, 2240, 1.08), ('大阪', 1210, 1180, 1302, 1355, 1.03), ('名古屋', 860, 902, 875, 940, 0.97), ('福岡', 640, 688, 702, 731, 1.12),
        ('札幌', 420, 455, 438, 470, 0.94), ('仙台', 380, 392, 405, 418, 1.01), ('広島', 350, 361, 372, 390, 1.05)]
for k, (n, a, b, c_, d, y) in enumerate(data):
    r = 4 + k; ws.cell(r, 1, n)
    for j, v in enumerate((a, b, c_, d)): ws.cell(r, 2 + j, v).number_format = '#,##0'
    ws.cell(r, 6, f'=SUM(B{r}:E{r})').number_format = '#,##0'; ws.cell(r, 7, y).number_format = '0.0%'
    ws.cell(r, 8, f'=IF(G{r}>=1,"◎","△")').alignment = Alignment(horizontal='center')
    for col in range(1, 9):
        ws.cell(r, col).border = B; ws.cell(r, col).font = font(color='C00000' if (col == 7 and y < 1) else '000000')
        if k % 2: ws.cell(r, col).fill = BAND
r = 4 + len(data); ws.cell(r, 1, '合計')
for j in range(2, 7): L = 'ABCDEFGH'[j - 1]; ws.cell(r, j, f'=SUM({L}4:{L}{r-1})').number_format = '#,##0'
for col in range(1, 9): ws.cell(r, col).border = B; ws.cell(r, col).fill = SUM; ws.cell(r, col).font = font(bold=True)
ws['A13'] = '※ 前年比が 100% に届かない支店は赤字で表示'; ws['A13'].font = font(size=9, color='595959')
setup(ws, 'A1:H13', land=False); wb.save(os.path.join(out, '売上集計_2026年11月.xlsx'))

# ---- 勤務表 ----
wb = Workbook(); ws = wb.active; ws.title = '12月'
ws.merge_cells('A1:K1'); ws['A1'] = '勤務表　2026年12月（第3週）'; ws['A1'].font = font(size=15, bold=True)
days = ['15(月)', '16(火)', '17(水)', '18(木)', '19(金)', '20(土)', '21(日)']
ws.column_dimensions['A'].width = 12
for i, h in enumerate(['氏名'] + days + ['出勤', '休']):
    c = ws.cell(3, i + 1, h); c.font = font(bold=True, color='FFFFFF'); c.fill = HEAD; c.alignment = Alignment(horizontal='center'); c.border = B
    if i: ws.column_dimensions['ABCDEFGHIJK'[i]].width = 8
staff = ['佐藤', '鈴木', '高橋', '田中', '伊藤', '渡辺', '山本', '中村']
pat = ['日勤', '日勤', '遅番', '休', '日勤', '早番', '休']
COL = {'日勤': 'DDEBF7', '遅番': 'FCE4D6', '早番': 'E2EFDA', '休': 'F2F2F2'}
for k, n in enumerate(staff):
    r = 4 + k; ws.cell(r, 1, n).border = B
    for d in range(7):
        v = pat[(d + k * 2) % 7]; c = ws.cell(r, 2 + d, v); c.alignment = Alignment(horizontal='center'); c.border = B; c.fill = PatternFill('solid', fgColor=COL[v]); c.font = font()
    ws.cell(r, 9, f'=COUNTIF(B{r}:H{r},"<>休")').alignment = Alignment(horizontal='center'); ws.cell(r, 10, f'=COUNTIF(B{r}:H{r},"休")').alignment = Alignment(horizontal='center')
    for col in (9, 10): ws.cell(r, col).border = B
setup(ws, 'A1:J12', land=True); wb.save(os.path.join(out, '勤務表_12月.xlsx'))

# LibreOffice で保存し直す（数式の計算結果を入れる）
so = r'C:\Program Files\LibreOffice\program\soffice.exe'
if os.path.exists(so):
    tmp = tempfile.mkdtemp()
    for f in [x for x in os.listdir(out) if x.endswith('.xlsx')]:
        subprocess.run([so, '--headless', '--calc', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', tmp, os.path.join(out, f)], check=True, capture_output=True)
        shutil.move(os.path.join(tmp, f), os.path.join(out, f))
print('ok', sorted(os.listdir(out)))
