'use strict';
// Manager-only reconciliation evidence. Never mutates financial/stock events.
// Authorized POS project only. Exact date source reads, compared against verified
// existing report; closing snapshots are stale until fresh reads prove otherwise.
(function(){
const COL='sanmaw_cash_closings',MAX=1e12,MAX_REV=101;
const methods=['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'];
const assert=(v,m)=>{if(!v)throw Error(m)};
const day=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&!d.startsWith('0000')&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const amount=n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX;
const signed=n=>Number.isSafeInteger(n)&&Math.abs(n)<=MAX;
const validRole=r=>['admin','gm'].includes(r);
const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=async s=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const cash=(n,m)=>m==='Cash'?n:m==='Half Cash with Half Banking'?Math.floor(n/2):0;
const stamp=v=>{assert(v&&Number.isSafeInteger(v.seconds)&&Number.isInteger(v.nanoseconds)&&v.nanoseconds>=0&&v.nanoseconds<1e9,'Invalid source timestamp');return [v.seconds,v.nanoseconds]};
const snapshot=(s)=>s.exists?s.data():null;
const opening=(v,date)=>{assert(v&&v.date===date&&amount(v.amount)&&Number.isInteger(v.revision)&&v.revision>=1,'Confirmed whole-Ks opening cash required');return {date,amount:v.amount,revision:v.revision,stamp:stamp(v.updatedAt)}};
const exact=(v,keys)=>v&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const keys=['date','openingAmount','openingRevision','cashIn','cashOut','cashNet','expected','actual','difference','digest','reason','revision','updatedAt','actorUid','role'];
function validateRecord(v,date,history=true){
 assert(exact(v,history?[...keys,'history']:keys)&&v.date===date&&day(date)&&amount(v.openingAmount)&&Number.isInteger(v.openingRevision)&&v.openingRevision>=1&&amount(v.cashIn)&&amount(v.cashOut)&&signed(v.cashNet)&&v.cashNet===v.cashIn-v.cashOut&&signed(v.expected)&&v.expected===v.openingAmount+v.cashNet&&amount(v.actual)&&signed(v.difference)&&v.difference===v.actual-v.expected&&/^[a-f0-9]{64}$/.test(v.digest)&&Number.isInteger(v.revision)&&v.revision>=1&&v.revision<=MAX_REV&&validRole(v.role)&&typeof v.actorUid==='string'&&v.actorUid.length>0&&typeof v.reason==='string'&&v.reason.length<=250&&((v.difference===0&&v.revision===1)||v.reason.trim().length>0),'Invalid cash closing record');
 stamp(v.updatedAt);
 if(history){assert(Array.isArray(v.history)&&v.history.length===v.revision-1,'Invalid closing history');v.history.forEach((h,i)=>{validateRecord(h,date,false);assert(h.revision===i+1,'Invalid closing history revision')})}
 return v;
}
const priorShape=v=>Object.fromEntries(keys.map(k=>[k,v[k]]));
const canonical=v=>v?stable({...v,updatedAt:stamp(v.updatedAt),history:v.history.map(h=>({...h,updatedAt:stamp(h.updatedAt)}))}):'null';
function guard(store){assert(store.app?.options?.projectId==='sanmawfurniture-72d7f','Incorrect POS project');}
async function readSources(store,date){
 guard(store);assert(day(date),'Invalid business date');
 const collections=['basketReceipts','customOrderReceipts','expenses','purchases','basketReturns','customReturns'];
 const values=await Promise.all(collections.map(c=>store.collection(c).where('date','==',date).get({source:'server'})));
 let cashIn=0,cashOut=0;const events=[];
 for(let i=0;i<collections.length;i++){
   const kind=collections[i];
   for(const d of values[i].docs){
     const a=d.data();
     if(kind==='basketReturns'||kind==='customReturns'){
       const keys=['Cash','K Pay','UAB Pay','Banking'];
       assert(a.date===date&&amount(a.refund)&&amount(a.credit)&&(kind==='basketReturns'?a.refund===a.credit:a.refund<=a.credit)&&exact(a.methods,keys)&&keys.every(k=>amount(a.methods[k]))&&keys.reduce((n,k)=>n+a.methods[k],0)===a.refund,'Invalid dated return');
       cashOut+=a.methods.Cash;
       events.push({kind,id:d.id,date,...(kind==='basketReturns'?{saleId:a.saleId,groupId:a.groupId,stockId:a.stockId,stockRevision:a.stockRevision}:{orderId:a.orderId,paymentCount:a.paymentCount,paidBefore:a.paidBefore,returnSequence:a.returnSequence,remainingBefore:a.remainingBefore}),qty:a.qty,unitPrice:a.unitPrice,unitCogs:a.unitCogs,credit:a.credit,refund:a.refund,cogsReversed:a.cogsReversed,condition:a.condition,methods:a.methods,reason:a.reason,actorUid:a.actorUid,createdAt:stamp(a.createdAt)});
       continue;
     }
     const method=kind==='basketReceipts'?a.method:a.paymentType;
     assert(a.date===date&&amount(a.amount)&&methods.includes(method),'Invalid dated event');
     const isReceipt=i<2;
     if(isReceipt){assert(a.amount>0&&typeof (i===0?a.draftId:a.orderId)==='string','Invalid receipt record');cashIn+=cash(a.amount,method)}
     else{assert(['active','void'].includes(a.status)&&Number.isInteger(a.revision)&&a.revision>=1,'Invalid outflow revision');if(a.status==='active')cashOut+=cash(a.amount,method)}
     events.push({kind,id:d.id,date,amount:a.amount,method,link:isReceipt?(i===0?a.draftId:a.orderId):a.lastChangeId,status:isReceipt?'receipt':a.status,rev:isReceipt?(i===0?1:a.sequence):a.revision,createdAt:stamp(a.createdAt)});
   }
 }
 assert(amount(cashIn)&&amount(cashOut)&&signed(cashIn-cashOut),'Daily cash exceeds supported whole-Ks range');
 events.sort((a,b)=>(a.kind+'/'+a.id).localeCompare(b.kind+'/'+b.id));
 return {cashIn,cashOut,cashNet:cashIn-cashOut,digest:await sha(stable(events))};
}
async function readVerified(store,date,loadReport,today){
 guard(store);assert(day(date)&&date<=today,'Select one non-future business date');
 const ref=store.doc('sanmaw_opening_cash/'+date),cRef=store.doc(COL+'/'+date);
 const readOpen=async()=>{const v=snapshot(await ref.get({source:'server'}));return v?opening(v,date):null};
 const readClose=async()=>{const v=snapshot(await cRef.get({source:'server'}));return v?validateRecord(v,date):null};
 const [a,op,prior]=await Promise.all([readSources(store,date),readOpen(),readClose()]);
 const report=(await loadReport({from:date,to:date},today)).financial;
 const [b,op2,prior2]=await Promise.all([readSources(store,date),readOpen(),readClose()]);
 assert(stable(a)===stable(b)&&stable(op)===stable(op2)&&canonical(prior)===canonical(prior2),'Day changed while reading; refresh');
 assert(report&&report.receiptIssues===0&&report.uncertainPaymentDates===0&&report.legacyDeliveryReceipts===0&&report.deliveryLinkIssues===0&&report.breakdown?.Cash?.inflow===b.cashIn&&report.breakdown?.Cash?.outflow===b.cashOut&&report.cashNetChange===b.cashNet,'Cash source totals do not reconcile with report');
 return {date,opening:op2,prior:prior2,...b};
}
function state(v){
 if(!v.prior)return 'Not recorded';
 const p=v.prior,o=v.opening;
 return !o||p.openingAmount!==o.amount||p.openingRevision!==o.revision||p.digest!==v.digest||p.cashIn!==v.cashIn||p.cashOut!==v.cashOut?'Stale — recount required':p.difference===0?'Matched':'Variance recorded';
}
async function saveClosing({store,date,today,viewer,loadReport,actual,reason,serverTime,expectedView}){
 guard(store);const user=viewer();assert(user&&validRole(user.role)&&typeof user.uid==='string','Manager session required');
 assert(amount(actual)&&typeof reason==='string'&&reason.length<=250&&!/[\x00-\x1f]/.test(reason),'Invalid actual count or note');
 const fresh=await readVerified(store,date,loadReport,today);
 assert(fresh.opening,'Confirm opening cash first');
 assert(expectedView&&stable(fresh.opening)===stable(expectedView.opening)&&fresh.digest===expectedView.digest&&fresh.cashIn===expectedView.cashIn&&fresh.cashOut===expectedView.cashOut&&canonical(fresh.prior)===canonical(expectedView.prior),'Closing changed since preview; refresh and recount');
 const expected=fresh.opening.amount+fresh.cashNet,diff=actual-expected,p=fresh.prior;
 assert(signed(expected)&&signed(diff),'Cash count exceeds supported range');
 if(p&&state(fresh)!=='Stale — recount required'&&p.actual===actual){return {already:true,view:fresh};}
 assert((!p&&diff===0)||reason.trim().length>0,'Variance/correction reason required');
 assert(!p||p.revision<MAX_REV,'Correction limit reached');
 const cRef=store.doc(COL+'/'+date),oRef=store.doc('sanmaw_opening_cash/'+date);
 await store.runTransaction(async tx=>{
   const cur=viewer();assert(cur?.key===user.key&&cur.role===user.role&&cur.uid===user.uid,'Manager session changed');
   const [old,o]=await Promise.all([tx.get(cRef),tx.get(oRef)]);
   const oldData=snapshot(old);assert(canonical(oldData)===canonical(p)&&stable(opening(snapshot(o),date))===stable(fresh.opening),'Closing/opening changed; refresh');
   assert(viewer()?.key===user.key,'Manager session changed');
   tx.set(cRef,{date,openingAmount:fresh.opening.amount,openingRevision:fresh.opening.revision,cashIn:fresh.cashIn,cashOut:fresh.cashOut,cashNet:fresh.cashNet,expected,actual,difference:diff,digest:fresh.digest,reason:reason.trim(),revision:(p?.revision||0)+1,updatedAt:serverTime(),actorUid:user.uid,role:user.role,history:p?[...p.history,priorShape(p)]:[]});
 });
 const verified=await readVerified(store,date,loadReport,today);
 assert(verified.prior&&verified.prior.revision===(p?.revision||0)+1&&verified.prior.actual===actual&&verified.prior.actorUid===user.uid,'Closing save unconfirmed; verify before retry');
 return {already:false,view:verified};
}
function makeController({root,store,viewer,loadReport,todayFn,serverTime}){
 const get=k=>root.querySelector('[data-close-'+k+']'),[dateLabel,actual,reason,refresh,save,status,summary,history]=['date','actual','reason','refresh','save','status','summary','history'].map(get);
 let seq=0,date=null,current=null,busy=false,session=null;
 const fmt=n=>Number(n).toLocaleString('en-US')+' Ks';
 const valid=()=> !!date&&day(date)&&date<=todayFn()&&validRole(viewer()?.role)&&viewer()?.key===session;
 const lock=()=>{root.hidden=!valid();actual.disabled=reason.disabled=!valid()||busy||!current?.opening;refresh.disabled=busy||!valid();save.disabled=actual.disabled||actual.value.trim()===''||!amount(Number(actual.value));};
 const reset=()=>{++seq;date=null;current=null;busy=false;session=null;actual.value=reason.value='';summary.textContent='';history.replaceChildren();status.textContent='Select one business date.';lock();};
 function draw(){
   dateLabel.textContent=date+' · MMT';history.replaceChildren();
   if(current){const expected=current.opening?fmt(current.opening.amount+current.cashNet):'Unknown';
    summary.textContent='Expected cash: '+expected+(current.prior?' | Last counted: '+fmt(current.prior.actual)+' | Saved variance: '+fmt(current.prior.difference):'');
    if(current.prior){for(const row of [current.prior,...[...current.prior.history].reverse()]){const li=document.createElement('li');li.textContent='Revision '+row.revision+' · '+fmt(row.actual)+' · Difference '+fmt(row.difference)+' · '+row.role.toUpperCase()+(row.reason?' · '+row.reason:'');history.appendChild(li);}}
   }else summary.textContent='Cash closing not verified.';
   lock();
 }
 async function load(){
   if(!valid())return;const token=++seq,key=session,d=date;busy=true;current=null;actual.value=reason.value='';status.textContent='Checking fresh ledger…';draw();
   try{const v=await readVerified(store(),d,loadReport(),todayFn());if(seq!==token||!valid()||session!==key)return;current=v;status.textContent=v.opening?state(v)+' · Valid as of this refresh.':'Confirm opening cash before recording closing.';if(v.prior&&state(v)!=='Stale — recount required')actual.value=String(v.prior.actual);}
   catch(e){if(seq===token&&valid())status.textContent='Not verified: '+String(e.message);}
   finally{if(seq===token&&valid()){busy=false;draw();}}
 }
 function setDate(d){if(!day(d)||!validRole(viewer()?.role)||d>todayFn()){reset();return;}reset();date=d;session=viewer().key;return load();}
 refresh.addEventListener('click',()=>load());
 actual.addEventListener('input',lock);
 save.addEventListener('click',async()=>{
   if(!valid()||busy||!current?.opening||save.disabled)return;
   const token=++seq,d=date,count=Number(actual.value),note=reason.value,v=current;busy=true;status.textContent='Checking before save…';draw();
   try{const out=await saveClosing({store:store(),date:d,today:todayFn(),viewer,loadReport:loadReport(),actual:count,reason:note,serverTime,expectedView:v});if(token!==seq||!valid())return;current=out.view;status.textContent=state(current)+' · '+(out.already?'Already saved.':'Count recorded.')+' Verify again if ledger changes.';reason.value='';}
   catch(e){if(token===seq&&valid()){current=null;status.textContent='Not confirmed: '+String(e.message)+' Refresh before retry.';}}
   finally{if(token===seq&&valid()){busy=false;draw();}}
 });reset();return {setDate,reset,reload:load};
}
const api={readSources,readVerified,saveClosing,state,validateRecord,makeController};
if(typeof module==='object'&&module.exports)module.exports=api;else window.SanMawCashClosing=api;
})();
