'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const TEST_TODAY = '2026-11-23';
function dateOffset(days) {
  const date = new Date(TEST_TODAY + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}
const TEST_YESTERDAY = dateOffset(1);
const fixedNow = Date.parse('2026-11-22T17:00:00.000Z');
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [fixedNow])); }
  static now() { return fixedNow; }
}

function contentsOfStockOpnameUi() {
  return fs.readFileSync('assets/js/stock-opname-ui.js', 'utf8');
}

function contentsOfStockOpnameStyles() {
  return fs.readFileSync('assets/css/style.css', 'utf8');
}

function runtime(requestId='request') {
  const handlers = {}, writes = [], confirmations = [];
  const toasts = [];
  let pageHtml = '', pageRenders = 0;
  const history = { set outerHTML(value) { const start=pageHtml.indexOf('<section class="so-history-panel"'), close=pageHtml.indexOf('</section>',start), end=close<0?-1:close+'</section>'.length; if(start>=0&&end>start)pageHtml=pageHtml.slice(0,start)+value+pageHtml.slice(end); } };
  let partsEnabled=false;
  const parts={toolbar:{innerHTML:''},rows:{innerHTML:''},input:{value:''},results:{innerHTML:''}};
  const liveForm={querySelector(selector){return ({'[data-so-expense-toolbar]':parts.toolbar,'[data-so-expense-rows]':parts.rows,'[data-so-expense-search]':parts.input,'[data-so-expense-results]':parts.results})[selector]||null;}};
   let receiptParts;
   const page = { get innerHTML(){return pageHtml;}, set innerHTML(value){pageHtml=value;pageRenders++;}, contains: () => true, querySelector: selector => selector==='.so-receipt-meta' ? receiptParts?.meta : selector==='.so-form'&&partsEnabled?liveForm:selector==='#soHistory' && pageHtml.includes('id="soHistory"') ? history : null };
  const searchResults = { innerHTML: '' };
  const searchContainerClasses = new Set();
  const searchContainer = { classList: { toggle(name, force) { if (force) searchContainerClasses.add(name); else searchContainerClasses.delete(name); }, contains(name) { return searchContainerClasses.has(name); } }, querySelector: () => searchResults };
  const drafts = {}, letHolder = { active: null };
  let allowConfirm = true, storageFails = false, writeFails = false, clearDraftFails = false;
  let lastDialog, beforeWrite = async () => {}, refreshMaster = async () => {};
  const data = {
    state: { periods: [{ id: 'period', start: '2026-11-01', status: 'active', opening: {} }], documents: [] },
    catalog: [
      { key: 'm:a', name: 'Susu', unit: 'ML', units: [{ unit: 'ML', factor: 1 }] },
      { key: 'w:a', name: 'WIP', unit: 'ML', yield: 100, units: [{ unit: 'ML', factor: 1 }] },
      { key: 's:a', name: 'Menu' }
    ], targets: []
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  const w = {
    Intl, Date: FixedDate, Number, crypto: { randomUUID: () => requestId },
    toast: message => toasts.push(message),
    confirm: () => { throw Error('Stock Opname must not use a browser confirmation'); },
    addEventListener() {},
    document: {
      getElementById: id => id === 'page-stock-opname' ? page : null,
      addEventListener: (name, fn) => handlers[name] = fn,
      body: { appendChild() {} },
      createElement(name) {
        if(name==='template'){const template={innerHTML:'',content:{querySelector:()=>({get innerHTML(){return template.innerHTML;}})}};return template;}
        assert.equal(name, 'dialog');
        const buttons = Object.fromEntries(['[data-so-accept]', '[data-so-decline]'].map(key => [key, {
          addEventListener(type, fn) { this[type] = fn; },
          focus() { queueMicrotask(() => buttons[allowConfirm ? '[data-so-accept]' : '[data-so-decline]'].click()); }
        }]));
        const message = { set textContent(value) { confirmations.push(value); } };
        const progress = { innerHTML: '', focus() {} };
        lastDialog = {
          buttons, progress, open: false,
          setAttribute() {}, close() { this.open = false; }, remove() {}, showModal() { this.open = true; },
          addEventListener(name, listener) { this[name] = listener; },
          querySelector(key) { return key === '#soConfirmMessage' ? message : key === '.so-confirm-progress' ? progress : buttons[key] || {}; }
        };
        return lastDialog;
      }
    },
    AppAuth: { getContext: () => ({ activeDivisionId: 'division' }), getClient: () => ({}) },
    MasterDataStore: { initialize: () => refreshMaster() },
    StockOpnameService: {
      current: () => data,
      async read() { return data; },
      async targetCatalog() { return [{key:'m:destination',name:'Susu tujuan',unit:'ML'}]; },
      saveDraft(value) { if (storageFails) throw Error('Quota exceeded'); drafts[value.kind] = copy(value); letHolder.active = value.kind; },
      loadDraft: kind => { const value = drafts[kind || letHolder.active]; return value && copy(value); },
      clearDraft(kind) { if (clearDraftFails) throw Error('Storage unavailable'); if (kind) delete drafts[kind]; else for (const key of Object.keys(drafts)) delete drafts[key]; if (!kind || letHolder.active === kind) letHolder.active = Object.keys(drafts).at(-1) || null; },
      async write(action, input, request) {
        writes.push({ action, input: copy(input), request });
        await beforeWrite(input);
        if (writeFails) throw Error('Koneksi terputus');
      },
      async resetOpening(action, input, request) {
        writes.push({ action: 'opening_' + action, input: copy(input), request });
        const p = data.state.periods[0];
        if (action === 'reset') { p.opening = {}; p.status = 'opening_pending'; delete p.result; }
        else { p.opening = Object.fromEntries(Object.entries(input.counts).map(([key, value]) => [key, Number(value.qty)])); p.status = 'reopened'; }
      }
    }
  };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(fs.readFileSync('assets/js/stock-opname-ui.js', 'utf8'), w);
  return {
    ui: w.StockOpnameUI, data, writes, confirmations, toasts, page,
    pageRenders: () => pageRenders,
     enableExpenseParts() { partsEnabled=true; }, parts,
     enableReceiptParts() {
       const search = { value: '', results: { innerHTML: '' }, classList: { remove(name) { this.removed=name; } }, querySelector(selector) {return selector==='[data-so-receipt-search]'?this:selector==='[data-so-receipt-results]'?this.results:null;} };
       const meta = { nextElementSibling: {classList: {add() {}}, getBoundingClientRect() {}}, querySelector(selector) { return selector==='.so-receipt-search'?search:null; }, insertAdjacentHTML(position,html) { receiptParts.inserted.push({position,html}); } };
       receiptParts = { search, meta, inserted: [] };
       return receiptParts;
     },
    searchResults,
    draft: kind => { const value = drafts[kind || letHolder.active]; return value && copy(value); },
    seedDraft(value) { drafts[value.kind]=copy(value); letHolder.active=value.kind; },
    setExcel(value) { w.StockExcel = value; },
    async importFile(file) { await handlers.change({target:{dataset:{soExcelImport:''},files:[file],value:'file'}}); },
    confirm: value => allowConfirm = value,
    dialog: () => lastDialog,
    beforeWrite: callback => beforeWrite = callback,
    refreshMaster: callback => refreshMaster = callback,
    storageFails: value => storageFails = value,
    writeFails: value => writeFails = value,
    clearDraftFails: value => clearDraftFails = value,
    input(dataset, value) { handlers.input({ target: { dataset, value, parentElement: { querySelector: () => searchResults }, closest: selector => selector === '.so-receipt-search' ? searchContainer : null } }); },
    expenseSearchVisible() { return searchContainer.classList.contains('has-results'); },
    async click(name, dataset = {}) {
      handlers.click({ target: { closest: () => ({ dataset: { soAction: name, ...dataset } }) }, preventDefault() {} });
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

test('Stock Opname render keeps month navigation visible and does not use the legacy table-only class', () => {
  const t = runtime();
  const classes = new Set();
  t.page.classList = {
    add: value => classes.add(value),
    remove: value => classes.delete(value),
    contains: value => classes.has(value)
  };
  t.ui.render();
  assert.equal(classes.has('so-table-only'), false);
  assert.doesNotMatch(t.page.innerHTML, /so-table-only/);
  assert.match(t.page.innerHTML, /class="so-overview"/);
  assert.match(t.page.innerHTML, /class="so-month-nav"/);
  assert.match(t.page.innerHTML, /data-so-action="month-prev"/);
  assert.match(t.page.innerHTML, /data-so-action="month-next"/);
  assert.match(t.page.innerHTML, /class="so-layout-table"/);
  assert.doesNotMatch(contentsOfStockOpnameUi(), /so-table-only/);
});

test('active Stock Opname dashboard places period and transaction cards in one row', () => {
  const t = runtime();
  t.ui.render();
  const html = t.page.innerHTML;
  const rowStart = html.indexOf('<div class="so-dashboard-row">');
  const overviewStart = html.indexOf('<section class="so-overview"', rowStart);
  const overviewEnd = html.indexOf('</section>', overviewStart);
  const transactionStart = html.indexOf('<section class="so-panel so-transaction-actions"', overviewEnd);
  const transactionEnd = html.indexOf('</section>', transactionStart);
  assert.ok(rowStart >= 0, 'dashboard row wrapper should render');
  assert.ok(overviewStart > rowStart, 'period card should be inside dashboard row');
  assert.ok(overviewEnd > overviewStart, 'period card should close before transaction card');
  assert.ok(transactionStart > overviewEnd, 'transaction card should follow the period card');
  assert.ok(transactionEnd > transactionStart, 'transaction card should be inside dashboard row');
  const row = html.slice(rowStart, transactionEnd + '</section>'.length);
  assert.match(row, /class="so-overview"/);
  assert.match(html, /data-so-action="refresh"/);
  assert.doesNotMatch(html, /data-sd="open">Dashboard<\/button>/);
  assert.doesNotMatch(row, /Berjalan/);
  assert.match(row, /class="so-month-nav"/);
  assert.match(row, /class="so-month-name">November 2026<\/span>/);
  assert.match(row, /data-so-action="month-prev"/);
  assert.match(row, /data-so-action="month-next"/);
  assert.match(row, /class="so-panel so-transaction-actions"/);
  const iconByKind = {
    receipt: 'package-plus',
    expense: 'package-minus',
    production: 'cooking-pot',
    sales: 'receipt-text'
  };
  const labelByKind = {
    receipt: 'Barang Masuk',
    expense: 'Pengeluaran',
    production: 'Produksi WIP',
    sales: 'Sales'
  };
  for (const [kind, icon] of Object.entries(iconByKind)) {
    assert.match(row, new RegExp('data-so-kind="' + kind + '" class="so-transaction-button"'));
    assert.match(row, new RegExp('data-lucide="' + icon + '"'));
    assert.ok(row.includes('<span>' + labelByKind[kind] + '</span>'), labelByKind[kind] + ' label should remain');
  }
  assert.doesNotMatch(row, /Transaksi Stok|Pilih transaksi yang ingin dicatat\./);
});

test('Stock Opname period card gives secondary status, clear month controls, and soft action hover', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /#page-stock-opname \.so-period-copy \.so-period-status\s*\{[^}]*font:\s*500 13px\/1\.35/);
  assert.match(css, /#page-stock-opname \.so-period-copy \.so-month-name\s*\{[^}]*font:\s*700 20px/);
  assert.match(css, /#page-stock-opname \.so-overview \.so-month-nav > button\s*\{[^}]*box-shadow:/);
  assert.match(css, /#page-stock-opname \.so-overview \.so-actions > button\s*\{[^}]*box-shadow:/);
  assert.match(css, /#page-stock-opname \.so-overview \.so-actions > button:hover:not\(:disabled\)\s*\{[^}]*transform:\s*translateY\(-2px\) scale\(1\.01\)/);
  assert.match(css, /#page-stock-opname \.so-period-copy \.so-month-nav\s*\{[^}]*grid-template-columns:\s*42px minmax\(0, 1fr\) 42px/);
  assert.match(css, /#page-stock-opname \.so-period-copy \.so-month-name\s*\{[^}]*text-align:\s*center/);
  assert.match(css, /#page-stock-opname \.so-overview,\s*#page-stock-opname \.so-overview:is\([^)]*\)\s*\{[^}]*border-inline-start:\s*1px solid var\(--so-line\)/);
  assert.match(css, /#page-stock-opname \.so-overview \.so-month-nav > button\s*\{[^}]*color:\s*var\(--so-ink\)[^}]*border:\s*1px solid #d5d8e0[^}]*box-shadow:\s*0 4px 12px[^}]*font:\s*800 24px\/1/);
  assert.match(css, /#page-stock-opname \.so-transaction-actions \.so-actions > button:hover:not\(:disabled\)\s*\{[^}]*transform:\s*translateY\(-2px\) scale\(1\.01\)[^}]*box-shadow:\s*0 8px 17px/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?so-transaction-actions \.so-actions > button \{ transition: none/);
});

test('Barang Masuk cleans restored date values and defaults the received date to today', async () => {
  const t = runtime();
  t.seedDraft({ kind: 'receipt', end: '2026-11-19|', start: '2026-11-19|', counts: {}, receiptItems: [], note: '', touched: true });
  await t.ui.open('receipt');
  const simulatedToday = new Date(fixedNow);
  const expectedToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(simulatedToday);
  const expectedLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' }).format(simulatedToday);
  assert.equal(t.draft('receipt').end, expectedToday);
  assert.match(t.page.innerHTML, new RegExp(expectedLabel));
  assert.doesNotMatch(t.page.innerHTML, /Draft Barang Masuk dipulihkan/);
  assert.equal(t.page.innerHTML.includes('2026|'), false);
});

test('resuming a Barang Masuk edit draft keeps the original receipt date', async () => {
  const t = runtime();
  t.data.state.documents.push({id:'receipt-old',type:'receipt',edit_version:'v1'});
  t.seedDraft({ id: 'receipt-old', editVersion:'v1', kind: 'receipt', basePeriod: 'period', request: 'req', start: '2026-11-22', end: '2026-11-22', counts: { 'm:a': { qty: '2', unit: 'ML' } }, receiptItems: ['m:a'], mapping: {}, note: '', touched: true });
  await t.ui.open('receipt');
  assert.equal(t.draft('receipt').end, '2026-11-22');
  assert.equal(t.draft('receipt').start, '2026-11-22');
  assert.doesNotMatch(t.page.innerHTML, /Draft Barang Masuk dipulihkan/);
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].input.id, 'receipt-old');
  assert.equal(t.writes[0].input.edit_version, 'v1');
  assert.equal(t.writes[0].input.end, '2026-11-22');
  assert.equal(t.writes[0].input.start, '2026-11-22');
});

test('Stock Opname restores the laptop draft version after a phone saves, then allows a fresh edit after review', async () => {
  const phone=runtime('phone-save'), laptop=runtime('laptop-draft');
  const receipt={id:'receipt-original',type:'receipt',period_id:'period',edit_version:'v1',start:TEST_TODAY,end:TEST_TODAY,
    lines:[{key:'m:a',qty:'2',unit:'ML'}],postings:[{key:'m:a',name:'Susu',qty:2,unit:'ML'}]};
  phone.data.state.documents=[structuredClone(receipt)];
  laptop.data.state.documents=[structuredClone(receipt)];
  await phone.click('edit',{soId:receipt.id});
  await laptop.click('edit',{soId:receipt.id});
  laptop.input({soKey:'m:a',soProp:'qty'},'8');
  phone.input({soKey:'m:a',soProp:'qty'},'3');
  phone.beforeWrite(input=>{
    receipt.edit_version='phone-save';
    receipt.lines=input.lines;
    receipt.postings[0].qty=Number(input.lines[0].qty);
  });
  await phone.click('submit');
  assert.equal(phone.writes[0].input.edit_version,'v1');

  const reloadedLaptop=runtime('laptop-new-edit');
  reloadedLaptop.data.state.documents=[receipt];
  reloadedLaptop.seedDraft(laptop.draft('receipt'));
  await reloadedLaptop.click('restore');
  await reloadedLaptop.click('submit');
  assert.equal(reloadedLaptop.writes.length,0);
  assert.equal(reloadedLaptop.draft('receipt').editVersion,'v1');
  assert.equal(reloadedLaptop.draft('receipt').counts['m:a'].qty,'8');
  assert.match(reloadedLaptop.page.innerHTML,/Tinjau Transaksi Terbaru/);
  reloadedLaptop.confirm(false);
  await reloadedLaptop.click('review-edit');
  assert.match(reloadedLaptop.confirmations.at(-1),/Susu: 3 ML/);
  assert.equal(reloadedLaptop.draft('receipt').counts['m:a'].qty,'8');
  reloadedLaptop.confirm(true);
  await reloadedLaptop.click('review-edit');
  assert.equal(reloadedLaptop.draft('receipt').editVersion,'phone-save');
  assert.equal(reloadedLaptop.draft('receipt').counts['m:a'].qty,'3');
  assert.equal(reloadedLaptop.draft('receipt').request,'laptop-new-edit');
});

test('Legacy edit draft keeps its content and cannot save even when the transaction itself has no version yet', async () => {
  const t=runtime();
  t.data.state.documents=[{id:'wip',type:'production',start:TEST_TODAY,end:TEST_TODAY,lines:[{key:'w:a',qty:'2',unit:'ML'}]}];
  t.seedDraft({id:'wip',kind:'production',start:TEST_TODAY,end:TEST_TODAY,counts:{'w:a':{qty:'9'}},request:'legacy'});
  await t.click('restore');
  await t.click('submit');
  assert.equal(t.writes.length,0);
  assert.equal(t.draft().counts['w:a'].qty,'9');
  assert.equal(t.draft().editVersion,undefined);
  assert.match(t.page.innerHTML,/Versi awal draft ini tidak tersedia/);
  await t.click('review-edit');
  assert.equal(t.draft().editVersion,'0');
  assert.equal(t.draft().counts['w:a'].qty,'2');
});

test('Stock Opname accepts an unchanged document after another transaction changes and keeps the draft on server conflict', async () => {
  const t=runtime();
  t.data.state.documents=[{id:'tx1',type:'expense',edit_version:'v1',start:TEST_TODAY,end:TEST_TODAY,lines:[{key:'m:a',qty:'2',unit:'ML'}]}];
  await t.click('edit',{soId:'tx1'});
  t.data.state.documents.push({id:'tx2',type:'expense',edit_version:'v2',start:TEST_TODAY,end:TEST_TODAY});
  await t.click('refresh');
  t.input({soKey:'m:a',soProp:'qty'},'7');
  t.beforeWrite(()=>{throw Object.assign(Error('Tinjau transaksi terbaru sebelum melanjutkan edit.'),{code:'SO001'});});
  await t.click('submit');
  assert.equal(t.writes[0].input.edit_version,'v1');
  assert.equal(t.draft().counts['m:a'].qty,'7');
  assert.equal(t.draft().editVersion,'v1');
  assert.match(t.page.innerHTML,/Tinjau Transaksi Terbaru/);
});

test('Barang Masuk warns about identical normalized receipts but accepts distinct or confirmed physical deliveries', async () => {
  const t=runtime();
  t.data.catalog[0].units.push({unit:'L',factor:1000});
  t.data.state.documents=[
    {id:'receipt-12345678',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',qty:1000,unit:'ML'}]},
    {id:'receipt-void',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,void:true,postings:[{key:'m:a',qty:2000,unit:'ML'}]}
  ];
  await t.ui.open('receipt');
  await t.click('receipt-add',{soItemKey:'m:a'});
  await t.click('unit-option',{soKey:'m:a',soValue:'L'});
  t.input({soKey:'m:a',soProp:'qty'},'1');
  t.confirm(false);
  await t.click('submit');
  assert.match(t.confirmations.at(-1),/sudah tercatat.*#12345678/);
  assert.equal(t.writes.length,0);
  assert.equal(t.draft().counts['m:a'].qty,'1');
  t.confirm(true);
  await t.click('submit');
  assert.equal(t.writes.length,1);
  await t.ui.open('receipt');
  await t.click('receipt-add',{soItemKey:'m:a'});
  t.input({soKey:'m:a',soProp:'qty'},'2000');
  await t.click('submit');
  assert.doesNotMatch(t.confirmations.at(-1),/sudah tercatat/);
  assert.equal(t.writes.length,2);
});

test('receipt, expense, production, and sales forms render with visible in-app date controls', async () => {
  const t = runtime();
  for (const kind of ['receipt', 'expense', 'production', 'sales']) {
    await t.ui.open(kind);
    assert.match(t.page.innerHTML, kind==='receipt' ? /class="so-panel so-form so-receipt-reference-form"/ : /class="so-panel so-form"/, kind + ' form should render');
    assert.match(t.page.innerHTML, /data-so-action="pick-date"/, kind + ' should include a date picker button');
    assert.match(t.page.innerHTML, /data-so-field="end"/, kind + ' should include the transaction date');
    if (kind === 'sales') assert.match(t.page.innerHTML, /data-so-field="start"/, 'sales should include the start date');
  }
});

for (const [kind, key] of [['receipt', 'm:a'], ['production', 'w:a'], ['sales', 's:a']]) {
  test(kind + ' does not send an expense category', async () => {
    const t = runtime(); await t.ui.open(kind);
    if(kind==='receipt')await t.click('receipt-add',{soItemKey:key});
    t.input({ soKey: key, soProp: 'qty' }, '5');
    await t.click('submit');
    assert.equal(t.writes.length, 1);
    assert.equal(t.writes[0].input.category, null);
  });
}

test('switching forms retains each local draft and restores the selected form', async () => {
  const t = runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  await t.ui.open('receipt');
  assert.equal(t.draft('expense').counts['m:a'].qty, '9');
  await t.ui.open('expense');
  assert.equal(t.page.innerHTML.includes('value="9"'), true);
  assert.doesNotMatch(t.page.innerHTML, /Draft Pengeluaran dipulihkan/);
  t.confirm(true); await t.click('submit');
  assert.equal(t.writes[0].input.type, 'expense');
  assert.equal(t.writes[0].input.category, 'Waste');
  assert.equal(t.writes[0].input.lines[0].qty, '9');
});

test('switching blank forms does not ask to replace a draft', async () => {
  const t = runtime(); await t.ui.open('production');
  await t.ui.open('receipt');
  await t.click('cancel');
  await t.ui.open('sales');
  assert.equal(t.confirmations.length, 0);
  assert.equal(t.draft('production').kind, 'production');
  assert.equal(t.draft('receipt').kind, 'receipt');
  assert.equal(t.draft('sales').kind, 'sales');
});

test('entered zero is still protected when changing forms', async () => {
  const t = runtime(); await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '0');
  await t.ui.open('expense');
  assert.equal(t.draft('close').counts['m:a'].qty, '0');
  assert.equal(t.confirmations.length, 0);
});

test('reopened opname restores saved physical counts behind an empty local draft', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  await t.ui.open('close'); // Old blank draft saved before the period was reopened.
  p.status = 'reopened'; p.end = '2026-11-08';
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 0 }];
  await t.ui.open('expense');
  await t.ui.open('close');
  assert.equal(t.draft('close').counts['m:a'].qty, '5781');
  assert.equal(t.draft('close').counts['w:a'].qty, '0');
  assert.equal(t.draft('close').end, '2026-11-08');
  assert.doesNotMatch(t.page.innerHTML, /Draft Stock Opname dipulihkan/);
});

test('correction draft keeps edited counts and fills blank items from saved opname', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 200 }];
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '0');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '');
  await t.ui.open('expense');
  p.result.push({ key: 'm:b', unit: 'GR', physical: 15 });
  t.data.catalog.push({ key: 'm:b', name: 'Bahan B', unit: 'GR', units: [{ unit: 'GR', factor: 1 }] });
  await t.ui.open('close');
  assert.equal(t.draft('close').counts['m:a'].qty, '0');
  assert.equal(t.draft('close').counts['w:a'].qty, '200');
  assert.equal(t.draft('close').counts['m:b'].qty, '15');
});

test('refresh restores physical counts in an already open correction form and keeps today visible in history', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = TEST_TODAY;
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '42');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '');
  p.end = TEST_TODAY;
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 200 }];
  await t.click('refresh');
  assert.equal(t.draft('close').counts['m:a'].qty, '42');
  assert.equal(t.draft('close').counts['w:a'].qty, '200');
  assert.equal(t.draft('close').end, TEST_TODAY);
  assert.match(t.page.innerHTML, /23 November 2026/);
  assert.match(t.page.innerHTML, /value="200"/);
});

test('cancelled correction closes its old form and does not reuse its draft for the next period', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '5781');
  p.status = 'closed';
  t.data.state.periods.push({ id: 'next-period', start: '2026-11-08', status: 'active', opening: {} });
  await t.click('refresh');
  assert.equal(t.draft('close'), undefined);
  assert.match(t.page.innerHTML, /Koreksi opname sudah dibatalkan/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-panel so-form"/);
  await t.ui.open('close');
  assert.equal(t.draft('close').basePeriod, 'next-period');
  assert.equal(t.draft('close').counts['m:a'], undefined);
});

test('Pulihkan Draft also fills missing correction rows without losing edited values', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 200 }];
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '42');
  p.result.push({ key: 'm:b', unit: 'GR', physical: 15 });
  await t.click('restore');
  assert.equal(t.draft('close').counts['m:a'].qty, '42');
  assert.equal(t.draft('close').counts['m:b'].qty, '15');
});

test('changed date alone is protected as an unfinished draft', async () => {
  const t = runtime(); await t.ui.open('sales');
  t.input({ soField: 'start' }, '2026-10-20');
  await t.ui.open('receipt');
  assert.equal(t.draft('sales').start, '2026-10-20');
  assert.equal(t.confirmations.length, 0);
});

test('transaction dates and unit selections remain available outside the Stock Opname close panel', async () => {
  const t = runtime(); await t.ui.open('close');
  const closePanel = t.page.innerHTML.match(/<section class="so-panel so-form">[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(closePanel);
  assert.doesNotMatch(closePanel, /Tanggal|data-so-action="pick-date"/);
  await t.ui.open('receipt');
  await t.click('receipt-add', { soItemKey: 'm:a' });
  assert.match(t.page.innerHTML, /data-so-action="pick-date"/);
  assert.doesNotMatch(t.page.innerHTML, /data-so-action="pick-choice"/);
  assert.doesNotMatch(t.page.innerHTML, /type="date"/);
  assert.match(t.page.innerHTML, /<details class="so-unit-dropdown"/);
  await t.ui.open('expense');
  assert.match(t.page.innerHTML, /aria-label="Kategori pengeluaran"/);
  assert.match(t.page.innerHTML, /data-so-action="expense-category"/);
});

test('opname results show two compact rows and keep full movements expandable', async () => {
  const t = runtime();
  t.data.state.periods[0].end = TEST_TODAY;
  t.data.state.periods[0].result = [{ name: 'Apple Juice', unit: 'ML', opening: 2388, movements: { sales: -300, receipt: 6000 }, system: 8088, physical: 5781, variance: -2307, price: 47, variance_value: -108429 }];
  await t.ui.open('close');
  assert.match(t.page.innerHTML, /class="so-result-item"><summary><span class="so-result-top"/);
  assert.match(t.page.innerHTML, /class="so-result-bottom"><span>Sistem 8\.088 → Fisik 5\.781 ML<\/span><span>Selisih -2\.307 ML/);
  assert.match(t.page.innerHTML, /<dt>Stock Awal<\/dt>.*<dt>Sales<\/dt>.*<dt>Barang Masuk<\/dt>.*<dt>Harga \/ ML<\/dt>/);
});

test('total selisih rupiah nets gains and losses at the bottom of each result', async () => {
  const t = runtime();
  t.data.state.periods[0].end = TEST_TODAY;
  t.data.state.periods[0].result = [
    { name: 'Bahan A', unit: 'GR', movements: {}, system: 2, physical: 1, variance: -1, variance_value: -2705 },
    { name: 'Bahan B', unit: 'GR', movements: {}, system: 1, physical: 3, variance: 2, variance_value: 7680 },
    { name: 'Bahan C', unit: 'GR', movements: {}, system: 1, physical: 1, variance: 0, variance_value: 0 }
  ];
  await t.ui.open('close');
  assert.match(t.page.innerHTML, /<div class="so-result-total"><span>Total selisih rupiah<\/span><strong>Rp4\.975<\/strong><\/div>/);
  assert.ok(t.page.innerHTML.indexOf('Bahan C') < t.page.innerHTML.indexOf('so-result-total'));
});

test('main page hides global history and each active form shows only its own history', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.opening = { 'm:a': 100 };
  p.opening_catalog = [{ key: 'm:a', name: 'Susu', unit: 'ML' }];
  p.end = TEST_TODAY;
  p.result = [{ key: 'm:a', name: 'Susu', unit: 'ML', movements: {}, system: 90, physical: 88, variance: -2, variance_value: -20 }];
  t.data.state.documents = [
    { id: 'r', period_id: 'period', type: 'receipt', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: 'm:a', name: 'Susu', qty: 10, unit: 'ML' }] },
    { id: 's', period_id: 'period', type: 'sales', start: TEST_YESTERDAY, end: TEST_YESTERDAY, postings: [{ key: 's:a', name: 'Menu', qty: 20, unit: 'PCS' }] }
  ];
  t.ui.render();
  assert.doesNotMatch(t.page.innerHTML, /Riwayat /);
  assert.doesNotMatch(t.page.innerHTML, /so-history-tabs/);
  await t.ui.open('close');
  assert.match(t.page.innerHTML, /Riwayat Stock Opname/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat (?:Barang Masuk|Sales)/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-history-compact-details"/);
  await t.ui.open('receipt');
  await t.click('receipt-add',{soItemKey:'m:a'});
  t.input({ soKey: 'm:a', soProp: 'qty' }, '2');
  assert.match(t.page.innerHTML, /Riwayat Barang Masuk/);
  assert.match(t.page.innerHTML, /23 November 2026/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat Sales|22 November 2026/);
  assert.equal(t.draft('receipt').counts['m:a'].qty, '2');
  await t.ui.open('sales');
  assert.match(t.page.innerHTML, /Riwayat Sales/);
  assert.match(t.page.innerHTML, /Belum ada riwayat hari ini/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat Barang Masuk|22 November 2026/);
  await t.click('history-more');
  assert.match(t.page.innerHTML, /22 November 2026/);
  await t.ui.open('receipt');
  assert.match(t.page.innerHTML, /Riwayat Barang Masuk/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat Sales|22 November 2026/);
  assert.equal(t.draft('receipt').counts['m:a'].qty, '2');
});


test('Stock Opname history date groups open only for today by default', () => {
  const source = contentsOfStockOpnameUi();
  assert.match(source, /function historyDate\(date,entries,content,unit='transaksi',expanded=false\)/);
  assert.match(source, /date===today\(\)/);
  assert.doesNotMatch(source, /,'transaksi',index===0\)/);
});


test('Stock Opname histories for all six types default to today and keep older dates hidden', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.start = TEST_TODAY;
  p.end = TEST_TODAY;
  p.opening = { 'm:a': 100 };
  p.opening_catalog = [{ key: 'm:a', name: 'Susu', unit: 'ML' }];
  p.result = [{ key: 'm:a', name: 'Susu', unit: 'ML', movements: {}, system: 100, physical: 99, variance: -1, variance_value: -10 }];
  t.data.state.periods.unshift({
    id: 'previous-period', start: TEST_YESTERDAY, end: TEST_YESTERDAY, status: 'closed',
    opening: { 'm:a': 20 },
    opening_catalog: [{ key: 'm:a', name: 'Susu', unit: 'ML' }],
    result: [{ key: 'm:a', name: 'Susu', unit: 'ML', movements: {}, system: 20, physical: 18, variance: -2, variance_value: -20 }]
  });
  t.data.state.documents = [
    ...['receipt','expense','production','sales'].flatMap(kind => [
      { id: kind+'-today', period_id: 'period', type: kind, category: 'Waste', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: kind==='sales'?'s:a':kind==='production'?'w:a':'m:a', name: kind==='sales'?'Menu':kind==='production'?'WIP':'Susu', qty: kind==='expense'?-2:2, unit: 'ML' }] },
      { id: kind+'-older', period_id: 'period', type: kind, category: 'Waste', start: TEST_YESTERDAY, end: TEST_YESTERDAY, postings: [{ key: kind==='sales'?'s:a':kind==='production'?'w:a':'m:a', name: kind==='sales'?'Menu':kind==='production'?'WIP':'Susu', qty: kind==='expense'?-3:3, unit: 'ML' }] }
    ])
  ];
  for (const kind of ['receipt','expense','production','sales','initial','close']) {
    await t.ui.open(kind);
    assert.match(t.page.innerHTML, /23 November 2026/);
    assert.match(t.page.innerHTML, /class="so-history-date"><details open>/, kind+' today date should be open');
    assert.doesNotMatch(t.page.innerHTML, /22 November 2026/, kind+' older date should stay hidden');
  }
});

test('history shows an empty today state and reveals previous dates only after clicking', async () => {
  const t = runtime();
  t.data.state.documents = [{
    id: 'yesterday-receipt', period_id: 'period', type: 'receipt',
    start: TEST_YESTERDAY, end: TEST_YESTERDAY,
    postings: [{ key: 'm:a', name: 'Susu', qty: 5, unit: 'ML' }]
  }];
  await t.ui.open('receipt');
  assert.match(t.page.innerHTML, /Belum ada transaksi hari ini/);
  assert.doesNotMatch(t.page.innerHTML, /so-history-date/);
  assert.match(t.page.innerHTML, /Tampilkan tanggal sebelumnya/);
  await t.click('history-more');
  assert.match(t.page.innerHTML, /Belum ada transaksi hari ini/);
  assert.match(t.page.innerHTML, /<span>22 November 2026<\/span>/);
  assert.match(t.page.innerHTML, /class="so-history-date"><details>/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-history-date"><details open>/);
});

test('history is inline in the main form card without separate date cards', async () => {
  const source = contentsOfStockOpnameUi();
  const css = contentsOfStockOpnameStyles();
  const historyStart = css.indexOf('.so-history-head {');
  const historyEnd = css.indexOf('\n.so-result {', historyStart);
  assert.ok(historyStart >= 0 && historyEnd > historyStart);
  const historyBlock = css.slice(historyStart, historyEnd);
  assert.doesNotMatch(historyBlock, /!important/);
  assert.match(historyBlock, /\.so-history-panel\s*\{[^}]*border-top:\s*1px solid var\(--ui-line\)/s);
  assert.match(historyBlock, /\.so-history-date\s*\{[^}]*background:\s*transparent;/s);
  assert.match(historyBlock, /\.so-history-date\s*\{[^}]*box-shadow:\s*none;/s);
  assert.match(historyBlock, /\.so-history-date\s*\{[^}]*border:\s*0;/s);
  assert.match(historyBlock, /\.so-history-date:has\(> details\[open\]\)/);
  assert.match(source, /<section class="so-history-panel" id="soHistory">/);
  assert.doesNotMatch(source, /<section class="so-panel so-history-panel"/);
  assert.match(source, /historyHTML\(\).*<\/section>/);
  assert.doesNotMatch(source, /\$\{form\?historyHTML\(\):''\}/);
  assert.match(historyBlock, /\.so-history-category-chip/);
  assert.match(historyBlock, /\.so-history-transactions\s*\{[^}]*border-top:\s*1px solid var\(--ui-line\)/s);
  assert.match(historyBlock, /#page-stock-opname \.so-history-actions \.so-history-link\s*\{[^}]*background:\s*transparent;/s);
  assert.match(historyBlock, /#page-stock-opname \.so-history-actions \.so-history-link\s*\{[^}]*border:\s*0;/s);
  assert.match(historyBlock, /#page-stock-opname \.so-history-link::after/);
  assert.match(historyBlock, /#page-stock-opname \.so-history-link:hover::after/);
  assert.match(source, /so-date-material-row--actions/);
  assert.doesNotMatch(source, /class="so-history-transactions"/);
  assert.doesNotMatch(source, /class="so-history-transaction"/);
  assert.doesNotMatch(source, /Transaksi per bukti/);
  assert.match(source, /class="so-history-category-chip"/);
  assert.match(source, /Tampilkan tanggal sebelumnya/);
  assert.match(historyBlock, /\.so-history-date > details > summary\s*\{[^}]*font: 700 14px\/1\.4/);
  assert.match(historyBlock, /\.so-history \.so-date-material-row span\s*\{[^}]*font-size: 13px/);
  assert.match(historyBlock, /\.so-history \.so-opening-lines > div\s*\{[^}]*font-size: 13px/);
  assert.match(historyBlock, /\.so-history \.so-date-material-category h4\.so-history-category-chip\s*\{[^}]*font-size: 10px/);
});

test('history highlights expense outflows and consumed Sales ingredients in red', async () => {
  const t = runtime();
  t.data.state.documents = [
    { id: 'expense-out', period_id: 'period', type: 'expense', category: 'Waste', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: 'm:a', name: 'Susu', qty: -2, unit: 'ML' }] },
    {
      id: 'sales-consumption', period_id: 'period', type: 'sales', start: TEST_TODAY, end: TEST_TODAY,
      catalog_snapshot: {
        menus: [{ id: 'cola', nama_menu: 'Cola' }],
        menuRecipeLines: [{ menu_id: 'cola', component_type: 'material', item_id: 'a' }]
      },
      lines: [{ key: 's:cola', qty: 2 }],
      postings: [{ key: 'm:a', name: 'Susu', qty: -250, unit: 'ML' }]
    }
  ];
  await t.ui.open('expense');
  assert.match(t.page.innerHTML, /<strong class="is-negative">2 ML<\/strong>/);
  await t.ui.open('sales');
  assert.match(t.page.innerHTML, /Bahan terpakai/);
  assert.match(t.page.innerHTML, /<strong class="is-negative">250 ML<\/strong>/);
});

test('daily receipt history shows today first and loads older dates in order', async () => {
  const t = runtime();
  const receipt = (id, day, qty) => ({
    id, period_id: 'period', type: 'receipt', start: day, end: day,
    postings: [{ key: 'm:a', name: 'Susu', qty, unit: 'ML' }]
  });
  t.data.state.documents = [
    ...Array.from({ length: 12 }, (_, i) => receipt('today-' + i, TEST_TODAY, i + 1)),
    ...Array.from({ length: 10 }, (_, i) => receipt('older-' + i, dateOffset(i + 1), 1))
  ];
  await t.ui.open('receipt');
  const html = t.page.innerHTML;
  assert.equal((html.match(/class="so-history-date"/g) || []).length, 1);
  assert.match(html, /class="so-history-date"><details open>/);
  assert.match(html, /<span>23 November 2026<\/span>/);
  assert.match(html, /Susu<\/span><strong>78 ML/);
  assert.match(html, /so-date-material-row--actions/);
  assert.doesNotMatch(html, /so-history-transaction/);
  assert.doesNotMatch(html, /Transaksi per bukti/);
  assert.match(html, /data-so-action="void"/);
  assert.doesNotMatch(html, /<span>22 November 2026<\/span>/);
  assert.match(html, /Tampilkan tanggal sebelumnya/);
  assert.match(html, /data-so-action="history-more"/);
  await t.click('history-more');
  assert.equal((t.page.innerHTML.match(/class="so-history-date"/g) || []).length, 11);
  assert.equal((t.page.innerHTML.match(/class="so-history-date"><details open>/g) || []).length, 1);
  assert.match(t.page.innerHTML, /<span>22 November 2026<\/span>/);
  assert.match(t.page.innerHTML, /<span>13 November 2026<\/span>/);
  assert.doesNotMatch(t.page.innerHTML, /data-so-action="history-more"/);
});

test('resetting Stock Awal preserves transactions and requires complete manual input', async () => {
  const t = runtime(); t.data.state.periods[0].status = 'reopened';
  t.data.state.documents = [{ id: 'sale-1', period_id: 'period', type: 'sales', postings: [] }];
  await t.click('reset-opening');
  assert.equal(t.data.state.periods[0].status, 'opening_pending');
  assert.equal(t.data.state.documents.length, 1);
  await t.ui.open('initial');
  const history = t.page.innerHTML.match(/<section class="so-history-panel" id="soHistory">[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(history, /Belum ada riwayat hari ini/);
  assert.doesNotMatch(history, /1 November 2026/);
  assert.doesNotMatch(t.page.innerHTML, /data-so-key="m:a"[^>]*value="[1-9]/);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '0');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '5');
  await t.click('submit');
  assert.equal(t.writes.at(-1).action, 'opening_confirm');
  assert.equal(t.writes.at(-1).input.counts['m:a'].qty, '0');
  assert.equal(t.data.state.documents.length, 1);
});

test('an old device draft cannot refill Stock Awal after an external reset', async () => {
  const t = runtime(); const p = t.data.state.periods[0];
  p.status = 'opening_pending'; p.opening_reset_at = 'reset-1';
  await t.ui.open('initial'); t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  assert.equal(t.draft('initial').counts['m:a'].qty, '9');
  p.opening_reset_at = 'reset-2'; t.ui.render();
  assert.equal(t.draft('initial'), undefined);
  await t.ui.open('initial');
  assert.doesNotMatch(t.page.innerHTML, /data-so-key="m:a"[^>]*value="9"/);
  assert.equal(t.draft('initial').resetMarker, 'reset-2');
});

test('storage failure keeps the form open and never claims a draft was saved', async () => {
  const t = runtime(); await t.ui.open('expense'); t.storageFails(true);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  await t.click('draft');
  assert.match(t.page.innerHTML, /Penyimpanan perangkat penuh/);
  assert.doesNotMatch(t.page.innerHTML, /Draft tersimpan di perangkat\./);
  await t.click('cancel');
  assert.match(t.page.innerHTML, /data-so-action="submit"/);
  t.storageFails(false); await t.click('draft');
  assert.equal(t.draft().counts['m:a'].qty, '9');
});

test('Move with no active destination never submits a one-sided expense', async () => {
  const t = runtime(); await t.ui.open('expense');
  t.input({ soField: 'category' }, 'Move');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  await t.click('submit');
  assert.equal(t.writes.length, 0);
  assert.match(t.page.innerHTML, /tujuan Move/);
  assert.equal(t.draft().counts['m:a'].qty, '9');
});

test('failed transaction keeps its draft and reuses the same request on retry', async () => {
  const t = runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9'); t.writeFails(true);
  await t.click('submit');
  assert.equal(t.draft().counts['m:a'].qty, '9');
  assert.match(t.page.innerHTML, /Koneksi terputus/);
  t.writeFails(false); await t.click('submit');
  assert.equal(t.writes[0].request, t.writes[1].request);
  assert.deepEqual(t.writes[0].input, t.writes[1].input);
  assert.equal(t.draft('expense'), undefined);
});

test('restored WIP draft defaults to today, retains quantities, and still blocks a closed month date', async () => {
  const t=runtime();
  t.data.state.periods[0].start='2026-10-01';
  t.data.state.periods[0].status='closed';
  t.data.state.periods.push({id:'november',start:'2026-11-01',status:'active',opening:{}});
  t.seedDraft({kind:'production',start:'2026-10-23',end:'2026-10-23',counts:{'w:a':{qty:'1'}},basePeriod:'period',touched:true});
  await t.ui.open('production');
  assert.equal(t.draft('production').end,TEST_TODAY);
  assert.equal(t.draft('production').counts['w:a'].qty,'1');
  assert.doesNotMatch(t.page.innerHTML,/Draft Produksi WIP dipulihkan/);
  t.input({soField:'end'},'2026-10-23');
  t.ui.render();
  assert.match(t.page.innerHTML,/Tanggal 23 Oktober 2026 berada di bulan yang sudah ditutup/);
  await t.click('submit');
  assert.equal(t.writes.length,0);
  assert.equal(t.draft('production').counts['w:a'].qty,'1');
  assert.match(t.toasts.at(-1),/bulan yang sudah ditutup/);
  t.input({soField:'end'},TEST_TODAY);
  await t.click('submit');
  assert.equal(t.writes.length,1);
  assert.equal(t.writes[0].input.end,TEST_TODAY);
});

test('editing an existing WIP production retains its recorded date', async () => {
  const t=runtime();
  t.data.state.documents.push({id:'production-old',type:'production',edit_version:'v1'});
  t.seedDraft({id:'production-old',editVersion:'v1',kind:'production',start:'2026-11-22',end:'2026-11-22',counts:{'w:a':{qty:'1'}},basePeriod:'period',touched:true});
  await t.ui.open('production');
  assert.equal(t.draft('production').end,'2026-11-22');
  await t.click('submit');
  assert.equal(t.writes[0].input.end,'2026-11-22');
});

test('Stock Opname close form removes its duplicate ledger and date control', async () => {
  const t = runtime();
  await t.ui.open('close');
  const html = t.page.innerHTML;
  const panel = html.match(/<section class="so-panel so-form">[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(panel, 'Stock Opname panel should remain visible');
  assert.doesNotMatch(panel, /so-count-ledger|data-so-key=|data-so-prop=/);
  assert.doesNotMatch(panel, /Tanggal|data-so-action="pick-date"/);
  assert.match(panel, /Isi jumlah fisik pada kolom STOK FISIK di tabel bawah/);
  assert.match(panel, /Unduh Template Kosong/);
  assert.match(panel, /Impor Excel/);
  assert.match(panel, /Simpan Draft/);
  assert.match(panel, /Tutup Form/);
  assert.match(panel, /Konfirmasi/);
  assert.match(html, /class="so-layout-table"/);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '1.5');
  assert.equal(t.draft('close').counts['m:a'].qty, '1.5');
  assert.match(html, /class="so-table-header-pill">STOK SISTEM<\/span>/);
});

test('Stock Opname close exposes a single physical count surface in the month table', async () => {
  const t = runtime();
  await t.ui.open('close');
  const html = t.page.innerHTML;
  const panel = html.match(/<section class="so-panel so-form">[\s\S]*?<\/section>/)?.[0] || '';
  const table = html.match(/<section class="so-layout-table"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(panel, 'Stock Opname form should be present');
  assert.ok(table, 'month table should be present');
  assert.match(panel, /href="#soCountTable"/);
  assert.match(table, /id="soCountTable" tabindex="-1"/);
  assert.match(table, /href="#soCountConfirm"/);
  assert.match(panel, /<button\b[^>]*id="soCountConfirm"[^>]*>Konfirmasi<\/button>/);
  assert.doesNotMatch(panel, /<table\b|data-so-prop="qty"|data-so-key=/);
  assert.match(table, /class="so-physical-input"[^>]*data-so-key="m:a"/);
  assert.match(table, /class="so-physical-input"[^>]*data-so-key="w:a"/);
  assert.equal((html.match(/class="so-physical-input"/g) || []).length, 2);
});

test('Stock Awal keeps its own count ledger and conversion controls', async () => {
  const t = runtime();
  t.data.state.periods[0].status = 'opening_pending';
  t.data.state.periods[0].opening_reset_at = 'reset-1';
  await t.ui.open('initial');
  const panel = t.page.innerHTML.match(/<section class="so-panel so-form">[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(panel);
  assert.match(panel, /so-count-ledger/);
  assert.match(panel, /Konversi fisik/);
  assert.match(panel, /data-so-action="pick-date"/);
});

test('missing recipe disables its input and offers master-data navigation', async () => {
  const t = runtime(); t.data.catalog[1].error = 'Resep WIP belum lengkap';
  await t.ui.open('production');
  assert.match(t.page.innerHTML, /Resep WIP belum lengkap/);
  assert.match(t.page.innerHTML, /aria-label="Produksi WIP WIP" value="" disabled/);
  assert.match(t.page.innerHTML, /data-so-page="wips"/);
});

test('Barang Masuk places search beside date and shows quantity, unit and invoice only after selection',async()=>{
 const t=runtime();
 t.seedDraft({kind:'receipt',request:'legacy',end:TEST_TODAY,counts:{},receiptItems:[],note:'INV-2026-001'});
 await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/Catat Barang Masuk/);
 assert.match(t.page.innerHTML,/<label class="flt-label" for="soReceiptSearch">Cari nama barang\.\.\.<\/label>/);
 assert.match(t.page.innerHTML,/Cari nama barang/);
 assert.match(t.page.innerHTML,/Tanggal diterima/);
 assert.match(t.page.innerHTML,/class="so-receipt-meta"><label[^>]*>[\s\S]*?Tanggal diterima[\s\S]*?<\/label><div class="so-receipt-reference-field so-receipt-search"/);
 assert.doesNotMatch(t.page.innerHTML,/class="so-receipt-extra-item"|data-so-prop="qty"|data-so-prop="invoice_total"/);
 assert.doesNotMatch(t.page.innerHTML,/Catatan \/ nomor invoice|data-so-field="note"/);
 assert.match(t.page.innerHTML,/Tutup Form/);
 assert.match(t.page.innerHTML,/Simpan Barang Masuk/);
 assert.doesNotMatch(t.page.innerHTML,/Simpan Draft/);
 t.input({soReceiptSearch:''},'su');
 assert.match(t.searchResults.innerHTML,/Susu/);
 assert.doesNotMatch(t.page.innerHTML,/class="so-receipt-extra-item"/);
 await t.click('receipt-add',{soItemKey:'m:a'});
 assert.match(t.page.innerHTML,/<strong>Susu<\/strong>/);
 assert.match(t.page.innerHTML,/data-so-prop="qty" aria-label="Jumlah Barang Masuk Susu"/);
 assert.match(t.page.innerHTML,/aria-label="Satuan dasar Susu"/);
 assert.match(t.page.innerHTML,/class="so-receipt-details-grid"/);
 assert.match(t.page.innerHTML,/class="so-receipt-quantity-unit-grid"/);
 assert.match(t.page.innerHTML,/data-so-prop="invoice_total"/);
 t.input({soKey:'m:a',soProp:'qty'},'3');
 t.input({soKey:'m:a',soProp:'invoice_total'},'25000');
 t.input({soReceiptSearch:''},'gu');
 assert.equal(t.draft('receipt').counts['m:a'].invoice_total,'25000');
 assert.equal(t.draft('receipt').counts['m:a'].qty,'3');
 assert.equal(t.draft('receipt').note,'INV-2026-001');
 await t.click('submit');
 assert.equal(t.writes.at(-1).input.lines.length,1);
 assert.equal(t.writes.at(-1).input.lines[0].qty,'3');
 assert.equal(t.writes.at(-1).input.lines[0].unit,'ML');
 assert.equal(t.writes.at(-1).input.lines[0].invoice_total,'25000');
 assert.equal(t.writes.at(-1).input.lines[0].note,'INV-2026-001');
});

test('Barang Masuk preserves selected entries and invoice values in draft and edit',async()=>{
 const t=runtime();
 await t.ui.open('receipt');await t.click('receipt-add',{soItemKey:'m:a'});
 t.input({soKey:'m:a',soProp:'qty'},'3');
 t.input({soKey:'m:a',soProp:'invoice_total'},'25000');
 await t.ui.open('expense');await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/value="25000"/);
 assert.deepEqual(t.draft('receipt').receiptItems,['m:a']);
 await t.click('submit');
 assert.equal(t.writes.at(-1).input.lines.length,1);
 assert.equal(t.writes.at(-1).input.lines[0].invoice_total,'25000');
});

test('Barang Masuk removes an item from its local draft and avoids sending it',async()=>{
 const t=runtime();await t.ui.open('receipt');
 await t.click('receipt-add',{soItemKey:'m:a'});
 t.input({soKey:'m:a',soProp:'qty'},'4');
 await t.click('receipt-remove',{soItemKey:'m:a'});
 assert.equal(t.draft('receipt').counts['m:a'],undefined);
 assert.equal(t.draft('receipt').receiptItems.length,0);
 assert.doesNotMatch(t.page.innerHTML,/class="so-receipt-extra-item"|data-so-prop="qty"|data-so-prop="invoice_total"/);
 await t.click('submit');
 assert.equal(t.writes.length,0);
});

test('daily expense history groups materials by category without original transaction controls',async()=>{
 const t=runtime();
 t.data.state.documents=[
  {id:'e1',period_id:'period',type:'expense',category:'Kalibrasi',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-2,unit:'ML'}]},
  {id:'e2',period_id:'period',type:'expense',category:'Lainnya',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-3,unit:'ML'},{key:'m:b',name:'Gula',qty:-100,unit:'GR'}]},
  {id:'e3',period_id:'period',type:'expense',category:'QC',void:true,start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-99,unit:'ML'}]}
 ];
 await t.ui.open('expense');
 const html=t.page.innerHTML;
 assert.match(html,/23 November 2026/);
 assert.equal((html.match(/class="so-date-material-row(?: so-date-material-row--actions)?"/g)||[]).length,3);
 assert.match(html,/Susu<\/span><strong class="is-negative">2 ML/);
 assert.match(html,/Susu<\/span><strong class="is-negative">3 ML/);
 assert.doesNotMatch(html,/Susu<\/span><strong>5 ML/);
 assert.match(html,/<h4 class="so-history-category-chip">Kalibrasi<\/h4>/);
 assert.match(html,/<h4 class="so-history-category-chip">Lainnya<\/h4>/);
 assert.match(html,/Gula<\/span><strong class="is-negative">100 GR/);
 assert.match(html,/data-so-action="void"/);
 assert.doesNotMatch(html,/<h4 class="so-history-category-chip">QC<\/h4>/);
});

test('daily receipt history totals repeated materials without original records',async()=>{
 const t=runtime();
 t.data.state.documents=[
  {id:'r1',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:100,unit:'ML'}]},
  {id:'r2',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:50,unit:'ML'},{key:'m:b',name:'Gula',qty:20,unit:'GR'}]}
 ];
 await t.ui.open('receipt');
 const html=t.page.innerHTML;
 assert.match(html,/23 November 2026/);
 assert.equal((html.match(/class="so-date-material-row(?: so-date-material-row--actions)?"/g)||[]).length,2);
 assert.match(html,/Susu<\/span><strong>150 ML/);
 assert.match(html,/Gula<\/span><strong>20 GR/);
 assert.equal((html.match(/class="so-date-material-row so-date-material-row--actions"/g)||[]).length,2);
 assert.match(html,/data-so-action="void"/);
 assert.doesNotMatch(html,/so-history-transactions/);
});



test('multi-item receipt shows its transaction actions beside each related material row',async()=>{
 const t=runtime();
 t.data.state.documents=[{id:'receipt-multi',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[
  {key:'m:a',name:'Susu',qty:10,unit:'ML'},
  {key:'m:b',name:'Gula',qty:20,unit:'GR'}
 ]}];
 await t.ui.open('receipt');
 const html=t.page.innerHTML;
 assert.equal((html.match(/class="so-date-material-row so-date-material-row--actions"/g)||[]).length,2);
 assert.equal((html.match(/data-so-action="void" data-so-id="receipt-multi"/g)||[]).length,2);
 await t.click('void',{soId:'receipt-multi'});
 assert.equal(t.writes.at(-1).action,'void');
 assert.equal(t.writes.at(-1).input.id,'receipt-multi');
});

test('grouped Barang Masuk history exposes per-transaction cancellation and updates stock',async()=>{
 const t=runtime();
 t.data.state.documents=[{id:'receipt-1',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:10,unit:'ML'}]}];
 await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/data-so-action="void" data-so-id="receipt-1"/);
 await t.click('void',{soId:'receipt-1'});
 assert.equal(t.writes.at(-1).action,'void');
 assert.equal(t.writes.at(-1).input.id,'receipt-1');
});

test('selecting a receipt item expands only its card without replacing the form or prior amounts', async () => {
 const t=runtime();
 t.data.catalog.push({key:'m:b',name:'Gula',unit:'GR',units:[{unit:'GR',factor:1}]});
 await t.ui.open('receipt');
 const parts=t.enableReceiptParts(),renders=t.pageRenders();
 await t.click('receipt-add',{soItemKey:'m:a'});
 assert.equal(t.pageRenders(),renders);
 assert.equal(parts.inserted[0].position,'afterend');
 assert.match(parts.inserted[0].html,/class="so-receipt-reveal"/);
 assert.match(parts.inserted[0].html,/<strong>Susu<\/strong>/);
 t.input({soKey:'m:a',soProp:'qty'},'3');
 t.input({soKey:'m:a',soProp:'invoice_total'},'25000');
 await t.click('receipt-add',{soItemKey:'m:b'});
 assert.equal(t.pageRenders(),renders);
 assert.match(parts.inserted[1].html,/<strong>Gula<\/strong>/);
 assert.equal(t.draft('receipt').counts['m:a'].invoice_total,'25000');
 assert.deepEqual(t.draft('receipt').receiptItems,['m:b','m:a']);
 const css=contentsOfStockOpnameStyles();
 assert.match(css,/\.so-receipt-reveal \{[^}]*grid-template-rows: 0fr;[^}]*transition: grid-template-rows \.22s/);
 assert.match(css,/\.so-receipt-reveal\.is-visible \{[^}]*grid-template-rows: 1fr/);
 assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*#page-stock-opname \.so-receipt-reveal \{ transition: none; \}/);
});

test('closed Barang Masuk history keeps receipt details without edit or cancel actions',async()=>{
 const t=runtime();
 t.data.state.periods[0].status='closed';
 t.data.state.documents=[{
  id:'receipt-12345678',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,
  created_at:'2026-11-23T03:30:00Z',
  lines:[{key:'m:a',qty:'100',unit:'ML',invoice_total:'25000',note:'INV-123'}],
  postings:[{key:'m:a',name:'Susu',qty:100,unit:'ML'}]
 }];
 await t.ui.open('receipt');
 const history=t.page.innerHTML.match(/<section class="so-history-panel"[\s\S]*?<\/section>/)?.[0]||'';
 assert.match(history,/INV-123/);
 assert.match(history,/Rp25\.000/);
 assert.match(history,/No\. 12345678/);
 assert.doesNotMatch(history,/data-so-action="(?:edit|void)"/);
});

test('editable history exposes text-only Edit and Batalkan actions on every active-month transaction',async()=>{
 const t=runtime();
 t.data.state.periods[0].legacy_period_ids=['legacy-november'];
 t.data.state.documents=[
  {id:'receipt-legacy',period_id:'legacy-november',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:10,unit:'ML'}]},
  {id:'receipt-current',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:b',name:'Gula',qty:20,unit:'GR'}]}
 ];
 await t.ui.open('receipt');
 const html=t.page.innerHTML;
 assert.equal((html.match(/class="so-history-link"/g)||[]).length,4);
 assert.match(html,/class="so-history-link" data-so-action="edit" data-so-id="receipt-legacy"/);
 assert.match(html,/class="so-history-link" data-so-action="void" data-so-id="receipt-legacy"/);
 assert.match(html,/class="so-history-link" data-so-action="edit" data-so-id="receipt-current"/);
 assert.match(html,/class="so-history-link" data-so-action="void" data-so-id="receipt-current"/);
 await t.click('edit',{soId:'receipt-legacy'});
 assert.equal(t.draft('receipt').id,'receipt-legacy');
});

test('daily expense history distinguishes inward adjustments from outward expenses',async()=>{
 const t=runtime();
 t.data.state.documents=[
 {id:'e1',period_id:'period',type:'expense',category:'Waste',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-5,unit:'ML'}]},
 {id:'m1',period_id:'period',type:'move_in',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:3,unit:'ML'}]}
 ];
 await t.ui.open('expense');
 assert.match(t.page.innerHTML,/Susu<\/span><strong class="is-negative">5 ML/);
 assert.match(t.page.innerHTML,/Masuk \/ penyesuaian/);
 assert.match(t.page.innerHTML,/3 ML/);
});

test('expense material totals remain separated by category, including repeated material',async()=>{
 const t=runtime();
 t.data.state.documents=[
 {id:'a',period_id:'period',type:'expense',category:'Waste',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-2,unit:'ML'}]},
 {id:'b',period_id:'period',type:'expense',category:'Waste',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-4,unit:'ML'}]},
 {id:'c',period_id:'period',type:'expense',category:'QC',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:-5,unit:'ML'}]}
 ];
 await t.ui.open('expense');
 const html=t.page.innerHTML;
 assert.match(html,/<h4 class="so-history-category-chip">QC<\/h4>/);
 assert.match(html,/<h4 class="so-history-category-chip">Waste<\/h4>/);
 assert.match(html,/Susu<\/span><strong class="is-negative">6 ML/);
 assert.match(html,/Susu<\/span><strong class="is-negative">5 ML/);
 assert.equal((html.match(/class="so-date-material-row(?: so-date-material-row--actions)?"/g)||[]).length,2);
});


test('Barang Masuk dropdown preserves quantity and submits selected unit', async () => {
  const t = runtime();
  t.data.catalog[0].units = [{unit:'ML',factor:1},{unit:'LITER',factor:1000}];
  await t.ui.open('receipt');
  await t.click('receipt-add',{soItemKey:'m:a'});
  assert.match(t.page.innerHTML, /<details class="so-unit-dropdown" data-so-unit-key="m:a">/);
  assert.doesNotMatch(t.page.innerHTML, /data-so-title="Pilih satuan"/);
  assert.match(t.page.innerHTML, /data-so-value="ML" aria-pressed="true"/);
  t.input({soKey:'m:a',soProp:'qty'},'2');
  await t.click('unit-option',{soKey:'m:a',soValue:'LITER'});
  assert.equal(t.draft('receipt').counts['m:a'].qty,'2');
  assert.equal(t.draft('receipt').counts['m:a'].unit,'LITER');
  assert.match(t.page.innerHTML, /data-so-value="LITER" aria-pressed="true"/);
  await t.click('submit');
  assert.equal(t.writes.at(-1).input.lines[0].unit,'LITER');
});

test('Excel import replaces draft only after approval and never writes a transaction', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'2');
  t.setExcel({readFile:async()=>({'s:a':{qty:'9'}})});
  t.confirm(false); await t.importFile({});
  assert.equal(t.draft('sales').counts['s:a'].qty,'2');
  t.confirm(true); await t.importFile({});
  assert.equal(t.draft('sales').counts['s:a'].qty,'9');
  assert.equal(t.writes.length,0);
});

test('Excel import preserves existing draft if validation or storage fails', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'2');
  t.setExcel({readFile:async()=>{throw Error('File tidak cocok');}});
  await t.importFile({}); assert.equal(t.draft('sales').counts['s:a'].qty,'2');
  t.setExcel({readFile:async()=>({'s:a':{qty:'9'}})});
  t.storageFails(true); await t.importFile({});
  assert.equal(t.draft('sales').counts['s:a'].qty,'2');
  assert.equal(t.writes.length,0);
});

test('Stock Opname notifies when Excel is ready, imported, rejected, and saved', async () => {
  const t = runtime();
  const p = t.data.state.periods[0];
  p.end = TEST_TODAY;
  p.result = [{ key: 'm:a', name: 'Susu', unit: 'ML', physical: 1 }];
  await t.ui.open('close');
  t.setExcel({
    exportFile: async () => {},
    readFile: async () => ({ 'm:a': { qty: '9', unit: 'ML' }, 'w:a': { qty: '0', unit: 'ML' } })
  });
  await t.click('excel-form');
  await t.click('excel-close', { soId: p.id });
  await t.importFile({});
  assert.deepEqual(t.toasts, ['Template Excel siap diunduh.', 'Hasil Excel siap diunduh.', '2 jumlah masuk ke draft.']);
  assert.equal(t.writes.length, 0);
  t.setExcel({ exportFile: async () => { throw Error('Download ditolak.'); } });
  await t.click('excel-form');
  assert.match(t.toasts.at(-1), /Unduh Excel gagal\. Download ditolak\./);
  t.setExcel({ readFile: async () => { throw Error('Rumus tidak didukung.'); } });
  await t.importFile({});
  assert.match(t.page.innerHTML, /Rumus tidak didukung\./);
  assert.match(t.toasts.at(-1), /Impor Excel gagal/);
  assert.equal(t.draft('close').counts['m:a'].qty, '9');
  t.writeFails(true);
  await t.click('submit');
  assert.match(t.toasts.at(-1), /Gagal menyimpan/);
  assert.equal(t.draft('close').counts['m:a'].qty, '9');
  t.writeFails(false);
  await t.click('submit');
  assert.equal(t.toasts.at(-1), 'Stock Opname selesai dan tersimpan.');
});

test('Stock Opname confirms saves for each transaction form', async () => {
  const cases = [
    ['receipt', 'm:a', 'Barang Masuk'],
    ['expense', 'm:a', 'Pengeluaran'],
    ['production', 'w:a', 'Produksi WIP'],
    ['sales', 's:a', 'Sales']
  ];
  for (const [kind, key, label] of cases) {
    const t = runtime();
    await t.ui.open(kind);
    if (kind === 'receipt') await t.click('receipt-add', { soItemKey: key });
    if (kind === 'expense') await t.click('expense-add', { soItemKey: key });
    t.input({ soKey: key, soProp: 'qty' }, '2');
    const renders = t.pageRenders();
    await t.click('submit');
    assert.equal(t.writes.length, 1, kind + ' should reach the save RPC');
    assert.equal(t.toasts.at(-1), label + ' berhasil disimpan.');
    assert.equal(t.pageRenders(), renders + 1);
  }

  const initial = runtime();
  initial.data.state.periods = [];
  await initial.ui.open('initial');
  initial.input({ soKey: 'm:a', soProp: 'qty' }, '1');
  initial.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  await initial.click('submit');
  assert.equal(initial.toasts.at(-1), 'Stock Awal berhasil disimpan.');

  const move = runtime();
  await move.ui.open('expense');
  await move.click('expense-category', { soValue: 'Move' });
  await move.click('expense-add', { soItemKey: 'm:a' });
  move.input({ soField: 'target' }, 'destination');
  move.input({ soKey: 'm:a', soProp: 'qty' }, '2');
  await move.click('submit');
  assert.equal(move.toasts.at(-1), 'Move berhasil disimpan.');
});

test('A delayed save keeps progress visible and blocks dismissal and duplicate submits', async () => {
  const t = runtime();
  let release;
  const delayedWrite = new Promise(resolve => { release = resolve; });
  t.beforeWrite(() => delayedWrite);
  t.writeFails(true);
  await t.ui.open('production');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '2');
  t.confirm(false);
  await t.click('submit');
  assert.equal(t.writes.length, 0);
  t.confirm(true);

  await t.click('submit');
  const dialog = t.dialog();
  assert.equal(dialog.open, true);
  assert.match(dialog.progress.innerHTML, /guest-action-spinner.*Sedang menyimpan/);
  assert.equal(dialog.buttons['[data-so-accept]'].disabled, true);
  assert.equal(dialog.buttons['[data-so-decline]'].disabled, true);
  dialog.cancel({ preventDefault() {} });
  dialog.click({ target: dialog });
  dialog.buttons['[data-so-accept]'].click();
  await t.click('submit');
  assert.equal(dialog.open, true);
  assert.equal(t.writes.length, 1);
  assert.equal(t.toasts.length, 0);

  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dialog.open, false);
  assert.match(t.toasts.at(-1), /Gagal menyimpan transaksi/);
  assert.equal(t.draft('production').counts['w:a'].qty, '2');
  t.writeFails(false);
  await t.click('submit');
  assert.equal(t.writes[1].request, t.writes[0].request);
  assert.equal(t.toasts.at(-1), 'Produksi WIP berhasil disimpan.');
});

test('Sales overlap only retries after a second confirmation with its own progress', async () => {
  const t = runtime();
  let release;
  const retry = new Promise(resolve => { release = resolve; });
  t.beforeWrite(async input => {
    if (!input.confirm_overlap) throw Error('SALES_OVERLAP');
    return retry;
  });
  await t.ui.open('sales');
  t.input({ soKey: 's:a', soProp: 'qty' }, '2');
  await t.click('submit');
  assert.equal(t.confirmations.length, 2);
  assert.match(t.confirmations[1], /Rentang Sales bertumpuk/);
  assert.equal(t.writes.length, 2);
  assert.equal(t.writes[1].request, t.writes[0].request);
  assert.match(t.dialog().progress.innerHTML, /Sedang menyimpan/);
  assert.equal(t.dialog().open, true);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(t.dialog().open, false);
  assert.equal(t.toasts.at(-1), 'Sales berhasil disimpan.');
});

test('Barang Masuk refreshes Master Barang only when the server may update prices', async () => {
  for (const mode of ['quantity', 'invoice', 'prior invoice', 'voided invoice', 'edit']) {
    const t = runtime();
    const previous = {
      id: 'receipt', type: 'receipt', period_id: 'period', start: TEST_TODAY, end: TEST_TODAY,
      lines: [{ key: 'm:a', qty: '1', unit: 'ML', invoice_total: mode === 'edit' ? '' : '5000' }],
      postings: [{ key: 'm:a', qty: 1, unit: 'ML' }], void: mode === 'voided invoice'
    };
    if (['prior invoice', 'voided invoice', 'edit'].includes(mode)) t.data.state.documents = [previous];
    let release;
    const refresh = new Promise(resolve => { release = resolve; });
    let refreshes = 0;
    t.refreshMaster(() => { refreshes++; return refresh; });
    await t.ui.open('receipt', mode === 'edit' ? previous.id : undefined);
    if (mode !== 'edit') await t.click('receipt-add', { soItemKey: 'm:a' });
    t.input({ soKey: 'm:a', soProp: 'qty' }, '2');
    if (mode === 'invoice') t.input({ soKey: 'm:a', soProp: 'invoice_total' }, '0');
    await t.click('submit');
    assert.equal(t.writes.length, 1, mode);
    const needsRefresh = ['invoice', 'prior invoice', 'edit'].includes(mode);
    assert.equal(refreshes, Number(needsRefresh), mode);
    if (needsRefresh) {
      assert.equal(t.dialog().open, true);
      assert.match(t.dialog().progress.innerHTML, /Transaksi tersimpan.*Memperbarui Master Barang/);
    }
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(t.dialog().open, false);
    assert.match(t.toasts.at(-1), /Barang Masuk berhasil/);
  }
});

test('Stock Opname confirms cancellation, Move adjustment, and period actions', async () => {
  const t = runtime();
  const doc = { id: 'receipt-1', type: 'receipt', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: 'm:a', name: 'Susu', qty: 2, unit: 'ML' }] };
  t.data.state.documents.push(doc);
  await t.click('void', { soId: doc.id });
  assert.match(t.toasts.at(-1), /Transaksi .* dibatalkan\./);

  t.writeFails(true);
  await t.click('void', { soId: doc.id });
  assert.match(t.toasts.at(-1), /Pembatalan transaksi gagal\. Koneksi terputus/);
  t.writeFails(false);

  const move = { id: 'move-1', type: 'expense', category: 'Move', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: 'm:a', name: 'Susu', qty: -2, unit: 'ML' }] };
  t.data.state.documents.push(move);
  await t.click('adjust', { soId: move.id });
  assert.equal(t.toasts.at(-1), 'Penyesuaian Move tersimpan. Buat Move baru jika diperlukan.');

  t.data.state.periods[0].status = 'closed';
  await t.click('reopen');
  assert.match(t.toasts.at(-1), /Opname dibuka kembali/);

  t.data.state.periods[0].status = 'held';
  await t.click('reactivate');
  assert.equal(t.toasts.at(-1), 'Koreksi selesai. Periode Stock Awal berikutnya aktif kembali.');

  t.data.state.periods[0].status = 'closed';
  await t.click('activate');
  assert.equal(t.toasts.at(-1), 'Stock Awal dikonfirmasi. Draft transaksi dapat dipulihkan dan disimpan.');

  t.data.state.periods[0].status = 'reopened';
  await t.click('reset-opening');
  assert.match(t.toasts.at(-1), /Stock Awal dikosongkan/);
});

test('Stock Opname reports the committed transaction if local draft cleanup fails', async () => {
  const t = runtime();
  await t.ui.open('sales');
  t.input({ soKey: 's:a', soProp: 'qty' }, '2');
  t.clearDraftFails(true);
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.match(t.toasts.at(-1), /Sales berhasil disimpan/);
  assert.match(t.toasts.at(-1), /Draft lama masih tersimpan di perangkat/);
  assert.doesNotMatch(t.toasts.at(-1), /Gagal menyimpan/);
});

test('opname template leaves physical counts blank even when the draft is filled', async () => {
  const t=runtime(); await t.ui.open('close');
  t.input({soKey:'m:a',soProp:'qty'},'42');
  let exported; t.setExcel({exportFile:async value=>{exported=value;}});
  await t.click('excel-form');
  assert.equal(exported.kind,'close');
  assert.equal(exported.rows.find(row=>row.key==='m:a').qty,'');
  assert.equal(exported.rows.find(row=>row.key==='m:a').unit,'ML');
  assert.equal(t.draft('close').counts['m:a'].qty,'42');
  assert.equal(t.writes.length,0);
});

test('sales template leaves quantities blank even when the draft is filled', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'42');
  let exported; t.setExcel({exportFile:async value=>{exported=value;}});
  await t.click('excel-form');
  assert.equal(exported.kind,'sales');
  assert.equal(exported.rows.find(row=>row.key==='s:a').qty,'');
  assert.equal(exported.rows.find(row=>row.key==='s:a').name,'Menu');
  assert.equal(t.draft('sales').counts['s:a'].qty,'42');
  assert.equal(t.writes.length,0);
});

test('feature history is isolated and switching forms preserves each local draft', async () => {
  const t=runtime();
  t.data.state.documents=[
    {id:'expense-history',period_id:'period',type:'expense',category:'Waste',start:dateOffset(3),end:dateOffset(3),postings:[{key:'m:a',name:'Susu',qty:-4,unit:'ML'}]},
    {id:'production-history',period_id:'period',type:'production',start:dateOffset(2),end:dateOffset(2),postings:[{key:'w:a',name:'WIP',qty:5,unit:'ML'}]},
    {id:'sales-history',period_id:'period',type:'sales',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'s:a',name:'Menu',qty:3,unit:'PCS'}]}
  ];
  await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'12');
  assert.match(t.page.innerHTML,/Riwayat Sales/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Pengeluaran|Riwayat Produksi WIP/);
  await t.ui.open('expense');
  assert.match(t.page.innerHTML,/Riwayat Pengeluaran/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Sales|Riwayat Produksi WIP/);
  assert.equal(t.draft('sales').counts['s:a'].qty,'12');
  await t.ui.open('production');
  assert.match(t.page.innerHTML,/Riwayat Produksi WIP/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Sales|Riwayat Pengeluaran/);
  await t.click('history-more');
  assert.match(t.page.innerHTML,/Riwayat Produksi WIP/);
  assert.equal(t.writes.length,0);
});

test('Pengeluaran search results become visible while typing and redundant notices are omitted', async () => {
 const t=runtime(); await t.ui.open('expense');
 assert.doesNotMatch(t.page.innerHTML,/Belum ada barang dipilih/);
 assert.match(t.page.innerHTML,/data-so-expense-results[^>]*><\/div>/);
 assert.match(t.page.innerHTML,/id="soDraftStatus"/);
 t.input({soExpenseSearch:''},'su');
 assert.equal(t.expenseSearchVisible(),true);
 assert.match(t.searchResults.innerHTML,/data-so-item-key="m:a"/);
 t.input({soExpenseSearch:''},'');
 assert.equal(t.expenseSearchVisible(),false);
 assert.equal(t.searchResults.innerHTML,'');
});

test('Pengeluaran searches and selects materials and WIP one by one', async () => {
 const t=runtime(); await t.ui.open('expense');
 assert.match(t.page.innerHTML,/Cari barang atau WIP/);
 assert.doesNotMatch(t.page.innerHTML,/aria-label="Pengeluaran (?:Susu|WIP)"/);
 t.input({soExpenseSearch:''},'su'); assert.match(t.searchResults.innerHTML,/data-so-item-key="m:a"/);
 await t.click('expense-add',{soItemKey:'m:a'}); t.input({soKey:'m:a',soProp:'qty'},'5');
 t.input({soExpenseSearch:''},'wip'); assert.match(t.searchResults.innerHTML,/data-so-item-key="w:a"/);
 await t.click('expense-add',{soItemKey:'w:a'}); t.input({soKey:'w:a',soProp:'qty'},'3');
 await t.click('expense-add',{soItemKey:'w:a'});
 assert.deepEqual(t.draft('expense').expenseItems,['m:a','w:a']);
 await t.click('submit');
 assert.equal(t.writes[0].input.lines.length,2);
 assert.equal(t.writes[0].input.lines[0].qty,'5'); assert.equal(t.writes[0].input.lines[1].qty,'3');
});

test('legacy expense drafts restore pre-existing materials and WIP', async () => {
 const t=runtime(); t.seedDraft({kind:'expense',request:'legacy',counts:{'m:a':{qty:'7',unit:'ML'},'w:a':{qty:'0',unit:'ML'}},mapping:{},category:'Waste',start:'2026-11-01',end:'2026-11-01'});
 await t.ui.open('expense');
 assert.match(t.page.innerHTML,/aria-label="Pengeluaran Susu" value="7"/);
 assert.match(t.page.innerHTML,/aria-label="Pengeluaran WIP" value="0"/);
 await t.click('submit'); assert.equal(t.writes[0].input.lines[0].qty,'7');
 assert.equal(t.writes[0].input.end,'2026-11-01');
});

test('opening Pengeluaran with an untouched draft uses the current Jakarta date', async () => {
 const t=runtime();
 t.seedDraft({kind:'expense',request:'draft',counts:{},mapping:{},category:'Waste',start:TEST_YESTERDAY,end:TEST_YESTERDAY,touched:false});
 await t.ui.open('expense');
 assert.equal(t.draft('expense').start,TEST_TODAY);
 assert.equal(t.draft('expense').end,TEST_TODAY);
 assert.match(t.page.innerHTML,/data-so-field="end"[^>]*><span>23 November 2026<\/span>/);
 assert.equal(t.writes.length,0);
});

test('opening Pengeluaran preserves an intentionally selected date without item quantities', async () => {
 const t=runtime();
 t.seedDraft({kind:'expense',request:'draft',counts:{},mapping:{},category:'Waste',start:TEST_TODAY,end:TEST_YESTERDAY,touched:true});
 await t.ui.open('expense');
 assert.match(t.page.innerHTML,/data-so-field="end"[^>]*><span>22 November 2026<\/span>/);
 assert.equal(t.draft('expense').end,TEST_YESTERDAY);
});

test('removing an expense item clears only its draft values and Move mapping', async () => {
 const t=runtime(); await t.ui.open('expense');
 await t.click('expense-add',{soItemKey:'m:a'}); await t.click('expense-add',{soItemKey:'w:a'});
 const itemRow=t.page.innerHTML.match(/<tr><td><strong>Susu<\/strong>[\s\S]*?<\/tr>/)?.[0]||'';
 assert.match(itemRow,/<td data-so-label="Satuan"><button [^>]*data-so-action="expense-remove"[^>]*>Hapus<\/button><details class="so-unit-dropdown"/);
 t.input({soKey:'m:a',soProp:'qty'},'5'); t.input({soKey:'w:a',soProp:'qty'},'3');
 t.input({soMap:'m:a'},'m:destination'); await t.click('expense-remove',{soItemKey:'m:a'});
 assert.equal(t.draft('expense').counts['m:a'],undefined);
 assert.equal(t.draft('expense').mapping['m:a'],undefined);
 assert.equal(t.draft('expense').counts['w:a'].qty,'3');
 await t.click('submit'); assert.equal(t.writes[0].input.lines.length,1);
 assert.equal(t.writes[0].input.lines[0].key,'w:a');
});

test('Move keeps selected item, destination and mapping when submitting', async () => {
 const t=runtime(); t.data.targets=[{id:'destination',name:'Outlet'}];
 t.seedDraft({kind:'expense',request:'move',counts:{'m:a':{qty:'5',unit:'ML'}},mapping:{'m:a':'m:destination'},category:'Move',target:'destination',start:'2026-11-01',end:'2026-11-01'});
 await t.ui.open('expense'); await t.click('submit');
 assert.equal(t.writes[0].input.target,'destination');
 assert.equal(t.writes[0].input.mapping[0].target,'m:destination');
  assert.equal(t.writes[0].input.lines[0].qty,'5');
  assert.ok(t.confirmations.some(msg=>msg.includes('ke Outlet')&&msg.includes('Susu: 5 ML')));
});

test('expense category uses in-page options and selection preserves selected items', async () => {
 const t=runtime(); await t.ui.open('expense');
 assert.match(t.page.innerHTML, /class="so-category-dropdown"/);
 assert.match(t.page.innerHTML, /data-so-action="expense-category" data-so-value="Waste" aria-pressed="true"/);
 assert.doesNotMatch(t.page.innerHTML, /data-so-field="category" data-so-title="Pilih kategori"/);
 await t.click('expense-add',{soItemKey:'m:a'}); t.input({soKey:'m:a',soProp:'qty'},'5');
 await t.click('expense-category',{soValue:'Kalibrasi'});
 assert.equal(t.draft('expense').category,'Kalibrasi');
 assert.equal(t.draft('expense').counts['m:a'].qty,'5');
 assert.match(t.page.innerHTML, /data-so-value="Kalibrasi" aria-pressed="true"/);
 await t.click('submit'); assert.equal(t.writes[0].input.category,'Kalibrasi');
});

test('selecting Move via in-page category retains safeguards', async () => {
 const t=runtime(); await t.ui.open('expense');
 await t.click('expense-add',{soItemKey:'m:a'}); t.input({soKey:'m:a',soProp:'qty'},'5');
 await t.click('expense-category',{soValue:'Move'});
 assert.match(t.page.innerHTML,/Belum ada outlet\/divisi tujuan yang aktif/);
 await t.click('submit'); assert.equal(t.writes.length,0);
 assert.equal(t.draft('expense').counts['m:a'].qty,'5');
});

test('expense selection updates form sections without replacing page or form', async () => {
 const t=runtime(); t.data.catalog[0].units.push({unit:'Botol',factor:1000});
 await t.ui.open('expense'); t.enableExpenseParts(); const before=t.pageRenders();
 await t.click('expense-add',{soItemKey:'m:a'});
 assert.equal(t.pageRenders(),before); assert.match(t.parts.rows.innerHTML,/Pengeluaran Susu/);
 t.input({soKey:'m:a',soProp:'qty'},'4');
 await t.click('expense-category',{soValue:'Move'});
 assert.equal(t.pageRenders(),before); assert.match(t.parts.toolbar.innerHTML,/Belum ada outlet/);
 await t.click('unit-option',{soKey:'m:a',soValue:'Botol'});
 assert.equal(t.pageRenders(),before);
 assert.equal(t.draft('expense').counts['m:a'].qty,'4');
 assert.equal(t.draft('expense').counts['m:a'].unit,'Botol');
 assert.equal(t.draft('expense').category,'Move');
 assert.equal(t.writes.length,0);
});

test('Stock Opname table uses lime header pills and inline physical counts during opname', async () => {
  const t = runtime();
  await t.ui.open('close');
  t.ui.render();
  assert.match(t.page.innerHTML, /class="so-table-header-pill">STOK AWAL<\/span>/);
  assert.match(t.page.innerHTML, /class="so-table-header-pill">STOK FISIK<\/span>/);
  assert.match(t.page.innerHTML, /class="so-physical-input"[^>]*data-so-key="m:a"[^>]*placeholder="Isi"/);
  t.input({soKey:'m:a',soProp:'qty'},'17');
  assert.equal(t.draft('close').counts['m:a'].qty,'17');
  assert.match(t.page.innerHTML, /so-layout-ledger/);
});

test('closed month displays its stored result, including zero and historical items, without changing other months', async () => {
  const t = runtime();
  Object.assign(t.data.state.periods[0], {
    status: 'closed', end: '2026-11-30', counted_at: '2026-12-01',
    physical: { 'm:a': 20, 'w:a': 0, 'm:archived': 3 },
    result: [
      { key: 'm:a', name: 'Susu', unit: 'GR', physical: 17 },
      { key: 'w:a', name: 'WIP', unit: 'ML', physical: 0 },
      { key: 'm:archived', name: 'Barang Lama', unit: 'PCS', physical: 3 }
    ]
  });
  t.data.state.periods.push({ id: 'next', start: '2026-12-01', status: 'active', opening: { 'm:a': 17 } });
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="STOK FISIK"><span class="so-table-placeholder">—/);
  await t.click('month-prev');
  const cells = [...t.page.innerHTML.matchAll(/<td data-label="STOK FISIK">(.*?)<\/td>/g)].map(match => match[1]);
  assert.deepEqual(cells, ['<span>3 PCS</span>', '<span>17 GR</span>', '<span>0 ML</span>']);
  assert.match(t.page.innerHTML, /Barang Lama/);
  assert.doesNotMatch(t.page.innerHTML, /so-physical-input/);
  await t.click('month-next');
  assert.doesNotMatch(t.page.innerHTML, /<td data-label="STOK FISIK"><span>(?:17 GR|0 ML|3 PCS)/);
});

test('new Stock Opname table shows active master items and all requested columns', () => {
  const t = runtime();
  t.data.catalog.push({ key: 'm:cup', name: 'Cup takeaway Dingin', unit: 'PCS' });
  t.ui.render();
  for (const label of ['NAMA ITEM', 'STOK AWAL', 'BARANG MASUK', 'BARANG KELUAR', 'TERPAKAI OPERASIONAL', 'STOK SISTEM', 'STOK FISIK']) {
    assert.match(t.page.innerHTML, new RegExp(label));
  }
  assert.match(t.page.innerHTML, /Susu/);
  assert.match(t.page.innerHTML, />Cup takeaway Dingin<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK AWAL"><span>0 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG MASUK"><span>0 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG KELUAR"><span>0 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>0 ML<\/span>/);
  t.data.state.periods[0].opening['m:a'] = 125;
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="STOK AWAL"><span>125 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>125 ML<\/span>/);
  assert.match(t.page.innerHTML, /<tr class="so-table-group"><th scope="rowgroup" colspan="7"><span class="so-table-header-pill">WIP<\/span><\/th><\/tr>/);
  assert.match(t.page.innerHTML, /<th scope="row" data-label="NAMA ITEM">[\s\S]*?WIP[\s\S]*?<\/th>/);
  assert.doesNotMatch(t.page.innerHTML, /<th scope="row" data-label="NAMA ITEM">Menu<\/th>/);
});

test('main table accumulates receipt and expense postings by master item until the first opname closes', () => {
  const t = runtime();
  t.data.state.periods[0].legacy_period_ids = ['old-period'];
  t.data.state.documents = [
    { id: 'r-current', period_id: 'period', type: 'receipt', postings: [{ key: 'm:a', qty: 100 }, { key: 'w:a', qty: 999 }] },
    { id: 'r-legacy', period_id: 'old-period', type: 'receipt', postings: [{ key: 'm:a', qty: 25 }] },
    { id: 'e-current', period_id: 'period', type: 'expense', category: 'Waste', postings: [{ key: 'm:a', qty: -7 }] },
    { id: 'e-legacy', period_id: 'old-period', type: 'expense', category: 'QC', postings: [{ key: 'm:a', qty: -3 }] },
    { id: 'e-void', period_id: 'period', type: 'expense', category: 'Waste', void: true, postings: [{ key: 'm:a', qty: -500 }] },
    { id: 'production', period_id: 'period', type: 'production', postings: [{ key: 'm:a', qty: -40 }, { key: 'w:a', qty: 8 }] },
    { id: 'sales', period_id: 'period', type: 'sales', postings: [{ key: 'm:a', qty: -20 }, { key: 'w:a', qty: -4 }] },
    { id: 'sales-void', period_id: 'period', type: 'sales', void: true, postings: [{ key: 'm:a', qty: -500 }] }
  ];
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="BARANG MASUK"><span>125 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG KELUAR"><span>10 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="TERPAKAI OPERASIONAL"><span>60 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>55 ML<\/span>/);
});

test('WIP rows show production output, expense and operational consumption separately', () => {
  const t = runtime();
  t.data.state.periods[0].opening['w:a'] = 10;
  t.data.state.periods[0].opening['w:b'] = 20;
  t.data.catalog.push({ key: 'w:b', name: 'WIP Terpakai Produksi', unit: 'ML', units: [{ unit: 'ML', factor: 1 }] });
  t.data.state.documents = [
    { id: 'expense-wip', period_id: 'period', type: 'expense', category: 'Waste', postings: [{ key: 'w:a', qty: -2 }] },
    { id: 'production-wip', period_id: 'period', type: 'production', postings: [{ key: 'w:a', qty: 50 }, { key: 'w:b', qty: -5 }] },
    { id: 'sales-wip', period_id: 'period', type: 'sales', postings: [{ key: 'w:a', qty: -7 }] }
  ];
  t.ui.render();
  assert.match(t.page.innerHTML, /<th scope="row" data-label="NAMA ITEM">[\s\S]*?WIP[\s\S]*?<\/th>[\s\S]*?data-label="BARANG MASUK"><span>50 ML<\/span>[\s\S]*?data-label="BARANG KELUAR"><span>2 ML<\/span>[\s\S]*?data-label="TERPAKAI OPERASIONAL"><span>7 ML<\/span>[\s\S]*?data-label="STOK SISTEM"><span>51 ML<\/span>/);
  assert.match(t.page.innerHTML, /<th scope="row" data-label="NAMA ITEM">[\s\S]*?WIP Terpakai Produksi[\s\S]*?<\/th>[\s\S]*?data-label="TERPAKAI OPERASIONAL"><span>5 ML<\/span>[\s\S]*?data-label="STOK SISTEM"><span>15 ML<\/span>/);
});

test('system stock uses the requested balance formula and colors negative values red', () => {
  const t = runtime();
  t.data.state.periods[0].opening['m:a'] = 15;
  t.data.state.documents = [
    { id: 'receipt', period_id: 'period', type: 'receipt', postings: [{ key: 'm:a', qty: 5 }] },
    { id: 'expense', period_id: 'period', type: 'expense', postings: [{ key: 'm:a', qty: -2 }] },
    { id: 'production', period_id: 'period', type: 'production', postings: [{ key: 'm:a', qty: -8 }] },
    { id: 'sales', period_id: 'period', type: 'sales', postings: [{ key: 'm:a', qty: -7 }] }
  ];

  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>3 ML<\/span>/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-table-negative"/);

  t.data.state.periods[0].opening['m:a'] = 12;
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>0 ML<\/span>/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-table-negative"/);

  t.data.state.periods[0].opening['m:a'] = 10;
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span class="so-table-negative">-2 ML<\/span>/);
  assert.doesNotMatch(t.page.innerHTML, /Ada stok sistem minus/);
});

test('movement table shows only the selected calendar month and starts the next month fresh', async () => {
  const t = runtime();
  t.data.state.documents = [
    { id: 'legacy', period_id: 'old-period', type: 'receipt', postings: [{ key: 'm:a', qty: 40 }] },
    { id: 'legacy-production', period_id: 'old-period', type: 'production', postings: [{ key: 'm:a', qty: -40 }] },
    { id: 'new-receipt', period_id: 'next-period', type: 'receipt', postings: [{ key: 'm:a', qty: 6 }] },
    { id: 'new-expense', period_id: 'next-period', type: 'expense', category: 'Waste', postings: [{ key: 'm:a', qty: -2 }] },
    { id: 'new-production', period_id: 'next-period', type: 'production', postings: [{ key: 'm:a', qty: -5 }] },
    { id: 'new-sales', period_id: 'next-period', type: 'sales', postings: [{ key: 'm:a', qty: -6 }] }
  ];
  t.data.state.periods[0].status = 'closed';
  t.data.state.periods[0].legacy_period_ids = ['old-period'];
  t.data.month = '2026-11';
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="BARANG MASUK"><span>40 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG KELUAR"><span>0 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="TERPAKAI OPERASIONAL"><span>40 ML<\/span>/);
  t.data.state.periods.push({ id: 'next-period', previous_id: 'period', start: '2026-12-01', status: 'active', opening: {} });
  t.ui.render();
  await t.click('month-next');
  assert.match(t.page.innerHTML, /data-label="BARANG MASUK"><span>6 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG KELUAR"><span>2 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="TERPAKAI OPERASIONAL"><span>11 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span class="so-table-negative">-7 ML<\/span>/);
});

test('adding a second receipt item never discards or silently skips invoice lines',async()=>{
 const t=runtime();
 t.data.catalog.push({key:'m:b',name:'Gula',unit:'GR',units:[{unit:'GR',factor:1}]});
 await t.ui.open('receipt');await t.click('receipt-add',{soItemKey:'m:a'});
 t.input({soKey:'m:a',soProp:'qty'},'3');t.input({soKey:'m:a',soProp:'invoice_total'},'5000');
 t.input({soReceiptSearch:''},'gula');await t.click('receipt-add',{soItemKey:'m:b'});
 await t.click('submit');assert.equal(t.writes.length,0);assert.match(t.page.innerHTML,/Isi jumlah Gula/);
 t.input({soKey:'m:b',soProp:'qty'},'7');await t.click('submit');
 assert.deepEqual(t.writes[0].input.lines.map(l=>[l.key,l.qty,l.invoice_total]),[['m:b','7',''],['m:a','3','5000']]);
});

test('production history identifies cancellations and keeps closed records read-only',async()=>{
 const t=runtime();
 t.data.state.documents=[{id:'production-a',period_id:'period',type:'production',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'w:a',name:'Sirup',qty:100,unit:'ML'}]}];
 await t.ui.open('production');assert.match(t.page.innerHTML,/data-so-action="edit" data-so-id="production-a"/);
 t.confirm(false);await t.click('void',{soId:'production-a'});
 assert.match(t.confirmations.at(-1),/seluruh transaksi [^\n]+[\s\S]+Sirup: 100 ML/);assert.equal(t.writes.length,0);
 t.data.state.periods[0].status='closed';t.ui.render();assert.doesNotMatch(t.page.innerHTML,/data-so-action="(?:edit|void)"/);
});

test('physical entry shows the unit actually imported and submitted',async()=>{
 const t=runtime();t.data.catalog[0].units.push({unit:'BOTOL',factor:1000});await t.ui.open('close');
 t.setExcel({readFile:async()=>({'m:a':{qty:'2',unit:'BOTOL'},'w:a':{qty:'0',unit:'ML'}})});
 await t.importFile({});assert.match(t.page.innerHTML,/aria-label="Stok fisik Susu \(BOTOL\)"[^>]+><small>BOTOL<\/small>/);
 await t.click('submit');assert.deepEqual(t.writes[0].input.counts['m:a'],{qty:'2',unit:'BOTOL'});
});

test('movement table includes Move receipts and reversals for materials and WIP', () => {
  for (const [type, qty] of [['move_in', 20], ['adjustment', 20], ['adjustment_in', -20]]) {
    const t = runtime();
    t.data.state.periods[0].opening = { 'm:a': 100, 'w:a': 100 };
    t.data.state.documents = [{
      id: 'transfer', period_id: 'period', type,
      postings: [{ key: 'm:a', qty }, { key: 'w:a', qty }]
    }];
    t.ui.render();
    const rows = [...t.page.innerHTML.matchAll(/<tr><th scope="row"[\s\S]*?<\/tr>/g)];
    assert.equal(rows.length, 2);
    for (const [row] of rows) {
      assert.match(row, new RegExp('data-label="BARANG MASUK"><span>' + Math.max(0, qty) + ' ML</span>'), type);
      assert.match(row, new RegExp('data-label="BARANG KELUAR"><span>' + Math.max(0, -qty) + ' ML</span>'), type);
      assert.match(row, new RegExp('data-label="STOK SISTEM"><span>' + (100 + qty) + ' ML</span>'), type);
    }
  }
});

test('Move totals include linked legacy periods but exclude voids and other months', () => {
  const t = runtime();
  t.data.state.periods[0].opening['m:a'] = 100;
  t.data.state.periods[0].legacy_period_ids = ['legacy'];
  t.data.state.documents = [
    { id: 'in', period_id: 'legacy', type: 'move_in', postings: [{ key: 'm:a', qty: 20 }] },
    { id: 'out', period_id: 'period', type: 'expense', category: 'Move', postings: [{ key: 'm:a', qty: -7 }] },
    { id: 'void', period_id: 'period', type: 'adjustment', void: true, postings: [{ key: 'm:a', qty: 500 }] },
    { id: 'other', period_id: 'other-month', type: 'move_in', postings: [{ key: 'm:a', qty: 900 }] }
  ];
  t.ui.render();
  assert.match(t.page.innerHTML, /data-label="BARANG MASUK"><span>20 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="BARANG KELUAR"><span>7 ML<\/span>/);
  assert.match(t.page.innerHTML, /data-label="STOK SISTEM"><span>113 ML<\/span>/);
});

test('legacy Move postings keep their item visible when it is absent from the current catalog', () => {
  const t = runtime();
  t.data.state.periods[0].legacy_period_ids = ['legacy'];
  t.data.state.documents = [{
    id: 'in', period_id: 'legacy', type: 'move_in',
    postings: [{ key: 'm:old', name: 'Barang lama', unit: 'ML', qty: 20 }]
  }];
  t.ui.render();
  const row = [...t.page.innerHTML.matchAll(/<tr><th scope="row"[\s\S]*?<\/tr>/g)]
    .find(([html]) => html.includes('title="Barang lama"'));
  assert.ok(row);
  assert.match(row[0], /data-label="STOK SISTEM"><span>20 ML<\/span>/);
});

test('reopened calendar counts submit the original physical quantities and count date', async () => {
  for (const [start, end, countedAt] of [
    ['2026-11-01', '2026-11-30', '2026-11-20'],
    ['2026-10-01', '2026-10-31', '2026-11-03']
  ]) {
    const t = runtime(), p = t.data.state.periods[0];
    Object.assign(p, {
      start, end, counted_at: countedAt, status: 'reopened',
      physical: { 'm:a': 10, 'w:a': 0 },
      result: [{ key: 'm:a', unit: 'ML', physical: 7 }, { key: 'w:a', unit: 'ML', physical: 5 }]
    });
    await t.ui.open('close');
    assert.equal(t.draft('close').end, countedAt);
    assert.equal(t.draft('close').counts['m:a'].qty, '10');
    assert.equal(t.draft('close').counts['w:a'].qty, '0');
    await t.click('submit');
    assert.equal(t.writes.length, 1);
    assert.equal(t.writes[0].input.month, start);
    assert.equal(t.writes[0].input.date, countedAt);
    assert.deepEqual(t.writes[0].input.counts, { 'm:a': { qty: '10', unit: 'ML' }, 'w:a': { qty: '0', unit: 'ML' } });
  }
});

test('correction draft recovery fixes its date without discarding entered counts', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  Object.assign(p, {
    end: '2026-11-30', counted_at: '2026-11-20', status: 'reopened',
    physical: { 'm:a': 10, 'w:a': 0 },
    result: [{ key: 'm:a', unit: 'ML', physical: 7 }, { key: 'w:a', unit: 'ML', physical: 5 }]
  });
  const draft = { kind: 'close', request: 'correction', basePeriod: p.id, end: p.end, counts: { 'm:a': { qty: '42', unit: 'ML' }, 'w:a': { qty: '', unit: 'ML' } } };
  t.seedDraft(draft);
  await t.ui.open('close');
  assert.equal(t.draft('close').end, p.counted_at);
  assert.equal(t.draft('close').counts['m:a'].qty, '42');
  assert.equal(t.draft('close').counts['w:a'].qty, '0');
  p.counted_at = '2026-11-21';
  await t.click('refresh');
  assert.equal(t.draft('close').end, p.counted_at);
  assert.equal(t.draft('close').counts['m:a'].qty, '42');
  t.seedDraft(draft);
  await t.click('restore');
  assert.equal(t.draft('close').end, p.counted_at);
  assert.equal(t.draft('close').counts['m:a'].qty, '42');
  assert.equal(t.draft('close').counts['w:a'].qty, '0');
});


test('Stock Opname close targets the month selected in the navigator', async () => {
  const t = runtime();
  t.data.state.periods.push({ id: 'dec', previous_id: 'period', start: '2026-12-01', status: 'active', opening: {} });
  t.data.month = '2026-12';
  t.ui.render();
  await t.click('month-prev');
  assert.match(t.page.innerHTML, /November 2026/);
  await t.ui.open('close');
  const documentDate = t.draft('close').end;
  t.input({ soKey: 'm:a', soProp: 'qty' }, '1');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].action, 'close');
  assert.equal(t.writes[0].input.month, '2026-11-01');
  assert.equal(t.writes[0].input.end, documentDate);
  assert.equal(t.writes[0].input.date, documentDate);
});

test('Sales form rejects a date range that crosses a calendar month before writing', async () => {
  const t = runtime(); await t.ui.open('sales');
  t.input({ soField: 'start' }, '2026-11-30');
  t.input({ soField: 'end' }, '2026-12-01');
  await t.click('submit');
  assert.equal(t.writes.length, 0);
  assert.match(t.page.innerHTML, /Rentang Sales tidak boleh melewati pergantian bulan/);
  assert.equal(t.draft('sales').start, '2026-11-30');
  assert.equal(t.draft('sales').end, '2026-12-01');
});

test('Sales form accepts a date range contained within one calendar month', async () => {
  const t = runtime(); await t.ui.open('sales');
  t.input({ soField: 'start' }, '2026-11-10');
  t.input({ soField: 'end' }, '2026-11-20');
  t.input({ soKey: 's:a', soProp: 'qty' }, '3');
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].action, 'save');
  assert.equal(t.writes[0].input.start, '2026-11-10');
  assert.equal(t.writes[0].input.end, '2026-11-20');
});

test('Stock Opname opens the Jakarta calendar month even when an older correction is still open', async () => {
  const t = runtime();
  t.data.month = '2026-10';
  t.data.state.periods.unshift({ id: 'oct', start: '2026-10-01', status: 'reopened', opening: {} });
  t.data.state.periods[1].opening_source = 'provisional';
  t.ui.show();
  assert.match(t.page.innerHTML, /so-month-name">November 2026/);
  assert.match(t.page.innerHTML, /Lanjutkan Koreksi Oktober 2026/);
  assert.match(t.page.innerHTML, /data-so-kind="production"/);
  await t.click('month-prev');
  await t.click('refresh');
  assert.match(t.page.innerHTML, /so-month-name">Oktober 2026/);
  t.ui.show();
  assert.match(t.page.innerHTML, /so-month-name">November 2026/);
  await t.ui.open('production');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '2');
  await t.click('submit');
  assert.equal(t.writes[0].input.end, TEST_TODAY);
});

test('count drafts survive switching months and can be restored in their own period', async () => {
  const t = runtime();
  t.data.state.periods.unshift({ id: 'oct', start: '2026-10-01', status: 'reopened', opening: {} });
  await t.click('month-prev');
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '48');
  await t.click('month-next');
  t.confirm(false);
  assert.equal(await t.ui.open('close'), false);
  assert.equal(t.draft('close').counts['m:a'].qty, '48');
  await t.click('restore');
  assert.match(t.page.innerHTML, /so-month-name">Oktober 2026/);
  assert.match(t.page.innerHTML, /data-so-key="m:a"[^>]*value="48"/);
});

test('an open count cannot close a provisional month while its predecessor is being corrected', async () => {
  const t = runtime();
  t.data.state.periods.unshift({ id: 'oct', start: '2026-10-01', status: 'closed', opening: {} });
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '12');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  t.data.state.periods[0].status = 'reopened';
  t.data.state.periods[1].opening_source = 'provisional';
  await t.click('submit');
  assert.equal(t.writes.length, 0);
  assert.match(t.page.innerHTML, /Selesaikan koreksi Oktober 2026 sebelum menutup November 2026/);
  assert.equal(t.draft('close').counts['w:a'].qty, '0');
});

test('Barang Masuk saves to an active transaction month even when an older closed month is displayed', async () => {
  const t = runtime();
  t.data.state.periods.unshift({ id: 'oct', start: '2026-10-01', status: 'closed', opening: {} });
  await t.click('month-prev');
  await t.ui.open('receipt');
  await t.click('receipt-add', { soItemKey: 'm:a' });
  t.input({ soKey: 'm:a', soProp: 'qty' }, '4');
  t.input({ soField: 'end' }, '2026-10-29');
  t.ui.render();
  assert.match(t.page.innerHTML, /29 Oktober 2026 berada di bulan yang sudah ditutup/);
  await t.click('submit');
  assert.equal(t.writes.length, 0);
  t.input({ soField: 'end' }, TEST_TODAY);
  await t.click('submit');
  assert.equal(t.writes[0].input.end, TEST_TODAY);
  assert.match(t.page.innerHTML, /so-month-name">November 2026/);
});

test('closing an initial period started mid-month sends the calendar month key', async () => {
  const t = runtime();
  t.data.state.periods[0].start = '2026-11-08';
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '12');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  await t.click('submit');
  assert.equal(t.writes[0].input.month, '2026-11-01');
});

test('history resumes an existing edit draft and hides actions on an adjusted Move', async () => {
  const t = runtime();
  const base = { period_id: 'period', type: 'expense', category: 'Move', start: TEST_TODAY, end: TEST_TODAY };
  t.data.state.documents = [
    { ...base, id: 'move-original', postings: [{ key: 'm:a', name: 'Susu', unit: 'ML', qty: -10 }] },
    { ...base, id: 'move-adjustment', type: 'adjustment', adjusts: 'move-original', postings: [{ key: 'm:a', name: 'Susu', unit: 'ML', qty: 10 }] },
    { ...base, id: 'waste-edit', category: 'Waste', lines: [{ key: 'm:a', qty: 5, unit: 'ML' }], postings: [{ key: 'm:a', name: 'Susu', unit: 'ML', qty: -5 }] }
  ];
  await t.ui.open('expense');
  assert.doesNotMatch(t.page.innerHTML, /data-so-id="move-original"/);
  await t.click('edit', { soId: 'waste-edit' });
  t.input({ soKey: 'm:a', soProp: 'qty' }, '7');
  await t.click('cancel');
  await t.ui.open('expense');
  await t.click('edit', { soId: 'waste-edit' });
  assert.equal(t.draft('expense').counts['m:a'].qty, '7');
});

test('Stock Opname notices stay compact and do not render as large colored cards', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /\.so-notice\s*\{[^}]*padding:\s*0;[^}]*background:\s*transparent;[^}]*border:\s*0;/);
  assert.match(css, /\.so-warning\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;[^}]*color:/);
  assert.match(css, /\.so-form-head p\s*\{[^}]*font-size:\s*12px;[^}]*line-height:\s*1\.45;/);
  assert.match(css, /\.so-status\s*\{[^}]*font-size:\s*11px;[^}]*line-height:\s*1\.4;/);
});

test('Stock Opname feature forms do not show explanatory text beneath the title', async () => {
  const t=runtime();
  for (const kind of ['receipt','expense','production','sales','close']) {
    await t.ui.open(kind);
    assert.match(t.page.innerHTML,kind==='receipt' ? /class="so-form-head so-receipt-reference-head"[\s\S]*?<h2>Catat Barang Masuk<\/h2>/ : /class="so-form-head"><h2>[^<]+<\/h2><\/header>/);
    assert.doesNotMatch(t.page.innerHTML,/Catat barang yang digunakan atau dipindahkan|Isi jumlah batch|Pilih rentang tanggal|Catat bahan dan suplies yang diterima|Cocokkan stok sistem dengan fisik/);
  }
});

test('Stock Opname transaction icons are aligned and sized consistently', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /\.so-transaction-actions \.so-transaction-button\s*\{[^}]*align-items:\s*center;[^}]*gap:\s*9px;/);
  assert.match(css, /\.so-transaction-actions \.so-transaction-icon\s*\{[^}]*width:\s*19px;[^}]*height:\s*19px;[^}]*flex:\s*0 0 19px;/);
});



test('Barang Masuk uses floating labels for date, search, quantity, unit and total invoice', async () => {
 const t=runtime();
 await t.ui.open('receipt');
 await t.click('receipt-add',{soItemKey:'m:a'});
 const html=t.page.innerHTML;
 assert.match(html,/class="so-receipt-search-input-wrap flt"[\s\S]*?<label class="flt-label" for="soReceiptSearch">Cari nama barang\.\.\./);
 assert.match(html,/class="so-receipt-reference-field flt"[^>]*>[\s\S]*?<span class="flt-label">Jumlah<\/span>[\s\S]*?data-so-prop="qty"[^>]*placeholder=" "/);
 assert.match(html,/class="so-receipt-reference-field so-receipt-invoice-field flt"[^>]*>[\s\S]*?<span class="flt-label">Total invoice \(opsional\)<\/span>[\s\S]*?data-so-prop="invoice_total"[^>]*placeholder=" "/);
 assert.match(html,/class="so-receipt-reference-field flt flt--static"[^>]*>[\s\S]*?<span class="flt-label">Satuan<\/span>/);
 assert.match(html,/class="so-receipt-reference-field flt flt--static"[^>]*>[\s\S]*?<span class="flt-label">Tanggal diterima<\/span>/);
});

test('Stock Opname date picker omits the redundant header but keeps cancel, apply and dialog label', () => {
 const js=contentsOfStockOpnameUi();
 assert.match(js,/dialog\.setAttribute\('aria-label',title\)/);
 assert.match(js,/showHeader\?'<header><h2>'/);
 assert.match(js,/data-picker-cancel>Batal[\s\S]*?data-picker-apply>Gunakan tanggal[\s\S]*?',false\)/);
 assert.match(js,/const d=pickerDialog\(el\.dataset\.soTitle\|\|'Pilih '/);
});

test('Barang Masuk reference form keeps search free of backdrop blur', () => {
 const css=contentsOfStockOpnameStyles();
 const js=contentsOfStockOpnameUi();
 assert.ok(css.includes('.so-receipt-quantity-unit-grid'));
 assert.ok(css.includes('.so-receipt-details-grid'));
 assert.match(css, /#page-stock-opname \.so-receipt-search\.has-results \{ z-index: 32; \}/);
 assert.doesNotMatch(css, /so-receipt-search-active/);
 assert.doesNotMatch(js, /updateReceiptSearchMask|scheduleReceiptSearchMask|so-receipt-search-active/);
});

test('WIP item cards keep output totals and source actions without listing consumed ingredients',async()=>{
 const t=runtime();
 t.data.state.documents=[
  {id:'production-11111111',period_id:'period',type:'production',start:TEST_TODAY,end:TEST_TODAY,created_at:'2026-11-23T04:22:00Z',postings:[{key:'w:a',name:'Teh O',qty:1200,unit:'ML'},{key:'m:a',name:'Bahan terpakai',qty:-20,unit:'GR'}]},
  {id:'production-22222222',period_id:'period',type:'production',start:TEST_TODAY,end:TEST_TODAY,created_at:'2026-11-23T05:00:00Z',postings:[{key:'w:a',name:'Teh O',qty:600,unit:'ML'}]}
 ];
 await t.ui.open('production');
 const history=t.page.innerHTML.slice(t.page.innerHTML.indexOf('id="soHistory"'),t.page.innerHTML.indexOf('<section class="so-layout-table"'));
 assert.match(history,/1\.800 ML/);
 assert.match(history,/2x produksi/);
 assert.match(history,/No\. 11111111 · 11\.22 · 1\.200 ML/);
 assert.match(history,/No\. 22222222 · 12\.00 · 600 ML/);
 assert.doesNotMatch(history,/Bahan terpakai/);
 assert.equal((history.match(/data-so-action="edit"/g)||[]).length,2);
 assert.match(history,/data-lucide="pencil"/);
 await t.click('edit',{soId:'production-11111111'});
 assert.equal(t.draft('production').id,'production-11111111');
});
