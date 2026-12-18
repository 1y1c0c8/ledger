# 記帳系統 — 專案說明（給 Claude Code 的常駐脈絡）

## 這是什麼
個人記帳系統。後端是一份 Google 試算表，前端是部署成「網頁 App」的 Google Apps Script，
使用者在 iPhone 用「加入主畫面」當 App 開啟。**一個月一張分頁**。
程式碼以 `src/`(GAS 本體) ＋ `docs/`(GitHub Pages 啟動頁) 結構放在 git repo，是**自架範本**：
每個人各自部署自己的後台（自己的試算表＋Apps Script），資料互不相通；可共用同一個啟動頁（只決定外框與圖示）。

## 檔案
- `src/Code.js` — Apps Script 後端：`setup()`、`getConfig()`、`addTransaction()`、`getMonthData()`、
  `getStats()`、`getBalances()`、`deleteRow()`、`updateRow()`、`getCardConfig()`、`setCardConfig()`、`getCardStatement()`、`recordCardPayment()`，以及試算表自動排版（`styleConfigSheet_` / `styleMonthSheet_`）。
  - `getMonthData(month)`：某月交易明細（記帳頁「本月最近」用）。
  - `getStats(gran, key)`：依 `day`/`week`/`month`/`year` 聚合收入、支出、結餘與該期間明細（統計頁用），回傳 `label`（週會給「起訖日」字串）。分布圓餅改由前端從 `txns` 即時算（可依 支出/收入 × 帳戶 篩選），後端不再回傳 pie。
  - `weekRange_(dateStr)`：以**週一為一週開始**；給週內任一天，回傳該週起訖日與涵蓋的月份分頁（跨月的週會涵蓋兩張）。
  - `getBalances()`：各帳戶餘額＋淨資產（帳戶頁用）；底層仍是 `getBalances_()`。信用卡額外附 `closeDay/dueDay/currentDue(本期未繳)/pending(上期已結帳未繳)`。
  - `updateRow(oldMonth, row, t)`：編輯已存紀錄；沿用原「建立時間」；**若日期被改到別的月份會自動把該筆搬到正確月份分頁**。
  - `readTxns_(sh)`：讀單張月份分頁的交易（getMonthData/getStats 共用）；每筆帶 `sheet` 欄，讓前端能用 `sheet`+`row` 定位編輯/刪除（年/週檢視會跨多張分頁）。
  - **信用卡帳單週期**：`getCardConfig()`/`setCardConfig(card,close,due)` 讀寫每張卡的結帳日/繳款日（存在設定分頁 I~K 欄，見資料模型）；`getCardStatement(card, ym)` 回傳某結帳月的帳單（依**真實結帳日→結帳日**週期：明細、合計、我/家分攤、繳款日、`paid`/`isClosed`）；`recordCardPayment(card, ym, mineAcct, famAcct, mineAmtIn, famAmtIn)` 依付款方把該期拆成「我」「家」各一筆轉帳(來源→卡)，**金額以前端填的「銀行帳單實際金額」為準**(沒填才用估算)，note 標 `繳款·<結帳月>`(用月份，日期微調不影響) 供 `isCyclePaid_` 判定已繳。`reverseCardPayment(card, ym)` 撤銷某期繳款(刪掉該期繳款轉帳、還原帳戶)；`setChargeBill(sheet, row, billYm)` 設某筆刷卡的「帳單月(J欄)」做延期。週期計算：`cycleByCloseMonth_`/`openCloseMonth_`/`dueDateFor_`/`naturalCloseMonth_`/`addMonths_`/`cardCycleData_`(考慮延期、回傳 checked/deferred)/`cardCurrentDue_`/`cardPendingClosed_`。
  - **延期(帳單頁勾選)**：每筆刷卡有「有效結帳月」＝`帳單月`(J欄)覆蓋值，沒有就用消費日的自然結帳月(`naturalCloseMonth_`)。帳單頁取消勾選某筆＝把它的帳單月設成下一結帳月(延到下一期)；勾選＝設回本期。合計/分攤/本期已刷只算「計入本期」的。
  - **代墊/分帳**：`addSplit(p)` 記一筆分帳→產生「我的份(支出)」＋每個對象一筆「轉帳(出帳→代墊款、標對象K欄)」；`getSettlements()` 掃所有月份分頁、算各對象還欠你多少（別人欠你為正）；`settleParty(party,account,amount)` 記某人還款(轉帳 代墊款→你的帳戶)。「代墊款」是自動建立的**資產**帳戶(別人欠你的錢，算進淨資產)；分帳對象名單放在設定分頁 **M 欄**(`ensurePartySection_`/getConfig 回 `parties`)。統計只會算到「我的份」，代墊那些是轉帳、不進支出/收入。前端：記帳「支出」下有「分帳」開關；帳戶分頁點「代墊款」→代墊往來浮層(分人結算＋記錄還款)。
  - **重要觀念**：App 用「消費日」歸期，銀行用「入帳日」，兩者必有落差，所以 App 的每期金額是**估算**（帳戶卡片顯示「本期已刷」）。真相來源是銀行帳單：繳款時填銀行實際金額即可，**與已記刷卡的差額會自然留在卡片累計餘額、滾到下一期**，不需追入帳日。淨資產靠「累計餘額＋每期照實繳」維持正確。
- `src/Index.html` — 前端 UI（HtmlService）。三個分頁：
  - **記帳**：交易表單 ＋「本月最近」短清單（點一筆 → 操作選單可編輯/刪除）。
  - **統計**：`日/週/月/年` ＋ 指定日期/週(選週內一天)/月份/年份 → 收入/支出/結餘、分布圓餅（支出/收入切換、可再依帳戶篩選）、該期間明細（可編輯/刪除）。
  - **帳戶**：淨資產 ＋ 各帳戶餘額（跨月累計）。信用卡顯示**本期未繳**（有設結帳日才算；否則退回累計未繳）＋結帳/繳款日＋上期待繳提醒；**點卡片 → 卡片帳單浮層**（切換帳單週期、明細、勾選計入本期/延期、我/家分攤、設定結帳/繳款日、`記錄繳款`、`撤銷繳款`）。
  - 待辦：「本月卡費分攤」(跨卡加總)區塊已移除，待重做——已知問題：(1) 沒按各筆實際入帳日歸期（入帳日不固定）；(2) 多張卡加總在一起看太亂，應改成分卡。
  前端用 `google.script.run` 呼叫後端；已移除頂部月份下拉，期間選擇只在統計頁。
- `src/appsscript.json` — Apps Script 設定檔，非必要勿動（`doGet()` 已加 `setXFrameOptionsMode(ALLOWALL)` 讓 App 可被啟動頁 iframe 嵌入）。
- `docs/` — GitHub Pages 啟動頁（**可選**；只有把 App 設成「任何人可用」時才用得上）：
  - `docs/index.html`：全螢幕 iframe 嵌入 App，後台一律由網址參數 `?app=<exec>` 指定（公開 repo 內**不寫死**任何人的後台網址）；只接受 `script.google.com/macros/.../exec`。
  - `docs/apple-touch-icon.png`：啟動頁的主畫面圖示（咬一口扁平甜甜圈、180×180）。原理：GAS 把 App 包在沙箱 iframe，App 內的 `apple-touch-icon` 傳不到最上層，所以靠這個「自己掌握最上層 `<head>`」的啟動頁。
  - **限制**：私有(「只有我自己」)的 App 在跨網域 iframe 會被第三方 Cookie 擋而回 **403**，所以啟動頁方案**只在 App 設為匿名可用時有效**。
- **最終選擇＝維持 App 私有 ＋ 直接 PWA**：用 Safari 開 `/exec` → 加入主畫面，得到全螢幕、可用、私有的 App；主畫面圖示是「記」字。
  - 這是避不掉的**三選二**：私有 GAS App 在「自訂圖示／全螢幕 standalone／私有」最多同時取兩個。圖示要自訂得掌握最上層 `<head>`，但 GAS 私有 App 最上層由 Google 控制（只給設標題＝「記」），塞不進 `apple-touch-icon`。
  - **iOS 捷徑法試過、不採用**：會強制進瀏覽器、失去全螢幕（且在預設瀏覽器帳號不對時會撞 Google 權限錯誤）。
  - `docs/` 啟動頁＋`doGet` 的 `ALLOWALL` 是「**日後若把 App 改成匿名可用**」才用得到的現成選項（那時可同時拿到甜甜圈圖示＋全螢幕）；目前對私有 App 停用，但保留不刪。
- `assets/` 圖示原始檔；`README.md` 安裝/更新說明；`update.sh` 朋友的一鍵更新（`git pull && clasp push && clasp deploy`，自動抓自己的部署 ID）。

## 資料模型
每筆交易欄位：日期時間、類型(收入/支出/轉帳)、出帳帳戶、入帳帳戶、金額、類別、備註、建立時間、家裡負擔%。
- 收入：入帳帳戶＝資產帳戶；出帳留空。
- 支出：出帳帳戶＝資產或信用卡；入帳留空。
- 轉帳：出帳 → 入帳。
- **日期時間**(A欄)：記錄到「分」(前端 `datetime-local`，預設帶當下時刻)，用來分析消費習慣；月份分頁仍依此欄的 `yyyy-MM` 歸屬。改版前的舊資料無時間，顯示為中午 12:00。`parseDate_` 同時吃純日期與含時間字串。
- **建立時間**(H欄)：系統記錄當下的時間戳，編輯時不會變動，與「日期時間」分開。
- **家裡負擔%**(I欄)：付款方，只對「刷卡支出」有意義（0=我全出、100=家裡全出、其它=拆帳的家裡比例）；空白=不適用/我全出。
- **帳單月**(J欄)：信用卡延期標記，`yyyy-MM`=把這筆延到該結帳月、空白=照消費日歸期。後端用 `CREATED_COL=8`、`BILL_COL=10`、`PARTY_COL=11` 固定抓欄位（加欄後不可用 `TXN_HEADERS.length`）。
- **對象**(K欄)：代墊/分帳的人名，只在「代墊款」相關轉帳上有值。分帳對象名單在設定分頁 M 欄；「代墊款」是自動建立的資產帳戶。**雷**：`'yyyy-MM'` 寫進儲存格會被試算表自動當成日期，所以 `setChargeBill` 用 `setNumberFormat('@')` 存純文字、讀取一律走 `billStr_()`(遇 Date 還原成 `yyyy-MM`)。

帳戶與類別都定義在試算表「設定」分頁（帳戶在 A 欄起、類別在 F 欄起，**資料皆從第 6 列開始**）。
帳戶類型欄：`資產` / `負債`(信用卡) / `外部`。
**信用卡帳單設定**放在「設定」分頁的 **I~K 欄**（卡名/結帳日/繳款日），刻意避開 getConfig 讀取的 A~D、F~G 範圍；首次呼叫 `getCardConfig` 會由 `ensureCardSection_` 自動建好標題與各負債卡列（日先空白），也可在 App 卡片帳單頁內設定。

## 改程式時必須遵守的規則
- **信用卡走「帳戶版」**：刷卡＝支出且出帳帳戶＝該卡（卡餘額為負＝未繳）；繳費＝轉帳（銀行→卡）；
  華南卡家人代繳＝轉帳（外部／他人 → 華南卡）。
- 餘額是**跨所有月份分頁累計**（含設定分頁的期初餘額）；`外部` 類型不列入淨資產。
- 月份分頁名稱格式固定為 `YYYY-MM`，`getBalances_` 靠這個 regex 篩選分頁，**不要改這個格式**。
- 這是 GAS HtmlService 環境，前端**不要用 localStorage / sessionStorage**（也用不到）。
- UI 維持現有風格：乾淨、中性配色、好按的手機介面，沿用既有 CSS 變數，不要大改視覺方向。

## 標準工作流程（每次改完都要做）——**兩條線都要推**
1. 改 `src/Code.js` / `src/Index.html`（或 `docs/`）。
2. **推到 Apps Script（Google）**：`clasp push` →
   `clasp deploy -i AKfycbwn-cmg2Lv8E80aXT6fIkzeN1BX-uVUsaEMRBMKQTMoCM30CXutZkiFDWRzorPfYAh-jA`
   （rootDir 已設 `src`，clasp 只推 src/ 三檔；這個是版本化 Web App 部署 ID，另有 `@HEAD` 是測試用，`clasp deployments` 可查。）
3. **推到 GitHub**：`git push`（GitHub Pages 服務 `docs/` 啟動頁；改 `docs/` 後所有使用者自動更新）。
- 只動 `docs/`（啟動頁/圖示）→ 只做第 3 步即可。動到 `src/`（App 本體）→ 第 2、3 步都要做。

## 待辦 / roadmap
- **[已完成] 分項（一筆消費拆多類別）**：支出「分項」開關 → 填總額＋各項類別/金額（加總須＝總額）；`addItems` 建立多筆共用 `group`(GROUP_COL=12) 的支出；帳單頁同 `group` 合併成一列（金額＝銀行帳單金額）、可整組延期(`setChargeBillMany`/`toggleChargeGroup`)；本月最近/明細列加「同筆」標記。
- **[已完成] 分帳＋分項併用（Phase 2）**：支出時「分帳」「分項」可同時開（不再互斥）。併用時上面分項卡＝「我的份（各類別）」、下面分帳卡＝「分給別人」（`fMyShare` 自動隱藏，我的份＝各分項加總）。`addSplitItems({total,account,note,date,items,parts})` 我的份各記一筆支出、朋友各記一筆代墊(轉帳→代墊款)，全部共用同一 group → 帳單頁合併成一列＝銀行金額。共用 `updateAlloc/myShareVal/partsVal/syncCombined`、`saveCombined`。
  - **重要行為變更**：`cardCycleData_` 現在把「刷在該卡的代墊轉帳(轉帳→代墊款)」也算進卡片 `total` 並記入新欄位 `front`（帳單頁顯示「代墊 X」、繳款時預設由「我的」帳戶出，因為錢我先墊、之後對方還我會進代墊款）。`addSplit`(純分帳) 也開始帶 group，純分帳刷卡也會合併成一列。→ 若有**舊的**信用卡代墊資料，該卡「本期未繳」會納入那些代墊額（屬正確：銀行本來就刷你全額）。
- **[未來]「我向他人借錢（他人代墊）」**：現有「代墊款(別人欠我，資產)」的反向＝「我欠別人(負債/應付)」，記我還欠誰多少。共用同一個「對象」欄，設計相容。做法可比照代墊：一個「應付」帳戶＋分人結算(還款)。代墊還款「超額」那裡未來要多一個選項「多的算我欠他」(現在只做「多的記收入」)。
- **App 內新增清單**：分帳對象(`addParty`)、帳戶/付款方式(`addAccount`，記帳出帳/入帳欄旁「＋」→新增帳戶浮層) 已能在 App 內就地新增。**剩「類別」還沒做**（可比照，記帳項目類別旁加「＋」）。
- **[進行中/下一步] 兩層類別（類別＋細項）**：切版已給、待使用者確認 3 點後開工（細項可不選、就地新增用內嵌輸入、統計是否下鑽）。細項存交易新欄、設定類別表加「父類別」欄。
- **[已完成] 帳單改期 stepper（跨期入帳）**：帳單頁每筆（或整組同筆）左邊 `‹ 期別 ›` 可雙向搬到相鄰帳單期（取代原本只能「本期/下一期」的勾選框）。`moveUnit(i,delta)` 以該筆現有 `eff`(後端 `cardCycleData_` 附上的有效結帳月) 為基準 ±1 月，呼叫 `setChargeBill`/`setChargeBillMany`。後端掃描範圍往後多涵蓋 1 個月（`addMonths_(cyc.end月,1)`），以便「被往前拉進本期」的消費找得到。解決消費日≠入帳日導致歸錯期的問題（手續費、外幣匯率/日期暫不處理，使用者手動）。
- **[已完成] 讀取回饋**：點卡片帳單／代墊往來面板「立刻」滑出（`.show` 不再等資料），先顯示 `.skel` 骨架；`STMTCACHE`/`SETTLE` 做 stale-while-revalidate（重開先秒顯示上次內容、背景更新）。帳單快取同時以「請求鍵」與「結算月」為鍵，繳款/改期後重抓不閃骨架。解決 GAS 來回延遲造成「不確定有沒有點到」的手感問題。
- **[已完成] 繳款改為純標記（不動帳戶）**：原「記錄繳款」會產生我/家兩筆轉帳(來源→卡)。改成 `markCardPaid(card,ym)`＝只在隱藏分頁 `繳款標記`(卡名,結帳月,標記時間) 寫一列，**不動任何帳戶金額**；實際轉帳由使用者手動處理（他的流程：家裡金額+10手續費→台新→繳卡，台新還要扣信用卡回饋，太亂所以不自動化）。`isCyclePaid_` 先查標記分頁、再相容舊式繳款轉帳(`PAY_TAG`)；`reverseCardPaid` 移除標記、若有舊式轉帳也一併刪除還原帳戶。帳單頁未繳狀態顯示參考金額（家裡分擔/代墊/本期合計）但不代操作。按鈕文案：「將這期帳單標示為已繳款」/「取消已繳款標示」。
- **[已完成] 代墊明細 ＋ 逐筆打包還款**：代墊往來點某人→開 `partySheet` 明細（每筆代墊：日期/描述/金額/已還✓），`getPartyDetail(party)` 產生。描述優先序：該筆備註→同 `group` 那筆支出的類別(例如網路費，舊紀錄也救得回)→「代墊」。打包還款：勾選未還的幾筆→清帳金額=加總(後端 `settleBatch` 重算不信前端)、實收你填、尾差進收入(不用找零)、把那幾列蓋上「還款批次」(第 13 欄 `SETTLE_COL`)。「複製明細」丟剪貼簿給對方。**欠款總額仍是淨額模型(Σ代墊−Σ還款)不變**；逐筆已還判定：`SETTLE_COL` 標記 `'M'`(手動已還)/`'s...'`(還款批次)＝已還、`'U'`＝手動釘未還、`''`＝未定(用舊式還款額由舊到新 FIFO 補標，相容舊資料)。
  - **對帳整理模式**（明細頁「對帳整理」pill→`PRECON`）：舊資料「整筆還款沒綁品項」被 FIFO 標錯時，手動勾實際已還的品項→`reconcileParty(party,paidItems)` 把勾的設 `'M'`、沒勾的釘 `'U'`（真實還款批次 `'s...'` 不碰），**完全不動金額**。存檔後該人以手動標記為準、不再 FIFO。模式內顯示「還款紀錄共 $R ｜ 已勾已還 $X」，X==R 轉綠幫你對齊。驢子案例即用此修正（他還的是 226+1000 而非 FIFO 猜的 226+488…）。
  - **自動配對建議（subset-sum）**：對帳模式內「✨自動配對建議」按鈕（前端 `autoMatch`/`subsetSum`）：拿該人已收還款總額 `repaid` 去代墊清單找「加起來剛好等於它」的子集合，自動勾起來當建議，使用者核對即可，不用回想。湊不出剛好組合（有部分款/找零）→ 提示手動。純前端、backtracking＋後綴和剪枝、步數上限 30 萬。解決「不記得對方還過哪幾筆」。新增第 13 欄不影響固定欄位索引(讀取用 TXN_HEADERS.length，分頁未裁欄所以安全)。舊的 `settleParty` 保留未用。
- **[已完成] 搜尋紀錄**：統計頁最上方可收合「🔍 搜尋紀錄」：時間區間(從/到)＋類別(全部/各支出/各收入)＋關鍵字(比對備註/類別/帳戶/對象)。後端 `searchTxns({from,to,category,keyword})` 掃落在月份範圍內的分頁、回傳最新在前上限 500(`capped` 旗標)。結果列重用 `rowHtml`→`openActions` 可直接編輯/刪除。前端 `toggleSearch/doSearch/runSearch/clearSearch`、`SEARCHRES`(加進 `findTxn` 來源池，否則搜尋列點了沒反應)、`SEARCHQ`(記住查詢)；`reloadAll` 會重跑 `runSearch(SEARCHQ)`，避免編輯/刪除後列號位移造成誤判。
- **[待重做] 本月卡費分攤**：先前移除，重做時要 (1) 按實際入帳日歸期、(2) 分卡而非跨卡加總。
- **[未做] 帳單頁「鄰期邊界消費」清單**：對帳時某筆躲在隔壁期時，可在帳單頁底加可收合清單直接「移到本期」，省得翻頁。stepper 已能解，清單為加強。

## 注意
- `clasp push` 會用本機覆蓋雲端、`clasp pull` 會用雲端覆蓋本機。若曾在 Apps Script 網頁編輯器
  臨時改過，先 `clasp pull` 再動本機，以免蓋掉雲端的改動。
- routine 小改用 Sonnet 即可，不用 Opus。
- 專案擁有者帳號＝ hoffforliving@gmail.com；clasp 已用此帳號登入。
