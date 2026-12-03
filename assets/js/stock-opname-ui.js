(function(root){
 'use strict';
 const service=root.StockOpnameService;
 const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const number=v=>Number(v||0).toLocaleString('id-ID',{maximumFractionDigits:3});
 const money=v=>'Rp'+Number(v||0).toLocaleString('id-ID',{maximumFractionDigits:0});
 const jakartaDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'});
 const today=()=>jakartaDate.format(new Date());
 const labels={initial:'Stock Awal',receipt:'Barang Masuk',expense:'Pengeluaran',production:'Produksi WIP',sales:'Sales',close:'Stock Opname',move_in:'Move Masuk',adjustment:'Penyesuaian Move',adjustment_in:'Penyesuaian Move Masuk'};
 const expenseCategories=['Kalibrasi','RnD','QC','Suplies','Move','Waste','Lainnya'];
 const periodStatus={active:'Berjalan',reopened:'Koreksi opname',opening_pending:'Stock Awal perlu diisi ulang',closed:'Menunggu konfirmasi Stock Awal',held:'Ditahan'};
 let form=null,busy=false,notice='',targetRows=[],receiptQuery='',expenseQuery='',viewGeneration=0,draftSaved=false,activeConfirm=null,historyKind='close',historyLimit=1,selectedMonth=null;
 const page=()=>document.getElementById('page-stock-opname');
 const get=()=>service.current();
 const findDocument=id=>get()?.state?.documents?.find(doc=>doc.id===id);
 const editVersion=doc=>doc.edit_version||'0';
 const periods=()=>get()?.state?.periods||[];
 const monthOf=p=>String(p?.start||'').slice(0,7);
 const monthStart=p=>p?monthOf(p)+'-01':undefined;
 const periodForDate=date=>periods().findLast(p=>monthOf(p)===String(date||'').slice(0,7));
 const closedTransactionMonth=date=>periodForDate(date)?.status==='closed';
 const monthLabel=p=>{const d=new Date(String(p?.start||'').slice(0,10)+'T12:00:00');return Number.isNaN(d.getTime())?String(p?.start||''):new Intl.DateTimeFormat('id-ID',{month:'long',year:'numeric'}).format(d);};
 function defaultPeriod(){
  const ps=periods(),month=today().slice(0,7),current=ps.findLast(p=>monthOf(p)===month);
  if(current&&current.status==='closed')return ps.find(p=>monthOf(p)>month)||current;
  return current||ps.findLast(p=>monthOf(p)<month)||ps[0];
 }
 function period(){return periods().findLast(p=>monthOf(p)===selectedMonth)||defaultPeriod();}
 function previousCorrection(p){
  if(!p||p.opening_source!=='provisional')return null;
  const previous=periods().findLast(other=>monthOf(other)<monthOf(p));
  return previous?.status==='reopened'?previous:null;
 }
 function transactionPending(date){return ['held','opening_pending'].includes(periodForDate(date)?.status);}
 function staleOpeningDraft(draft){return draft?.kind==='initial'&&period()?.status==='opening_pending'&&draft.resetMarker!==period().opening_reset_at;}
 function staleCorrectionDraft(draft){
  if(draft?.kind!=='close'||!draft.basePeriod)return false;
  const original=periods().find(p=>p.id===draft.basePeriod);
  return !['active','reopened'].includes(original?.status);
 }
 function balances(){const s=get()?.state||{},p=period(),ids=new Set([p?.id,...(p?.legacy_period_ids||[])].filter(Boolean));const b={...p?.opening};for(const d of s.documents||[])if(ids.has(d.period_id)&&!d.void)for(const l of d.postings||[])b[l.key]=(Number(b[l.key])||0)+Number(l.qty);return b;}
 function catalog(){
  const all=[...(get()?.catalog||[])],keys=new Set(all.map(row=>row.key));
  const p=period(),ids=new Set([p?.id,...(p?.legacy_period_ids||[])].filter(Boolean));
  const add=row=>{if(!keys.has(row.key)){keys.add(row.key);all.push(row);}};
  for(const row of p?.opening_catalog||[])add(row);
  for(const doc of get()?.state?.documents||[]){
   if(ids.has(doc.period_id)&&!doc.void)for(const row of doc.postings||[])add(row);
  }
  return all;
 }
 
 function tableMovementTotals(){
  const state=get()?.state||{},documents=Array.isArray(state.documents)?state.documents:[];
  const p=period();
  let scopedDocuments=documents;
  // Scope the ledger to one calendar month, including any legacy period IDs
  // that belong to the same month.
  if(p){const ids=new Set([p.id,...(p.legacy_period_ids||[])]);scopedDocuments=documents.filter(doc=>ids.has(doc?.period_id));}
  const totals={incoming:Object.create(null),outgoing:Object.create(null),operational:Object.create(null)};
  const add=(bucket,key,qty)=>{bucket[key]=(bucket[key]||0)+qty;};
  for(const doc of scopedDocuments){
   if(doc?.void===true||String(doc?.void)==='true'||!['receipt','expense','production','sales','move_in','adjustment','adjustment_in'].includes(doc?.type))continue;
   for(const posting of Array.isArray(doc.postings)?doc.postings:[]){
    const key=String(posting?.key||''),qty=Number(posting?.qty);
    if((!key.startsWith('m:')&&!key.startsWith('w:'))||!Number.isFinite(qty))continue;
    const material=key.startsWith('m:'),amount=Math.abs(qty);
    if(['move_in','adjustment','adjustment_in'].includes(doc.type)){
     if(qty>0)add(totals.incoming,key,qty);
     else if(qty<0)add(totals.outgoing,key,amount);
    }else if(doc.type==='receipt'){
     if(material&&qty>0)add(totals.incoming,key,qty);
    }else if(doc.type==='expense'){
     if(qty<0)add(totals.outgoing,key,amount);
    }else if(doc.type==='production'){
     if(!material&&qty>0)add(totals.incoming,key,qty);
     else if(qty<0)add(totals.operational,key,amount);
    }else if(doc.type==='sales'&&qty<0){
     add(totals.operational,key,amount);
    }
   }
  }
  return totals;
 }
 function draftStatus(){return draftSaved?'Draft lokal tersimpan di perangkat ini; belum masuk database.':'Draft lokal belum tersimpan. Jangan tutup halaman sebelum berhasil menyimpan.';}
 function draftIndicator(){return '<p id="soDraftStatus" class="so-status" role="status">'+e(draftStatus())+'</p>';}
 function editConflict(){
  if(!form?.id)return '';
  if(!form.editVersion)return 'Versi awal draft ini tidak tersedia. Tinjau transaksi terbaru sebelum melanjutkan edit.';
  const doc=findDocument(form.id);
  if(form.editConflict||!doc||doc.void||editVersion(doc)!==form.editVersion&&editVersion(doc)!==form.request)
   return 'Transaksi berubah sejak form dibuka. Tinjau transaksi terbaru sebelum melanjutkan edit.';
  return '';
 }
 function editConflictHTML(){
  const message=editConflict();
  return message?'<p class="so-notice so-warning" role="alert">'+e(message)+'</p>'+button('Tinjau Transaksi Terbaru','review-edit'):'';
 }
 function notify(message, toastMessage=message){
  notice=message;
  root.toast?.(toastMessage);
 }
 function actionFailureMessage(name,error){
  const detail=String(error?.message||'Aksi Stock Opname gagal.');
  if(name.startsWith('excel-'))return 'Unduh Excel gagal. '+detail;
  if(name==='submit')return closedTransactionMonth(form?.end)?'Tanggal transaksi ada di bulan yang sudah ditutup.':'Gagal menyimpan transaksi. '+detail;
  const labels={
   void:'Pembatalan transaksi gagal.',adjust:'Penyesuaian Move gagal.',reopen:'Opname gagal dibuka kembali.',
   activate:'Konfirmasi Stock Awal gagal.',reactivate:'Konfirmasi Stock Awal hasil koreksi gagal.',
   'reset-opening':'Stock Awal gagal dikosongkan.',configure:'Pengaturan akses Stock Opname gagal.',
   refresh:'Data Stock Opname gagal dimuat ulang.',restore:'Draft gagal dipulihkan.'
  };
  return labels[name]?labels[name]+' '+detail:detail;
 }
 function snapshot(){
  if(!form)return true;
  try{service.saveDraft(form);draftSaved=true;}
  catch(_){draftSaved=false;notice='Penyimpanan perangkat penuh/tidak tersedia. Jangan tutup halaman sebelum berhasil menyimpan.';}
  const n=document.getElementById('soDraftStatus');if(n)n.textContent=draftStatus();
  return draftSaved;
 }
 function reset(){root.StockDashboardUI?.reset();activeConfirm?.(false);viewGeneration++;form=null;notice='';targetRows=[];receiptQuery='';expenseQuery='';busy=false;draftSaved=false;historyKind='close';historyLimit=1;selectedMonth=null;service.reset();}
 async function initialize(client,context){activeConfirm?.(false);viewGeneration++;form=null;notice='';targetRows=[];receiptQuery='';expenseQuery='';busy=false;draftSaved=false;historyKind='close';historyLimit=1;selectedMonth=null;await service.initialize(client,context);navigation();}
 function show(){
  const monthChanged=period()?.id!==defaultPeriod()?.id;
  if(!busy&&(!monthChanged||snapshot())){
   selectedMonth=null;
   if(monthChanged){form=null;notice='';historyKind='close';historyLimit=1;}
  }
  render();
 }
 function navigation(){const n=document.querySelector('[data-page="stock-opname"]');if(n)n.style.display=service.available()?'':'none';}
 function button(label,action,extra='',primary=false){return '<button type="button" data-so-action="'+action+'" '+extra+' class="'+(primary?'so-primary':'')+'" '+(busy?'disabled':'')+'>'+e(label)+'</button>';}
 function transactionButton(label,kind){
  const icons={
   receipt:'<svg class="so-transaction-icon" data-lucide="package-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22V12"/><path d="M16 17h6"/><path d="M19 14v6"/><path d="M21 10.535V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.729l7 4a2 2 0 0 0 2 .001l1.675-.955"/><path d="M3.29 7 12 12l8.71-5"/><path d="m7.5 4.27 8.997 5.148"/></svg>',
   expense:'<svg class="so-transaction-icon" data-lucide="package-minus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22V12"/><path d="M16 17h6"/><path d="M21 13V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.729l7 4a2 2 0 0 0 2 .001l1.675-.955"/><path d="M3.29 7 12 12l8.71-5"/><path d="m7.5 4.27 8.997 5.148"/></svg>',
   production:'<svg class="so-transaction-icon" data-lucide="cooking-pot" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h20"/><path d="M20 12v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8"/><path d="m4 8 16-4"/><path d="m8.86 6.78-.45-1.81a2 2 0 0 1 1.45-2.43l1.94-.48a2 2 0 0 1 2.43 1.46l.45 1.8"/></svg>',
   sales:'<svg class="so-transaction-icon" data-lucide="receipt-text" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 16H8"/><path d="M14 8H8"/><path d="M16 12H8"/><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"/></svg>'
  };
  if(!icons[kind])throw new Error('Ikon fitur Stock Opname tidak dikenal: '+kind);
  return '<button type="button" data-so-action="open" data-so-kind="'+kind+'" class="so-transaction-button" '+(busy?'disabled':'')+'>'+icons[kind]+'<span>'+e(label)+'</span></button>';
 }
 function hasDraftContent(draft){
  return !!draft&&(!!draft.id||!!draft.touched||Object.values(draft.counts||{}).some(value=>value&&[value.qty,value.invoice_total].some(v=>v!=null&&String(v).trim()!==''))||draft.kind==='expense'&&draft.category&&draft.category!=='Waste'||!!draft.target||Object.values(draft.mapping||{}).some(Boolean));
 }
 function correctionCounts(){
  const p=period(),counts={};
  if(p?.status!=='reopened')return counts;
  // Month-end result quantities may be normalized; restore the actual physical count.
  for(const row of p.result||[])counts[row.key]={qty:String(p.physical?.[row.key]??row.physical),unit:row.unit};
  if(p.physical)for(const row of catalog().filter(x=>!x.key.startsWith('s:')))if(p.physical[row.key]!=null&&!counts[row.key])counts[row.key]={qty:String(p.physical[row.key]),unit:row.unit};
  return counts;
 }
 function restoreCorrectionCounts(draft){
  if(draft.kind!=='close'||period()?.status!=='reopened'||draft.basePeriod&&draft.basePeriod!==period().id)return false;
  const baseline=correctionCounts();let recovered=false;
  const counts={...draft.counts};
  // shortcut: nonblank legacy drafts are kept; verify them against the original physical count before confirming.
  for(const key of Object.keys(baseline)){
   if(counts[key]?.qty==null||String(counts[key].qty).trim()===''){counts[key]={...baseline[key]};recovered=true;}
   else counts[key]={...baseline[key],...counts[key]};
  }
  draft.counts=counts;
  const countDate=period().counted_at||period().end;
  if(draft.end!==countDate){draft.end=countDate;recovered=true;}
  return recovered;
 }
 function confirmStock(message,title='Konfirmasi Stock Opname',acceptLabel='Lanjutkan',operation){
  activeConfirm?.(false);
  return new Promise((resolve,reject)=>{
   const previous=document.activeElement,dialog=document.createElement('dialog');
   dialog.className='so-confirm-dialog';
   dialog.setAttribute('aria-labelledby','soConfirmTitle');
   dialog.setAttribute('aria-describedby','soConfirmMessage');
   dialog.innerHTML='<h2 id="soConfirmTitle"></h2><p id="soConfirmMessage"></p>'+ (operation?'<div class="so-confirm-progress" role="status" tabindex="-1"></div>':'')+'<div class="so-confirm-actions"><button type="button" data-so-decline>Batal</button><button type="button" data-so-accept></button></div>';
   dialog.querySelector('#soConfirmTitle').textContent=title;
   dialog.querySelector('#soConfirmMessage').textContent=message;
   const accept=dialog.querySelector('[data-so-accept]'),decline=dialog.querySelector('[data-so-decline]');
   const status=dialog.querySelector('.so-confirm-progress');
   accept.textContent=acceptLabel;
   let finished=false,pending=false;
   const close=()=>{
    if(finished)return false;
    finished=true;activeConfirm=null;
    dialog.close();dialog.remove();
    if(previous?.isConnected)previous.focus();
    return true;
   };
   const finish=approved=>{if(close())resolve(approved);};
   const dismiss=()=>{if(!pending)finish(false);};
   activeConfirm=finish;
   decline.addEventListener('click',dismiss);
   accept.addEventListener('click',async ()=>{
    if(finished||pending)return;
    if(!operation){finish(true);return;}
    pending=true;
    accept.disabled=decline.disabled=true;
    const setProgress=label=>{
     status.innerHTML='<span class="guest-action-spinner" aria-hidden="true"></span><span>'+e(label)+'</span>';
    };
    setProgress('Sedang menyimpan…');
    status.focus();
    try{await operation(setProgress);finish(true);}
    catch(error){if(close())reject(error);}
   });
   dialog.addEventListener('cancel',ev=>{ev.preventDefault();dismiss();});
   dialog.addEventListener('click',ev=>{if(ev.target===dialog)dismiss();});
   document.body.appendChild(dialog);dialog.showModal();
   decline.focus();
  });
 }
 function pickerDialog(title,content,actions='',showHeader=true){
  const dialog=document.createElement('dialog');dialog.className='so-picker-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=(showHeader?'<header><h2>'+e(title)+'</h2><button type="button" data-picker-close>Tutup</button></header>':'')+'<div class="so-picker-content">'+content+'</div>'+actions;
  document.body.appendChild(dialog);dialog.showModal();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.querySelector('[data-picker-close]')?.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',ev=>{if(ev.target===dialog)dialog.close();});
  return dialog;
 }
 function cleanDateValue(value){return String(value??'').replace(/\|/g,'').trim();}
 function dateLabel(value){const clean=cleanDateValue(value),d=new Date(clean+'T12:00:00');return Number.isNaN(d.getTime())?clean:new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'long',year:'numeric'}).format(d);}
 function openDatePicker(field){
  let selected=cleanDateValue(form[field]);form[field]=selected;let cursor=new Date((selected||today())+'T12:00:00');cursor.setDate(1);
  const draw=dialog=>{
   const year=cursor.getFullYear(),month=cursor.getMonth(),first=(new Date(year,month,1).getDay()+6)%7,days=new Date(year,month+1,0).getDate();
   let cells='';for(let i=0;i<first;i++)cells+='<span class="so-calendar-empty"></span>';
   for(let day=1;day<=days;day++){const value=year+'-'+String(month+1).padStart(2,'0')+'-'+String(day).padStart(2,'0');cells+='<button type="button" data-date-value="'+value+'" class="'+(value===selected?'is-selected':'')+'">'+day+'</button>';}
   dialog.querySelector('.so-calendar-title').textContent=new Intl.DateTimeFormat('id-ID',{month:'long',year:'numeric'}).format(cursor);
   dialog.querySelector('.so-calendar-grid').innerHTML='<span>Sen</span><span>Sel</span><span>Rab</span><span>Kam</span><span>Jum</span><span>Sab</span><span>Min</span>'+cells;
  };
  const d=pickerDialog('Pilih '+(field==='start'?'tanggal awal':'tanggal'),'<div class="so-calendar-nav"><button type="button" data-month="-1" aria-label="Bulan sebelumnya">‹</button><strong class="so-calendar-title"></strong><button type="button" data-month="1" aria-label="Bulan berikutnya">›</button></div><div class="so-calendar-grid"></div><p class="so-calendar-selected"></p>','<footer><button type="button" data-picker-cancel>Batal</button><button type="button" class="so-primary" data-picker-apply>Gunakan tanggal</button></footer>',false);
  draw(d);d.querySelector('.so-calendar-selected').textContent=dateLabel(selected);
  d.querySelectorAll('[data-month]').forEach(btn=>btn.addEventListener('click',()=>{cursor.setMonth(cursor.getMonth()+Number(btn.dataset.month));draw(d);}));
  d.querySelector('.so-calendar-grid').addEventListener('click',ev=>{const btn=ev.target.closest('[data-date-value]');if(!btn)return;selected=btn.dataset.dateValue;draw(d);d.querySelector('.so-calendar-selected').textContent=dateLabel(selected);});
  d.querySelector('[data-picker-cancel]').addEventListener('click',()=>d.close());
  d.querySelector('[data-picker-apply]').addEventListener('click',()=>{if(selected){form[field]=selected;form.touched=true;snapshot();notice='';render();}d.close();});
 }
 function openChoicePicker(el){
  const options=JSON.parse(el.dataset.soOptions||'[]'),field=el.dataset.soField,map=el.dataset.soMap,key=map||el.dataset.soKey;
  const current=map?form.mapping[key]:key?form.counts[key]?.unit:form[field];
  const content='<div class="so-choice-list">'+options.map(o=>'<button type="button" data-choice-value="'+e(o.value)+'" class="'+(o.value===current?'is-selected':'')+'"><span>'+e(o.label)+'</span><span class="so-choice-check">'+(o.value===current?'✓':'')+'</span></button>').join('')+'</div>';
  const d=pickerDialog(el.dataset.soTitle||'Pilih '+(el.getAttribute('aria-label')||''),content);
  d.querySelector('.so-choice-list').addEventListener('click',async ev=>{const btn=ev.target.closest('[data-choice-value]');if(!btn)return;const value=btn.dataset.choiceValue;
   if(map)form.mapping[key]=value;else if(key)form.counts[key]={...form.counts[key],unit:value};else form[field]=value;
   form.touched=true;snapshot();d.close();let failed=false;if(field==='target')try{targetRows=value?await service.targetCatalog(value):[];}catch(error){notify(error.message,'Gagal memuat tujuan Move. '+error.message);failed=true;}if(form?.kind==='expense'&&!failed)updateExpenseParts(field==='target'?'expense-category':'unit-option');else render();
  });
 }
 async function open(kind,existing,replaceDraft=false){
  receiptQuery='';expenseQuery='';
  if(kind==='initial'&&period()&&period().status!=='opening_pending'){notice='Stock Awal pertama sudah diisi. Berikutnya gunakan konfirmasi hasil opname.';render();return;}
  if(staleOpeningDraft(form)){service.clearDraft('initial');form=null;}
  if(staleCorrectionDraft(form)){service.clearDraft('close');form=null;}
  if(form&&!snapshot())return false;
  let saved=service.loadDraft(kind);
  if(staleOpeningDraft(saved)){service.clearDraft('initial');saved=null;}
  if(staleCorrectionDraft(saved)){service.clearDraft('close');saved=null;}
  if(kind==='close'&&saved?.basePeriod&&saved.basePeriod!==period()?.id){
   if(hasDraftContent(saved)&&!await confirmStock('Sudah ada draft Stock Opname untuk bulan lain di perangkat ini. Melanjutkan akan mengganti draft tersebut.','Ganti draft opname?','Ganti draft'))return false;
   saved=null;
  }
  if(existing&&!replaceDraft&&hasDraftContent(saved)&&saved.id!==existing&&!await confirmStock('Draft '+labels[kind]+' yang tersimpan akan diganti.','Ganti draft tersimpan?','Ganti draft'))return false;
  if(!replaceDraft&&saved&&(!existing||saved.id===existing)){
   form=saved;draftSaved=true;const recovered=restoreCorrectionCounts(form);
   notice='';
   if(kind==='initial'&&period()?.status==='opening_pending')form.start=form.end=period().start;
   // An untouched expense draft can exist even when the user only opened the form.
   const useToday=!form.id&&(['receipt','production'].includes(kind)||kind==='expense'&&!hasDraftContent(form));
   if(useToday){
    form.end=today();
    if(kind==='expense')form.start=form.end;
   }
   if(recovered||useToday)snapshot();
   if(form.target)targetRows=await service.targetCatalog(form.target);
   if(kind==='close')selectedMonth=monthOf(period());
   historyKind=kind;historyLimit=1;render();return true;
  }
  const d=existing?findDocument(existing):null;
  if(existing&&!d)throw Error('Transaksi tidak ditemukan. Draft tetap tersedia.');
  form={kind,request:crypto.randomUUID(),id:d?.id||null,...(d?{editVersion:editVersion(d)}:{}),start:d?.start||today(),end:d?.end||today(),counts:{},category:d?.category||'Waste',target:d?.target||'',mapping:{},note:d?.lines?.find(line=>line.note)?.note||'',basePeriod:period()?.id||null,touched:false};
  if(kind==='initial'&&period()?.status==='opening_pending'){form.start=form.end=period().start;form.resetMarker=period().opening_reset_at;}
  if(d)for(const l of d.lines||[])form.counts[l.key]={qty:String(l.qty),unit:l.unit||'',invoice_total:l.invoice_total??''};
  if(kind==='close'&&period()?.status==='reopened'){
   form.end=period().counted_at||period().end;form.start=period().start;
   form.counts=correctionCounts();
  }
  if(kind==='close')selectedMonth=monthOf(period());
  notice='';snapshot();historyKind=kind;historyLimit=1;render();return true;
 }
 async function restore(){const draft=service.loadDraft();if(!draft){notify('Belum ada draft di perangkat ini.');render();return;}
  if(staleOpeningDraft(draft)){service.clearDraft('initial');notify('Draft Stock Awal lama diabaikan setelah reset. Isi ulang manual.');render();return;}
  if(staleCorrectionDraft(draft)){service.clearDraft('close');notify('Koreksi opname sudah dibatalkan. Draft koreksi lama tidak digunakan lagi.');render();return;}
  if(draft.basePeriod && draft.basePeriod!==period()?.id && draft.kind==='initial'){notify('Draft berasal dari periode berbeda. Periksa melalui riwayat; draft tidak dipindahkan otomatis.');render();return;}
  if(!snapshot()){notify('Draft yang sedang terbuka gagal disimpan. Draft lain tidak dipulihkan.');render();return;}
  if(draft.kind==='close'&&draft.basePeriod)selectedMonth=monthOf(periods().find(p=>p.id===draft.basePeriod));
  form=draft;draftSaved=true;const recovered=restoreCorrectionCounts(form);const message=recovered?'Draft Stock Opname dipulihkan; kolom yang kosong diisi dari stok fisik opname tersimpan. Periksa sebelum menyelesaikan.':'Draft perangkat '+labels[form.kind]+' dipulihkan. Periksa tanggal dan jumlah sebelum menyimpan.';if(recovered)snapshot();if(form.target)targetRows=await service.targetCatalog(form.target);historyKind=form.kind;historyLimit=1;notify(message);render();
 }
 async function reviewEdit(){
  const id=form?.id;
  if(!id||!snapshot())return;
  const token=viewGeneration;
  await service.read();
  if(token!==viewGeneration)return;
  const doc=findDocument(id);
  if(!doc||doc.void){notify(doc?'Transaksi sudah dibatalkan. Draft tetap tersedia.':'Transaksi tidak ditemukan. Draft tetap tersedia.');return;}
  const names=new Map(catalog().map(row=>[row.key,row.name]));
  const lines=(doc.lines||[]).map(row=>(names.get(row.key)||row.key)+': '+number(row.qty)+' '+(row.unit||'')+
   (String(row.invoice_total??'').trim()?' · Total invoice '+money(row.invoice_total):''));
  const dates=doc.start!==doc.end?dateLabel(doc.start)+' – '+dateLabel(doc.end):dateLabel(doc.end);
  const summary=[labels[doc.type],documentRef(doc),doc.category,dates,...lines].filter(Boolean).join('\n');
  const docPeriod=periodForDate(doc.end);
  const editable=['active','reopened'].includes(docPeriod?.status)&&!get().state.documents.some(entry=>entry.adjusts===id);
  if(!await confirmStock(summary+'\n\n'+(editable
   ?'Untuk mengedit lagi, mulai dari transaksi ini dan masukkan ulang perubahan yang masih diperlukan. Draft lama akan diganti.'
   :'Transaksi ini sedang tidak bisa diedit. Draft tetap tersedia.'),
   'Transaksi Terbaru',editable?'Mulai Edit Baru':'Tutup')||!editable||token!==viewGeneration)return;
  selectedMonth=monthOf(docPeriod);
  if(await open(doc.type,id,true)&&doc.target)targetRows=await service.targetCatalog(doc.target);
 }
 function receiptItems(){
  if(form?.kind!=='receipt')return [];
  if(!Array.isArray(form.receiptItems))form.receiptItems=Object.keys(form.counts||{}).filter(key=>key.startsWith('m:')&&[form.counts[key]?.qty,form.counts[key]?.invoice_total].some(value=>value!=null&&String(value).trim()!==''));
  return form.receiptItems;
 }
 function receiptSuggestions(query){
  const term=query.trim().toLocaleLowerCase('id-ID');
  if(!term)return '';
  const available=receiptItems();
  const matches=catalog().filter(r=>r.key.startsWith('m:')&&!available.includes(r.key)&&String(r.name||'').toLocaleLowerCase('id-ID').includes(term)).sort((a,b)=>a.name.localeCompare(b.name,'id')).slice(0,8);
  if(!matches.length)return '<p>Tidak ada barang yang cocok atau barang sudah dipilih.</p>';
  return matches.map(r=>'<button type="button" data-so-action="receipt-add" data-so-item-key="'+e(r.key)+'" '+(r.error?'disabled':'')+'><span>'+e(r.name)+'</span><small>'+e(r.error||r.unit||'')+'</small></button>').join('');
 }
 function expenseItems(){
  if(form?.kind!=='expense')return [];
  if(!Array.isArray(form.expenseItems))form.expenseItems=Object.keys(form.counts||{}).filter(key=>/^[mw]:/.test(key)&&form.counts[key]?.qty!=null&&String(form.counts[key].qty).trim()!=='');
  return form.expenseItems;
 }
 function expenseSuggestions(query){
  const term=query.trim().toLocaleLowerCase('id-ID');
  if(!term)return '';
  const selected=expenseItems();
  const matches=catalog().filter(r=>/^[mw]:/.test(r.key)&&!selected.includes(r.key)&&String(r.name||'').toLocaleLowerCase('id-ID').includes(term)).sort((a,b)=>a.name.localeCompare(b.name,'id')).slice(0,8);
  if(!matches.length)return '<p>Tidak ada barang atau WIP yang cocok, atau sudah dipilih.</p>';
  return matches.map(r=>'<button type="button" data-so-action="expense-add" data-so-item-key="'+e(r.key)+'" '+(r.error?'disabled':'')+'><span>'+e(r.name)+'</span><small>'+e(r.error||r.unit||'')+'</small></button>').join('');
 }
 function rowsForForm(){let rows=catalog();const k=form.kind;
  if(k==='sales')rows=rows.filter(x=>x.key.startsWith('s:'));
  else if(k==='production')rows=rows.filter(x=>x.key.startsWith('w:'));
  else if(k==='receipt')rows=rows.filter(x=>receiptItems().includes(x.key));
  else if(k==='expense')rows=rows.filter(x=>expenseItems().includes(x.key));
  else rows=rows.filter(x=>!x.key.startsWith('s:'));
  const selected=k==='receipt'?receiptItems():k==='expense'?expenseItems():null;
  return selected?rows.sort((a,b)=>selected.indexOf(a.key)-selected.indexOf(b.key)):rows.sort((a,b)=>a.name.localeCompare(b.name,'id'));
 }
 function countConversion(row){
  const value=form.counts[row.key]||{},factor=(row.units||[]).find(u=>u.unit===(value.unit||row.unit))?.factor;
  if(row.error||value.qty==null||value.qty===''||!Number.isFinite(Number(value.qty))||Number(value.qty)<0||!(Number(factor)>0))return '—';
  return number(Number(value.qty)*Number(factor))+' '+row.unit;
 }
 function masterLinks(){return '<p class="so-notice">Lengkapi master atau resep yang belum tersedia agar input dapat digunakan.</p><div class="so-actions">'+button('Master Barang','master','data-so-page="master-items"')+button('Resep WIP','master','data-so-page="wips"')+button('Menu','master','data-so-page="menus"')+'</div>';}
 function pickerButton(label,attrs,options){return '<button type="button" class="so-picker-trigger" aria-haspopup="dialog" data-so-action="pick-choice" '+attrs+' data-so-options="'+e(JSON.stringify(options))+'"><span>'+e(label)+'</span><span class="so-picker-chevron" aria-hidden="true"></span></button>';}
 function transactionDateNotice(date){
  if(closedTransactionMonth(date))return '<p class="so-notice" role="alert">Tanggal '+e(dateLabel(date))+' berada di bulan yang sudah ditutup. Periksa tanggal transaksi atau buka kembali opname bulan tersebut untuk koreksi.</p>';
  if(transactionPending(date))return '<p class="so-notice">Stock Awal tanggal ini belum siap. Isian ini disimpan sebagai draft.</p>';
  return '';
 }
 function formHTML(){
  if(!form)return '';
  const k=form.kind,rows=rowsForForm(),b=balances(),isCount=['initial','close'].includes(k),withUnit=!['sales','production'].includes(k),receipt=k==='receipt',expense=k==='expense';
  const dateButton=(field,title)=>'<button type="button" class="so-picker-trigger" aria-haspopup="dialog" data-so-action="pick-date" data-so-field="'+field+'" data-so-title="'+title+'" '+(k==='initial'&&period()?.status==='opening_pending'?'disabled':'')+'><span>'+e(dateLabel(form[field]))+'</span><span class="so-picker-chevron" aria-hidden="true"></span></button>';
  if(receipt)return receiptFormHTML(rows,dateButton);
  const dates=k==='close'?'':(k==='sales'?'<label class="flt flt--static"><span class="flt-label">Dari tanggal</span>'+dateButton('start','Pilih tanggal awal')+'</label>':'')+'<label class="flt flt--static"><span class="flt-label">'+(k==='sales'?'Sampai tanggal':'Tanggal')+'</span>'+dateButton('end','Pilih tanggal')+'</label>';
  let extra='';
  if(k==='expense')extra='<div class="so-category-field"><span>Kategori</span><details class="so-category-dropdown"><summary aria-label="Kategori pengeluaran"><span>'+e(form.category)+'</span><span class="so-picker-chevron" aria-hidden="true"></span></summary><div class="so-category-options">'+expenseCategories.map(x=>'<button type="button" data-so-action="expense-category" data-so-value="'+e(x)+'" aria-pressed="'+(x===form.category)+'">'+e(x)+'</button>').join('')+'</div></details></div>';
  if(form.category==='Move'&&k==='expense')extra+='<label class="flt flt--static"><span class="flt-label">Tujuan</span>'+pickerButton((get().targets||[]).find(x=>x.id===form.target)?.name||'Pilih tujuan aktif','data-so-field="target" data-so-title="Pilih tujuan outlet/divisi"',[{value:'',label:'Pilih tujuan aktif'},...(get().targets||[]).map(x=>({value:x.id,label:x.name}))])+'</label>';
  const noTarget=k==='expense'&&form.category==='Move'&&!(get().targets||[]).length;
  const excelActions=['sales','close'].includes(k)?'<div class="so-actions">'+button('Unduh Template Kosong','excel-form')+'<label class="so-excel-import">Impor Excel<input type="file" accept=".xlsx" data-so-excel-import hidden></label></div>':'';
  const receiptSearch=receipt?'<div class="so-receipt-field-card so-receipt-search"><label for="soReceiptSearch">Nama Item</label><input id="soReceiptSearch" type="search" data-so-receipt-search placeholder="Ketik nama barang..." aria-label="Cari nama barang" autocomplete="off" aria-controls="soReceiptResults" aria-autocomplete="list" value="'+e(receiptQuery)+'"><div class="so-receipt-search-results" id="soReceiptResults" data-so-receipt-results role="listbox" aria-label="Hasil pencarian barang">'+receiptSuggestions(receiptQuery)+'</div></div>':'';
  const expenseSearch=expense?'<div class="so-receipt-search flt'+(expenseQuery.trim()?' has-results':'')+'"><span class="flt-label">Cari barang atau WIP</span><input id="soExpenseSearch" type="search" data-so-expense-search placeholder=" " aria-label="Cari nama barang atau WIP" autocomplete="off" value="'+e(expenseQuery)+'"><div class="so-receipt-search-results" data-so-expense-results role="group" aria-label="Hasil pencarian barang atau WIP">'+expenseSuggestions(expenseQuery)+'</div></div>':'';
  const receiptCardsHTML=receipt?rows.map(r=>{
   const v=form.counts[r.key]||{},units=r.units||[],current=v.unit||r.unit,disabled=!!r.error;
   const unitOptions=units.map(u=>'<button type="button" data-so-action="unit-option" data-so-key="'+e(r.key)+'" data-so-value="'+e(u.unit)+'" aria-pressed="'+(u.unit===current)+'">'+e(u.unit)+'</button>').join('');
   const unitControl=disabled?'<span class="so-receipt-unit-readonly">'+e(current)+'</span>':'<div class="so-receipt-unit-control"><details class="so-unit-dropdown" data-so-unit-key="'+e(r.key)+'"><summary aria-label="Satuan dasar '+e(r.name)+'"><span>'+e(current)+'</span><span class="so-picker-chevron" aria-hidden="true"></span></summary><div class="so-unit-options">'+unitOptions+'</div></details><span class="so-receipt-unit-picker">'+pickerButton(current,'data-so-key="'+e(r.key)+'" data-so-title="Pilih satuan" aria-label="Satuan '+e(r.name)+'"',units.map(u=>({value:u.unit,label:u.unit})))+'</span></div>';
   return '<article class="so-receipt-item-card"><header class="so-receipt-item-head"><div><small>Nama Item</small><strong>'+e(r.name)+'</strong>'+(disabled?'<small class="so-error">'+e(r.error)+'</small>':'')+'</div><button type="button" class="so-receipt-remove" data-so-action="receipt-remove" data-so-item-key="'+e(r.key)+'" aria-label="Hapus '+e(r.name)+' dari transaksi">Hapus</button></header><div class="so-receipt-item-fields"><label class="so-receipt-quantity-field"><span>Jumlah</span><div class="so-receipt-qty-unit"><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(r.key)+'" data-so-prop="qty" aria-label="'+e(labels[k]+' '+r.name)+'" value="'+e(v.qty??'')+'" '+(disabled?'disabled':'')+'>'+unitControl+'</div></label><label class="so-receipt-invoice-field"><span>Total Invoice <small>(opsional)</small></span><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(r.key)+'" data-so-prop="invoice_total" aria-label="Total invoice '+e(r.name)+'" value="'+e(v.invoice_total??'')+'" placeholder="Opsional"></label></div></article>';
  }).join(''):'';
  const head='<tr><th>'+(isCount?'Barang':k==='sales'?'Menu':k==='production'?'WIP / hasil otomatis':'Barang / stok sistem')+'</th>'+(isCount?'<th class="so-desktop-only so-stock">Stok sistem</th>':'')+'<th class="so-quantity">'+(k==='production'?'Batch':k==='sales'?'Terjual':isCount?'Fisik':'Jumlah')+'</th>'+(withUnit?'<th class="so-unit">Satuan</th>':'')+(isCount?'<th class="so-desktop-only so-conversion">Konversi fisik</th>':'')+(receipt?'<th class="so-invoice">Total invoice</th>':'')+'</tr>';
  const body=rows.map(r=>{
   const v=form.counts[r.key]||{},units=r.units||[],disabled=!!r.error;
   let meta=disabled?r.error:k==='sales'?'Total selama rentang pilihan':k==='production'?'Hasil: '+number(Number(v.qty||0)*Number(r.yield))+' '+r.unit+' · 1 batch = '+number(r.yield)+' '+r.unit:'Sistem: '+number(b[r.key])+' '+(r.unit||'');
   let html='<tr'+(k==='sales'?' data-so-menu="'+e(r.name.toLocaleLowerCase('id-ID'))+'"':'')+'><td><strong>'+e(r.name)+'</strong><small data-so-output="'+e(r.key)+'" class="'+(disabled?'so-error':isCount?'so-system-mobile':'')+'">'+e(meta)+'</small>';
   if(expense)html+='<button type="button" class="so-receipt-remove" data-so-action="expense-remove" data-so-item-key="'+e(r.key)+'" aria-label="Hapus '+e(r.name)+' dari transaksi">Hapus</button>';
   if(receipt)html+='<button type="button" class="so-receipt-remove" data-so-action="receipt-remove" data-so-item-key="'+e(r.key)+'" aria-label="Hapus '+e(r.name)+' dari transaksi">Hapus</button>';
   if(form.category==='Move'&&k==='expense')html+='<label><small>Barang tujuan</small>'+pickerButton(targetRows.find(t=>t.key===form.mapping[r.key])?.name||'Pilih padanan','data-so-map="'+e(r.key)+'" data-so-title="Pilih padanan barang"',[{value:'',label:'Pilih padanan'},...targetRows.filter(t=>!t.error&&t.unit===r.unit).map(t=>({value:t.key,label:t.name}))])+'</label>';
   html+='</td>'+(isCount?'<td class="so-desktop-only so-stock">'+(disabled?'—':number(b[r.key])+' '+e(r.unit))+'</td>':'')+'<td data-so-label="Jumlah"><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(r.key)+'" data-so-prop="qty" aria-label="'+e(labels[k]+' '+r.name)+'" value="'+e(v.qty??'')+'" '+(disabled?'disabled':'')+'></td>';
   if(withUnit){
    const current=v.unit||r.unit;
    const options=units.map(u=>'<button type="button" data-so-action="unit-option" data-so-key="'+e(r.key)+'" data-so-value="'+e(u.unit)+'" aria-pressed="'+(u.unit===current)+'">'+e(u.unit)+'</button>').join('');
    const desktop=disabled?'<button type="button" class="so-unit-disabled" disabled>'+e(current)+'</button>':'<details class="so-unit-dropdown" data-so-unit-key="'+e(r.key)+'"><summary aria-label="Satuan '+e(r.name)+'"><span>'+e(current)+'</span><span class="so-picker-chevron" aria-hidden="true"></span></summary><div class="so-unit-options">'+options+'</div></details>';
    html+='<td data-so-label="Satuan">'+desktop+'<span class="so-unit-picker">'+pickerButton(current,'data-so-key="'+e(r.key)+'" data-so-title="Pilih satuan" aria-label="Satuan '+e(r.name)+'" '+(disabled?'disabled':''),units.map(u=>({value:u.unit,label:u.unit})))+'</span>'+(k==='initial'?'<small class="so-system-mobile" data-so-mobile-conversion>'+e(countConversion(r))+'</small>':'')+'</td>';
   }
   if(isCount)html+='<td class="so-desktop-only so-conversion" data-so-conversion="'+e(r.key)+'">'+e(countConversion(r))+'</td>';
   if(receipt)html+='<td data-so-label="Total invoice"><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(r.key)+'" data-so-prop="invoice_total" aria-label="Total invoice '+e(r.name)+'" value="'+e(v.invoice_total??'')+'" placeholder="Opsional"></td>';
   return html+'</tr>';
  }).join('');
  const receiptGrid=receipt?'<div class="so-receipt-entry-grid"><div class="so-receipt-field-card so-receipt-date-card">'+dates+'</div>'+receiptSearch+'</div>':'';
  const toolbar=k==='close'?'':receipt?receiptGrid:'<div class="so-toolbar">'+dates+extra+'</div>'+(noTarget?'<p class="so-notice">Belum ada outlet/divisi tujuan yang aktif.</p>':'');
  const receiptLedger=rows.length?'<div class="so-receipt-items-grid" aria-label="Daftar barang masuk">'+receiptCardsHTML+'</div>':'<p class="so-notice">Belum ada barang dipilih. Cari dan pilih barang di atas.</p>';
  const ledger=k==='close'?'<p class="so-notice">Isi jumlah fisik pada kolom STOK FISIK di tabel bawah. Jika stoknya habis, isi <strong>0</strong>. <a class="so-count-link" href="#soCountTable">Ke tabel hitung fisik</a></p>':(rows.some(r=>r.error)?masterLinks():'')+(receipt?receiptLedger:(rows.length?'<table class="so-ledger'+(isCount?' so-count-ledger':'')+'" aria-label="'+e(labels[k])+'"><thead>'+head+'</thead><tbody>'+body+'</tbody></table>':(expense?'':'<p class="so-notice">Data belum tersedia.</p>')))+(!rows.length&&(!(receipt||expense)||!catalog().some(r=>receipt?r.key.startsWith('m:'):/^[mw]:/.test(r.key)))?masterLinks():'');
  const menuSearch=k==='sales'&&rows.length?'<label>Cari menu<input type="search" data-so-sales-search placeholder="Ketik nama menu"></label><p data-so-sales-empty hidden>Tidak ada menu yang cocok.</p>':'';
  return '<section class="so-panel so-form"><header class="so-form-head"><h2>'+e(labels[k])+'</h2></header>'+(expense?'<div data-so-expense-toolbar>'+toolbar+'</div>':toolbar)+(expense?expenseSearch:'')+excelActions+menuSearch+(expense?'<div data-so-expense-rows>'+ledger+'</div>':ledger)+(isCount?'':transactionDateNotice(form.end))+'<footer class="so-form-footer">'+draftIndicator()+editConflictHTML()+'<div class="so-actions">'+button('Simpan Draft','draft')+button('Tutup Form','cancel')+button(isCount?'Konfirmasi':'Simpan Transaksi','submit',k==='close'?'id="soCountConfirm"':'',true)+'</div></footer>'+historyHTML()+'</section>';
 }
 function receiptItemHTML(selected){
  const v=form.counts[selected.key]||{},units=selected.units||[];
  const unitOptions=units.map(u=>'<button type="button" data-so-action="unit-option" data-so-key="'+e(selected.key)+'" data-so-value="'+e(u.unit)+'" aria-pressed="'+(u.unit===(v.unit||selected.unit))+'">'+e(u.unit)+'</button>').join('');
  const unitControl='<div class="so-receipt-unit-control"><details class="so-unit-dropdown" data-so-unit-key="'+e(selected.key)+'"><summary aria-label="Satuan dasar '+e(selected.name)+'"><span>'+e(v.unit||selected.unit)+'</span><span class="so-picker-chevron" aria-hidden="true"></span></summary><div class="so-unit-options">'+unitOptions+'</div></details></div>';
  const selectedHead='<div class="so-receipt-extra-head"><strong>'+e(selected.name)+'</strong>'+button('Hapus','receipt-remove','data-so-item-key="'+e(selected.key)+'" aria-label="Hapus '+e(selected.name)+'"')+'</div>';
  const quantity='<label class="so-receipt-reference-field flt"><span class="flt-label">Jumlah</span><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(selected.key)+'" data-so-prop="qty" aria-label="Jumlah Barang Masuk '+e(selected.name)+'" value="'+e(v.qty??'')+'" placeholder=" " '+(selected.error?'disabled':'')+'></label>';
  const unit='<div class="so-receipt-reference-field flt flt--static"><span class="flt-label">Satuan</span>'+unitControl+'</div>';
  const invoice='<label class="so-receipt-reference-field so-receipt-invoice-field flt"><span class="flt-label">Total invoice (opsional)</span><input type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(selected.key)+'" data-so-prop="invoice_total" aria-label="Harga invoice total (opsional) '+e(selected.name)+'" value="'+e(v.invoice_total??'')+'" placeholder=" " '+(selected.error?'disabled':'')+'></label>';
  return '<article class="so-receipt-extra-item">'+selectedHead+'<div class="so-receipt-details-grid"><div class="so-receipt-quantity-unit-grid">'+quantity+unit+'</div>'+invoice+'</div></article>';
 }
 function receiptFormHTML(rows,dateButton){
  const receiptSearch='<div class="so-receipt-reference-field so-receipt-search'+(receiptQuery.trim()?' has-results':'')+'"><div class="so-receipt-search-input-wrap flt"><label class="flt-label" for="soReceiptSearch">Cari nama barang...</label><input id="soReceiptSearch" type="search" data-so-receipt-search placeholder=" " aria-label="Cari nama barang" autocomplete="off" aria-controls="soReceiptResults" value="'+e(receiptQuery)+'"></div><div class="so-receipt-search-results" id="soReceiptResults" data-so-receipt-results role="group" aria-label="Hasil pencarian barang">'+receiptSuggestions(receiptQuery)+'</div></div>';
  const date='<label class="so-receipt-reference-field flt flt--static"><span class="flt-label">Tanggal diterima</span>'+dateButton('end','Pilih tanggal diterima')+'</label>';
  const icon='<span class="so-receipt-heading-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4.3 7.6 7.7 4.3 7.7-4.3M12 12v9"/><path d="M8.5 5 16 9.2v5.3"/></svg></span>';
  return '<section class="so-panel so-form so-receipt-reference-form" data-so-receipt-form="true"><header class="so-form-head so-receipt-reference-head">'+icon+'<h2>Catat Barang Masuk</h2></header><div class="so-receipt-reference-fields"><div class="so-receipt-meta">'+date+receiptSearch+'</div>'+rows.map(receiptItemHTML).join('')+'</div>'+transactionDateNotice(form.end)+'<footer class="so-form-footer so-receipt-reference-footer">'+draftIndicator()+editConflictHTML()+'<div class="so-actions"><button type="button" data-so-action="cancel" class="so-receipt-cancel">Tutup Form</button>'+button('Simpan Barang Masuk','submit','',true)+'</div></footer>'+historyHTML()+'</section>';
 }
 function updateExpenseParts(part){
  const current=page()?.querySelector?.('.so-form');
  if(!current||!draftSaved){render();return;}
  const template=document.createElement('template');template.innerHTML=formHTML();
  const next=template.content,selectors=part==='expense-category'?['[data-so-expense-toolbar]','[data-so-expense-rows]']:['[data-so-expense-rows]'];
  for(const selector of selectors){const old=current.querySelector(selector),replacement=next.querySelector(selector);if(!old||!replacement){render();return;}old.innerHTML=replacement.innerHTML;}
  if(part==='expense-add'||part==='expense-remove'){
   const input=current.querySelector('[data-so-expense-search]'),results=current.querySelector('[data-so-expense-results]');
   if(input){
    input.value=expenseQuery;
    input.closest?.('.so-receipt-search')?.classList.toggle('has-results',!!expenseQuery.trim());
   }
   if(results)results.innerHTML=expenseSuggestions(expenseQuery);
  }
 }
 function historyDates(items,dateOf){
  const groups=new Map();
  for(const item of items){
   const date=String(dateOf(item)||'').slice(0,10);
   if(!date)continue;
   if(!groups.has(date))groups.set(date,[]);
   groups.get(date).push(item);
  }
  return [...groups.entries()].sort((a,b)=>b[0].localeCompare(a[0]));
 }
 function visibleHistoryDates(items,dateOf){
  const currentDay=today();
  return historyDates(items,dateOf).filter(([date])=>date<=currentDay);
 }
 function historyDate(date,entries,content,unit='transaksi',expanded=false){
  return `<li class="so-history-date"><details${expanded?' open':''}>
   <summary><span>${e(dateLabel(date))}</span><small>${number(entries.length)} ${unit}</small></summary>
   ${content}
  </details></li>`;
 }
 function groupedHistory(groups,renderEntry,unit){
  return groups.map(([date,entries])=>
   historyDate(date,entries,`<ul class="so-history so-history-nested">${entries.map(renderEntry).join('')}</ul>`,unit,date===today())
  ).join('');
 }
 function quantityLines(rows,displayQty=row=>row.qty){
  return `<div class="so-opening-lines">${rows.map(row=>{
   const qty=displayQty(row),negative=Number(row.qty)<0||Number(qty)<0;
   return `<div><span>${e(row.name||row.key)}</span><strong class="${negative?'is-negative':''}">${number(qty)} ${e(row.unit||'')}</strong></div>`;
  }).join('')}</div>`;
 }
 function salesHistoryRows(doc){
  const saved=doc.catalog_snapshot||{},postings=Array.isArray(doc.postings)?doc.postings:[];
  const recipes=Array.isArray(saved.menuRecipeLines)?saved.menuRecipeLines:[];
  const menus=Array.isArray(saved.menus)?saved.menus:[];
  const lines=Array.isArray(doc.lines)?doc.lines.filter(l=>typeof l?.key==='string'&&l.key.startsWith('s:')&&Number(l.qty)>0):[];
  const consumedQty=row=>Math.abs(Number(row.qty));
  let offset=0,unmatched=false;
  const rows=lines.map(l=>{
   const id=l.key.slice(2),recipe=recipes.filter(r=>r.menu_id===id);
   const used=postings.slice(offset,offset+recipe.length);
   const matches=recipe.length>0&&used.length===recipe.length&&recipe.every((r,i)=>used[i]?.key===(r.component_type==='material'?'m:'+r.item_id:'w:'+r.component_wip_id))&&used.every(p=>Number.isFinite(Number(p.qty))&&Number(p.qty)<0);
   offset+=recipe.length;
   if(!matches)unmatched=true;
   const menu=menus.find(m=>m.id===id),name=menu?.nama_menu||'Menu '+id;
   if(!matches)return `<div class="so-sales-menu so-sales-menu-static"><span>${e(name)}</span><strong>${number(l.qty)} terjual</strong></div>`;
   return `<details class="so-sales-menu"><summary><span>${e(name)}</span><strong>${number(l.qty)} terjual</strong></summary>
    <div class="so-sales-ingredients"><span>Bahan terpakai</span>${quantityLines(used,consumedQty)}</div></details>`;
  });
  if(!rows.length)return '<p class="so-sales-unavailable">Daftar menu terjual belum tersedia pada catatan ini.</p>';
  const fallback=unmatched||offset!==postings.length
   ? `${unmatched?'<p class="so-sales-unavailable">Rincian bahan beberapa menu tidak tersedia pada catatan ini.</p>':''}
    <details class="so-sales-menu so-sales-fallback"><summary><span>Pemakaian bahan transaksi</span></summary>${quantityLines(postings,consumedQty)}</details>`
   : '';
  return `<div class="so-sales-menu-list">${rows.join('')}${fallback}</div>`;
 }
 function receiptActionIcon(action){
  const pencil=action==='edit';
  const paths=pencil?'<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>':'<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6m0-6 6 6"/>';
  return `<svg data-lucide="${pencil?'pencil':'circle-x'}" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
 }
 function historyDocumentActions(doc,p,inline=false){
  if(doc.void||(doc.type==='expense'&&doc.category==='Move'&&get().state.documents.some(entry=>entry.adjusts===doc.id)))return '';
  const id=`data-so-id="${e(doc.id)}"`;
  const docMonth=String(doc.end||doc.start||'').slice(0,7);
  const sameMonth=!!docMonth&&docMonth===monthOf(p);
  const typeLabel=labels[doc.type]||doc.type;
  const link=(label,action)=>`<button type="button" class="so-history-link" data-so-action="${action}" ${id}${busy?' disabled':''} aria-label="${e(label+' '+typeLabel)}">${['receipt','expense','production'].includes(doc.type)&&inline&&['edit','void'].includes(action)?receiptActionIcon(action):''}${e(label)}</button>`;
  const editable=sameMonth&&['active','reopened'].includes(p?.status)&&!['move_in','adjustment_in','adjustment'].includes(doc.type);
  const actions=editable?link('Edit','edit')+link('Batalkan','void'):'';
  const adjust=sameMonth&&p?.status==='active'&&doc.type==='expense'&&doc.category==='Move'?link('Penyesuaian Move','adjust'):'';
  return actions||adjust?(inline?actions+adjust:`<div class="so-history-actions">${actions}${adjust}</div>`):'';
 }
 function documentRef(doc){return [doc.lines?.find(l=>l.note)?.note,'#'+String(doc.id).slice(-8)].filter(Boolean).join(' · ');}
 function historyDocument(doc,p,original=false){
  const name=e(labels[doc.type]||doc.type)+(doc.category&&['expense','adjustment'].includes(doc.type)?' · '+e(doc.category):'');
  const voidTag=doc.void?'<span class="so-history-tag is-void">Dibatalkan</span>':'';
  const detail=doc.type==='sales'?salesHistoryRows(doc):quantityLines(doc.postings||[]);
  const actions=historyDocumentActions(doc,p)+(doc.type==='sales'&&!doc.void?'<div class="so-history-actions">'+button('Ekspor Excel','excel-sales','data-so-id="'+e(doc.id)+'"')+'</div>':'');
  if(original)return `<li class="so-history-compact">
   <div class="so-history-entry"><div><strong>${name}</strong></div>${voidTag}</div>
   <details><summary>Rincian transaksi</summary>${detail}</details>${actions}
  </li>`;
  const range=doc.end!==doc.start?e(dateLabel(doc.start))+' – '+e(dateLabel(doc.end)):'';
  return `<li class="so-history-compact"><details class="so-history-compact-details">
   <summary><span class="so-history-compact-name">${name}</span><span class="so-history-compact-meta">${range}${voidTag}</span><span class="so-history-compact-cue">Rincian</span></summary>
   ${detail}</details>${actions}
  </li>`;
 }
 function materialTotals(entries,expense){
  const totals=new Map();
  for(const doc of entries){
   if(doc.void)continue;
   const category=expense?(doc.category||(doc.type!=='expense'&&labels[doc.type])||'Lainnya'):'';
   for(const row of doc.postings||[]){
    const qty=Number(row.qty),unit=String(row.unit||'');
    if(!Number.isFinite(qty)||!qty)continue;
    const inbound=qty>0;
    const key=JSON.stringify([category,row.key||row.name,unit,inbound]);
    if(!totals.has(key))totals.set(key,{key:row.key,name:row.name||row.key||'Barang',unit,qty:0,inbound,category,documents:[]});
    const item=totals.get(key);
    item.qty+=Math.abs(qty);
    if(!item.documents.some(source=>source.id===doc.id))item.documents.push(doc);
   }
  }
  return [...totals.values()].sort((a,b)=>a.name.localeCompare(b.name,'id'));
 }
 function itemHistoryDetail(doc,material){
  const actions=historyDocumentActions(doc,period(),true);
  const line=doc.lines?.find(row=>row.key===material.key);
  const time=new Date(doc.created_at||'');
  const clock=Number.isFinite(time.getTime())?time.toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta',hour:'2-digit',minute:'2-digit'}):'';
  const meta=['No. '+String(doc.id).slice(-8),clock];
  if(material.documents.length>1){
   for(const row of doc.postings||[])if(row.key===material.key&&row.unit===material.unit)meta.push(number(row.qty)+' '+row.unit);
  }
  const note=line?.note||doc.lines?.find(row=>row.note)?.note;
  const invoice=doc.type==='receipt'?line?.invoice_total:null;
  const details=(note?`<dt>Catatan</dt><dd>${e(note)}</dd>`:'')+
   (invoice!=null&&String(invoice).trim()&&Number.isFinite(Number(invoice))?`<dt>Total invoice</dt><dd>${money(invoice)}</dd>`:'');
  return `<div class="so-receipt-history-detail"><small>${e(meta.filter(Boolean).join(' · '))}</small>${details?`<dl>${details}</dl>`:''}${actions?`<div class="so-history-actions">${actions}</div>`:''}</div>`;
 }
 function materialHistoryByDate(dates,expense){
  return dates.map(([date,entries])=>{
   const materials=materialTotals(entries,expense);
   const row=m=>{
    if(!expense)return `<div class="so-date-material-row so-date-material-row--actions"><span>${e(m.name)}</span><strong>${number(m.qty)} ${e(m.unit)}</strong>${m.documents.map(doc=>itemHistoryDetail(doc,m)).join('')}</div>`;
    return `<div class="so-date-material-row so-date-material-row--actions"><span>${e(m.name)}${m.inbound?'<small>Masuk / penyesuaian</small>':''}</span><strong${!m.inbound?' class="is-negative"':''}>${number(m.qty)} ${e(m.unit)}</strong>${m.documents.map(doc=>itemHistoryDetail(doc,m)).join('')}</div>`;
   };
   let lines;
   if(expense){
    const categories=new Map();
    for(const material of materials){
     if(!categories.has(material.category))categories.set(material.category,[]);
     categories.get(material.category).push(material);
    }
    lines=[...categories.entries()].sort((a,b)=>a[0].localeCompare(b[0],'id')).map(([category,items])=>
     `<section class="so-date-material-category"><h4 class="so-history-category-chip">${e(category)}</h4>${items.map(row).join('')}</section>`
    ).join('');
   }else lines=materials.map(row).join('');
   return historyDate(date,entries,`
    <div class="so-date-materials">${lines||'<p class="so-sales-unavailable">Tidak ada transaksi aktif pada tanggal ini.</p>'}</div>
   `,'transaksi',date===today());
  }).join('');
 }
 function productionHistoryByDate(dates){
  return dates.map(([date,entries])=>{
   const items=materialTotals(entries,false).filter(item=>String(item.key||'').startsWith('w:')&&item.inbound);
   const rows=items.map(item=>`<div class="so-date-material-row so-date-material-row--actions"><span>${e(item.name)}<small>${number(item.documents.length)}x produksi</small></span><strong>${number(item.qty)} ${e(item.unit)}</strong>${item.documents.map(doc=>itemHistoryDetail(doc,item)).join('')}</div>`).join('');
   return historyDate(date,entries,`
    <div class="so-date-materials">${rows||'<p class="so-sales-unavailable">Tidak ada hasil produksi aktif yang tersedia pada tanggal ini.</p>'}</div>
   `,'transaksi',date===today());
  }).join('');
 }
 function openingHistoryEntry(entry,periods){
  const rows=Object.entries(entry.opening).map(([key,qty])=>{
   const item=(entry.opening_catalog||[]).find(r=>r.key===key)||periods.flatMap(period=>period.result||[]).find(r=>r.key===key)||get().catalog.find(r=>r.key===key);
   return {key,name:item?.name||key,unit:item?.unit||'',qty};
  }).sort((a,b)=>a.name.localeCompare(b.name,'id'));
  const source=entry.previous_id?'Dari stok fisik opname sebelumnya':'Pengisian pertama';
  return `<li><div class="so-history-entry"><div><strong>Stock Awal ${e(dateLabel(entry.start))}</strong><small>${source} · ${number(rows.length)} barang</small></div><span class="so-history-tag">Tersimpan</span></div>
   <details><summary>Lihat stok per barang</summary>${quantityLines(rows)}</details>
  </li>`;
 }
 function resultItem(row){
  const unit=e(row.unit);
  const quantity=qty=>number(qty)+' '+unit;
  const fields=[
   ['Stock Awal',quantity(row.opening)],
   ...Object.entries(row.movements||{}).map(([kind,qty])=>[e(labels[kind]||kind),quantity(qty)]),
   ['Stok sistem',quantity(row.system)],['Stok fisik',quantity(row.physical)],['Selisih',quantity(row.variance)],
   ['Harga / '+unit,money(row.price)],['Selisih rupiah',money(row.variance_value)]
  ];
  return `<details class="so-result-item"><summary><span class="so-result-top"><strong>${e(row.name)}</strong><b data-so-variance="${Math.sign(Number(row.variance_value)||0)}">${money(row.variance_value)}</b></span><span class="so-result-bottom"><span>Sistem ${number(row.system)} → Fisik ${quantity(row.physical)}</span><span>Selisih ${quantity(row.variance)}</span></span></summary>
   <dl>${fields.map(([label,value])=>`<dt>${label}</dt><dd>${value}</dd>`).join('')}</dl></details>`;
 }
 function closeHistoryEntry(entry){
  const total=entry.result.reduce((sum,row)=>sum+Number(row.variance_value||0),0);
   return `<li><div class="so-history-entry"><div><strong>Opname ${e(dateLabel(entry.end))}</strong><small>${number(entry.result.length)} barang dihitung${entry.counted_at&&entry.counted_at!==entry.end?' · Dihitung '+e(dateLabel(entry.counted_at))+'; hasil tabel disesuaikan ke akhir bulan.':''}</small></div><span class="so-history-tag">${entry.status==='reopened'?'Sedang dikoreksi':'Selesai'}</span></div>
   <div class="so-history-actions">${button('Ekspor Excel','excel-close','data-so-id="'+e(entry.id)+'"')}</div><details><summary>Lihat hasil dan selisih</summary><div class="so-result">
    ${entry.result.map(resultItem).join('')}<div class="so-result-total"><span>Total selisih rupiah</span><strong>${money(total)}</strong></div>
   </div></details>
  </li>`;
 }
 function historyHTML(){
  const {periods,documents}=get().state;
  const p=period(),ids=new Set([p?.id,...(p?.legacy_period_ids||[])].filter(Boolean));
  const months=p?periods.filter(x=>monthOf(x)===monthOf(p)):periods;
  const scoped=p?documents.filter(doc=>ids.has(doc.period_id)):documents;
  const entries={initial:months.filter(x=>Object.keys(x.opening||{}).length),close:months.filter(x=>x.result),receipt:[],expense:[],production:[],sales:[]};
  for(const doc of scoped){
   const kind=['move_in','adjustment','adjustment_in'].includes(doc.type)?'expense':doc.type;
   if(['receipt','expense','production','sales'].includes(kind))entries[kind].push(doc);
  }
  const current=entries[historyKind]||[],recent=[...current].reverse();
  let dateGroups=[],renderGroups=()=>'',unit='transaksi';
  if(historyKind==='initial'){
   dateGroups=visibleHistoryDates(recent,x=>x.start);unit='catatan';
   renderGroups=groups=>groupedHistory(groups,x=>openingHistoryEntry(x,periods),unit);
  }else if(historyKind==='close'){
   dateGroups=visibleHistoryDates(recent,x=>x.end);unit='opname';
   renderGroups=groups=>groupedHistory(groups,closeHistoryEntry,unit);
  }else if(historyKind==='expense'||historyKind==='receipt'){
   dateGroups=visibleHistoryDates(recent,doc=>doc.start);
   renderGroups=groups=>materialHistoryByDate(groups,historyKind==='expense');
  }else if(historyKind==='production'){
   dateGroups=visibleHistoryDates(recent,doc=>doc.start);
   renderGroups=groups=>productionHistoryByDate(groups);
  }else if(historyKind==='sales'){
   dateGroups=visibleHistoryDates(recent,doc=>doc.start);
   renderGroups=groups=>groupedHistory(groups,doc=>historyDocument(doc,p),'transaksi');
  }
  const currentDay=today();
  const todayGroups=dateGroups.filter(([date])=>date===currentDay);
  const previousGroups=dateGroups.filter(([date])=>date<currentDay);
  const visiblePrevious=previousGroups.slice(0,Math.max(0,historyLimit-1));
  const todayList=todayGroups.length?`<ul class="so-history">${renderGroups(todayGroups)}</ul>`:
   '<div class="so-empty"><strong>'+(form?.kind==='receipt'&&historyKind==='receipt'?'Belum ada transaksi hari ini':'Belum ada riwayat hari ini')+'</strong></div>';
  const previousList=visiblePrevious.length?`<ul class="so-history">${renderGroups(visiblePrevious)}</ul>`:'';
  const more=previousGroups.length>visiblePrevious.length?
   `<div class="so-history-more">${button('Tampilkan tanggal sebelumnya','history-more')}</div>`:'';
  return `<section class="so-history-panel" id="soHistory">
   <header class="so-history-head"><h2>Riwayat ${e(labels[historyKind])}</h2></header>
   ${['receipt','expense','production'].includes(historyKind)?'<div class="so-item-history">'+todayList+previousList+more+'</div>':todayList+previousList+more}
  </section>`;
 }
 function render(){
  if(!page())return;const d=get();
  if(!d){page().innerHTML='<p class="so-notice">Stock Opname belum siap.</p>';return;}
  if(d.developer){page().innerHTML='<div class="so-head"><h1>Stock Opname</h1></div><section class="so-panel"><h2>Aktivasi divisi</h2><p>Atur akses untuk outlet dan divisi yang sedang dipilih. Transaksi dikerjakan admin divisi.</p><p>Status: '+(d.enabled?'Aktif':'Nonaktif')+'</p>'+button(d.enabled?'Nonaktifkan akses':'Aktifkan akses','configure','',true)+(notice?'<p class="so-notice" role="alert">'+e(notice)+'</p>':'')+'</section>';return;}
  if(!d.state){page().innerHTML='<p class="so-notice">Stock Opname belum tersedia untuk akun/divisi ini.</p>';return;}
  if(staleOpeningDraft(form)){service.clearDraft('initial');form=null;draftSaved=false;notice='Draft Stock Awal lama diabaikan setelah reset. Isi ulang manual.';}
  if(staleCorrectionDraft(form)){service.clearDraft('close');form=null;draftSaved=false;notice='Koreksi opname sudah dibatalkan. Form koreksi lama ditutup.';}
  const ps=d.state.periods||[],p=period(),monthIndex=ps.findIndex(x=>x.id===p?.id);
  const hasNext=!!p&&ps.some(x=>monthOf(x)>monthOf(p));
  const pendingCorrection=previousCorrection(p);
  let controls='';
  if(!p)controls=button('Isi Stock Awal','open','data-so-kind="initial"',true);
  else if(p.status==='opening_pending')controls=button('Isi Ulang Stock Awal','open','data-so-kind="initial"',true);
  else if(p.status==='closed')controls=(hasNext?'':button('Jadikan Stock Awal Berikutnya','activate','',true))+button('Buka Kembali Opname','reopen');
  else if(pendingCorrection)controls=button('Lanjutkan Koreksi '+monthLabel(pendingCorrection),'month-prev','',true);
  else if(p.status==='held')controls=button('Konfirmasi Stock Awal Hasil Koreksi','reactivate','',true);
  else controls=button('Isi Stock Opname','open','data-so-kind="close"',true)+(p.status==='reopened'&&ps.length===1?button('Isi Ulang Stock Awal','reset-opening'):'')+(p.status==='active'&&ps.some(x=>x.status==='closed'&&monthOf(x)<monthOf(p))?button('Buka Opname Terakhir','reopen'):'');
  const monthNav=p?`<div class="so-month-nav">${button('‹','month-prev','aria-label="Bulan sebelumnya" '+(monthIndex<=0?'disabled':''))}<span class="so-month-name">${e(monthLabel(p))}</span>${button('›','month-next','aria-label="Bulan berikutnya" '+(monthIndex>=ps.length-1?'disabled':''))}</div>`:'';
  const context=root.AppAuth?.getContext();
  const scope=[context?.workspaceName,context?.activeDivisionName].filter(Boolean).join(' · ');
  const status=p?(p.status==='closed'&&hasNext?'Selesai':periodStatus[p.status]||p.status):'Isi Stock Awal untuk memulai';
  const canTransact=!!p&&['active','reopened'].includes(p.status);
  const transactionActions=canTransact?`<section class="so-panel so-transaction-actions" aria-label="Transaksi stok">
   <div class="so-actions">
    ${transactionButton('Barang Masuk','receipt')}
    ${transactionButton('Pengeluaran','expense')}
    ${transactionButton('Produksi WIP','production')}
    ${transactionButton('Sales','sales')}
   </div>
  </section>`:'';
  page().innerHTML=`<header class="so-head">
   <div><h1>Stock Opname</h1>${scope?`<p>${e(scope)}</p>`:''}</div>
   <div class="so-actions">${button('Muat Ulang','refresh')}</div>
  </header>
  <div class="so-dashboard-row">
   <section class="so-overview" aria-label="Periode stok" data-so-period-status="${e(p?.status||'')}">
    <div class="so-period-copy">${p?monthNav:'<span>Periode Stock Opname belum dimulai</span>'}${p?.status==='active'?'':`<strong class="so-period-status">${e(status)}</strong>`}</div>
    <div class="so-actions">${controls}${button('Pulihkan Draft','restore')}</div>
   </section>
${transactionActions}
  </div>
  ${notice?`<p class="so-notice" role="alert">${e(notice)}</p>`:''}
  ${pendingCorrection?`<p class="so-notice so-warning">Stock Awal ${e(monthLabel(p))} masih sementara. Selesaikan koreksi ${e(monthLabel(pendingCorrection))} untuk memperbaruinya.</p>`:''}
  ${formHTML()}
  ${itemTableHTML()}`;
 }
 function latestPeriodLabel(){
  const p=period();
  if(!p?.start)return 'Periode Stock Opname belum dimulai';
  return 'Periode · '+monthLabel(p);
 }
 function itemTableHTML(){
  const p=period();
  // The closed result is already adjusted to the end of the selected month.
  const results=new Map((p?.status==='closed'?p.result||[]:[]).map(row=>[row.key,row]));
  const rowsByKey=new Map(catalog().map(row=>[row.key,row]));
  for(const [key,row] of results)if(!rowsByKey.has(key))rowsByKey.set(key,row);
  const all=[...rowsByKey.values()].filter(row=>/^[mw]:/.test(String(row.key||'')));
  const materials=all.filter(row=>row.key.startsWith('m:')).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'id'));
  const wips=all.filter(row=>row.key.startsWith('w:')).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'id'));
  const columns=['STOK AWAL','BARANG MASUK','BARANG KELUAR','TERPAKAI OPERASIONAL','STOK SISTEM','STOK FISIK'];
  const opening=p?.opening||{},movements=tableMovementTotals();
  const renderRows=rows=>rows.map(row=>{
   const openingQty=Number(opening[row.key]??0)||0;
   const incomingQty=Number(movements.incoming[row.key]??0)||0;
   const outgoingQty=Number(movements.outgoing[row.key]??0)||0;
   const operationalQty=Number(movements.operational[row.key]??0)||0;
   const systemQty=openingQty+incomingQty-outgoingQty-operationalQty;
   return '<tr><th scope="row" data-label="NAMA ITEM"><span title="'+e(row.name||'Tanpa nama')+'">'+e(row.name||'Tanpa nama')+'</span></th>'+columns.map(label=>{
    let value=null;
    if(label==='STOK AWAL')value=openingQty;
    else if(label==='BARANG MASUK')value=incomingQty;
    else if(label==='BARANG KELUAR')value=outgoingQty;
    else if(label==='TERPAKAI OPERASIONAL')value=operationalQty;
    else if(label==='STOK SISTEM')value=systemQty;
    const negative=value!==null&&value<0;
    if(label==='STOK FISIK'&&form?.kind==='close'){
     const physical=form.counts?.[row.key]?.qty??'';
     const unit=e(form.counts?.[row.key]?.unit||row.unit||'');
     return '<td data-label="'+e(label)+'"><label><input class="so-physical-input" type="number" inputmode="decimal" min="0" step="any" data-so-key="'+e(row.key)+'" data-so-prop="qty" aria-label="Stok fisik '+e(row.name||'')+' ('+unit+')" value="'+e(physical)+'" placeholder="Isi" /><small>'+unit+'</small></label></td>';
    }
     if(label==='STOK FISIK'){
      const result=results.get(row.key);
      if(result?.physical!=null)return '<td data-label="STOK FISIK"><span>'+number(result.physical)+' '+e(result.unit||row.unit||'')+'</span></td>';
     }
    return '<td data-label="'+e(label)+'">'+(value!==null?'<span'+(negative?' class="so-table-negative"':'')+'>'+number(value)+' '+e(row.unit||'')+'</span>':'<span class="so-table-placeholder">—</span>')+'</td>';
   }).join('')+'</tr>';
  }).join('');
  let body=renderRows(materials);
  if(wips.length)body+='<tr class="so-table-group"><th scope="rowgroup" colspan="7"><span class="so-table-header-pill">WIP</span></th></tr>'+renderRows(wips);
  if(!materials.length&&!wips.length)body='<tr><td class="so-table-empty" colspan="7">Belum ada Master Barang atau WIP aktif di divisi ini.</td></tr>';
  const counting=form?.kind==='close';
  return '<section class="so-layout-table" '+(counting?'id="soCountTable" tabindex="-1" ':'')+'aria-label="Tabel Stock Opname"><div class="so-table-period-label">'+e(latestPeriodLabel())+'</div><p class="so-scroll-hint">Geser tabel ke kiri untuk melihat Stok Fisik.</p><div class="so-layout-table-scroll" tabindex="0" role="region" aria-label="Kolom stok per barang"><table class="so-layout-ledger"><thead><tr><th scope="col"><span class="so-table-header-pill">NAMA ITEM</span></th>'+columns.map(label=>'<th scope="col"><span class="so-table-header-pill">'+e(label)+'</span></th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>'+(counting?'<a class="so-count-link" href="#soCountConfirm">Kembali ke tombol Konfirmasi</a>':'')+'</section>';
 }
 function receiptMayReprice(input){
  const hasInvoice=line=>String(line.invoice_total??'')!=='';
  if(input.id||input.lines.some(hasInvoice))return true;
  // A quantity-only receipt can still reapply a previous invoice price for the same item.
  const keys=new Set(input.lines.map(line=>line.key));
  return (get()?.state?.documents||[]).some(doc=>doc.type==='receipt'&&String(doc.void)!=='true'&&
   (doc.lines||[]).some(line=>keys.has(line.key)&&hasInvoice(line)));
 }
 function similarReceipts(input,rows,request){
  const quantities=new Map(input.lines.map(line=>{
   const row=rows.find(item=>item.key===line.key);
   const factor=row.units?.find(unit=>unit.unit===line.unit)?.factor;
   return [line.key,{qty:Number(line.qty)*Number(factor),unit:row.unit}];
  }));
  return (get()?.state?.documents||[]).filter(doc=>
   doc.type==='receipt'&&doc.id!==(input.id||request)&&String(doc.void)!=='true'&&doc.end===input.end&&
   doc.postings?.length===quantities.size&&doc.postings.every(posting=>{
    const line=quantities.get(posting.key),qty=Number(posting.qty);
    return line&&line.unit===posting.unit&&Math.abs(line.qty-qty)<=2*Number.EPSILON*Math.abs(qty);
   }));
 }
 async function submit(){
  if(!form)return;const k=form.kind,counts={},lines=[];
  const conflict=editConflict();
  if(conflict){snapshot();notify(conflict);return;}
  const p=period(),isCount=['initial','close'].includes(k);
  const end=cleanDateValue(form.end),start=k==='sales'?cleanDateValue(form.start):end;
  if(k==='close'){
   if(!['active','reopened'].includes(p?.status)||(form.basePeriod&&form.basePeriod!==p.id))throw Error('Buka form Stock Opname pada bulan yang akan dihitung.');
   const correction=previousCorrection(p);
   if(correction)throw Error('Selesaikan koreksi '+monthLabel(correction)+' sebelum menutup '+monthLabel(p)+'.');
  }
  const rows=rowsForForm();
  const invalid=(message,key)=>Object.assign(Error(message),{itemKey:key});
  for(const r of rows){
   const v=form.counts[r.key]||{},qty=v.qty;
   if(isCount){
    if(r.error)throw Error(r.name+': '+r.error);
    if(qty==null||qty===''||!Number.isFinite(Number(qty))||Number(qty)<0)throw invalid('Isi stok fisik '+r.name+', termasuk angka 0.',r.key);
    counts[r.key]={qty:String(qty),unit:v.unit||r.unit};
   }else if(qty!==''&&qty!=null&&Number(qty)!==0){
    if(r.error)throw Error(r.name+': '+r.error);
    if(!Number.isFinite(Number(qty))||Number(qty)<0)throw invalid('Jumlah '+r.name+' tidak valid.',r.key);
    lines.push({key:r.key,qty:String(qty),unit:v.unit||r.unit,invoice_total:v.invoice_total??'',...(k==='receipt'&&String(form.note||'').trim()?{note:String(form.note).trim()}: {})});
   }else if(k==='receipt')throw invalid('Isi jumlah '+r.name+' lebih dari 0 atau hapus barang dari transaksi.',r.key);
  }
  if(k==='sales'&&start.slice(0,7)!==end.slice(0,7))throw Error('Rentang Sales tidak boleh melewati pergantian bulan. Pisahkan menjadi dua transaksi: satu untuk tiap bulan.');
  if(!isCount&&closedTransactionMonth(end))throw Error('Tanggal '+dateLabel(end)+' berada di bulan yang sudah ditutup. Periksa tanggal transaksi atau buka kembali opname bulan tersebut untuk koreksi.');
  const saved=snapshot();if(!isCount&&transactionPending(end)){
   if(saved)notify('Transaksi tersimpan sebagai draft. Konfirmasi Stock Awal, lalu simpan draft ini.','Transaksi tersimpan sebagai draft.');
   else root.toast?.('Draft gagal disimpan di perangkat.');
   return;
  }
  const isMove=k==='expense'&&form.category==='Move';
  if(isMove&&!form.target)throw Error('Pilih tujuan Move yang sudah aktif sebelum menyimpan.');
  const input={id:form.id||undefined,...(form.id?{edit_version:form.editVersion}:{}),type:k,start,end,date:end,month:k==='close'?monthStart(p):undefined,counts,lines,category:k==='expense'?form.category:null,target:isMove?form.target:null,mapping:isMove?Object.entries(form.mapping||{}).map(([source,target])=>({source,target})):[]};
  if(!isCount&&!lines.length)throw Error('Isi minimal satu jumlah lebih dari 0.');
  const moveSummary=isMove?'Pindahkan dari '+(root.AppAuth?.getContext()?.activeDivisionName||'divisi ini')+' ke '+((get().targets||[]).find(t=>t.id===form.target)?.name||form.target)+'?\n'+lines.map(l=>rows.find(r=>r.key===l.key).name+': '+number(l.qty)+' '+l.unit).join('\n'):'';
  const token=viewGeneration,request=form.request;
  const refreshMaster=k==='receipt'&&receiptMayReprice(input);
  const matches=k==='receipt'?similarReceipts(input,rows,request):[];
  const duplicateWarning=matches.length?'Barang dan jumlah yang sama sudah tercatat pada '+dateLabel(end)+' ('+matches.slice(0,3).map(doc=>documentRef(doc)).join(', ')+(matches.length>3?', dan lainnya':'')+'). Periksa riwayat. Lanjutkan jika ini penerimaan lain.':'';
  let masterRefreshFailed=false;
  try{
   const confirmed=await confirmStock(
    duplicateWarning||moveSummary||(k==='close'?'Hitung seluruh transaksi periode ini dan selesaikan opname?':k==='initial'?'Konfirmasi Stock Awal pertama?':k==='receipt'?'Simpan barang masuk ini?':'Simpan transaksi ini?'),
    duplicateWarning?'Kemungkinan Barang Masuk ganda':isMove?'Konfirmasi Move':k==='close'?'Selesaikan opname?':k==='initial'?'Konfirmasi Stock Awal?':k==='receipt'?'Simpan Barang Masuk?':'Simpan transaksi?',
    duplicateWarning?'Tetap Simpan':k==='close'?'Selesaikan':k==='receipt'?'Simpan Barang Masuk':'Simpan',
    async progress=>{
     if(k==='initial'&&p?.status==='opening_pending')await service.resetOpening('confirm',{counts},request);
     else await service.write(isCount?k:'save',input,request);
     if(refreshMaster&&token===viewGeneration){
      progress('Transaksi tersimpan. Memperbarui Master Barang…');
      try{
       const ctx=root.AppAuth.getContext();
       await root.MasterDataStore.initialize(root.AppAuth.getClient(),ctx.workspaceId,ctx.activeDivisionId);
      }
      catch(_){masterRefreshFailed=true;}
     }
    });
   if(!confirmed)return;
  }catch(error){
   if(k!=='sales'||!error.message.includes('SALES_OVERLAP'))throw error;
   if(!await confirmStock('Rentang Sales bertumpuk. Simpan sebagai tambahan, bukan pengganti?','Rentang Sales bertumpuk','Simpan tambahan',
    ()=>service.write('save',{...input,confirm_overlap:true},request)))throw error;
  }
  if(token!==viewGeneration)return;
  let draftCleanupFailed=false;
  try{service.clearDraft(k);}catch(_){draftCleanupFailed=true;}
  form=null;
  if(isCount)selectedMonth=null;
  else if(periodForDate(end)&&monthOf(period())!==end.slice(0,7))selectedMonth=end.slice(0,7);
  let savedMessage=k==='close'?'Stock Opname selesai dan tersimpan.':(isMove?'Move':labels[k])+(input.id?' berhasil diperbarui.':' berhasil disimpan.');
  if(masterRefreshFailed)savedMessage='Barang Masuk berhasil disimpan, tetapi harga Master Barang belum diperbarui. Muat ulang untuk melihat harga terbaru.';
  if(draftCleanupFailed)savedMessage+=' Draft lama masih tersimpan di perangkat; periksa riwayat sebelum mengirim ulang.';
  notify(savedMessage);
 }
 function excelContext(kind,start,end,rows,periodId){
  const ctx=root.AppAuth?.getContext();
  if(!ctx?.activeDivisionId)throw Error('Divisi aktif belum tersedia.');
  return {kind,start:kind==='close'?end:start,end,scope:ctx.activeDivisionId,period:periodId||'',rows};
 }
 async function excelForm(){
  const k=form.kind,rows=rowsForForm().map(r=>({key:r.key,name:r.name,unit:k==='close'?(form.counts[r.key]?.unit||r.unit):'',qty:''}));
  await root.StockExcel.exportFile(excelContext(k,form.start,form.end,rows,period()?.id));
 }
 async function excelHistory(kind,id){
  const state=get().state;
  if(kind==='close'){
   const p=state.periods.find(x=>x.id===id&&Array.isArray(x.result));if(!p)throw Error('Hasil opname tidak ditemukan.');
   const rows=p.result.map(r=>({key:r.key,name:r.name,qty:Number(r.physical),unit:r.unit,system:r.system,variance:r.variance,price:r.price,variance_value:r.variance_value}));
   await root.StockExcel.exportFile(excelContext(kind,p.end,p.end,rows,p.id));
  }else{
   const doc=state.documents.find(x=>x.id===id&&x.type==='sales'&&!x.void);if(!doc)throw Error('Sales tidak ditemukan.');
   const menus=doc.catalog_snapshot?.menus||[];
   const rows=(doc.lines||[]).map(l=>({key:l.key,name:menus.find(m=>m.id===l.key.slice(2))?.nama_menu||l.key,qty:Number(l.qty),unit:''}));
   if(!rows.length)throw Error('Daftar menu transaksi ini tidak tersedia untuk diekspor.');
   await root.StockExcel.exportFile(excelContext(kind,doc.start,doc.end,rows,doc.period_id));
  }
 }
 async function importExcel(file){
  if(!form||!['sales','close'].includes(form.kind))return;
  const current=form,token=viewGeneration,k=form.kind,periodId=period()?.id;
  const context=excelContext(k,form.start,form.end,rowsForForm(),periodId);
  const counts=await root.StockExcel.readFile(file,context);
  if(token!==viewGeneration||form!==current||period()?.id!==periodId||form.start!==context.start&&k==='sales'||form.end!==context.end||root.AppAuth?.getContext()?.activeDivisionId!==context.scope)throw Error('Form, tanggal, atau divisi berubah. Impor dibatalkan.');
  if(hasDraftContent(form)&&!await confirmStock('Isi draft saat ini akan diganti dengan isi file.','Ganti isi draft?','Ganti draft'))return;
  if(token!==viewGeneration||form!==current||period()?.id!==periodId||form.start!==context.start&&k==='sales'||form.end!==context.end||root.AppAuth?.getContext()?.activeDivisionId!==context.scope)throw Error('Form, tanggal, atau divisi berubah. Impor dibatalkan.');
  const next={...form,counts,touched:true};
  service.saveDraft(next);form=next;draftSaved=true;
  const summary=number(Object.keys(counts).length)+' jumlah masuk ke draft.';
  notify(summary+' Periksa tanggal, barang, dan jumlah sebelum konfirmasi.',summary);
 }
 async function action(name,el){
  if(busy)return;
  const token=viewGeneration;let historyOnly=false,expensePart='',skipRender=false,invalidKey='';busy=true;
  try{
   if(name==='excel-form'||name==='excel-close'||name==='excel-sales'){
    if(name==='excel-form')await excelForm();
    else await excelHistory(name==='excel-close'?'close':'sales',el.dataset.soId);
    if(token===viewGeneration)notify(name==='excel-form'?'Template Excel siap diunduh.':'Hasil Excel siap diunduh.');
    return;
   }
   if(name==='history-more'){historyLimit+=10;historyOnly=true;return;}
   if(name==='month-prev'||name==='month-next'){const ps=periods(),i=ps.findIndex(x=>x.id===period()?.id),next=ps[i+(name==='month-next'?1:-1)];if(next&&snapshot()){selectedMonth=monthOf(next);form=null;notice='';}return;}
   if(name==='pick-date'){openDatePicker(el.dataset.soField);return;}
   if(name==='pick-choice'){openChoicePicker(el);skipRender=form?.kind==='expense';return;}
   if(name==='expense-category'&&form?.kind==='expense'){const value=el.dataset.soValue;if(expenseCategories.includes(value)){form.category=value;form.touched=true;snapshot();expensePart='expense-category';}return;}
   if(name==='unit-option'&&form){const key=el.dataset.soKey,value=el.dataset.soValue,row=catalog().find(r=>r.key===key&&!r.error);if(row?.units?.some(u=>u.unit===value)){form.counts[key]={...form.counts[key],unit:value};form.touched=true;snapshot();if(form.kind==='expense')expensePart='unit-option';}return;}
   if(name==='expense-add'&&form?.kind==='expense'){
    const key=el.dataset.soItemKey,row=catalog().find(r=>r.key===key&&/^[mw]:/.test(r.key)&&!r.error);
    if(row&&!expenseItems().includes(key)){
     expenseItems().push(key);form.counts[key]={...form.counts[key],unit:form.counts[key]?.unit||row.unit};
     form.touched=true;snapshot();expenseQuery='';expensePart='expense-add';
    }return;
   }
   if(name==='expense-remove'&&form?.kind==='expense'){
    const key=el.dataset.soItemKey;form.expenseItems=expenseItems().filter(item=>item!==key);
    delete form.counts[key];delete form.mapping[key];form.touched=true;snapshot();expensePart='expense-remove';return;
   }
    if(name==='receipt-add'&&form?.kind==='receipt'){
     const key=el.dataset.soItemKey,row=catalog().find(r=>r.key===key&&r.key.startsWith('m:')&&!r.error);
     if(row&&!receiptItems().includes(key)){
      receiptItems().unshift(key);
      form.counts[key]={...form.counts[key],unit:form.counts[key]?.unit||row.unit};
      form.touched=true;snapshot();receiptQuery='';
      const meta=page()?.querySelector('.so-receipt-meta'),search=meta?.querySelector('.so-receipt-search');
      if(draftSaved&&search){
       meta.insertAdjacentHTML('afterend','<div class="so-receipt-reveal"><div>'+receiptItemHTML(row)+'</div></div>');
       const reveal=meta.nextElementSibling;
       const searchInput=search.querySelector('[data-so-receipt-search]'),restoreFocus=document.activeElement===el;
       searchInput.value='';
       search.querySelector('[data-so-receipt-results]').innerHTML='';
       search.classList.remove('has-results');
       if(restoreFocus)searchInput.focus({preventScroll:true});
       if(root.matchMedia?.('(prefers-reduced-motion: reduce)').matches)reveal.classList.add('is-visible','is-settled');
       else if(root.requestAnimationFrame){
        reveal.getBoundingClientRect();
        root.requestAnimationFrame(()=>{
         reveal.classList.add('is-visible');
         root.setTimeout(()=>reveal.classList.add('is-settled'),240);
        });
       }else reveal.classList.add('is-visible','is-settled');
       skipRender=true;
      }
     }
     return;
   }
   if(name==='receipt-remove'&&form?.kind==='receipt'){
    const key=el.dataset.soItemKey;
    form.receiptItems=receiptItems().filter(item=>item!==key);
    delete form.counts[key];receiptQuery='';form.touched=true;snapshot();return;
   }
   if(name==='open'){await open(el.dataset.soKind);return;}
   if(name==='cancel'){if(snapshot())form=null;else notify('Draft gagal disimpan di perangkat. Form tetap terbuka; jangan tutup halaman.');return;}
   if(name==='draft'){
    if(snapshot())notify('Draft tersimpan di perangkat.');
    else root.toast?.('Draft gagal disimpan di perangkat.');
    return;
   }
   if(name==='restore'){await restore();return;}
   if(name==='review-edit'){await reviewEdit();return;}
   if(name==='master'){root.go(el.dataset.soPage||'master-items');return;}
   if(name==='refresh'){const saved=snapshot();await service.read();const recovered=form&&restoreCorrectionCounts(form);if(recovered)snapshot();if(saved&&draftSaved)notice=recovered?'Data terbaru dimuat. Angka fisik opname tersimpan dipulihkan; periksa sebelum menyelesaikan.':'Data terbaru dimuat. Draft tetap tersedia.';return;}
   if(name==='configure'){
    const enabled=!get().enabled;
    if(await confirmStock('Ubah aktivasi Stock Opname pada divisi yang dipilih?','Ubah akses Stock Opname?','Ubah akses',()=>service.configure(enabled)))
     notify(enabled?'Stock Opname berhasil diaktifkan.':'Stock Opname berhasil dinonaktifkan.');
    return;
   }
   if(name==='reset-opening'){
    let saved=false;
    if(await confirmStock('Angka Stock Awal lama akan dikosongkan. Semua transaksi dan stok fisik opname terakhir tetap tersimpan; hasil selisih harus dihitung ulang setelah Stock Awal baru diisi.','Isi ulang Stock Awal?','Kosongkan Stock Awal',async ()=>{
     if(form&&!snapshot())return;
     await service.resetOpening('reset',{},crypto.randomUUID());
     saved=true;
    })&&saved){
     let message='Stock Awal dikosongkan. Isi ulang seluruh barang, termasuk angka 0.';
     try{service.clearDraft('initial');}catch(_){message+=' Draft lama masih tersimpan di perangkat.';}
     form=null;notify(message);
    }
    return;
   }
   if(name==='edit'){const doc=get().state.documents.find(d=>d.id===el.dataset.soId);if(await open(doc.type,doc.id)&&doc.target)targetRows=await service.targetCatalog(doc.target);return;}
   if(name==='submit'){await submit();return;}
   if(name==='adjust'){
    const doc=get().state.documents.find(d=>d.id===el.dataset.soId);
    if(await confirmStock('Buat pembalikan Move di periode aktif kedua divisi? Setelah itu buat Move baru dengan jumlah yang benar.','Penyesuaian Move?','Buat penyesuaian',
     ()=>service.write('adjust_move',{id:doc.id},crypto.randomUUID())))notify('Penyesuaian Move tersimpan. Buat Move baru jika diperlukan.');
    return;
   }
   if(name==='void'){
    const doc=get().state.documents.find(d=>d.id===el.dataset.soId);
    const summary=(doc.postings||[]).map(r=>(r.name||r.key)+': '+number(r.qty)+' '+(r.unit||'')).join('\n');
    if(await confirmStock('Batalkan seluruh transaksi '+documentRef(doc)+' pada '+dateLabel(doc.start)+'? Semua barang dalam transaksi ini akan dihitung kembali.\n'+summary,'Batalkan transaksi?','Batalkan transaksi',
     ()=>service.write('void',{id:doc.id},crypto.randomUUID())))notify('Transaksi '+documentRef(doc)+' dibatalkan.');
    return;
   }
   if(['activate','reactivate','reopen'].includes(name)){
    const p=period();
    const correction=name==='reopen'?(p?.status==='closed'?p:periods().findLast(previous=>previous.status==='closed'&&monthOf(previous)<monthOf(p))):null;
    let saved=false;
    if(!await confirmStock(name==='reopen'?'Buka kembali opname terakhir? Periode berikutnya ditahan sampai koreksi dikonfirmasi.':'Konfirmasi stok fisik sebagai Stock Awal periode berikutnya?',name==='reopen'?'Buka kembali opname?':'Aktifkan Stock Awal?',name==='reopen'?'Buka kembali':'Aktifkan',async ()=>{
     if(!snapshot())return;
     await service.write(name,correction?{month:monthStart(correction)}:{},crypto.randomUUID());
     saved=true;
    })||!saved)return;
    if(name==='reopen'&&correction){selectedMonth=monthOf(correction);form=null;historyKind='close';historyLimit=1;}
    else if(name==='activate')selectedMonth=null;
    notify(name==='reopen'?'Opname dibuka kembali. Koreksi transaksi atau stok fisik, lalu selesaikan ulang.':name==='reactivate'?'Koreksi selesai. Periode Stock Awal berikutnya aktif kembali.':'Stock Awal dikonfirmasi. Draft transaksi dapat dipulihkan dan disimpan.');
   }
  }catch(error){
   historyOnly=false;expensePart='';skipRender=false;invalidKey=error.itemKey;
   if(token===viewGeneration){
    if(error.code==='SO001'&&form?.id){form.editConflict=true;snapshot();}
    notify(error.message,actionFailureMessage(name,error));
   }
  }
   finally{if(token===viewGeneration){busy=false;const history=page()?.querySelector('#soHistory');if(historyOnly&&history)history.outerHTML=historyHTML();else if(expensePart)updateExpenseParts(expensePart);else if(!skipRender)render();if(name==='expense-category')page()?.querySelector?.('.so-category-dropdown summary')?.focus();if(name==='unit-option')page()?.querySelectorAll?.('.so-unit-dropdown').forEach(node=>{if(node.dataset.soUnitKey===el.dataset.soKey)node.querySelector('summary')?.focus();});}}
  if(invalidKey&&token===viewGeneration){
   const field=Array.from(page().querySelectorAll?.('[data-so-prop="qty"]')||[]).find(el=>el.dataset.soKey===invalidKey);
   if(field){field.setAttribute('aria-invalid','true');const message=document.createElement('small');message.id='soFieldError';message.textContent=notice;field.after(message);field.setAttribute('aria-describedby',message.id);field.focus();}
  }
 }
 document.addEventListener('click',ev=>{
  const category=ev.target.closest('.so-category-dropdown');
  page()?.querySelectorAll?.('.so-category-dropdown[open]').forEach(node=>{if(node!==category)node.open=false;});
  const inside=ev.target.closest('.so-unit-dropdown');
  page()?.querySelectorAll?.('.so-unit-dropdown[open]').forEach(node=>{if(node!==inside)node.open=false;});
  const el=ev.target.closest('[data-so-action]');if(el){ev.preventDefault();action(el.dataset.soAction,el);}
 });
 document.addEventListener('keydown',ev=>{
  if(ev.key!=='Escape')return;
  const dropdown=ev.target.closest('.so-unit-dropdown[open], .so-category-dropdown[open]');
  if(dropdown){ev.preventDefault();dropdown.open=false;dropdown.querySelector('summary')?.focus();}
 });
 document.addEventListener('pointerdown',ev=>{
  if(ev.target?.closest?.('[data-so-action="receipt-add"]'))ev.preventDefault();
 });
 document.addEventListener('input',ev=>{
  const el=ev.target;if(!form||!page()?.contains(el))return;
  if(el.dataset.soExcelImport!==undefined)return;
  if(el.dataset.soSalesSearch!==undefined&&form.kind==='sales'){
   const term=el.value.trim().toLocaleLowerCase('id-ID');let matches=0;
   for(const row of page().querySelectorAll('[data-so-menu]')){row.hidden=!row.dataset.soMenu.includes(term);if(!row.hidden)matches++;}
   page().querySelector('[data-so-sales-empty]').hidden=matches>0;return;
  }
  if(el.dataset.soExpenseSearch!==undefined&&form.kind==='expense'){
   expenseQuery=el.value;const results=el.parentElement?.querySelector('[data-so-expense-results]');
   if(results)results.innerHTML=expenseSuggestions(expenseQuery);
   el.closest?.('.so-receipt-search')?.classList.toggle('has-results',!!expenseQuery.trim());return;
  }
  if(el.dataset.soReceiptSearch!==undefined&&form.kind==='receipt'){
   receiptQuery=el.value;
   const results=el.closest?.('.so-receipt-search')?.querySelector('[data-so-receipt-results]')||el.parentElement?.querySelector('[data-so-receipt-results]');
   if(results)results.innerHTML=receiptSuggestions(receiptQuery);
   el.closest('.so-receipt-search')?.classList.toggle('has-results',!!receiptQuery.trim());
   return;
  }
  if(el.dataset.soKey){const key=el.dataset.soKey;form.counts[key]={...form.counts[key],[el.dataset.soProp]:el.value};if(form.kind==='production'){const row=catalog().find(x=>x.key===key);const output=el.closest('tr')?.querySelector('[data-so-output]');if(row&&output)output.textContent='Hasil: '+number(Number(el.value||0)*Number(row.yield))+' '+row.unit+' · 1 batch = '+number(row.yield)+' '+row.unit;}}
  else if(el.dataset.soMap)form.mapping[el.dataset.soMap]=el.value;
  else if(el.dataset.soField)form[el.dataset.soField]=el.value;
  form.touched=true;
  if(el.hasAttribute?.('aria-invalid')){el.removeAttribute('aria-invalid');el.removeAttribute('aria-describedby');document.getElementById('soFieldError')?.remove();}
  if(el.dataset.soKey&&form.kind==='initial'){const row=catalog().find(r=>r.key===el.dataset.soKey);if(row)el.closest('tr')?.querySelectorAll('[data-so-conversion], [data-so-mobile-conversion]').forEach(output=>{output.textContent=countConversion(row);});}
  snapshot();
 });
 document.addEventListener('change',async ev=>{const el=ev.target;if(!form||!page()?.contains(el))return;
  if(el.dataset.soExcelImport!==undefined){
   const file=el.files?.[0];el.value='';if(!file)return;
   const token=viewGeneration;
   try{await importExcel(file);}
   catch(error){if(token===viewGeneration)notify(error.message||'File gagal diimpor.','Impor Excel gagal. Lihat pesan di atas.');}
   if(token===viewGeneration)render();
   return;
  }
  if(el.dataset.soField==='category'){render();}
  if(el.dataset.soField==='target'){const token=viewGeneration;try{targetRows=el.value?await service.targetCatalog(el.value):[];if(token===viewGeneration)render();}catch(error){if(token===viewGeneration){notify(error.message,'Gagal memuat tujuan Move. '+error.message);render();}}}
 });
 root.addEventListener('app:auth-signed-out',reset);
 root.StockOpnameUI={initialize,reset,render,show,navigation,open};
})(window);
