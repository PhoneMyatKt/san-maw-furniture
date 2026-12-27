'use strict';
// Made-to-order jobs only; confirmed ordinary inventory sales remain separate.
// All order operations use the same canonical ledger transaction as other POS writes.
(function(){
const list=v=>Array.isArray(v)?v:[], clone=v=>structuredClone(v);
const methods=['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'];
const stages=['quotation','confirmed','production','ready','posted','cancelled'];
const fail=code=>{throw Error(code)};
function day(x){
 if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||Number.isNaN(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)fail('invalid-date');return x;
}
function amount(x,zero=false){if(typeof x!=='number'||!Number.isSafeInteger(x)||x<(zero?0:1)||x>1e12)fail('invalid-amount');return x;}
function str(x,max,required=true){if(typeof x!=='string'||x.length>max||(required&&!x.trim())||/[\x00-\x1f<>]/.test(x))fail('invalid-text');return x.trim();}
function identifier(x){if(typeof x!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(x))fail('invalid-order-id');return x;}
const RESERVED_ID=8000000000000000;
function nextId(db){return Math.max(RESERVED_ID+Date.now(),Number(db.lastCustomNumericId||RESERVED_ID)+1);}
function roleOK(role){if(!['admin','gm'].includes(role))fail('permission-denied');}
function eq(a,b){const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);return stable(a)===stable(b);}
const total=o=>o.qty*o.unitPrice;
function quoteFields(input,date){
 const qty=amount(input.qty),unitPrice=amount(input.unitPrice);
 if(qty>1000000||qty*unitPrice>1e12)fail('invalid-total');
 const fulfillment=input.fulfillment;
 if(!['pickup','delivery'].includes(fulfillment))fail('invalid-fulfillment');
 const promisedDate=day(input.promisedDate);
 if(promisedDate<date)fail('invalid-promised-date');
 const custPhone=str(input.custPhone,80);
 if(!/^[+0-9 ()-]+$/.test(custPhone))fail('invalid-phone');
 return {custName:str(input.custName,250),custPhone,custAddress:str(input.custAddress??'',250,fulfillment==='delivery'),itemName:str(input.itemName,200),specification:str(input.specification,500),qty,unitPrice,total:qty*unitPrice,fulfillment,promisedDate};
}
function createOrder(input,id,date,actionId){
 identifier(id);identifier(actionId);
 return {id,revision:1,lastActionId:actionId,history:[{action:'create',date,actionId}],actionIds:[actionId],stage:'quotation',quoteDate:date,statusDate:date,confirmedDate:'',postedDate:'',...quoteFields(input,date),paid:0,receipts:[],advanceCount:0,unitCost:0,saleId:0,deliveryId:0};
}
function saleFrom(o){
 const item={stockIndex:null,itemName:o.itemName,qty:o.qty,unitPrice:o.unitPrice,cogs:o.unitCost};
 const initial=o.receipts.slice(0,o.advanceCount).reduce((s,r)=>s+r.amount,0);
 return {id:o.saleId,customOrderId:o.id,orderConfirmedDate:o.confirmedDate,orderAdvanceCount:o.advanceCount,stockIndex:null,items:[item],custName:o.custName,custPhone:o.custPhone,custAddress:o.custAddress,itemName:o.itemName,qty:o.qty,unitPrice:o.unitPrice,total:o.total,totalCogs:o.qty*o.unitCost,paymentType:o.receipts[0]?.paymentType||'Unassigned',deliveryType:'Custom Order',deposit:initial,remaining:o.total-o.paid,date:o.postedDate,cogs:o.unitCost,fulfillment:o.fulfillment,...(o.fulfillment==='delivery'?{deliveryDate:o.promisedDate}:{}),payments:clone(o.receipts)};
}
// The scheduled row shown before posting is derived, never a second accounting receipt.
function deliveryFrom(o){
 return {id:o.deliveryId,saleId:o.saleId,customOrderId:o.id,custName:o.custName,phone:o.custPhone,where:o.custAddress,pickupDate:o.promisedDate,day:'',note:o.itemName,itemDesc:o.itemName,deposit:o.paid,fullPrice:o.total,remaining:o.total-o.paid,isArrived:true,isCompleted:true,completedAt:o.postedDate,fulfillment:'delivery',deliveryType:'Custom Order',paymentType:o.receipts[0]?.paymentType||'Unassigned'};
}
function one(rows,key,value,label){
 const matches=list(rows).map((x,i)=>[x,i]).filter(([x])=>x[key]===value);
 if(matches.length!==1)fail('invalid-'+label+'-link');return matches[0];
}
function validateLedger(raw){
 const orders=list(raw.customOrders),sales=list(raw.customSaleWitnesses),deliveries=list(raw.customDeliveryWitnesses);
 for(const k of ['customOrders','customOrderIds','customSaleWitnesses','customDeliveryWitnesses'])if(Object.hasOwn(raw,k)&&!Array.isArray(raw[k]))fail('invalid-order-ledger');
 if(!eq(orders.map(x=>x.id),list(raw.customOrderIds))||new Set(orders.map(x=>x.id)).size!==orders.length)fail('duplicate-order');
 const posted=orders.filter(o=>o.stage==='posted');
 const high=raw.lastCustomNumericId??RESERVED_ID;if(!Number.isSafeInteger(high)||high!==posted.reduce((n,o)=>Math.max(n,o.saleId,o.deliveryId),RESERVED_ID))fail('invalid-custom-id-watermark');
 if(posted.length!==sales.length||posted.filter(o=>o.fulfillment==='delivery').length!==deliveries.length)fail('invalid-order-witness');
 for(const o of orders){
  if(!o||!stages.includes(o.stage)||!Array.isArray(o.history)||!Array.isArray(o.actionIds)||o.history.length!==o.revision||o.actionIds.length!==o.revision||new Set(o.actionIds).size!==o.revision||!eq(o.actionIds,o.history.map(h=>h.actionId))||o.total!==total(o)||o.paid!==list(o.receipts).reduce((n,p)=>n+p.amount,0)||o.paid>o.total)fail('invalid-order-ledger');
  if(o.stage==='posted'){
   const expected=saleFrom(o),[s]=one(raw.sales,'id',o.saleId,'sale'),[w]=one(sales,'id',o.saleId,'sale-witness');
   if(!eq(expected,s)||!eq(expected,w))fail('invalid-order-sale');
   if(o.fulfillment==='delivery'){
    const expected=deliveryFrom(o),[d]=one(raw.preorders,'id',o.deliveryId,'delivery'),[w]=one(deliveries,'id',o.deliveryId,'delivery-witness');
    if(!eq(expected,d)||!eq(expected,w))fail('invalid-order-delivery');
   }
  }
 }
 // A forged/orphan custom link is not a regular sale.
 if(list(raw.sales).some(s=>!s.customOrderId&&Number(s.id)>=RESERVED_ID)||list(raw.preorders).some(s=>!s.customOrderId&&Number(s.id)>=RESERVED_ID))fail('custom-id-range-conflict');
 if(list(raw.sales).filter(s=>s.customOrderId).length!==posted.length||list(raw.preorders).filter(p=>p.customOrderId).length!==deliveries.length)fail('orphan-custom-order-link');
 return true;
}
function transition(raw,role,action,input,today,actionId,orderId,expectedRevision){
 roleOK(role);day(today);identifier(actionId);identifier(orderId);
 validateLedger(raw);
 const next=clone(raw);
 for(const k of ['customOrders','customOrderIds','customSaleWitnesses','customDeliveryWitnesses','sales','preorders'])next[k]=list(next[k]);
 let index=next.customOrders.findIndex(o=>o.id===orderId),old=next.customOrders[index],o;
 if(old?.lastActionId===actionId&&old.revision===expectedRevision+1)return {next:raw,already:true,order:old};
 const date=day(input.date);
 if(action==='create'){
  if(index>=0||expectedRevision!==0)fail('duplicate-order');
  if(next.customOrders.length>=300)fail('order-storage-limit-review');
  index=next.customOrders.length;o=createOrder(input,orderId,date,actionId);next.customOrders.push(o);next.customOrderIds.push(orderId);
 }else{
  if(!old||old.revision!==expectedRevision)fail('order-changed-refresh');
  if(old.stage==='cancelled')fail('order-cancelled');
  if(old.revision>=1000)fail('order-revision-limit');
  if(old.actionIds.includes(actionId))fail('duplicate-order-action');
  o=clone(old);o.revision++;o.lastActionId=actionId;o.history.push({action,date,actionId});o.actionIds.push(actionId);
  if(action==='edit'){
   if(old.stage!=='quotation'||old.paid!==0||date<old.statusDate)fail('quotation-locked');
   Object.assign(o,quoteFields(input,old.quoteDate),{statusDate:date});
  }else if(action==='confirm'||action==='production'||action==='ready'||action==='cancel'){
   if(date<old.statusDate)fail('invalid-status-date');
   if(action==='confirm'&&old.stage==='quotation'){o.stage='confirmed';o.confirmedDate=date;}
   else if(action==='production'&&old.stage==='confirmed')o.stage='production';
   else if(action==='ready'&&old.stage==='production')o.stage='ready';
   else if(action==='cancel'&&old.stage!=='posted'&&old.paid===0)o.stage='cancelled';
   else fail('invalid-order-transition');
   o.statusDate=date;
  }else if(action==='pay'){
   if(!['confirmed','production','ready','posted'].includes(old.stage)||old.receipts.length>=50)fail('payment-not-allowed');
   if(date<old.confirmedDate||(old.receipts.length&&date<old.receipts.at(-1).date)||old.stage==='posted'&&date<old.postedDate)fail('invalid-payment-date');
   const received=amount(input.amount);if(received>o.total-o.paid)fail('payment-exceeds-balance');
   if(!methods.includes(input.paymentType))fail('invalid-payment-method');
   o.receipts.push({date,amount:received,paymentType:input.paymentType,receiptId:actionId});o.paid+=received;
  }else if(action==='post'){
   if(old.stage!=='ready'||date<old.statusDate||(old.receipts.length&&date<old.receipts.at(-1).date))fail('handover-not-ready');
   const cost=amount(input.unitCost);if(cost*o.qty>1e12)fail('invalid-cogs');
   o.stage='posted';o.postedDate=date;o.statusDate=date;o.advanceCount=o.receipts.length;o.unitCost=cost;
   o.saleId=nextId(next);
   o.deliveryId=o.fulfillment==='delivery'?o.saleId+1:0;
   next.lastCustomNumericId=o.deliveryId||o.saleId;
   if(!Number.isSafeInteger(o.saleId)||!Number.isSafeInteger(o.deliveryId))fail('invalid-record-id');
   // Do not touch inventory quantities or synthesize a stock item.
   const sale=saleFrom(o);next.sales.push(sale);next.customSaleWitnesses.push(clone(sale));
   if(o.deliveryId){const deli=deliveryFrom(o);next.preorders.push(deli);next.customDeliveryWitnesses.push(clone(deli));}
  }else fail('invalid-order-action');
  next.customOrders[index]=o;
  if(action==='pay'&&o.stage==='posted'){
   const sale=saleFrom(o),[,si]=one(next.sales,'id',o.saleId,'sale'),[,wi]=one(next.customSaleWitnesses,'id',o.saleId,'sale-witness');
   next.sales[si]=sale;next.customSaleWitnesses[wi]=clone(sale);
   if(o.deliveryId){const deli=deliveryFrom(o),[,di]=one(next.preorders,'id',o.deliveryId,'delivery'),[,dwi]=one(next.customDeliveryWitnesses,'id',o.deliveryId,'delivery-witness');next.preorders[di]=deli;next.customDeliveryWitnesses[dwi]=clone(deli);}
  }
 }
 // Indexed witness and sale/delivery row references support narrowly scoped server rules.
 const marker={action,orderId,index,actionId,date,saleIndex:o.saleId?next.sales.findIndex(s=>s.id===o.saleId):-1,saleWitnessIndex:o.saleId?next.customSaleWitnesses.findIndex(s=>s.id===o.saleId):-1,deliveryIndex:o.deliveryId?next.preorders.findIndex(s=>s.id===o.deliveryId):-1,deliveryWitnessIndex:o.deliveryId?next.customDeliveryWitnesses.findIndex(s=>s.id===o.deliveryId):-1};
 next.lastCustomOrderAction=marker;
 if(new TextEncoder().encode(JSON.stringify(next)).length>750000)fail('custom-order-ledger-capacity-review');
 validateLedger(next);
 return {next,order:o,already:false};
}
function readyDeliveries(raw,range){
 return list(raw.customOrders).filter(o=>o.stage==='ready'&&o.fulfillment==='delivery'&&(!range||o.promisedDate>=range.from&&o.promisedDate<=range.to));
}
function scheduledDeliveries(raw,range,asOf){return list(raw.customOrders).filter(o=>(['confirmed','production','ready'].includes(o.stage)||asOf&&o.stage==='posted'&&o.postedDate>asOf||asOf&&o.stage==='cancelled'&&o.statusDate>asOf&&!!o.confirmedDate)&&o.fulfillment==='delivery'&&(!range||o.promisedDate>=range.from&&o.promisedDate<=range.to));}
const api={transition,readyDeliveries,scheduledDeliveries,validateLedger,saleFrom,deliveryFrom,methods,stages,RESERVED_ID};
if(typeof module==='object'&&module.exports)module.exports=api;else window.SanMawCustomOrders=api;
})();
