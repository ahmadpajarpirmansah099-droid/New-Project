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
  let allowConfirm = true, writeFails = false, storageAccesses = 0;
  let lastDialog, beforeWrite = async () => {}, refreshMaster = async () => {};
  let readAfterWrite, awaitingStock = false;
  const master = {};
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
    get localStorage() { storageAccesses++; throw Error('Storage unavailable'); },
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
          choices: { addEventListener(type, fn) { this[type] = fn; } },
          choose(value) { return this.choices.click({ target: { closest: () => ({ dataset: { choiceValue: value } }) } }); },
          setAttribute() {}, close() { this.open = false; }, remove() {}, showModal() { this.open = true; },
          addEventListener(name, listener) { this[name] = listener; },
          querySelector(key) { return key === '#soConfirmMessage' ? message : key === '.so-confirm-progress' ? progress : key === '.so-choice-list' ? this.choices : buttons[key] || { addEventListener() {} }; }
        };
        return lastDialog;
      }
    },
    AppAuth: { getContext: () => ({ activeDivisionId: 'division' }), getClient: () => ({}) },
    MasterDataStore: { initialize: () => refreshMaster(), load: () => master, flush: async () => {} },
    StockOpnameService: {
      current: () => data,
      reset() {},
      needsRefresh: () => awaitingStock,
      async read() {
        if(awaitingStock)await readAfterWrite();
        awaitingStock=false;
        return data;
      },
      async targetCatalog() { return [{key:'m:destination',name:'Susu tujuan',unit:'ML'}]; },
      async write(action, input, request) {
        writes.push({ action, input: copy(input), request });
        await beforeWrite(input);
        if (writeFails) throw Error('Koneksi terputus');
        awaitingStock=Boolean(readAfterWrite);
      },
      async resetOpening(action, input, request) {
        writes.push({ action: 'opening_' + action, input: copy(input), request });
        const p = data.state.periods[0];
        if (action === 'reset') { p.opening = {}; p.status = 'opening_pending'; delete p.result; }
        else { p.opening = Object.fromEntries(Object.entries(input.counts).map(([key, value]) => [key, Number(value.qty)])); p.status = 'reopened'; }
        awaitingStock=Boolean(readAfterWrite);
      }
    }
  };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(contentsOfStockOpnameUi().replace(' root.StockOpnameUI=', ' root.activeFormForTest=()=>form;\n root.StockOpnameUI='), w);
  return {
    ui: w.StockOpnameUI, data, master, writes, confirmations, toasts, page,
    pageRenders: () => pageRenders,
     enableExpenseParts() { partsEnabled=true; }, parts,
     enableReceiptParts() {
       const search = { value: '', results: { innerHTML: '' }, classList: { remove(name) { this.removed=name; } }, querySelector(selector) {return selector==='[data-so-receipt-search]'?this:selector==='[data-so-receipt-results]'?this.results:null;} };
       const meta = { nextElementSibling: {classList: {add() {}}, getBoundingClientRect() {}}, querySelector(selector) { return selector==='.so-receipt-search'?search:null; }, insertAdjacentHTML(position,html) { receiptParts.inserted.push({position,html}); } };
       receiptParts = { search, meta, inserted: [] };
       return receiptParts;
     },
    searchResults,
    activeForm: () => { const value = w.activeFormForTest(); return value ? copy(value) : undefined; },
    storageAccesses: () => storageAccesses,
    setExcel(value) { w.StockExcel = value; },
    async importFile(file) { await handlers.change({target:{dataset:{soExcelImport:''},files:[file],value:'file'}}); },
    confirm: value => allowConfirm = value,
    dialog: () => lastDialog,
    beforeWrite: callback => beforeWrite = callback,
    readAfterWrite: callback => readAfterWrite = callback,
    refreshMaster: callback => refreshMaster = callback,
    writeFails: value => writeFails = value,
    input(dataset, value) { handlers.input({ target: { dataset, value, parentElement: { querySelector: () => searchResults }, closest: selector => selector === '.so-receipt-search' ? searchContainer : null } }); },
    expenseSearchVisible() { return searchContainer.classList.contains('has-results'); },
    async click(name, dataset = {}) {
      handlers.click({ target: { closest: () => ({ dataset: { soAction: name, ...dataset } }) }, preventDefault() {} });
      await new Promise(resolve => setImmediate(resolve));
    },
    // Opens a house list picker (pickerButton) and taps one option, like a person would.
    async pick(dataset, value) {
      await this.click('pick-choice', { soTitle: 'Pilih', ...dataset });
      await lastDialog.choose(value);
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
  assert.match(row, /<strong class="so-period-status">Berjalan<\/strong>/);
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
    expense: 'Barang Keluar',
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

test('Stock Opname period card shows the status as a chip under the month and shares one button style', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /\.so-month-name\s*\{[^}]*grid-area:\s*1 \/ 1;[^}]*font:\s*800 20px/);
  assert.match(css, /\.so-period-status\s*\{[^}]*grid-area:\s*2 \/ 1;[^}]*font:\s*700 12px/);
  assert.match(css, /:where\(#page-stock-opname, \.so-confirm-dialog, \.so-picker-dialog\) button,[^{]*\{[^}]*min-height:\s*44px;[^}]*box-shadow:\s*var\(--ui-shadow-control\)/);
  assert.match(css, /\.so-primary, \.so-confirm-actions \[data-so-accept\]\s*\{[^}]*background:\s*var\(--ui-ink\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?#page-stock-opname, #page-stock-opname \*\s*\{\s*transition: none/);
});

test('new transaction forms start on the current Jakarta date', async () => {
  const t=runtime();
  for(const kind of ['receipt','expense','production','sales']){
    await t.ui.open(kind);
    assert.equal(t.activeForm().start,TEST_TODAY);
    assert.equal(t.activeForm().end,TEST_TODAY);
    assert.doesNotMatch(t.page.innerHTML,/Simpan Draft|Pulihkan Draft|soDraftStatus/);
  }
});

test('editing a Barang Masuk transaction keeps its original receipt date', async () => {
  const t = runtime();
  t.data.state.documents.push({id:'receipt-old',type:'receipt',edit_version:'v1',start:TEST_YESTERDAY,end:TEST_YESTERDAY,
    lines:[{key:'m:a',qty:'2',unit:'ML'}]});
  await t.click('edit',{soId:'receipt-old'});
  assert.equal(t.activeForm().end, '2026-11-22');
  assert.equal(t.activeForm().start, '2026-11-22');
  assert.doesNotMatch(t.page.innerHTML, /Draft Barang Masuk dipulihkan/);
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].input.id, 'receipt-old');
  assert.equal(t.writes[0].input.edit_version, 'v1');
  assert.equal(t.writes[0].input.end, '2026-11-22');
  assert.equal(t.writes[0].input.start, '2026-11-22');
});

test('an open edit rejects a version changed by a different device after refreshing server data', async () => {
  const phone=runtime('phone-save'), laptop=runtime('laptop-edit');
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

  laptop.data.state.documents=[receipt];
  await laptop.click('refresh');
  await laptop.click('submit');
  assert.equal(laptop.writes.length,0);
  assert.equal(laptop.activeForm().editVersion,'v1');
  assert.equal(laptop.activeForm().counts['m:a'].qty,'8');
  assert.match(laptop.page.innerHTML,/Tinjau Transaksi Terbaru/);
  laptop.confirm(false);
  await laptop.click('review-edit');
  assert.match(laptop.confirmations.at(-1),/Susu: 3 ML/);
  assert.equal(laptop.activeForm().counts['m:a'].qty,'8');
  laptop.confirm(true);
  await laptop.click('review-edit');
  assert.equal(laptop.activeForm().editVersion,'phone-save');
  assert.equal(laptop.activeForm().counts['m:a'].qty,'3');
});

test('editing a pre-version transaction sends the legacy version marker', async () => {
  const t=runtime();
  t.data.state.documents=[{id:'wip',type:'production',start:TEST_TODAY,end:TEST_TODAY,lines:[{key:'w:a',qty:'2',unit:'ML'}]}];
  await t.click('edit',{soId:'wip'});
  assert.equal(t.activeForm().counts['w:a'].qty,'2');
  await t.click('submit');
  assert.equal(t.writes[0].input.edit_version,'0');
});

test('Stock Opname accepts an unchanged document after another transaction changes and keeps the open form on a server conflict', async () => {
  const t=runtime();
  t.data.state.documents=[{id:'tx1',type:'expense',edit_version:'v1',start:TEST_TODAY,end:TEST_TODAY,lines:[{key:'m:a',qty:'2',unit:'ML'}]}];
  await t.click('edit',{soId:'tx1'});
  t.data.state.documents.push({id:'tx2',type:'expense',edit_version:'v2',start:TEST_TODAY,end:TEST_TODAY});
  await t.click('refresh');
  t.input({soKey:'m:a',soProp:'qty'},'7');
  t.beforeWrite(()=>{throw Object.assign(Error('Tinjau transaksi terbaru sebelum melanjutkan edit.'),{code:'SO001'});});
  await t.click('submit');
  assert.equal(t.writes[0].input.edit_version,'v1');
  assert.equal(t.activeForm().counts['m:a'].qty,'7');
  assert.equal(t.activeForm().editVersion,'v1');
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
  assert.equal(t.activeForm().counts['m:a'].qty,'1');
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

test('switching filled forms confirms disposal and opens an empty form next time', async () => {
  const t=runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({soKey:'m:a',soProp:'qty'},'9');
  t.confirm(false);
  await t.ui.open('receipt');
  assert.equal(t.activeForm().kind,'expense');
  assert.equal(t.activeForm().counts['m:a'].qty,'9');
  t.confirm(true);
  await t.ui.open('receipt');
  assert.equal(t.activeForm().kind,'receipt');
  await t.ui.open('expense');
  assert.deepEqual(t.activeForm().counts,{});
  assert.equal(t.writes.length,0);
});

test('switching blank forms needs no confirmation', async () => {
  const t = runtime(); await t.ui.open('production');
  await t.ui.open('receipt');
  await t.click('cancel');
  await t.ui.open('sales');
  assert.equal(t.confirmations.length, 0);
  assert.equal(t.activeForm().kind, 'sales');
});

test('entered zero is still protected when changing forms', async () => {
  const t = runtime(); await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '0');
  t.confirm(false);
  await t.ui.open('expense');
  assert.equal(t.activeForm().counts['m:a'].qty, '0');
  assert.match(t.confirmations.at(-1), /Isian yang belum disimpan/);
});

test('reopened opname loads the recorded physical counts', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 0 }];
  await t.ui.open('expense');
  await t.ui.open('close');
  assert.equal(t.activeForm().counts['m:a'].qty, '5781');
  assert.equal(t.activeForm().counts['w:a'].qty, '0');
  assert.equal(t.activeForm().end, '2026-11-08');
  assert.doesNotMatch(t.page.innerHTML, /Draft Stock Opname dipulihkan/);
});

test('refresh fills blank correction rows and keeps entered counts', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  p.result = [{ key: 'm:a', unit: 'ML', physical: 5781 }, { key: 'w:a', unit: 'ML', physical: 200 }];
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '0');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '');
  p.result.push({ key: 'm:b', unit: 'GR', physical: 15 });
  t.data.catalog.push({ key: 'm:b', name: 'Bahan B', unit: 'GR', units: [{ unit: 'GR', factor: 1 }] });
  await t.click('refresh');
  assert.equal(t.activeForm().counts['m:a'].qty, '0');
  assert.equal(t.activeForm().counts['w:a'].qty, '200');
  assert.equal(t.activeForm().counts['m:b'].qty, '15');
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
  assert.equal(t.activeForm().counts['m:a'].qty, '42');
  assert.equal(t.activeForm().counts['w:a'].qty, '200');
  assert.equal(t.activeForm().end, TEST_TODAY);
  assert.match(t.page.innerHTML, /23 November 2026/);
  assert.match(t.page.innerHTML, /value="200"/);
});

test('cancelled correction closes its old form before the next period', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.status = 'reopened'; p.end = '2026-11-08';
  await t.ui.open('close');
  t.input({ soKey: 'm:a', soProp: 'qty' }, '5781');
  p.status = 'closed';
  t.data.state.periods.push({ id: 'next-period', start: '2026-11-08', status: 'active', opening: {} });
  await t.click('refresh');
  assert.equal(t.activeForm(), undefined);
  assert.match(t.page.innerHTML, /Periode opname sudah berubah/);
  assert.doesNotMatch(t.page.innerHTML, /class="so-panel so-form"/);
  await t.ui.open('close');
  assert.equal(t.activeForm().basePeriod, 'next-period');
  assert.equal(t.activeForm().counts['m:a'], undefined);
});

test('Stock Opname resets the form across sessions and has no recovery action', async () => {
  const t=runtime();
  await t.ui.open('close');
  t.input({soKey:'m:a',soProp:'qty'},'42');
  t.ui.reset();
  await t.ui.open('close');
  assert.equal(t.activeForm().counts['m:a'],undefined);
  assert.doesNotMatch(t.page.innerHTML,/data-so-action="(?:draft|restore)"|soDraftStatus/);
  assert.equal(t.storageAccesses(),0);
  assert.equal(t.writes.length,0);
});

test('changing just the date counts as an unsaved change', async () => {
  const t = runtime(); await t.ui.open('sales');
  t.input({ soField: 'start' }, '2026-10-20');
  t.confirm(false);
  await t.ui.open('receipt');
  assert.equal(t.activeForm().start, '2026-10-20');
  assert.match(t.confirmations.at(-1), /Isian yang belum disimpan/);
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
  assert.match(t.page.innerHTML, /aria-label="Kategori barang keluar"/);
  assert.match(t.page.innerHTML, /data-so-action="pick-choice" data-so-field="category"/);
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
  assert.equal(t.activeForm().counts['m:a'].qty, '2');
  await t.ui.open('sales');
  assert.match(t.page.innerHTML, /Riwayat Sales/);
  assert.match(t.page.innerHTML, /Belum ada riwayat hari ini/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat Barang Masuk|22 November 2026/);
  await t.click('history-more');
  assert.match(t.page.innerHTML, /22 November 2026/);
  await t.ui.open('receipt');
  assert.match(t.page.innerHTML, /Riwayat Barang Masuk/);
  assert.doesNotMatch(t.page.innerHTML, /Riwayat Sales|22 November 2026/);
  assert.deepEqual(t.activeForm().counts, {});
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
  const historyStart = css.indexOf('/* History: one box per date');
  const historyEnd = css.indexOf('/* Count results. */', historyStart);
  assert.ok(historyStart >= 0 && historyEnd > historyStart);
  const historyBlock = css.slice(historyStart, historyEnd);
  assert.doesNotMatch(historyBlock, /!important/);
  assert.match(historyBlock, /\.so-history-panel\s*\{[^}]*border-top:\s*1px solid var\(--ui-line\)/s);
  assert.match(historyBlock, /\.so-history-date, \.so-empty\s*\{[^}]*border:\s*1px solid var\(--ui-line\)/);
  assert.doesNotMatch(historyBlock, /box-shadow:\s*var\(/);
  assert.match(historyBlock, /\.so-history-date > details\[open\] > summary\s*\{[^}]*background:\s*var\(--ui-lime-soft\)/);
  assert.match(source, /<section class="so-history-panel" id="soHistory">/);
  assert.doesNotMatch(source, /<section class="so-panel so-history-panel"/);
  assert.match(source, /historyHTML\(\).*<\/section>/);
  assert.doesNotMatch(source, /\$\{form\?historyHTML\(\):''\}/);
  assert.match(historyBlock, /\.so-history-category-chip/);
  assert.doesNotMatch(historyBlock, /\.so-history-transaction/);
  assert.match(css, /:is\(\.so-history-link,[^{]*\{\s*border-color:\s*transparent;\s*background:\s*none;\s*box-shadow:\s*none;/);
  assert.match(source, /so-date-material-row--actions/);
  assert.doesNotMatch(source, /class="so-history-transactions"/);
  assert.doesNotMatch(source, /class="so-history-transaction"/);
  assert.doesNotMatch(source, /Transaksi per bukti/);
  assert.match(source, /class="so-history-category-chip"/);
  assert.match(source, /Tampilkan tanggal sebelumnya/);
  assert.match(historyBlock, /\.so-date-material-row, \.so-opening-lines > div\s*\{[^}]*font-size: 13px/);
  assert.match(historyBlock, /\.so-history-category-chip, \.so-history-tag\s*\{[^}]*font: 700 12px/);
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

test('an open Stock Awal form is invalidated by an external reset', async () => {
  const t = runtime(); const p = t.data.state.periods[0];
  p.status = 'opening_pending'; p.opening_reset_at = 'reset-1';
  await t.ui.open('initial'); t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  assert.equal(t.activeForm().counts['m:a'].qty, '9');
  p.opening_reset_at = 'reset-2'; t.ui.render();
  assert.equal(t.activeForm(), undefined);
  await t.ui.open('initial');
  assert.doesNotMatch(t.page.innerHTML, /data-so-key="m:a"[^>]*value="9"/);
  assert.equal(t.activeForm().resetMarker, 'reset-2');
});

test('closing a filled form asks before discarding it', async () => {
  const t=runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({soKey:'m:a',soProp:'qty'},'9');
  t.confirm(false); await t.click('cancel');
  assert.equal(t.activeForm().counts['m:a'].qty,'9');
  t.confirm(true); await t.click('cancel');
  assert.equal(t.activeForm(),undefined);
  await t.ui.open('expense');
  assert.deepEqual(t.activeForm().counts,{});
  assert.equal(t.writes.length,0);
});

test('Move saves like any other Barang Keluar category, without a destination', async () => {
  const t = runtime(); t.data.targets = [{ id: 'destination', name: 'Outlet' }];
  await t.ui.open('expense');
  await t.click('expense-add', { soItemKey: 'm:a' });
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  await t.pick({ soField: 'category' }, 'Move');
  assert.doesNotMatch(t.page.innerHTML, /data-so-field="target"|data-so-map=|Belum ada outlet/);
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].input.category, 'Move');
  assert.equal(t.writes[0].input.target, null);
  assert.deepEqual(t.writes[0].input.mapping, []);
  assert.equal(t.toasts.at(-1), 'Barang Keluar berhasil disimpan.');
});

test('Barang Keluar saves its keterangan with the transaction', async () => {
  const t = runtime(); await t.ui.open('expense');
  assert.match(t.page.innerHTML, /<input type="text" data-so-field="note" maxlength="200"/);
  await t.click('expense-add', { soItemKey: 'm:a' });
  t.input({ soKey: 'm:a', soProp: 'qty' }, '2');
  t.input({ soField: 'note' }, '  Buat event  ');
  await t.click('submit');
  assert.equal(t.writes[0].input.lines[0].note, 'Buat event');
});

test('failed transaction keeps the open form and reuses the same request on retry', async () => {
  const t = runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9'); t.writeFails(true);
  await t.click('submit');
  assert.equal(t.activeForm().counts['m:a'].qty, '9');
  assert.match(t.page.innerHTML, /Koneksi terputus/);
  t.writeFails(false); await t.click('submit');
  assert.equal(t.writes[0].request, t.writes[1].request);
  assert.deepEqual(t.writes[0].input, t.writes[1].input);
  assert.equal(t.activeForm(), undefined);
});

test('a pending Stock Awal blocks a transaction and keeps the open form available', async () => {
  const t=runtime(); await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({soKey:'m:a',soProp:'qty'},'2');
  t.data.state.periods[0].status='opening_pending';
  await t.click('refresh');
  await t.click('submit');
  assert.match(t.page.innerHTML,/Konfirmasi Stock Awal sebelum menyimpan transaksi/);
  assert.doesNotMatch(t.page.innerHTML,/tersimpan sebagai draft/);
  assert.equal(t.activeForm().counts['m:a'].qty,'2');
  assert.equal(t.writes.length,0);
  t.data.state.periods[0].status='active';
  await t.click('refresh');
  await t.click('submit');
  assert.equal(t.writes[0].input.lines[0].qty,'2');
});

test('new WIP entry defaults to today and blocks a closed month date', async () => {
  const t=runtime();
  t.data.state.periods[0].start='2026-10-01';
  t.data.state.periods[0].status='closed';
  t.data.state.periods.push({id:'november',start:'2026-11-01',status:'active',opening:{}});
  await t.ui.open('production');
  t.input({soKey:'w:a',soProp:'qty'},'1');
  assert.equal(t.activeForm().end,TEST_TODAY);
  assert.equal(t.activeForm().counts['w:a'].qty,'1');
  assert.doesNotMatch(t.page.innerHTML,/Draft Produksi WIP dipulihkan/);
  t.input({soField:'end'},'2026-10-23');
  t.ui.render();
  assert.match(t.page.innerHTML,/Tanggal 23 Oktober 2026 berada di bulan yang sudah ditutup/);
  await t.click('submit');
  assert.equal(t.writes.length,0);
  assert.equal(t.activeForm().counts['w:a'].qty,'1');
  assert.match(t.toasts.at(-1),/bulan yang sudah ditutup/);
  t.input({soField:'end'},TEST_TODAY);
  await t.click('submit');
  assert.equal(t.writes.length,1);
  assert.equal(t.writes[0].input.end,TEST_TODAY);
});

test('editing an existing WIP production retains its recorded date', async () => {
  const t=runtime();
  t.data.state.documents.push({id:'production-old',type:'production',edit_version:'v1',start:TEST_YESTERDAY,end:TEST_YESTERDAY,
    lines:[{key:'w:a',qty:'1',unit:'ML'}]});
  await t.click('edit',{soId:'production-old'});
  assert.equal(t.activeForm().end,'2026-11-22');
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
  assert.doesNotMatch(panel, /Simpan Draft/);
  assert.match(panel, /Tutup Form/);
  assert.match(panel, /Konfirmasi/);
  assert.match(html, /class="so-layout-table"/);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '1.5');
  assert.equal(t.activeForm().counts['m:a'].qty, '1.5');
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

test('searching the count table hides rows but still saves their typed counts', async () => {
  const t = runtime();
  await t.ui.open('close');
  const html = t.page.innerHTML;
  assert.match(html, /<span class="flt-label">Cari barang\.\.\.<\/span><input type="search" data-so-count-search/);
  // Stand-ins for the rendered rows, in page order, so the filter can toggle them.
  const rows = [...html.matchAll(/<tr( class="so-table-group")?(?: data-so-item="([^"]*)")?>/g)].filter(m => m[1] || m[2])
    .map(m => ({ hidden: false, group: !!m[1], dataset: m[2] ? { soItem: m[2] } : {} }));
  rows.forEach((row, i) => { row.nextElementSibling = rows[i + 1] || null; });
  assert.deepEqual(rows.map(row => row.dataset.soItem || 'group'), ['susu', 'group', 'wip']);
  const empty = { hidden: true }, querySelector = t.page.querySelector;
  t.page.querySelectorAll = selector => selector === '[data-so-item]' ? rows.filter(row => !row.group) : [];
  t.page.querySelector = selector => selector === '.so-table-group' ? rows.find(row => row.group) : selector === '[data-so-count-empty]' ? empty : querySelector(selector);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '7');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  t.input({ soCountSearch: '' }, 'WIP');
  assert.deepEqual(rows.map(row => row.hidden), [true, false, false]);
  t.input({ soCountSearch: '' }, 'susu');
  assert.deepEqual(rows.map(row => row.hidden), [false, true, true]);
  t.input({ soCountSearch: '' }, 'zzz');
  assert.deepEqual(rows.map(row => row.hidden), [true, true, true]);
  assert.equal(empty.hidden, false);
  await t.click('submit');
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].action, 'close');
  assert.deepEqual(t.writes[0].input.counts, { 'm:a': { qty: '7', unit: 'ML' }, 'w:a': { qty: '0', unit: 'ML' } });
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
 assert.equal(t.activeForm().counts['m:a'].invoice_total,'25000');
 assert.equal(t.activeForm().counts['m:a'].qty,'3');
 await t.click('submit');
 assert.equal(t.writes.at(-1).input.lines.length,1);
 assert.equal(t.writes.at(-1).input.lines[0].qty,'3');
 assert.equal(t.writes.at(-1).input.lines[0].unit,'ML');
 assert.equal(t.writes.at(-1).input.lines[0].invoice_total,'25000');
});

test('Barang Masuk edit preserves the recorded quantity, invoice and note', async () => {
  const t=runtime();
  t.data.state.documents.push({id:'receipt',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,
    lines:[{key:'m:a',qty:'3',unit:'ML',invoice_total:'25000',note:'INV-2026-001'}]});
  await t.click('edit',{soId:'receipt'});
  assert.match(t.page.innerHTML,/value="25000"/);
  assert.deepEqual(t.activeForm().receiptItems,['m:a']);
  await t.click('submit');
  assert.deepEqual(t.writes[0].input.lines,[{key:'m:a',qty:'3',unit:'ML',invoice_total:'25000',note:'INV-2026-001'}]);
});

test('Barang Masuk removes an item from the form and avoids sending it',async()=>{
 const t=runtime();await t.ui.open('receipt');
 await t.click('receipt-add',{soItemKey:'m:a'});
 t.input({soKey:'m:a',soProp:'qty'},'4');
 await t.click('receipt-remove',{soItemKey:'m:a'});
 assert.equal(t.activeForm().counts['m:a'],undefined);
 assert.equal(t.activeForm().receiptItems.length,0);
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



test('cancelling one item after editing a receipt leaves the other item and invoice in history',async()=>{
 const t=runtime();
 t.data.catalog[0].name='Apple Juice';
 t.data.catalog.push({key:'m:b',name:'Dulce',unit:'CAN',units:[{unit:'CAN',factor:1}]});
 const apple={key:'m:a',qty:'1',unit:'ML',invoice_total:'',note:'Bukti uji'};
 const dulce={key:'m:b',qty:'1',unit:'CAN',invoice_total:'12000',note:'Bukti uji'};
 const postings=lines=>lines.map(line=>({key:line.key,name:t.data.catalog.find(item=>item.key===line.key).name,qty:Number(line.qty),unit:line.unit}));
 const receipt={id:'receipt-multi',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,edit_version:'original',lines:[apple,dulce],postings:postings([apple,dulce])};
 t.data.state.documents=[receipt];
 t.beforeWrite(input=>{
  if(input.lines)Object.assign(receipt,{lines:input.lines,postings:postings(input.lines),edit_version:'updated-'+t.writes.length});
  else receipt.void=true;
 });
 await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/data-so-action="void" data-so-id="receipt-multi" data-so-key="m:a"/);
 assert.match(t.page.innerHTML,/data-so-action="void" data-so-id="receipt-multi" data-so-key="m:b"/);
 await t.click('edit',{soId:receipt.id});
 t.input({soProp:'qty',soKey:'m:a'},'2');
 await t.click('submit');
 await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/Apple Juice<\/span><strong>2 ML/);
 await t.click('void',{soId:receipt.id,soKey:'m:a'});
 assert.equal(t.writes.at(-1).action,'save');
 assert.deepEqual(t.writes.at(-1).input,{
  id:receipt.id,type:'receipt',start:TEST_TODAY,end:TEST_TODAY,edit_version:'updated-1',lines:[dulce]
 });
 assert.match(t.confirmations.at(-1),/Batalkan Apple Juice/);
 assert.doesNotMatch(t.page.innerHTML,/Apple Juice<\/span><strong>/);
 assert.match(t.page.innerHTML,/Dulce<\/span><strong>1 CAN/);
 assert.match(t.page.innerHTML,/Total invoice<\/dt><dd>Rp12\.000/);
});

test('grouped Barang Masuk history exposes per-transaction cancellation and updates stock',async()=>{
 const t=runtime();
 t.data.state.documents=[{id:'receipt-1',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'m:a',name:'Susu',qty:10,unit:'ML'}]}];
 await t.ui.open('receipt');
 assert.match(t.page.innerHTML,/data-so-action="void" data-so-id="receipt-1"/);
 await t.click('void',{soId:'receipt-1',soKey:'m:a'});
 assert.equal(t.writes.at(-1).action,'void');
 assert.equal(t.writes.at(-1).input.id,'receipt-1');
});

test('receipt item cancellation refuses to drop other items when the original lines are incomplete',async()=>{
 const t=runtime();
 t.data.state.documents=[{id:'receipt-legacy',period_id:'period',type:'receipt',start:TEST_TODAY,end:TEST_TODAY,
  lines:[{key:'m:a',qty:'10',unit:'ML'}],
  postings:[{key:'m:a',name:'Apple Juice',qty:10,unit:'ML'},{key:'m:b',name:'Dulce',qty:1,unit:'CAN'}]}];
 await t.ui.open('receipt');
 await t.click('void',{soId:'receipt-legacy',soKey:'m:a'});
 assert.equal(t.writes.length,0);
 assert.match(t.toasts.at(-1),/Rincian transaksi tidak lengkap/);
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
 assert.match(parts.inserted[0].html,/data-so-action="receipt-remove"/);
 assert.doesNotMatch(parts.inserted[0].html,/data-so-action="receipt-remove"[^>]*disabled/);
 t.input({soKey:'m:a',soProp:'qty'},'3');
 t.input({soKey:'m:a',soProp:'invoice_total'},'25000');
 await t.click('receipt-add',{soItemKey:'m:b'});
 assert.equal(t.pageRenders(),renders);
 assert.match(parts.inserted[1].html,/<strong>Gula<\/strong>/);
 assert.equal(t.activeForm().counts['m:a'].invoice_total,'25000');
 assert.deepEqual(t.activeForm().receiptItems,['m:b','m:a']);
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
 assert.equal(t.activeForm().id,'receipt-legacy');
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
  assert.equal(t.activeForm().counts['m:a'].qty,'2');
  assert.equal(t.activeForm().counts['m:a'].unit,'LITER');
  assert.match(t.page.innerHTML, /data-so-value="LITER" aria-pressed="true"/);
  await t.click('submit');
  assert.equal(t.writes.at(-1).input.lines[0].unit,'LITER');
});

test('Excel import replaces form values only after approval and never writes a transaction', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'2');
  t.setExcel({readFile:async()=>({'s:a':{qty:'9'}})});
  t.confirm(false); await t.importFile({});
  assert.equal(t.activeForm().counts['s:a'].qty,'2');
  t.confirm(true); await t.importFile({});
  assert.equal(t.activeForm().counts['s:a'].qty,'9');
  assert.equal(t.writes.length,0);
});

test('Excel import preserves existing form values if file validation fails', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'2');
  t.setExcel({readFile:async()=>{throw Error('File tidak cocok');}});
  await t.importFile({}); assert.equal(t.activeForm().counts['s:a'].qty,'2');
  assert.match(t.page.innerHTML,/File tidak cocok/);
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
  assert.deepEqual(t.toasts, ['Template Excel siap diunduh.', 'Hasil Excel siap diunduh.', '2 jumlah masuk ke form.']);
  assert.equal(t.writes.length, 0);
  t.setExcel({ exportFile: async () => { throw Error('Download ditolak.'); } });
  await t.click('excel-form');
  assert.match(t.toasts.at(-1), /Unduh Excel gagal\. Download ditolak\./);
  t.setExcel({ readFile: async () => { throw Error('Rumus tidak didukung.'); } });
  await t.importFile({});
  assert.match(t.page.innerHTML, /Rumus tidak didukung\./);
  assert.match(t.toasts.at(-1), /Impor Excel gagal/);
  assert.equal(t.activeForm().counts['m:a'].qty, '9');
  t.writeFails(true);
  await t.click('submit');
  assert.match(t.toasts.at(-1), /Gagal menyimpan/);
  assert.equal(t.activeForm().counts['m:a'].qty, '9');
  t.writeFails(false);
  await t.click('submit');
  assert.equal(t.toasts.at(-1), 'Stock Opname selesai dan tersimpan.');
});

test('Stock Opname confirms saves for each transaction form', async () => {
  const cases = [
    ['receipt', 'm:a', 'Barang Masuk'],
    ['expense', 'm:a', 'Barang Keluar'],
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
  await move.pick({ soField: 'category' }, 'Move');
  await move.click('expense-add', { soItemKey: 'm:a' });
  move.input({ soKey: 'm:a', soProp: 'qty' }, '2');
  await move.click('submit');
  assert.equal(move.toasts.at(-1), 'Barang Keluar berhasil disimpan.');
});

test('save confirms before the new stock view arrives and reload can recover a failed read', async () => {
  const t=runtime();
  let rejectRead,reads=0;
  const pending=new Promise((_,reject)=>{rejectRead=reject;});
  t.readAfterWrite(()=>{reads++;return pending;});
  await t.ui.open('expense');
  await t.click('expense-add',{soItemKey:'m:a'});
  t.input({soKey:'m:a',soProp:'qty'},'2');
  await t.click('submit');
  assert.equal(t.dialog().open,false);
  assert.equal(t.activeForm(),undefined);
  assert.equal(t.toasts.at(-1),'Barang Keluar berhasil disimpan.');
  assert.equal(reads,1);
  assert.match(t.page.innerHTML,/Memuat data stok terbaru/);
  assert.doesNotMatch(t.page.innerHTML,/so-layout-ledger/);
  rejectRead(Error('Koneksi terputus'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(t.page.innerHTML,/Perubahan sudah tersimpan.*Tekan Muat Ulang/);
  assert.doesNotMatch(t.page.innerHTML,/so-layout-ledger/);
  await t.ui.open('expense');
  assert.equal(t.activeForm(),undefined);
  t.readAfterWrite(async()=>{reads++;});
  await t.click('refresh');
  assert.equal(reads,2);
  assert.equal(t.writes.length,1);
  assert.match(t.page.innerHTML,/so-layout-ledger/);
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
  assert.equal(t.activeForm().counts['w:a'].qty, '2');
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
    assert.equal(t.dialog().open, false);
    assert.match(t.toasts.at(-1), /Barang Masuk berhasil/);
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
  await t.click('void', { soId: doc.id, soKey: 'm:a' });
  assert.match(t.toasts.at(-1), /Susu dibatalkan dari transaksi/);

  t.writeFails(true);
  await t.click('void', { soId: doc.id, soKey: 'm:a' });
  assert.match(t.toasts.at(-1), /Pembatalan transaksi gagal\. Koneksi terputus/);
  t.writeFails(false);

  const move = { id: 'move-1', type: 'expense', category: 'Move', target: 'destination', start: TEST_TODAY, end: TEST_TODAY, postings: [{ key: 'm:a', name: 'Susu', qty: -2, unit: 'ML' }] };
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
  assert.equal(t.toasts.at(-1), 'Stock Awal dikonfirmasi. Transaksi sekarang bisa disimpan.');

  t.data.state.periods[0].status = 'reopened';
  await t.click('reset-opening');
  assert.match(t.toasts.at(-1), /Stock Awal dikosongkan/);
});

test('reopening a closed month names both months and uses a red confirm button', async () => {
  const t = runtime();
  t.data.state.periods.unshift({ id: 'oct', start: '2026-10-01', status: 'closed', opening: {} });
  t.ui.render();
  assert.match(t.page.innerHTML, /data-so-action="reopen"[^>]*><svg[\s\S]*?<\/svg>Buka Kembali Opname Oktober 2026<\/button>/);
  await t.click('reopen');
  assert.ok(t.confirmations.includes('Opname Oktober 2026 akan dibuka lagi untuk dikoreksi. November 2026 ditahan sampai hasil koreksi dikonfirmasi.'));
  assert.equal(t.dialog().buttons['[data-so-accept]'].className, 'so-danger');
  assert.deepEqual(t.writes.map(w => [w.action, w.input]), [['reopen', { month: '2026-10-01' }]]);
});

test('saving a transaction works without access to browser storage', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'2');
  await t.click('submit');
  assert.equal(t.storageAccesses(),0);
  assert.equal(t.writes.length,1);
  assert.equal(t.activeForm(),undefined);
  assert.match(t.toasts.at(-1),/Sales berhasil disimpan/);
});

test('opname template leaves physical counts blank even when the form is filled', async () => {
  const t=runtime(); await t.ui.open('close');
  t.input({soKey:'m:a',soProp:'qty'},'42');
  let exported; t.setExcel({exportFile:async value=>{exported=value;}});
  await t.click('excel-form');
  assert.equal(exported.kind,'close');
  assert.equal(exported.rows.find(row=>row.key==='m:a').qty,'');
  assert.equal(exported.rows.find(row=>row.key==='m:a').unit,'ML');
  assert.equal(t.activeForm().counts['m:a'].qty,'42');
  assert.equal(t.writes.length,0);
});

test('sales template leaves quantities blank even when the form is filled', async () => {
  const t=runtime(); await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'42');
  let exported; t.setExcel({exportFile:async value=>{exported=value;}});
  await t.click('excel-form');
  assert.equal(exported.kind,'sales');
  assert.equal(exported.rows.find(row=>row.key==='s:a').qty,'');
  assert.equal(exported.rows.find(row=>row.key==='s:a').name,'Menu');
  assert.equal(t.activeForm().counts['s:a'].qty,'42');
  assert.equal(t.writes.length,0);
});

test('feature history stays isolated when switching forms', async () => {
  const t=runtime();
  t.data.state.documents=[
    {id:'expense-history',period_id:'period',type:'expense',category:'Waste',start:dateOffset(3),end:dateOffset(3),postings:[{key:'m:a',name:'Susu',qty:-4,unit:'ML'}]},
    {id:'production-history',period_id:'period',type:'production',start:dateOffset(2),end:dateOffset(2),postings:[{key:'w:a',name:'WIP',qty:5,unit:'ML'}]},
    {id:'sales-history',period_id:'period',type:'sales',start:TEST_TODAY,end:TEST_TODAY,postings:[{key:'s:a',name:'Menu',qty:3,unit:'PCS'}]}
  ];
  await t.ui.open('sales');
  t.input({soKey:'s:a',soProp:'qty'},'12');
  assert.match(t.page.innerHTML,/Riwayat Sales/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Barang Keluar|Riwayat Produksi WIP/);
  await t.ui.open('expense');
  assert.match(t.page.innerHTML,/Riwayat Barang Keluar/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Sales|Riwayat Produksi WIP/);
  assert.equal(t.activeForm().counts['s:a'],undefined);
  await t.ui.open('production');
  assert.match(t.page.innerHTML,/Riwayat Produksi WIP/);
  assert.doesNotMatch(t.page.innerHTML,/Riwayat Sales|Riwayat Barang Keluar/);
  await t.click('history-more');
  assert.match(t.page.innerHTML,/Riwayat Produksi WIP/);
  assert.equal(t.writes.length,0);
});

test('Pengeluaran search results become visible while typing and redundant notices are omitted', async () => {
 const t=runtime(); await t.ui.open('expense');
 assert.doesNotMatch(t.page.innerHTML,/Belum ada barang dipilih/);
 assert.match(t.page.innerHTML,/data-so-expense-results[^>]*><\/div>/);
 assert.doesNotMatch(t.page.innerHTML,/id="soDraftStatus"/);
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
 assert.doesNotMatch(t.page.innerHTML,/aria-label="Barang Keluar (?:Susu|WIP)"/);
 t.input({soExpenseSearch:''},'su'); assert.match(t.searchResults.innerHTML,/data-so-item-key="m:a"/);
 await t.click('expense-add',{soItemKey:'m:a'}); t.input({soKey:'m:a',soProp:'qty'},'5');
 t.input({soExpenseSearch:''},'wip'); assert.match(t.searchResults.innerHTML,/data-so-item-key="w:a"/);
 await t.click('expense-add',{soItemKey:'w:a'}); t.input({soKey:'w:a',soProp:'qty'},'3');
 await t.click('expense-add',{soItemKey:'w:a'});
 assert.deepEqual(t.activeForm().expenseItems,['m:a','w:a']);
 await t.click('submit');
 assert.equal(t.writes[0].input.lines.length,2);
 assert.equal(t.writes[0].input.lines[0].qty,'5'); assert.equal(t.writes[0].input.lines[1].qty,'3');
});

test('editing Pengeluaran loads recorded material and WIP lines', async () => {
  const t=runtime();
  t.data.state.documents.push({id:'expense',type:'expense',start:'2026-11-01',end:'2026-11-01',
    lines:[{key:'m:a',qty:'7',unit:'ML'},{key:'w:a',qty:'0',unit:'ML'}]});
  await t.click('edit',{soId:'expense'});
  assert.match(t.page.innerHTML,/aria-label="Barang Keluar Susu" value="7"/);
  assert.match(t.page.innerHTML,/aria-label="Barang Keluar WIP" value="0"/);
  await t.click('submit');
  assert.equal(t.writes[0].input.lines[0].qty,'7');
  assert.equal(t.writes[0].input.end,'2026-11-01');
});

test('reopening a fresh Pengeluaran form starts on today', async () => {
  const t=runtime(); await t.ui.open('expense');
  t.input({soField:'end'},TEST_YESTERDAY);
  await t.click('cancel');
  await t.ui.open('expense');
  assert.equal(t.activeForm().start,TEST_TODAY);
  assert.equal(t.activeForm().end,TEST_TODAY);
  assert.match(t.page.innerHTML,/data-so-field="end"[^>]*><span>23 November 2026<\/span>/);
  assert.equal(t.writes.length,0);
});

test('refresh keeps the selected date of the open Pengeluaran form', async () => {
  const t=runtime(); await t.ui.open('expense');
  t.input({soField:'end'},TEST_YESTERDAY);
  await t.click('refresh');
  assert.match(t.page.innerHTML,/data-so-field="end"[^>]*><span>22 November 2026<\/span>/);
  assert.equal(t.activeForm().end,TEST_YESTERDAY);
});

test('removing an expense item clears only its form values and Move mapping', async () => {
 const t=runtime(); await t.ui.open('expense');
 await t.click('expense-add',{soItemKey:'m:a'}); await t.click('expense-add',{soItemKey:'w:a'});
 const item=t.page.innerHTML.split('<article class="so-receipt-extra-item">').find(part=>part.includes('<strong>Susu</strong>'))||'';
 assert.match(item,/data-so-action="expense-remove" data-so-item-key="m:a"[^>]*>Hapus<\/button>/);
 assert.match(item,/<details class="so-unit-dropdown"/);
 t.input({soKey:'m:a',soProp:'qty'},'5'); t.input({soKey:'w:a',soProp:'qty'},'3');
 t.input({soMap:'m:a'},'m:destination'); await t.click('expense-remove',{soItemKey:'m:a'});
 assert.equal(t.activeForm().counts['m:a'],undefined);
 assert.equal(t.activeForm().mapping['m:a'],undefined);
 assert.equal(t.activeForm().counts['w:a'].qty,'3');
 await t.click('submit'); assert.equal(t.writes[0].input.lines.length,1);
 assert.equal(t.writes[0].input.lines[0].key,'w:a');
});

test('a Move saved with a destination keeps item, destination and mapping when submitting', async () => {
 const t=runtime(); t.data.targets=[{id:'destination',name:'Outlet'}];
 await t.ui.open('expense');
 await t.pick({soField:'category'},'Move');
 await t.click('expense-add',{soItemKey:'m:a'});
 t.input({soField:'target'},'destination');
 t.input({soKey:'m:a',soProp:'qty'},'5');
 t.input({soMap:'m:a'},'m:destination');
 await t.click('submit');
 assert.equal(t.writes[0].input.target,'destination');
 assert.equal(t.writes[0].input.mapping[0].target,'m:destination');
  assert.equal(t.writes[0].input.lines[0].qty,'5');
  assert.ok(t.confirmations.some(msg=>msg.includes('ke Outlet')&&msg.includes('Susu: 5 ML')));
});

test('expense category opens the house list picker and still saves the same category value', async () => {
 const t=runtime(); await t.ui.open('expense');
 assert.doesNotMatch(t.page.innerHTML, /so-category-dropdown|data-so-action="expense-category"/);
 const trigger=t.page.innerHTML.match(/<button[^>]*data-so-field="category"[^>]*>/)[0];
 assert.match(trigger, /data-so-action="pick-choice"/);
 assert.match(trigger, /aria-label="Kategori barang keluar"/);
 const options=JSON.parse(trigger.match(/data-so-options="([^"]*)"/)[1].replaceAll('&quot;','"'));
 assert.deepEqual(options.map(o=>o.value),['Kalibrasi','RnD','QC','Suplies','Move','Waste','Lainnya']);
 await t.click('expense-add',{soItemKey:'m:a'}); t.input({soKey:'m:a',soProp:'qty'},'5');
 await t.click('pick-choice',{soField:'category',soTitle:'Pilih kategori',soOptions:JSON.stringify(options)});
 assert.match(t.dialog().innerHTML, /data-choice-value="Waste" class="is-selected"/);
 await t.dialog().choose('Kalibrasi');
 assert.equal(t.activeForm().category,'Kalibrasi');
 assert.equal(t.activeForm().counts['m:a'].qty,'5');
 assert.match(t.page.innerHTML, /data-so-field="category"[^>]*><span>Kalibrasi<\/span>/);
 await t.pick({soField:'category'},'Bukan kategori');
 assert.equal(t.activeForm().category,'Kalibrasi');
 await t.click('submit'); assert.equal(t.writes[0].input.category,'Kalibrasi');
});

test('expense selection updates form sections without replacing page or form', async () => {
 const t=runtime(); t.data.catalog[0].units.push({unit:'Botol',factor:1000});
 await t.ui.open('expense'); t.enableExpenseParts(); const before=t.pageRenders();
 await t.click('expense-add',{soItemKey:'m:a'});
 assert.equal(t.pageRenders(),before); assert.match(t.parts.rows.innerHTML,/Barang Keluar Susu/);
 t.input({soKey:'m:a',soProp:'qty'},'4');
 await t.pick({soField:'category'},'Move');
 assert.equal(t.pageRenders(),before); assert.match(t.parts.toolbar.innerHTML,/data-so-field="category"[^>]*><span>Move<\/span>/);
 await t.click('unit-option',{soKey:'m:a',soValue:'Botol'});
 assert.equal(t.pageRenders(),before);
 assert.equal(t.activeForm().counts['m:a'].qty,'4');
 assert.equal(t.activeForm().counts['m:a'].unit,'Botol');
 assert.equal(t.activeForm().category,'Move');
 assert.equal(t.writes.length,0);
});

test('Stock Opname table names every column and takes inline physical counts during opname', async () => {
  const t = runtime();
  await t.ui.open('close');
  t.ui.render();
  assert.match(t.page.innerHTML, /class="so-table-header-pill">STOK AWAL<\/span>/);
  assert.match(t.page.innerHTML, /class="so-table-header-pill">STOK FISIK<\/span>/);
  assert.match(t.page.innerHTML, /class="so-physical-input"[^>]*data-so-key="m:a"[^>]*placeholder="Isi"/);
  t.input({soKey:'m:a',soProp:'qty'},'17');
  assert.equal(t.activeForm().counts['m:a'].qty,'17');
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
    assert.equal(t.activeForm().end, countedAt);
    assert.equal(t.activeForm().counts['m:a'].qty, '10');
    assert.equal(t.activeForm().counts['w:a'].qty, '0');
    await t.click('submit');
    assert.equal(t.writes.length, 1);
    assert.equal(t.writes[0].input.month, start);
    assert.equal(t.writes[0].input.date, countedAt);
    assert.deepEqual(t.writes[0].input.counts, { 'm:a': { qty: '10', unit: 'ML' }, 'w:a': { qty: '0', unit: 'ML' } });
  }
});

test('refresh syncs the actual count date without replacing quantities entered in a correction', async () => {
  const t=runtime(), p=t.data.state.periods[0];
  Object.assign(p,{end:'2026-11-30',counted_at:'2026-11-20',status:'reopened',
    physical:{'m:a':10,'w:a':0},result:[{key:'m:a',unit:'ML',physical:7},{key:'w:a',unit:'ML',physical:5}]});
  await t.ui.open('close');
  t.input({soKey:'m:a',soProp:'qty'},'42');
  t.input({soKey:'w:a',soProp:'qty'},'');
  p.counted_at='2026-11-21';
  await t.click('refresh');
  assert.equal(t.activeForm().end,p.counted_at);
  assert.equal(t.activeForm().counts['m:a'].qty,'42');
  assert.equal(t.activeForm().counts['w:a'].qty,'0');
});


test('Stock Opname close targets the month selected in the navigator', async () => {
  const t = runtime();
  t.data.state.periods.push({ id: 'dec', previous_id: 'period', start: '2026-12-01', status: 'active', opening: {} });
  t.data.month = '2026-12';
  t.ui.render();
  await t.click('month-prev');
  assert.match(t.page.innerHTML, /November 2026/);
  await t.ui.open('close');
  const documentDate = t.activeForm().end;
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
  assert.equal(t.activeForm().start, '2026-11-30');
  assert.equal(t.activeForm().end, '2026-12-01');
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

test('switching months discards an unsaved count only after confirmation', async () => {
  const t=runtime();
  t.data.state.periods.unshift({id:'oct',start:'2026-10-01',status:'reopened',opening:{}});
  await t.click('month-prev');
  await t.ui.open('close');
  t.input({soKey:'m:a',soProp:'qty'},'48');
  t.confirm(false); await t.click('month-next');
  assert.equal(t.activeForm().counts['m:a'].qty,'48');
  assert.match(t.page.innerHTML,/so-month-name">Oktober 2026/);
  t.confirm(true); await t.click('month-next');
  assert.equal(t.activeForm(),undefined);
  await t.click('month-prev');
  await t.ui.open('close');
  assert.deepEqual(t.activeForm().counts,{});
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
  assert.equal(t.activeForm().counts['w:a'].qty, '0');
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

test('history opens the recorded transaction after discarding an edit and hides actions on an adjusted Move', async () => {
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
  assert.equal(t.activeForm().counts['m:a'].qty, '5');
});

test('Stock Opname notices stay compact and do not render as large colored cards', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /\.so-notice\s*\{[^}]*padding:\s*0;[^}]*background:\s*transparent;[^}]*border:\s*0;/);
  assert.match(css, /\.so-warning\s*\{[^}]*color:/);
  assert.doesNotMatch(css, /\.so-warning\s*\{[^}]*(?:background|border):/);
});

test('Stock Opname feature forms do not show explanatory text beneath the title', async () => {
  const t=runtime();
  for (const kind of ['receipt','expense','production','sales','close']) {
    await t.ui.open(kind);
    assert.match(t.page.innerHTML,/class="so-form-head"><span class="so-icon-tile"><svg[^>]*>(?:(?!<\/svg>).)*<\/svg><\/span><h2>[^<]+<\/h2><\/header>/);
    assert.doesNotMatch(t.page.innerHTML,/Catat barang yang digunakan atau dipindahkan|Isi jumlah batch|Pilih rentang tanggal|Catat bahan dan suplies yang diterima|Cocokkan stok sistem dengan fisik/);
  }
});

test('Stock Opname transaction icons are aligned and sized consistently', () => {
  const css = contentsOfStockOpnameStyles();
  assert.match(css, /\.so-transaction-button\s*\{[^}]*justify-content:\s*flex-start;[^}]*gap:\s*12px;/);
  assert.match(css, /\.so-icon-tile\s*\{[^}]*flex:\s*0 0 auto;[^}]*width:\s*36px;[^}]*height:\s*36px;/);
  assert.match(css, /\.so-icon-tile > svg\s*\{\s*width:\s*20px;\s*height:\s*20px;/);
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
 assert.equal(t.activeForm().id,'production-11111111');
});

const oldSyrup = { key: 'm:old', name: 'Sirup Lama', unit: 'ML', units: [{ unit: 'ML', factor: 1 }] };

test('a deactivated item leaves the table, the count, the template and every input list at once', async () => {
  const t = runtime(), p = t.data.state.periods[0];
  p.opening = { 'm:a': 10, 'm:old': 500 };
  p.opening_catalog = [oldSyrup, { key: 'w:old', name: 'WIP Lama', unit: 'ML', yield: 100 }, { key: 's:old', name: 'Menu Lama' }];
  t.data.state.documents = [{ id: 'r', period_id: 'period', type: 'receipt', start: TEST_TODAY, end: TEST_TODAY, postings: [{ ...oldSyrup, qty: 5 }] }];
  t.ui.render();
  assert.match(t.page.innerHTML, /Susu/);
  assert.doesNotMatch(t.page.innerHTML, /Lama/);
  await t.ui.open('close');
  let template;
  t.setExcel({ exportFile: async context => { template = Array.from(context.rows, row => row.key); } });
  await t.click('excel-form');
  assert.deepEqual(template, ['m:a', 'w:a']);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '9');
  t.input({ soKey: 'w:a', soProp: 'qty' }, '0');
  await t.click('submit');
  assert.deepEqual(Object.keys(t.writes[0].input.counts), ['m:a', 'w:a']);
  for (const kind of ['sales', 'production']) {
    await t.ui.open(kind);
    assert.doesNotMatch(t.page.innerHTML, /Lama/);
  }
  for (const [kind, field] of [['receipt', 'soReceiptSearch'], ['expense', 'soExpenseSearch']]) {
    await t.ui.open(kind);
    t.input({ [field]: '' }, 'lama');
    assert.match(t.searchResults.innerHTML, /Tidak ada barang/);
  }
});

test('editing a transaction keeps a line whose item or menu was deactivated later', async () => {
  const t = runtime();
  const doc = (id, type, more) => ({ id, period_id: 'period', type, start: TEST_TODAY, end: TEST_TODAY, edit_version: '1', ...more });
  t.data.state.documents = [
    doc('r', 'receipt', { lines: [{ key: 'm:old', qty: '5', unit: 'ML' }, { key: 'm:a', qty: '2', unit: 'ML' }], postings: [{ ...oldSyrup, qty: 5 }, { key: 'm:a', name: 'Susu', unit: 'ML', qty: 2 }] }),
    doc('s', 'sales', { lines: [{ key: 's:old', qty: '3' }, { key: 's:a', qty: '1' }], postings: [{ key: 'm:a', name: 'Susu', unit: 'ML', qty: -4 }], catalog_snapshot: { menus: [{ id: 'old', nama_menu: 'Menu Lama' }, { id: 'a', nama_menu: 'Menu' }] } })
  ];
  const saved = () => t.writes.at(-1).input.lines.map(line => [line.key, line.qty]);
  await t.click('edit', { soId: 'r' });
  assert.match(t.page.innerHTML, /<strong>Sirup Lama<\/strong>/);
  t.input({ soKey: 'm:a', soProp: 'qty' }, '7');
  await t.click('submit');
  assert.deepEqual(saved(), [['m:old', '5'], ['m:a', '7']]);
  await t.click('edit', { soId: 's' });
  t.input({ soKey: 's:a', soProp: 'qty' }, '4');
  await t.click('submit');
  assert.deepEqual(saved(), [['s:a', '4'], ['s:old', '3']]);
  assert.doesNotMatch(t.page.innerHTML.slice(t.page.innerHTML.indexOf('so-layout-table')), /Lama/);
});

test('a closed month keeps a deactivated item with numbers and leaves out one without any', async () => {
  const t = runtime(), p = t.data.state.periods[0], units = [{ unit: 'PCS', factor: 1 }];
  const result = (key, name, opening, physical, movements = {}) => ({ key, name, unit: 'PCS', units, opening, movements, system: opening, physical, variance: physical - opening, variance_value: 0 });
  Object.assign(p, { status: 'closed', end: TEST_TODAY, result: [
    result('m:a', 'Susu', 0, 0), result('w:a', 'WIP', 3, 3), result('m:cup', 'Cup Lama', 4, 0),
    result('m:lid', 'Tutup Lama', 0, 0), result('m:straw', 'Sedotan Lama', 0, 0, { receipt: 5, Waste: -5 })
  ] });
  t.ui.render();
  assert.match(t.page.innerHTML, /Cup Lama/);
  assert.match(t.page.innerHTML, /Sedotan Lama/);
  assert.doesNotMatch(t.page.innerHTML, /Tutup Lama/);
  let rows;
  t.setExcel({ exportFile: async context => { rows = Array.from(context.rows, row => row.key); } });
  await t.click('excel-close', { soId: p.id });
  assert.deepEqual(rows, ['m:a', 'w:a', 'm:cup', 'm:straw']);
  p.status = 'reopened';
  await t.ui.open('close');
  assert.match(t.page.innerHTML, /<small>4 barang dihitung/);
  assert.doesNotMatch(t.page.innerHTML, /Tutup Lama/);
  await t.click('submit');
  assert.deepEqual(t.writes[0].input.counts, { 'm:cup': { qty: '0', unit: 'PCS' }, 'm:straw': { qty: '0', unit: 'PCS' }, 'm:a': { qty: '0', unit: 'PCS' }, 'w:a': { qty: '3', unit: 'PCS' } });
});

test('coming back to Stock Opname after a Master Barang change loads the list again', async () => {
  const t = runtime();
  t.data.read_at = '2026-11-22T17:00:00.000Z';
  const show = async updated => { t.master.updated_at = updated; t.ui.show(); await new Promise(resolve => setImmediate(resolve)); };
  await show('2026-11-22T16:59:59.000Z');
  assert.doesNotMatch(t.page.innerHTML, /Data terbaru dimuat/);
  await show('2026-11-22T17:00:01.000Z');
  assert.match(t.page.innerHTML, /Data terbaru dimuat/);
});
