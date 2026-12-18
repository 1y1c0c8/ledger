/*************************************************************
 * 記帳系統 — Google Apps Script 後端 (Code.gs)
 * 一個月一張分頁、信用卡走「帳戶版」(記欠款、繳費當轉帳)
 * 後台試算表會自動套用易讀排版(表頭、斑馬紋、顏色標示、下拉選單)
 *************************************************************/

const TZ = 'Asia/Taipei';
const CFG_SHEET = '設定';
const TXN_HEADERS = ['日期', '類型', '出帳帳戶', '入帳帳戶', '金額', '類別', '備註', '建立時間', '家裡負擔%', '帳單月', '對象', '群組', '還款批次'];
const CREATED_COL = 8;   // 「建立時間」固定在第 8 欄（不可用 TXN_HEADERS.length，加欄後會跑掉）
const BILL_COL = 10;     // 「帳單月」固定在第 10 欄（延期標記：'yyyy-MM'=延到該結帳月；空=照消費日）
const PARTY_COL = 11;    // 「對象」固定在第 11 欄（分帳/代墊的對象人名）
const GROUP_COL = 12;    // 「群組」固定在第 12 欄（同一筆分項共用；帳單頁合併顯示用）
const SETTLE_COL = 13;   // 「還款批次」固定在第 13 欄（代墊逐筆還款標記：空=未還；有值=被該批還款清掉）
const SPLIT_ACCT = '代墊款';   // 代墊往來用的資產帳戶（別人先欠你的錢；算進淨資產）

const COLORS = {
  header:'#0f766e', headerText:'#ffffff', section:'#e3efed', sectionText:'#0b5c55',
  expenseBg:'#fdecea', expenseFg:'#b23a23',
  incomeBg:'#e9f4ee',  incomeFg:'#2f7d4f',
  transferBg:'#eff0f2',transferFg:'#5b6066',
  line:'#e7e5de', muted:'#8a877f'
};

// 第一次跑 setup() 會把以下清單寫進「設定」分頁。
// 之後要新增/修改帳戶或類別，直接改「設定」分頁就好，不用動程式。
//   類型：資產 / 負債(信用卡) / 外部(不列入淨值，例如家人代繳的來源)
const DEFAULT_ACCOUNTS = [
  // [名稱, 分類, 類型, 期初餘額]
  ['郵局',         '帳戶',     '資產', 0],
  ['台新',         '帳戶',     '資產', 0],
  ['錢包',         '現金',     '資產', 0],
  ['學生證',       '現金儲值', '資產', 0],
  ['LinePay',      '現金儲值', '資產', 0],
  ['iPassMoney',   '現金儲值', '資產', 0],
  ['國泰Cube卡',   '信用卡',   '負債', 0],
  ['華南超鑽卡',   '信用卡',   '負債', 0],
  ['永豐證券戶',   '投資',     '資產', 0],
  ['零錢罐',       '其他',     '資產', 0],
  ['外部／他人',   '外部',     '外部', 0],   // 家人代繳卡費的來源；不列入你的淨值
];

const DEFAULT_CATEGORIES = [
  // [名稱, 收支類型]
  ['飲食',       '支出'],
  ['交通',       '支出'],
  ['日用',       '支出'],
  ['娛樂',       '支出'],
  ['學習',       '支出'],
  ['醫療',       '支出'],
  ['通訊',       '支出'],
  ['儲值',       '支出'],
  ['零錢',       '支出'],
  ['其他支出',   '支出'],
  ['薪資',       '收入'],
  ['獎助學金',   '收入'],
  ['利息／配息', '收入'],
  ['退款',       '收入'],
  ['其他收入',   '收入'],
];

/** 部署成網頁 App 後的進入點 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('💰記帳')
    .addMetaTag('viewport',
      'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)   // 允許被 GitHub Pages 啟動頁的 iframe 嵌入（自訂主畫面圖示用）
    .setFaviconUrl('https://ssl.gstatic.com/docs/spreadsheets/favicon3.ico');
}

/** 第一次安裝：建立並美化「設定」分頁與當月分頁。在編輯器裡手動執行一次。 */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let cfg = ss.getSheetByName(CFG_SHEET);
  if (!cfg) cfg = ss.insertSheet(CFG_SHEET, 0);
  styleConfigSheet_(cfg);
  getOrCreateMonthSheet_(currentMonth_());
  ss.setActiveSheet(cfg);
  ss.toast('初始化完成 ✓ 接著做「部署 → 新增部署作業 → 網頁應用程式」', '記帳系統', 8);
}

/** 美化「設定」分頁並填入預設帳戶/類別 */
function styleConfigSheet_(cfg) {
  cfg.clear();
  cfg.getBandings().forEach(b => b.remove());
  cfg.setConditionalFormatRules([]);
  cfg.setHiddenGridlines(true);

  // 標題列
  cfg.getRange('A1:H1').merge().setValue('⚙  設定 — 在這裡管理帳戶與類別')
     .setBackground(COLORS.header).setFontColor(COLORS.headerText)
     .setFontSize(13).setFontWeight('bold').setVerticalAlignment('middle');
  cfg.setRowHeight(1, 36);
  cfg.getRange('A2:H2').merge()
     .setValue('新增帳戶或類別：在表格最後一列往下接著打就好，App 下次打開即生效。'
             + '「類型」「收支類型」欄請點儲存格用下拉選單。類型＝資產／負債(信用卡)／外部(家人代繳來源，不計淨值)。')
     .setFontColor(COLORS.muted).setFontSize(10).setWrap(true).setVerticalAlignment('middle');
  cfg.setRowHeight(2, 34);

  // 區塊標題
  cfg.getRange('A4').setValue('帳戶').setFontWeight('bold').setFontColor(COLORS.sectionText).setFontSize(12);
  cfg.getRange('F4').setValue('類別').setFontWeight('bold').setFontColor(COLORS.sectionText).setFontSize(12);

  // 帳戶表
  cfg.getRange(5, 1, 1, 4).setValues([['名稱', '分類', '類型', '期初餘額']])
     .setBackground(COLORS.section).setFontWeight('bold').setFontColor(COLORS.sectionText);
  cfg.getRange(6, 1, DEFAULT_ACCOUNTS.length, 4).setValues(DEFAULT_ACCOUNTS);

  // 類別表
  cfg.getRange(5, 6, 1, 2).setValues([['名稱', '收支類型']])
     .setBackground(COLORS.section).setFontWeight('bold').setFontColor(COLORS.sectionText);
  cfg.getRange(6, 6, DEFAULT_CATEGORIES.length, 2).setValues(DEFAULT_CATEGORIES);

  // 欄寬
  cfg.setColumnWidth(1, 120); cfg.setColumnWidth(2, 90);
  cfg.setColumnWidth(3, 70);  cfg.setColumnWidth(4, 100);
  cfg.setColumnWidth(5, 28);
  cfg.setColumnWidth(6, 120); cfg.setColumnWidth(7, 90);

  // 期初餘額格式
  cfg.getRange('D6:D200').setNumberFormat('$#,##0');

  // 下拉驗證
  const vType = SpreadsheetApp.newDataValidation()
    .requireValueInList(['資產', '負債', '外部'], true).setAllowInvalid(false).build();
  cfg.getRange('C6:C200').setDataValidation(vType);
  const vKind = SpreadsheetApp.newDataValidation()
    .requireValueInList(['收入', '支出'], true).setAllowInvalid(false).build();
  cfg.getRange('G6:G200').setDataValidation(vKind);

  // 邊框
  cfg.getRange(5, 1, DEFAULT_ACCOUNTS.length + 1, 4)
     .setBorder(true, true, true, true, true, true, COLORS.line, SpreadsheetApp.BorderStyle.SOLID);
  cfg.getRange(5, 6, DEFAULT_CATEGORIES.length + 1, 2)
     .setBorder(true, true, true, true, true, true, COLORS.line, SpreadsheetApp.BorderStyle.SOLID);

  cfg.getRange('A1:H1').setFontFamily('Noto Sans TC');
  cfg.getRange(4, 1, DEFAULT_CATEGORIES.length + 3, 7).setFontFamily('Noto Sans TC');
  cfg.setFrozenRows(2);
}

function currentMonth_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
}

function parseDate_(s) {
  if (!s) return new Date();
  // 接受 'yyyy-MM-dd'(舊資料/純日期) 或 'yyyy-MM-ddTHH:mm'(datetime-local)
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return new Date();
  const hasTime = m[4] !== undefined;
  // 沒給時間就用當地中午，避免時區把日期推到前一天；有給就用實際時間
  const hh = hasTime ? Number(m[4]) : 12;
  const mi = hasTime ? Number(m[5]) : 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, mi, 0);
}

function getOrCreateMonthSheet_(month) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(month);
  if (!sh) {
    sh = ss.insertSheet(month);
    styleMonthSheet_(sh);
  }
  return sh;
}

/** 美化某張月份分頁 */
function styleMonthSheet_(sh) {
  sh.setHiddenGridlines(true);
  sh.getBandings().forEach(b => b.remove());
  sh.setConditionalFormatRules([]);

  // 表頭
  sh.getRange(1, 1, 1, TXN_HEADERS.length).setValues([TXN_HEADERS])
    .setBackground(COLORS.header).setFontColor(COLORS.headerText)
    .setFontWeight('bold').setVerticalAlignment('middle');
  sh.setRowHeight(1, 32);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);

  // 欄寬
  const W = [130, 64, 110, 110, 100, 90, 220, 140, 80, 80, 90, 90, 90];
  W.forEach((w, i) => sh.setColumnWidth(i + 1, w));

  // 格式
  sh.getRange('A2:A').setNumberFormat('yyyy-mm-dd hh:mm');
  sh.getRange('E2:E').setNumberFormat('$#,##0').setHorizontalAlignment('right');
  sh.getRange('H2:H').setNumberFormat('yyyy-mm-dd hh:mm').setFontColor(COLORS.muted);
  sh.getRange('J2:J').setNumberFormat('@');   // 帳單月存純文字（避免 'yyyy-MM' 被當日期）
  sh.getRange('M2:M').setNumberFormat('@');   // 還款批次存純文字
  sh.getRange('B2:B').setHorizontalAlignment('center');

  // 斑馬紋（不蓋到表頭）
  sh.getRange('A2:M2000').applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);

  // 用顏色標示交易類型
  const rule = (t, bg, fg) => SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo(t).setBackground(bg).setFontColor(fg).setBold(true)
    .setRanges([sh.getRange('B2:B2000')]).build();
  sh.setConditionalFormatRules([
    rule('支出', COLORS.expenseBg, COLORS.expenseFg),
    rule('收入', COLORS.incomeBg, COLORS.incomeFg),
    rule('轉帳', COLORS.transferBg, COLORS.transferFg)
  ]);

  sh.getRange('A1:M2000').setFontFamily('Noto Sans TC');
}

/** 給前端：帳戶、類別、可用月份 */
function getConfig() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let cfg = ss.getSheetByName(CFG_SHEET);
  if (!cfg) { setup(); cfg = ss.getSheetByName(CFG_SHEET); }
  ensureSplitAccount_(cfg);   // 確保有「代墊款」資產帳戶
  ensurePartySection_(cfg);   // 確保設定分頁有「分帳對象」名單欄(M)
  const n = Math.max(cfg.getLastRow() - 5, 1);

  const accounts = cfg.getRange(6, 1, n, 4).getValues()
    .filter(r => r[0] !== '')
    .map(r => ({ name: String(r[0]).trim(), group: r[1], type: String(r[2]).trim(), opening: Number(r[3]) || 0 }));

  const categories = cfg.getRange(6, 6, n, 2).getValues()
    .filter(r => r[0] !== '')
    .map(r => ({ name: String(r[0]).trim(), kind: String(r[1]).trim() }));

  const parties = cfg.getRange(6, 13, n, 1).getValues()   // M 欄＝分帳對象
    .map(r => String(r[0]).trim()).filter(x => x !== '');

  const monthRe = /^\d{4}-\d{2}$/;
  let months = ss.getSheets().map(s => s.getName()).filter(nm => monthRe.test(nm));
  const cur = currentMonth_();
  if (months.indexOf(cur) === -1) months.push(cur);
  months.sort().reverse();

  return { accounts, categories, parties, splitAcct: SPLIT_ACCT, months, currentMonth: cur };
}

/** 新增一筆交易 */
function addTransaction(t) {
  const amt = Number(t.amount);
  if (!t.type) throw new Error('缺少交易類型');
  if (!(amt > 0)) throw new Error('金額需大於 0');

  const dateObj = parseDate_(t.date);
  const month = Utilities.formatDate(dateObj, TZ, 'yyyy-MM');
  const sh = getOrCreateMonthSheet_(month);
  // 確保日期欄顯示到分鐘（含早於本次改版就存在的舊分頁，會在下次寫入時自動補上）
  sh.getRange('A2:A').setNumberFormat('yyyy-mm-dd hh:mm');
  sh.setColumnWidth(1, 130);
  sh.appendRow([
    dateObj,
    t.type,
    t.accountOut || '',
    t.accountIn || '',
    amt,
    t.category || (t.type === '轉帳' ? '轉帳' : ''),
    t.note || '',
    new Date(),
    famPct_(t),              // 家裡負擔%（只對刷卡支出有意義，其餘留空）
    '',                      // 帳單月（延期標記；新增時空白＝照消費日歸期）
    t.party || '',           // 對象（分帳/代墊的人名）
    t.group || '',           // 群組（同一筆分項共用）
    t.settle || ''           // 還款批次（代墊逐筆還款標記）
  ]);
  const res = { ok: true, month: month };
  if (t.wantBubble) res.bubble = bubblesFor_([t.accountOut, t.accountIn]);   // 只在使用者直接記帳時算(內部呼叫不算，避免多次掃描)
  return res;
}

/** 讀某張月份分頁的所有交易，整理成前端用的物件陣列（最新在前） */
function readTxns_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, TXN_HEADERS.length).getValues();
  return vals.map((r, i) => {
    const d = r[0] ? new Date(r[0]) : null;
    return {
      row: i + 2,
      sheet: sh.getName(),   // 編輯/刪除要知道這筆在哪張分頁（年檢視會跨多張）
      date: d ? Utilities.formatDate(d, TZ, 'yyyy-MM-dd') : '',
      time: d ? Utilities.formatDate(d, TZ, 'HH:mm') : '',                 // 顯示用
      dt:   d ? Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm") : '',    // 編輯帶入 datetime-local 用
      type: r[1],
      accountOut: r[2],
      accountIn: r[3],
      amount: Number(r[4]) || 0,
      category: r[5],
      note: r[6],
      famPct: (r[8] === '' || r[8] == null) ? null : Number(r[8]),  // 家裡負擔%（null=未設/我全出）
      bill: billStr_(r[9]),  // 帳單月覆蓋（延期；''=照消費日；容錯：試算表可能把 'yyyy-MM' 存成日期）
      party: (r[10] == null) ? '' : String(r[10]).trim(),  // 對象（分帳/代墊）
      group: (r[11] == null) ? '' : String(r[11]).trim(),  // 群組（同一筆分項）
      settle: (r[12] == null) ? '' : String(r[12]).trim()  // 還款批次（代墊逐筆還款標記）
    };
  }).filter(x => x.type).reverse();
}

/** 把前端傳來的 famPct 正規化成存進試算表的值（空字串=不適用） */
function famPct_(t) {
  return (t.famPct === '' || t.famPct == null) ? '' : Number(t.famPct);
}

/** 把「帳單月」欄的值正規化成 'yyyy-MM'（試算表可能把字串存成日期，這裡容錯還原） */
function billStr_(v) {
  if (v === '' || v == null) return '';
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM');
  return String(v).trim();
}

/** 記帳頁用：某月的交易明細（最新在前） */
function getMonthData(month) {
  month = month || currentMonth_();
  const sh = getOrCreateMonthSheet_(month);
  return { month: month, txns: readTxns_(sh) };
}

/** 搜尋交易：時間區間(from/to, 'yyyy-MM-dd') ＋ 類別(category, 空=全部) ＋ 關鍵字(keyword, 比對備註/類別/帳戶/對象)
 *  只掃落在 from~to 月份範圍內的分頁；回傳最新在前，上限 500 筆。 */
function searchTxns(opts) {
  opts = opts || {};
  const from = (opts.from || '').trim();          // 含
  const to = (opts.to || '').trim();              // 含
  const cat = (opts.category || '').trim();
  const kw = (opts.keyword || '').trim().toLowerCase();
  const fromM = from ? from.slice(0, 7) : '0000-00';
  const toM = to ? to.slice(0, 7) : '9999-99';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const monthRe = /^\d{4}-\d{2}$/;
  let out = [];
  ss.getSheets().forEach(sh => {
    const name = sh.getName();
    if (!monthRe.test(name) || name < fromM || name > toM) return;
    readTxns_(sh).forEach(t => {
      if (from && t.date < from) return;
      if (to && t.date > to) return;
      if (cat && t.category !== cat) return;
      if (kw) {
        const hay = [t.note, t.category, t.accountOut, t.accountIn, t.party].join(' ').toLowerCase();
        if (hay.indexOf(kw) < 0) return;
      }
      out.push(t);
    });
  });
  out.sort((a, b) => (a.date + (a.time || '') < b.date + (b.time || '') ? 1 : -1));   // 新→舊
  const capped = out.length > 500;
  return { txns: out.slice(0, 500), count: out.length, capped: capped };
}

/** 統計頁用：依「日/月/年」聚合收入、支出、結餘、分布與明細
 *  gran：'day' | 'month' | 'year'
 *  key ：day→'yyyy-MM-dd'、month→'yyyy-MM'、year→'yyyy' */
function getStats(gran, key) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const monthRe = /^\d{4}-\d{2}$/;
  let sheetNames, inRange, label = key;

  if (gran === 'year') {
    sheetNames = ss.getSheets().map(s => s.getName())
      .filter(n => monthRe.test(n) && n.slice(0, 4) === key);
    inRange = function () { return true; };
  } else if (gran === 'week') {
    const wr = weekRange_(key);                       // 以週一為一週開始
    sheetNames = wr.months;                            // 跨月的週會涵蓋兩張分頁
    inRange = function (t) { return t.date >= wr.start && t.date <= wr.end; };
    label = wr.start + ' ~ ' + wr.end;
  } else if (gran === 'day') {
    sheetNames = [key.slice(0, 7)];
    inRange = function (t) { return t.date === key; };
  } else { // month
    sheetNames = [key.slice(0, 7)];
    inRange = function () { return true; };
  }

  let income = 0, expense = 0;
  let txns = [];
  sheetNames.sort().forEach(name => {
    const sh = ss.getSheetByName(name);
    if (!sh) return;
    readTxns_(sh).forEach(t => {
      if (!inRange(t)) return;
      txns.push(t);
      if (t.type === '支出') expense += t.amount;
      else if (t.type === '收入') income += t.amount;
    });
  });
  // 跨多張分頁時重排，最新在前
  txns.sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));

  // 分布圓餅由前端依「支出/收入 × 選定帳戶」即時從 txns 計算，後端只給總額與明細
  return {
    gran: gran, key: key, label: label,
    income: income, expense: expense, net: income - expense,
    txns: txns
  };
}

/** 以「週一」為一週開始：給週內任一天 'yyyy-MM-dd'，回傳該週起訖日與涵蓋的月份分頁 */
function weekRange_(dateStr) {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0) : new Date();
  const dow = (d.getDay() + 6) % 7;                 // 週一=0 … 週日=6
  const start = new Date(d); start.setDate(d.getDate() - dow);
  const end = new Date(start); end.setDate(start.getDate() + 6);
  const fmtD = x => Utilities.formatDate(x, TZ, 'yyyy-MM-dd');
  const fmtM = x => Utilities.formatDate(x, TZ, 'yyyy-MM');
  const months = [fmtM(start)];
  if (fmtM(end) !== fmtM(start)) months.push(fmtM(end));
  return { start: fmtD(start), end: fmtD(end), months: months };
}

/** 跨所有月份累計各帳戶餘額（含期初） */
function getBalances_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = getConfig();
  const bal = {};
  cfg.accounts.forEach(a => bal[a.name] = a.opening);

  const monthRe = /^\d{4}-\d{2}$/;
  ss.getSheets().forEach(sh => {
    if (!monthRe.test(sh.getName())) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, 1, last - 1, TXN_HEADERS.length).getValues();
    vals.forEach(r => {
      const type = r[1], out = r[2], inn = r[3], amt = Number(r[4]) || 0;
      if (!type) return;
      if (type === '支出') { if (out in bal) bal[out] -= amt; }
      else if (type === '收入') { if (inn in bal) bal[inn] += amt; }
      else if (type === '轉帳') {
        if (out in bal) bal[out] -= amt;
        if (inn in bal) bal[inn] += amt;
      }
    });
  });

  return cfg.accounts
    .filter(a => a.type !== '外部')
    .map(a => ({ name: a.name, group: a.group, type: a.type, balance: bal[a.name] }));
}

/** 帳戶頁用：各帳戶餘額＋淨資產（外部不計入）；信用卡再附上帳單週期資訊 */
function getBalances() {
  const list = getBalances_();
  let networth = 0;
  list.forEach(b => networth += b.balance);
  const cfgMap = getCardConfig();
  list.forEach(b => {
    if (b.type !== '負債') return;
    const c = cfgMap[b.name] || {};
    b.closeDay = c.close || 0;
    b.dueDay = c.due || 0;
    if (c.close) {
      const cur = cardCurrentDue_(b.name, c.close);
      b.currentDue = cur.due;                     // 本期(未結帳)累積刷卡額
      b.nextClose = cur.closeDate;                // 本期預計結帳日
      const pend = cardPendingClosed_(b.name, c.close, c.due);
      b.pending = pend.amount;                    // 上一期(已結帳未繳)金額，0=無
      b.pendingDue = pend.dueDate;                // 上一期繳款日
    } else {
      b.currentDue = null;                        // 沒設結帳日 → 前端退回顯示累計未繳
      b.pending = 0; b.nextClose = ''; b.pendingDue = '';
    }
  });
  return { balances: list, networth: networth };
}

/** 記完帳給前端的小提示：回傳這些帳戶記完後的「名稱＋餘額(信用卡→本期已刷)」 */
function bubblesFor_(names) {
  const bals = {}; getBalances_().forEach(b => bals[b.name] = b);
  const cardCfg = getCardConfig();
  const out = [];
  (names || []).filter(Boolean).forEach(nm => {
    const b = bals[nm]; if (!b) return;      // 外部帳戶不在 getBalances_ → 略過
    if (b.type === '負債') {
      const c = cardCfg[nm] || {};
      if (c.close) out.push({ name: nm, label: '本期已刷', value: cardCurrentDue_(nm, c.close).due });
      else out.push({ name: nm, label: '未繳', value: -b.balance });
    } else {
      out.push({ name: nm, label: '餘額', value: b.balance });
    }
  });
  return out;
}

/* ===== 代墊 / 分帳 ===== */

/** 確保帳戶表有「代墊款」資產帳戶（沒有就在帳戶表末尾補一列） */
function ensureSplitAccount_(cfg) {
  const n = Math.max(cfg.getLastRow() - 5, 1);
  const names = cfg.getRange(6, 1, n, 1).getValues().map(r => String(r[0]).trim());
  if (names.indexOf(SPLIT_ACCT) >= 0) return;
  let lastRow = 5;
  for (let i = 0; i < names.length; i++) if (names[i] !== '') lastRow = 6 + i;
  cfg.getRange(lastRow + 1, 1, 1, 4).setValues([[SPLIT_ACCT, '代墊', '資產', 0]]);
}

/** 確保設定分頁有「分帳對象」名單區塊(M 欄)；使用者在 M6 往下自行加人名 */
function ensurePartySection_(cfg) {
  if (cfg.getRange('M4').getValue()) return;
  cfg.getRange('M4').setValue('分帳對象').setFontWeight('bold').setFontColor(COLORS.sectionText).setFontSize(12);
  cfg.getRange('M5').setValue('（在下面一列一個名字；記帳分帳時可下拉選）')
     .setFontColor(COLORS.muted).setFontSize(10);
  cfg.setColumnWidth(12, 28);
  cfg.setColumnWidth(13, 120);
  cfg.getRange(4, 13, 30, 1).setFontFamily('Noto Sans TC');
}

/** 代墊往來：各對象目前還欠你多少（別人欠你為正）。掃所有月份分頁的「代墊款」轉帳。 */
function getSettlements() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const monthRe = /^\d{4}-\d{2}$/;
  const owed = {}, last = {};
  ss.getSheets().forEach(sh => {
    if (!monthRe.test(sh.getName())) return;
    readTxns_(sh).forEach(t => {
      if (t.type !== '轉帳') return;
      const p = (t.party || '').trim(); if (!p) return;
      if (t.accountIn === SPLIT_ACCT) {          // 代墊：別人欠你增加
        owed[p] = (owed[p] || 0) + t.amount;
        if (!last[p] || t.date > last[p].date) last[p] = { date: t.date, category: t.category };
      } else if (t.accountOut === SPLIT_ACCT) {  // 還款：欠款減少
        owed[p] = (owed[p] || 0) - t.amount;
      }
    });
  });
  const listAll = Object.keys(owed).map(p => ({ party: p, owed: owed[p], last: last[p] || null }));
  const list = listAll.filter(x => Math.round(x.owed) !== 0).sort((a, b) => b.owed - a.owed);
  let total = 0; list.forEach(x => total += x.owed);
  return { list: list, total: total };
}

/** 記一筆分帳：p = {date, account(出帳/你先付的), category, note, myShare, parts:[{party,amount}...]}。
 *  產生：我的份→支出；每個對象→一筆轉帳(出帳→代墊款、標對象)。統計只會算到「我的份」。 */
function addSplit(p) {
  const total = Number(p.total);
  const myShare = Number(p.myShare) || 0;
  const parts = (p.parts || [])
    .filter(x => x.party && Number(x.amount) > 0)
    .map(x => ({ party: String(x.party).trim(), amount: Number(x.amount) }));
  const sumParts = parts.reduce((s, x) => s + x.amount, 0);
  if (!(total > 0)) throw new Error('總額需大於 0');
  if (!p.account) throw new Error('缺少出帳帳戶');
  if (Math.round(myShare + sumParts) !== Math.round(total)) throw new Error('我的份＋分給別人 必須等於總額');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSplitAccount_(ss.getSheetByName(CFG_SHEET));
  const g = 'g' + new Date().getTime();   // 同一次結帳共用 group，刷卡帳單頁可合併成一列＝銀行金額
  if (myShare > 0) {
    addTransaction({ type: '支出', amount: myShare, date: p.date, accountOut: p.account, accountIn: '', category: p.category || '', note: p.note || '', group: g });
  }
  parts.forEach(x => {
    addTransaction({ type: '轉帳', amount: x.amount, date: p.date, accountOut: p.account, accountIn: SPLIT_ACCT, category: '代墊', note: p.note || '', party: x.party, group: g });
  });
  return { ok: true, group: g, bubble: bubblesFor_([p.account]) };
}

/** 分帳＋分項併用：一次結帳同時「我的份分類別」＋「分給別人(代墊)」，全部共用同一 group。
 *  p = {date, account(出帳), note, total, items:[{category,amount}], parts:[{party,amount}]} */
function addSplitItems(p) {
  const total = Number(p.total);
  const items = (p.items || []).filter(x => x.category && Number(x.amount) > 0)
    .map(x => ({ category: String(x.category).trim(), amount: Number(x.amount) }));
  const parts = (p.parts || []).filter(x => x.party && Number(x.amount) > 0)
    .map(x => ({ party: String(x.party).trim(), amount: Number(x.amount) }));
  if (!(total > 0)) throw new Error('總額需大於 0');
  if (!p.account) throw new Error('缺少出帳帳戶');
  if (items.length < 1) throw new Error('請填我的份（至少一個類別）');
  if (parts.length < 1) throw new Error('請至少分給一個人');
  const sum = items.reduce((s, x) => s + x.amount, 0) + parts.reduce((s, x) => s + x.amount, 0);
  if (Math.round(sum) !== Math.round(total)) throw new Error('我的份＋分給別人 必須等於總額');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSplitAccount_(ss.getSheetByName(CFG_SHEET));
  const g = 'g' + new Date().getTime();
  items.forEach(x => {
    addTransaction({ type: '支出', amount: x.amount, date: p.date, accountOut: p.account, accountIn: '', category: x.category, note: p.note || '', group: g });
  });
  parts.forEach(x => {
    addTransaction({ type: '轉帳', amount: x.amount, date: p.date, accountOut: p.account, accountIn: SPLIT_ACCT, category: '代墊', note: p.note || '', party: x.party, group: g });
  });
  return { ok: true, group: g, bubble: bubblesFor_([p.account]) };
}

/** 某對象目前還欠你多少（別人欠你為正） */
function partyOwed_(party) {
  const hit = getSettlements().list.find(x => x.party === party);
  return hit ? hit.owed : 0;
}

/** 記錄某對象還款：清欠款的部分→轉帳(代墊款→你的帳戶)；超過欠款的部分(找零/跑腿費)→一筆收入 */
function settleParty(party, account, amount, excessCat) {
  const amt = Number(amount);
  if (!party) throw new Error('缺少對象');
  if (!(amt > 0)) throw new Error('金額需大於 0');
  if (!account) throw new Error('缺少入帳帳戶');
  const owed = partyOwed_(party);
  const settle = Math.max(0, Math.min(amt, owed));   // 用來清欠款的部分
  const excess = amt - settle;                        // 多出的部分（找零/跑腿費）
  if (settle > 0) {
    addTransaction({ type: '轉帳', amount: settle, date: '', accountOut: SPLIT_ACCT, accountIn: account, category: '代墊還款', note: '', party: party });
  }
  if (excess > 0) {
    addTransaction({ type: '收入', amount: excess, date: '', accountOut: '', accountIn: account, category: excessCat || '其他收入', note: '代墊找零/跑腿費·' + party });
  }
  return { ok: true };
}

/** 某對象的代墊明細：逐筆代墊(日期/描述/金額/已還否)＋已還總額＋尚欠。
 *  描述優先序：該筆備註 → 同 group 那筆支出的類別(例如網路費) → 「代墊」。
 *  已還判定：有「還款批次」標記＝已還(新版逐筆)；其餘用舊式還款總額由舊到新補標(相容舊資料)。 */
function getPartyDetail(party) {
  party = String(party || '').trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const monthRe = /^\d{4}-\d{2}$/;
  const groupCat = {};         // group → 該筆支出的類別（描述後備）
  let charges = [];            // 此人的代墊列
  let repaid = 0;              // 此人的還款總額（代墊款→帳戶）
  const repays = [];           // 此人每一筆還款 {date, amount}（供時間序配對：還款只還其之前的代墊）
  ss.getSheets().forEach(sh => {
    if (!monthRe.test(sh.getName())) return;
    readTxns_(sh).forEach(t => {
      if (t.group && t.type === '支出' && t.category && groupCat[t.group] == null) groupCat[t.group] = t.category;
      if ((t.party || '').trim() !== party || t.type !== '轉帳') return;
      if (t.accountIn === SPLIT_ACCT) charges.push(t);          // 代墊（別人欠你）
      else if (t.accountOut === SPLIT_ACCT) { repaid += t.amount; repays.push({ date: t.date, amount: t.amount }); } // 還款
    });
  });
  charges.sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1));   // 由舊到新
  charges = charges.map(t => ({
    sheet: t.sheet, row: t.row, date: t.date, time: t.time, amount: t.amount,
    desc: (t.note && t.note.trim()) || groupCat[t.group] || '代墊',
    settle: t.settle                 // ''=未定(用 FIFO 推) / 'U'=手動標未還 / 其他(如 'M'、's...')=已還
  }));
  const isPaid = s => s && s !== 'U';                                   // 已還標記（'M' 手動、's...' 還款批次）
  const paidSum = charges.reduce((s, c) => s + (isPaid(c.settle) ? c.amount : 0), 0);
  let cover = Math.max(0, repaid - paidSum);   // 還沒被明確標記吃掉的還款額，用「由舊到新」補
  charges.forEach(c => {
    if (isPaid(c.settle)) c.paid = true;                 // 明確已還
    else if (c.settle === 'U') c.paid = false;           // 明確未還（對帳整理釘住）
    else if (cover >= c.amount - 0.01) { c.paid = true; cover -= c.amount; }  // 舊式整筆還款：由舊到新補標
    else c.paid = false;
  });
  const totalCharged = charges.reduce((s, c) => s + c.amount, 0);
  return { party: party, charges: charges, repays: repays, totalCharged: totalCharged, repaid: repaid, owed: totalCharged - repaid };
}

/** 打包還款：清掉選定的幾筆代墊(items=[{sheet,row}])，實收 receivedAmt(≥清帳金額)，尾差記收入(不用找零)。
 *  清帳金額由後端重算(選定列加總)，不信前端；並把那幾列蓋上同一批次標記。 */
function settleBatch(party, account, items, receivedAmt, excessCat) {
  party = String(party || '').trim();
  if (!party) throw new Error('缺少對象');
  if (!account) throw new Error('缺少入帳帳戶');
  items = items || [];
  if (!items.length) throw new Error('請至少選一筆代墊');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let clearAmt = 0;
  const cells = [];
  items.forEach(it => {
    const sh = ss.getSheetByName(it.sheet);
    if (!sh || it.row < 2 || it.row > sh.getLastRow()) throw new Error('代墊紀錄已變動，請重開明細再試');
    const r = sh.getRange(it.row, 1, 1, SETTLE_COL).getValues()[0];
    const ok = r[1] === '轉帳' && r[3] === SPLIT_ACCT && String(r[PARTY_COL - 1]).trim() === party;
    if (!ok) throw new Error('有一筆不是這個人的代墊紀錄');
    const flag = String(r[SETTLE_COL - 1] || '').trim();
    if (flag && flag !== 'U') throw new Error('有一筆已經還過了，請重開明細再試');   // 'U'=手動標未還，仍可還
    clearAmt += Number(r[4]) || 0;
    cells.push(sh.getRange(it.row, SETTLE_COL));
  });
  clearAmt = Math.round(clearAmt);
  const received = Math.round(Number(receivedAmt));
  if (!(clearAmt > 0)) throw new Error('清帳金額需大於 0');
  if (!(received >= clearAmt)) throw new Error('實際收到不能小於清帳金額（否則請少勾幾筆）');

  const batch = 's' + new Date().getTime();
  cells.forEach(c => { c.setNumberFormat('@'); c.setValue(batch); });
  addTransaction({ type: '轉帳', amount: clearAmt, date: '', accountOut: SPLIT_ACCT, accountIn: account, category: '代墊還款', note: batch, party: party });
  const tip = received - clearAmt;
  if (tip > 0) {
    addTransaction({ type: '收入', amount: tip, date: '', accountOut: '', accountIn: account, category: excessCat || '其他收入', note: '代墊不用找零·' + party });
  }
  return { ok: true, cleared: clearAmt, tip: tip };
}

/** 對帳整理：手動指定某人「實際已還」的是哪幾筆代墊(paidItems=[{sheet,row}])。
 *  只改「還款批次」標記(未標→標 'M'；手動標 'M'→取消)，不動任何金額；真實還款批次('s...')不碰。
 *  用於修正舊資料「整筆還款、沒綁品項」被自動由舊到新標錯的情況。 */
function reconcileParty(party, paidItems) {
  party = String(party || '').trim();
  if (!party) throw new Error('缺少對象');
  const set = {};
  (paidItems || []).forEach(it => { set[it.sheet + '|' + it.row] = true; });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const monthRe = /^\d{4}-\d{2}$/;
  ss.getSheets().forEach(sh => {
    if (!monthRe.test(sh.getName())) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, 1, last - 1, SETTLE_COL).getValues();
    vals.forEach((r, i) => {
      if (r[1] !== '轉帳' || r[3] !== SPLIT_ACCT || String(r[PARTY_COL - 1]).trim() !== party) return;
      const row = i + 2, cur = String(r[SETTLE_COL - 1] || '').trim();
      if (cur && cur !== 'M' && cur !== 'U') return;   // 真實還款批次 's...' 不動（有金額對應，不該用對帳翻掉）
      const ticked = !!set[sh.getName() + '|' + row];
      const want = ticked ? 'M' : 'U';                  // 勾=手動標已還；沒勾=手動釘未還
      if (cur !== want) { const c = sh.getRange(row, SETTLE_COL); c.setNumberFormat('@'); c.setValue(want); }
    });
  });
  return { ok: true };
}

/** App 內新增分帳對象：寫進設定分頁 M 欄；回傳更新後的名單 */
function addParty(name) {
  name = String(name || '').trim();
  if (!name) return { ok: false, msg: '請輸入名字' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName(CFG_SHEET);
  ensurePartySection_(cfg);
  const readList = () => cfg.getRange(6, 13, Math.max(cfg.getLastRow() - 5, 1), 1)
    .getValues().map(r => String(r[0]).trim());
  const col = readList();
  if (col.indexOf(name) >= 0) return { ok: true, dup: true, parties: col.filter(x => x !== '') };
  let rowIdx = 6;
  for (let i = 0; i < col.length; i++) if (col[i] !== '') rowIdx = 7 + i;   // 接在最後一個名字後面
  cfg.getRange(rowIdx, 13).setValue(name);
  return { ok: true, parties: readList().filter(x => x !== '') };
}

/** App 內新增帳戶／付款方式：寫進設定分頁帳戶表(A~D)，期初餘額 0；回傳更新後帳戶清單 */
function addAccount(name, type) {
  name = String(name || '').trim();
  type = String(type || '資產').trim();
  if (!name) return { ok: false, msg: '請輸入名稱' };
  if (['資產', '負債', '外部'].indexOf(type) < 0) type = '資產';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName(CFG_SHEET);
  const n = Math.max(cfg.getLastRow() - 5, 1);
  const names = cfg.getRange(6, 1, n, 1).getValues().map(r => String(r[0]).trim());
  if (names.indexOf(name) >= 0) return { ok: true, dup: true, accounts: getConfig().accounts };
  let lastRow = 5;
  for (let i = 0; i < names.length; i++) if (names[i] !== '') lastRow = 6 + i;
  const group = type === '負債' ? '信用卡' : (type === '外部' ? '外部' : '其他');
  cfg.getRange(lastRow + 1, 1, 1, 4).setValues([[name, group, type, 0]]);
  return { ok: true, accounts: getConfig().accounts };
}

/** 依前端給的名稱順序重排帳戶表(A~D)：orderedNames 內的先、依序排前面，其餘(如外部)保持原相對順序接在後面 */
function reorderAccounts(orderedNames) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName(CFG_SHEET);
  const n = Math.max(cfg.getLastRow() - 5, 1);
  const rows = cfg.getRange(6, 1, n, 4).getValues().filter(r => String(r[0]).trim() !== '');
  const byName = {};
  rows.forEach(r => byName[String(r[0]).trim()] = r);
  const out = [];
  (orderedNames || []).forEach(nm => { if (byName[nm]) { out.push(byName[nm]); delete byName[nm]; } });
  rows.forEach(r => { const nm = String(r[0]).trim(); if (byName[nm]) { out.push(r); delete byName[nm]; } });
  if (out.length) cfg.getRange(6, 1, out.length, 4).setValues(out);
  return { ok: true, accounts: getConfig().accounts };
}

/** 分項：一筆消費拆成多個類別（各成一筆支出、共用同一「群組」標記，帳單頁可合併）。
 *  p = {date, account(出帳), note, total, items:[{category, amount}...]} */
function addItems(p) {
  const total = Number(p.total);
  const items = (p.items || []).filter(x => x.category && Number(x.amount) > 0)
    .map(x => ({ category: String(x.category).trim(), amount: Number(x.amount) }));
  if (!(total > 0)) throw new Error('總額需大於 0');
  if (!p.account) throw new Error('缺少出帳帳戶');
  if (items.length < 2) throw new Error('分項至少兩項（否則用一般支出）');
  if (Math.round(items.reduce((s, x) => s + x.amount, 0)) !== Math.round(total)) throw new Error('各項加總必須等於總額');
  const g = 'g' + new Date().getTime();
  items.forEach(x => {
    addTransaction({ type: '支出', amount: x.amount, date: p.date, accountOut: p.account, accountIn: '', category: x.category, note: p.note || '', group: g });
  });
  return { ok: true, group: g, bubble: bubblesFor_([p.account]) };
}

/** 批次設定多筆的「帳單月」(延期)：list=[{sheet,row}...]。給帳單頁「同筆」整組延期用。 */
function setChargeBillMany(list, billYm) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  (list || []).forEach(it => {
    const sh = ss.getSheetByName(it.sheet);
    if (sh && it.row >= 2 && it.row <= sh.getLastRow()) {
      const cell = sh.getRange(it.row, BILL_COL);
      cell.setNumberFormat('@'); cell.setValue(billYm || '');
    }
  });
  return { ok: true };
}

/* ===== 信用卡帳單週期 ===== */

const PAY_TAG = '繳款·';   // (舊)繳款轉帳的 note 前綴，用來判定「已繳」；新版改用下面的標記分頁，此前綴僅為相容舊資料
const PAID_SHEET = '繳款標記';   // 專用隱藏分頁：記錄哪張卡的哪一期帳單已標示繳款（不動任何帳戶金額）

function clampDay_(year, monthIdx, day) {
  const lastDay = new Date(year, monthIdx + 1, 0).getDate();
  return Math.min(day, lastDay);
}

/** 列出 startStr..endStr(yyyy-MM-dd) 涵蓋的月份分頁名(yyyy-MM) */
function monthsBetween_(startStr, endStr) {
  let [y, m] = startStr.slice(0, 7).split('-').map(Number);
  const [ey, em] = endStr.slice(0, 7).split('-').map(Number);
  const out = [];
  while (y < ey || (y === ey && m <= em)) {
    out.push(y + '-' + String(m).padStart(2, '0'));
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** 在 (year,monthIdx) 月以 closeDay 結帳的帳單週期 [start,end]（含端點）＋結帳日 */
function cycleByCloseMonth_(closeDay, year, monthIdx) {
  const endD = new Date(year, monthIdx, clampDay_(year, monthIdx, closeDay), 12, 0, 0);
  const ps = new Date(year, monthIdx - 1, clampDay_(year, monthIdx - 1, closeDay), 12, 0, 0);
  ps.setDate(ps.getDate() + 1);   // 上一期結帳日的隔天
  const f = x => Utilities.formatDate(x, TZ, 'yyyy-MM-dd');
  return { start: f(ps), end: f(endD), closeDate: f(endD) };
}

/** 以 ref 為準，目前「未結帳(open)」週期是哪個結帳月 {year, monthIdx} */
function openCloseMonth_(closeDay, ref) {
  const y = ref.getFullYear(), m = ref.getMonth(), d = ref.getDate();
  if (d <= clampDay_(y, m, closeDay)) return { year: y, monthIdx: m };
  const nx = new Date(y, m + 1, 1);
  return { year: nx.getFullYear(), monthIdx: nx.getMonth() };
}

/** 某期(結帳日 closeDate)的繳款日：dueDay 大於結帳日的「日」→同月，否則→下個月 */
function dueDateFor_(closeDate, dueDay) {
  const [y, m, d] = closeDate.split('-').map(Number);
  let yy = y, mm = m - 1;
  if (dueDay <= d) { const nx = new Date(yy, mm + 1, 1); yy = nx.getFullYear(); mm = nx.getMonth(); }
  return Utilities.formatDate(new Date(yy, mm, clampDay_(yy, mm, dueDay), 12, 0, 0), TZ, 'yyyy-MM-dd');
}

/** 取得(必要時建立)「繳款標記」隱藏分頁 */
function ensurePaidSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PAID_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PAID_SHEET);
    sh.getRange(1, 1, 1, 3).setValues([['卡名', '結帳月', '標記時間']]);
    sh.getRange('B:B').setNumberFormat('@');   // 結帳月存純文字，避免 'yyyy-MM' 被當成日期
    sh.hideSheet();
  }
  return sh;
}

/** 讀「繳款標記」分頁 → [{card, ym}]（結帳月容錯：試算表可能把字串存成日期） */
function paidRows_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PAID_SHEET);
  if (!sh) return [];
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 2).getValues().map(r => ({
    card: String(r[0]).trim(),
    ym: (r[1] instanceof Date) ? Utilities.formatDate(r[1], TZ, 'yyyy-MM') : String(r[1]).trim()
  }));
}

/** (相容舊資料)該期是否有舊式「繳款轉帳」(轉入該卡且 note 帶 繳款·ym) */
function hasLegacyPayXfer_(card, ym) {
  const tag = PAY_TAG + ym;
  const [y, m] = ym.split('-').map(Number);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  for (let k = 0; k <= 2; k++) {
    const dt = new Date(y, (m - 1) + k, 1);
    const sh = ss.getSheetByName(Utilities.formatDate(dt, TZ, 'yyyy-MM'));
    if (!sh) continue;
    if (readTxns_(sh).some(t => t.type === '轉帳' && t.accountIn === card && String(t.note || '').indexOf(tag) >= 0)) return true;
  }
  return false;
}

/** 該期(結帳月 ym)是否已標示繳款：先看標記分頁，再相容舊式繳款轉帳 */
function isCyclePaid_(card, ym) {
  if (!ym) return false;
  if (paidRows_().some(r => r.card === card && r.ym === ym)) return true;
  return hasLegacyPayXfer_(card, ym);
}

/** ym 加 n 個月 → 'yyyy-MM' */
function addMonths_(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  return Utilities.formatDate(new Date(y, m - 1 + n, 1), TZ, 'yyyy-MM');
}

/** 一筆消費(消費日 dateStr)在沒延期時自然歸屬的結帳月 'yyyy-MM' */
function naturalCloseMonth_(dateStr, closeDay) {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (d <= clampDay_(y, m - 1, closeDay)) return Utilities.formatDate(new Date(y, m - 1, 1), TZ, 'yyyy-MM');
  return Utilities.formatDate(new Date(y, m, 1), TZ, 'yyyy-MM');
}

/** 某卡某結帳月 ym 的帳單資料（考慮「延期／帳單月覆蓋」）。
 *  checked＝計入本期；deferred＝自然屬本期但被延到後面(顯示成未勾)。合計/分攤只算 checked。
 *  每筆的有效結帳月＝該筆的「帳單月」覆蓋值，沒有就用消費日的自然結帳月。 */
function cardCycleData_(card, closeDay, ym) {
  const [yy, mm] = ym.split('-').map(Number);
  const cyc = cycleByCloseMonth_(closeDay, yy, mm - 1);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const checked = [], deferred = [];
  let total = 0, mine = 0, fam = 0, front = 0;
  // 往前 3 個月(涵蓋被延後進來的)、往後 1 個月(涵蓋被往前拉進本期的)
  monthsBetween_(addMonths_(ym, -3) + '-01', addMonths_(cyc.end.slice(0, 7), 1) + '-28').forEach(name => {
    const sh = ss.getSheetByName(name); if (!sh) return;
    readTxns_(sh).forEach(t => {
      if (t.accountOut !== card) return;
      const isExpense = t.type === '支出';
      const isFront = t.type === '轉帳' && t.accountIn === SPLIT_ACCT;   // 刷這張卡幫別人代墊
      if (!isExpense && !isFront) return;
      const nat = naturalCloseMonth_(t.date, closeDay);
      const eff = t.bill || nat;
      t.eff = eff;                                  // 這筆目前算在哪一期(供前端 stepper 判斷方向)
      if (eff === ym) {
        checked.push(t);
        total += t.amount;                        // 銀行會刷的全額（含代墊）
        if (isExpense) {
          const f = (t.famPct == null ? 0 : t.famPct) / 100;
          fam += t.amount * f; mine += t.amount * (1 - f);
        } else { front += t.amount; }             // 代墊：別人的，之後會還你
      } else if (nat === ym) {
        deferred.push(t);          // 自然屬本期、但被改到其他期
      }
    });
  });
  const sortFn = (a, b) => (a.date + a.time < b.date + b.time ? 1 : -1);
  checked.sort(sortFn); deferred.sort(sortFn);
  return { start: cyc.start, end: cyc.end, closeDate: cyc.closeDate, total: total, mine: mine, fam: fam, front: front, checked: checked, deferred: deferred };
}

/** 本期(未結帳)應繳額（延期調整後） */
function cardCurrentDue_(card, closeDay) {
  const oc = openCloseMonth_(closeDay, new Date());
  const ym = oc.year + '-' + String(oc.monthIdx + 1).padStart(2, '0');
  const d = cardCycleData_(card, closeDay, ym);
  return { due: d.total, closeDate: d.closeDate };
}

/** 上一期(已結帳)若未繳，回傳 {amount, dueDate}；已繳或無則 amount 0 */
function cardPendingClosed_(card, closeDay, dueDay) {
  const oc = openCloseMonth_(closeDay, new Date());
  const ym = addMonths_(oc.year + '-' + String(oc.monthIdx + 1).padStart(2, '0'), -1);
  if (isCyclePaid_(card, ym)) return { amount: 0, dueDate: '' };
  const d = cardCycleData_(card, closeDay, ym);
  return { amount: d.total, dueDate: dueDay ? dueDateFor_(d.closeDate, dueDay) : '' };
}

/** 讀「信用卡帳單設定」：{卡名: {close, due}}（放在設定分頁 I~K 欄，避開帳戶/類別的讀取範圍） */
function getCardConfig() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName(CFG_SHEET);
  if (!cfg) return {};
  ensureCardSection_(cfg);
  const n = Math.max(cfg.getLastRow() - 5, 1);
  const rows = cfg.getRange(6, 9, n, 3).getValues();   // I,J,K = 卡名,結帳日,繳款日
  const map = {};
  rows.forEach(r => {
    if (r[0] === '') return;
    map[String(r[0]).trim()] = { close: Number(r[1]) || 0, due: Number(r[2]) || 0 };
  });
  return map;
}

/** 確保設定分頁有「信用卡帳單」區塊(I4 起)；首次呼叫會建好標題並把目前的負債卡各放一列（日先空白） */
function ensureCardSection_(cfg) {
  if (cfg.getRange('I4').getValue()) return;
  cfg.getRange('I4').setValue('信用卡帳單').setFontWeight('bold').setFontColor(COLORS.sectionText).setFontSize(12);
  cfg.getRange(5, 9, 1, 3).setValues([['卡名', '結帳日', '繳款日']])
     .setBackground(COLORS.section).setFontWeight('bold').setFontColor(COLORS.sectionText);
  const cards = getBalances_().filter(a => a.type === '負債').map(a => [a.name, '', '']);
  if (cards.length) cfg.getRange(6, 9, cards.length, 3).setValues(cards);
  cfg.setColumnWidth(8, 28);
  cfg.setColumnWidth(9, 120); cfg.setColumnWidth(10, 70); cfg.setColumnWidth(11, 70);
  cfg.getRange(4, 9, cards.length + 2, 3).setFontFamily('Noto Sans TC');
}

/** 前端設定某卡的結帳日/繳款日（沒有該列就新增一列） */
function setCardConfig(card, close, due) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName(CFG_SHEET);
  ensureCardSection_(cfg);
  const n = Math.max(cfg.getLastRow() - 5, 1);
  const names = cfg.getRange(6, 9, n, 1).getValues();
  let rowIdx = -1, lastFilled = 5;
  for (let i = 0; i < names.length; i++) {
    if (names[i][0] !== '') lastFilled = 6 + i;
    if (String(names[i][0]).trim() === card) { rowIdx = 6 + i; break; }
  }
  if (rowIdx === -1) { rowIdx = lastFilled + 1; cfg.getRange(rowIdx, 9).setValue(card); }
  cfg.getRange(rowIdx, 10).setValue(close ? Number(close) : '');
  cfg.getRange(rowIdx, 11).setValue(due ? Number(due) : '');
  return { ok: true };
}

/** 卡片帳單頁：某卡、某結帳月(ym='yyyy-MM'，省略=目前未結帳期) 的帳單 */
function getCardStatement(card, ym) {
  const conf = getCardConfig()[card] || { close: 0, due: 0 };
  const closeDay = conf.close, dueDay = conf.due;
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');

  let year, monthIdx;
  if (ym) { const p = ym.split('-'); year = +p[0]; monthIdx = +p[1] - 1; }
  else if (closeDay) { const oc = openCloseMonth_(closeDay, new Date()); year = oc.year; monthIdx = oc.monthIdx; }
  else { const n = new Date(); year = n.getFullYear(); monthIdx = n.getMonth(); }
  const ymOut = year + '-' + String(monthIdx + 1).padStart(2, '0');

  if (!closeDay) {
    // 沒設結帳日：退回整月、不支援延期勾選
    const start = Utilities.formatDate(new Date(year, monthIdx, 1, 12, 0, 0), TZ, 'yyyy-MM-dd');
    const end = Utilities.formatDate(new Date(year, monthIdx + 1, 0, 12, 0, 0), TZ, 'yyyy-MM-dd');
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ymOut);
    let txns = [], total = 0, mine = 0, fam = 0, front = 0;
    if (sh) readTxns_(sh).forEach(t => {
      if (t.accountOut !== card) return;
      const isExpense = t.type === '支出';
      const isFront = t.type === '轉帳' && t.accountIn === SPLIT_ACCT;
      if (!isExpense && !isFront) return;
      txns.push(Object.assign({ inThisCycle: true }, t));
      total += t.amount;
      if (isExpense) { const f = (t.famPct == null ? 0 : t.famPct) / 100; fam += t.amount * f; mine += t.amount * (1 - f); }
      else { front += t.amount; }
    });
    return { card: card, closeDay: 0, dueDay: dueDay, closeDate: '', dueDate: '', start: start, end: end, ym: ymOut, txns: txns, total: total, mine: mine, fam: fam, front: front, paid: false, isClosed: false };
  }

  const data = cardCycleData_(card, closeDay, ymOut);
  const dueDate = dueDay ? dueDateFor_(data.closeDate, dueDay) : '';
  const txns = data.checked.map(t => Object.assign({ inThisCycle: true }, t))
    .concat(data.deferred.map(t => Object.assign({ inThisCycle: false }, t)));
  return {
    card: card, closeDay: closeDay, dueDay: dueDay,
    closeDate: data.closeDate, dueDate: dueDate, start: data.start, end: data.end, ym: ymOut,
    txns: txns, total: data.total, mine: data.mine, fam: data.fam, front: data.front,
    paid: isCyclePaid_(card, ymOut), isClosed: !!(data.closeDate && data.closeDate < today)
  };
}

/** 設定某筆刷卡的「帳單月」(延期)：billYm='yyyy-MM' 延到該結帳月、''＝照消費日 */
function setChargeBill(sheet, row, billYm) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(sheet);
  if (!sh || row < 2 || row > sh.getLastRow()) return { ok: false };
  const cell = sh.getRange(row, BILL_COL);
  cell.setNumberFormat('@');          // 純文字，避免 '2026-07' 被試算表當成日期
  cell.setValue(billYm || '');
  return { ok: true };
}

/** 將某期帳單標示為「已繳款」：只寫一筆標記，不動任何帳戶金額（實際轉帳由使用者手動處理） */
function markCardPaid(card, ym) {
  if (!ym) return { ok: false, msg: '缺少期別' };
  const st = getCardStatement(card, ym);
  if (!st.closeDate) return { ok: false, msg: '請先設定結帳日' };
  if (st.paid) return { ok: false, msg: '這期已標示繳款' };
  const sh = ensurePaidSheet_();
  const row = sh.getLastRow() + 1;
  sh.getRange(row, 2).setNumberFormat('@');
  sh.getRange(row, 1, 1, 3).setValues([[card, st.ym, Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm')]]);
  return { ok: true };
}

/** 取消某期的「已繳款」標示：移除標記分頁的對應列；若是舊式繳款轉帳則一併刪除(還原帳戶) */
function reverseCardPaid(card, ym) {
  if (!ym) return { ok: false, msg: '缺少期別' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let removed = 0;
  // 1) 移除新版標記
  const psh = ss.getSheetByName(PAID_SHEET);
  if (psh) {
    const rows = paidRows_();
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].card === card && rows[i].ym === ym) { psh.deleteRow(i + 2); removed++; }
    }
  }
  // 2) 相容舊資料：若還有舊式繳款轉帳，刪掉以還原帳戶金額
  const tag = PAY_TAG + ym;
  const [y, m] = ym.split('-').map(Number);
  for (let k = 0; k <= 2; k++) {
    const dt = new Date(y, (m - 1) + k, 1);
    const sh = ss.getSheetByName(Utilities.formatDate(dt, TZ, 'yyyy-MM'));
    if (!sh) continue;
    const last = sh.getLastRow();
    if (last < 2) continue;
    const vals = sh.getRange(2, 1, last - 1, TXN_HEADERS.length).getValues();
    const del = [];
    vals.forEach((r, i) => {
      if (r[1] === '轉帳' && r[3] === card && String(r[6] || '').indexOf(tag) >= 0) del.push(i + 2);
    });
    del.sort((a, b) => b - a).forEach(rw => { sh.deleteRow(rw); removed++; });   // 由下往上刪，避免列號位移
  }
  return { ok: removed > 0, removed: removed, msg: removed ? '' : '找不到這期的繳款標記' };
}

/** 刪除某月某一列（前端清單的操作選單用） */
function deleteRow(month, row) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(month);
  if (sh && row >= 2 && row <= sh.getLastRow()) sh.deleteRow(row);
  return { ok: true };
}

/** 更新已存在的某筆紀錄（前端編輯小視窗用）
 *  oldMonth/row＝原本所在的月份分頁與列號；t＝改好的新內容。
 *  若日期被改到別的月份，會把這筆搬到正確的月份分頁（刪舊、寫新）。
 *  建立時間欄沿用原本的值，不因編輯而改變。 */
function updateRow(oldMonth, row, t) {
  const amt = Number(t.amount);
  if (!t.type) throw new Error('缺少交易類型');
  if (!(amt > 0)) throw new Error('金額需大於 0');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const oldSh = ss.getSheetByName(oldMonth);
  if (!oldSh || row < 2 || row > oldSh.getLastRow()) throw new Error('找不到這筆紀錄');

  const created = oldSh.getRange(row, CREATED_COL).getValue() || new Date();
  const billYm = billStr_(oldSh.getRange(row, BILL_COL).getValue());   // 保留延期標記（容錯還原成 yyyy-MM）
  const party = String(oldSh.getRange(row, PARTY_COL).getValue() || '').trim();   // 保留對象
  const group = String(oldSh.getRange(row, GROUP_COL).getValue() || '').trim();   // 保留群組
  const dateObj = parseDate_(t.date);
  const newMonth = Utilities.formatDate(dateObj, TZ, 'yyyy-MM');
  const rowVals = [
    dateObj,
    t.type,
    t.accountOut || '',
    t.accountIn || '',
    amt,
    t.category || (t.type === '轉帳' ? '轉帳' : ''),
    t.note || '',
    created,
    famPct_(t),
    billYm,
    party,
    group
  ];

  if (newMonth === oldMonth) {
    oldSh.getRange(row, 1, 1, TXN_HEADERS.length).setValues([rowVals]);
  } else {
    // 日期改到別的月份：搬到新月份分頁，再刪掉舊列
    getOrCreateMonthSheet_(newMonth).appendRow(rowVals);
    oldSh.deleteRow(row);
  }
  return { ok: true, month: newMonth };
}