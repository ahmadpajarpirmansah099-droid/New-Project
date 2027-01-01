(function(root) {
  'use strict';
  let client, context, data, acknowledgedRevision, generation=0;
  const copy=v=>JSON.parse(JSON.stringify(v));
  function reset(){generation++;client=null;context=null;data=null;acknowledgedRevision=null;}
  async function initialize(c,ctx){reset();client=c;context=copy(ctx);const token=generation;
    const result=await c.from('stock_opname_scopes').select('division_id,enabled').eq('division_id',ctx.activeDivisionId).maybeSingle();
    if(token!==generation)return;
    if(result.error){data={unavailable:result.error.message};return;}
    data={enabled:!!result.data?.enabled,developer:ctx.role==='developer'};
    if(data.enabled && !data.developer && ctx.role==='admin') await read();
  }
  function current(){return data;}
  function available(){return !!(data?.developer || data?.state);}
  async function rpc(name,args){
    const token=generation,c=client,ctx=context;
    if(!c||!ctx)throw Error('Sesi Stock Opname belum siap.');
    const auth=await c.auth.getSession();
    if(token!==generation||auth.error||auth.data?.session?.user?.id!==ctx.userId)throw Error('Sesi berubah. Masuk kembali.');
    const res=await c.rpc(name,args);
    if(token!==generation)throw Error('Workspace berubah. Operasi dibatalkan.');
    if(res.error){
      const message=res.error.message.replace(/^Draft tetap tersedia\. /,'').replace(/; draft tetap tersedia\.$/,'.');
      throw Object.assign(Error(message),{code:res.error.code});
    }
    return res.data;
  }
  function needsRefresh(){return acknowledgedRevision!=null;}
  async function read(){
    const read_at=new Date().toISOString(); // before the request, so a Master Barang change saved meanwhile counts as newer
    const result=await rpc('stock_opname_read',{division:context.activeDivisionId});
    if(needsRefresh()&&!(result?.revision>=acknowledgedRevision))throw Error('Data Stock Opname terbaru belum tersedia.');
    data={...data,...result,read_at};acknowledgedRevision=null;return data;
  }
  async function mutate(name,action,input,request){
    if(needsRefresh())throw Error('Muat ulang data Stock Opname sebelum melanjutkan.');
    const result=await rpc(name,{division:context.activeDivisionId,expected_revision:data.revision,request,action,input:{...input,_ack_only:true}});
    if(result?.write_confirmed===true)acknowledgedRevision=result.revision;
    else data={...data,...result};
    return result;
  }
  async function write(action,input,request){return mutate('stock_opname_write',action,input,request);}
  async function resetOpening(action,input,request){return mutate('stock_opname_reset_opening',action,input,request);}
  async function configure(enabled){await rpc('stock_opname_configure',{division:context.activeDivisionId,enabled});data.enabled=enabled;}
  async function targetCatalog(destination){return rpc('stock_opname_target_catalog',{origin:context.activeDivisionId,destination});}
  root.StockOpnameService={initialize,reset,current,available,read,needsRefresh,write,resetOpening,configure,targetCatalog};
})(window);
