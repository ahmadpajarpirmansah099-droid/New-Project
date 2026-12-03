'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function runtime(){const w={get localStorage(){throw Error('Stock Opname must not access browser storage');}};w.window=w;vm.createContext(w);vm.runInContext(fs.readFileSync('assets/js/stock-opname-service.js','utf8'),w);return w;}
function client(user='a',rpc){return {auth:{getUser:async()=>({data:{user:{id:user}}})},from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{enabled:true}})}),rpc:rpc|| (async()=>({data:{state:{periods:[],documents:[]},revision:0}}))};}
const ctx={userId:'a',workspaceId:'w',activeDivisionId:'d',role:'admin'};
test('Stock Opname reinitializes without exposing draft storage',async()=>{
const w=runtime(),s=w.StockOpnameService;await s.initialize(client(),ctx);s.reset();await s.initialize(client('b'),{...ctx,userId:'b'});assert.equal(s.available(),true);
for(const name of ['saveDraft','loadDraft','clearDraft'])assert.equal(s[name],undefined);
});
test('late read cannot leak into switched workspace',async()=>{
const w=runtime(),s=w.StockOpnameService;await s.initialize(client(),ctx);let resolve;
const p=s.initialize(client('a',()=>new Promise(r=>resolve=r)),ctx);await new Promise(r=>setImmediate(r));s.reset();resolve({data:{state:{secret:true}}});await assert.rejects(p,/Workspace berubah/);assert.equal(s.current(),null);
});
test('failed writes preserve revision and remove old draft wording from RPC errors',async()=>{
const w=runtime(),s=w.StockOpnameService;let error;
await s.initialize(client('a',async()=>error?{error}:{data:{state:{periods:[],documents:[]},revision:7}}),ctx);
error={message:'Data berubah di perangkat lain. Muat ulang sebelum menyimpan; draft tetap tersedia.'};
await assert.rejects(s.write('save',{},'id'),{message:'Data berubah di perangkat lain. Muat ulang sebelum menyimpan.'});
error={code:'SO001',message:'Draft tetap tersedia. Tinjau transaksi terbaru sebelum melanjutkan edit.'};
await assert.rejects(s.write('save',{},'id'),{code:'SO001',message:'Tinjau transaksi terbaru sebelum melanjutkan edit.'});
assert.equal(s.current().revision,7);
});
test('write passes optimistic revision and idempotency ID to server',async()=>{
const w=runtime(),s=w.StockOpnameService,calls=[];await s.initialize(client('a',async(name,args)=>{calls.push({name,args});return {data:{state:{periods:[],documents:[]},revision:3}};}),ctx);await s.write('close',{date:'2026-11-01'},'request');const c=calls.at(-1);assert.equal(c.name,'stock_opname_write');assert.equal(c.args.expected_revision,3);assert.equal(c.args.request,'request');assert.equal(c.args.division,'d');
});
test('developer config does not load operational records',async()=>{
const w=runtime(),s=w.StockOpnameService;await s.initialize(client('a',()=>{throw Error('unexpected operational read');}),{...ctx,role:'developer'});assert.equal(s.current().developer,true);assert.equal(s.current().state,undefined);
});
