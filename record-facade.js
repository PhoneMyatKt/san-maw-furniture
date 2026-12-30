/* San Maw independent POS record facade v3.7.0 */
(function(){const modules={"m0":function(module,exports,require){
'use strict';
const ROLES = new Set(['admin','gm','staff']);
const PAYMENTS = new Set(['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking']);
const CATEGORIES = new Set(['ကျွန်း','Sofa','Blockboard','Particle board','General']);
const ATTENDANCE = new Set(['present','absent','leave']);
function requireRole(role) { if (!ROLES.has(role)) throw new Error('permission-denied'); return role; }
const management = role => role === 'admin' || role === 'gm';
const asArray = value => Array.isArray(value) ? value : [];
const num = n => Number.isFinite(Number(n)) ? Number(n) : 0;
const clone = x => structuredClone(x);
const pick = (x, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(x,k)).map(k => [k,x[k]]));
function date(s) { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)) || new Date(s).toISOString().slice(0,10) !== s) throw new Error('invalid-date'); return s; }
function string(x, label='text', required=true, max=250) { if (typeof x !== 'string' || x.length > max || /[<>\"'&\x00-\x1f]/.test(x) || (required && !x.trim())) throw new Error('invalid-'+label); return x.trim(); }
function positive(n, label, integer=false, allowZero=false) { if (typeof n !== 'number' || !Number.isFinite(n) || (allowZero ? n<0 : n<=0) || n>1e12 || (integer && !Number.isSafeInteger(n))) throw new Error('invalid-'+label); return n; }
function payment(x) { if(!PAYMENTS.has(x)) throw new Error('invalid-payment'); return x; }
function saleItems(s) { return Array.isArray(s.items) && s.items.length ? s.items : [{stockIndex:s.stockIndex??null,itemName:s.itemName||'',qty:num(s.qty)||1,unitPrice:num(s.unitPrice),cogs:num(s.cogs)}]; }
function soldStock(db,index){
  const stock=asArray(db.stocks)[index]; if(!stock)return false;
  return asArray(db.sales).some(s=>!s.customOrderId&&saleItems(s).some(i=>i.stockIndex!==null&&i.stockIndex!==undefined ? Number(i.stockIndex)===index : (i.sku&&i.sku===stock.sku)||(i.itemName&&i.itemName===stock.name)));
}
function safeStock(s,db,index,gm=false){
  const v=pick(s,['sku','category','name','qty','salePrice','photoId',...(gm?['cogs']:[])]);
  if(typeof v.photoId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v.photoId))delete v.photoId;
  v.hasSales=soldStock(db,index); return v;
}
function stockFingerprint(s){return {sku:String(s.sku),name:String(s.name),category:String(s.category),qty:num(s.qty),salePrice:num(s.salePrice),photoId:s.photoId||''};}
function applyStockChange(db,role,action,input,photoId){
  if(!management(role))throw Error('permission-denied');
  const next=clone(db), idx=asArray(next.stocks).findIndex(s=>s.sku===input.targetSku);
  if(idx<0)throw Error('unknown-stock');
  const st=next.stocks[idx], before=stockFingerprint(st);
  if(!input.before||Object.keys(before).some(k=>before[k]!==input.before[k]))throw Error('stock-changed-reopen-request');
  if(action==='stock_delete'){
    if(soldStock(next,idx))throw Error('stock-has-sales');
    for(const sale of asArray(next.sales)){
      if(sale.stockIndex!=null&&Number(sale.stockIndex)>idx)sale.stockIndex=Number(sale.stockIndex)-1;
      for(const line of asArray(sale.items))if(line.stockIndex!=null&&Number(line.stockIndex)>idx)line.stockIndex=Number(line.stockIndex)-1;
    }
    next.stocks.splice(idx,1);
  }else if(action==='stock_edit'){
    const sku=string(input.sku,'sku',true,80);
    if(next.stocks.some((x,j)=>j!==idx&&String(x.sku).toLowerCase()===sku.toLowerCase()))throw Error('duplicate-sku');
    if(!CATEGORIES.has(input.category))throw Error('invalid-category');
    Object.assign(st,{sku,name:string(input.name,'name'),category:input.category,qty:positive(input.qty,'quantity',true,true),salePrice:positive(input.salePrice,'price')});
    if(input.removePhoto)delete st.photoId;
    if(input.jpeg){if(!photoId||!/^[A-Za-z0-9_-]{1,80}$/.test(photoId))throw Error('invalid-photo-reference');st.photoId=photoId;}
  }else throw Error('permission-denied');
  return next;
}
// An owner-authorized direct GM correction preserves historical sale costs.
function applyDirectStockChange(db,role,action,input,photoId){
  if(role!=='gm')throw Error('permission-denied');
  const idx=asArray(db.stocks).findIndex(s=>s.sku===input.targetSku);
  if(idx<0)throw Error('unknown-stock');
  if(num(db.stocks[idx].cogs)!==input.beforeCogs)throw Error('stock-cost-changed-reopen');
  const next=applyStockChange(db,role,action,input,photoId);
  if(action==='stock_edit')next.stocks[idx].cogs=positive(input.cogs,'cogs',false,true);
  return next;
}
// Amounts and receipt dates are separate from the original sale/COGS date.
// Legacy rows have a recorded amount but no independent receipt date; preserve
// their prior basis with an explicit warning rather than fabricating receipts.
const validMoney = v => (typeof v==='number'||(typeof v==='string'&&v.trim()!=='')) && Number.isFinite(Number(v)) && Number(v)>=0;
const validDate = d => {try{date(d);return true;}catch{return false;}};
const equalMoney=(a,b)=>Math.abs(a-b)<=Math.max(1e-7,Number.EPSILON*Math.max(Math.abs(a),Math.abs(b))*4);
const knownReceiptMethod=v=>PAYMENTS.has(v)||v==='Unassigned';
function saleTotal(s){
  return validMoney(s.total)?Number(s.total):saleItems(s).reduce((sum,i)=>sum+num(i.qty)*num(i.unitPrice),0);
}
function historicalCost(s){
  const items=saleItems(s),lines=items.reduce((sum,i)=>sum+num(i.qty)*(validMoney(i.cogs)?Number(i.cogs):0),0);
  const lineMissing=items.some(i=>!validMoney(i.cogs)||Number(i.cogs)<=0);
  const totalKnown=validMoney(s.totalCogs);
  const cost=totalKnown?Number(s.totalCogs):lines;
  const mismatch=totalKnown&&!lineMissing&&!equalMoney(cost,lines);
  // A null/empty/invalid aggregate falls back ONLY to recorded historical line
  // costs. Never look up current inventory cost for an existing sale.
  return {cost,missing:cost<=0||lineMissing||mismatch,mismatch};
}
function legacyReceipt(s,total){
  const deposit=validMoney(s.deposit)?Math.min(total,Number(s.deposit)):null;
  const remaining=validMoney(s.remaining)?Math.min(total,Number(s.remaining)):null;
  let received;
  if(remaining!==null&&remaining>0)received=deposit===null?total-remaining:deposit;
  else if(remaining!==null)received=total;
  else if(s.deliveryType==='Deposit + COD'||s.deliveryType==='Door to Door')received=deposit??0;
  else received=total;
  return {date:s.date,amount:Math.max(0,Math.min(total,received)),paymentType:knownReceiptMethod(s.paymentType)?s.paymentType:'Unassigned'};
}
function saleReceiptView(s,total){
  if(!Array.isArray(s.payments))return {receipts:[legacyReceipt(s,total)],legacy:true};
  return {receipts:s.payments,legacy:!!s.legacyPaymentDateAssumed};
}
function financial(sales,expenses,purchases,deliveries,range,customOrders=[]){
  sales=asArray(sales);expenses=asArray(expenses);purchases=asArray(purchases);deliveries=asArray(deliveries);
  if(range){date(range.from);date(range.to);if(range.from>range.to)throw Error('invalid-range');}
  const within=d=>!range||validDate(d)&&d>=range.from&&d<=range.to;
  const asOf=d=>!range||validDate(d)&&d<=range.to;
  const methods=['Cash','K Pay','UAB Pay','Banking','Unassigned'];
  const breakdown=Object.fromEntries(methods.map(x=>[x,{inflow:0,outflow:0}]));
  // Presentation-only receipt source attribution follows the existing ledger aggregation.
  const receiptSources=Object.fromEntries(methods.map(x=>[x,{sales:0,advances:0,legacy:0}]));
  const advanceDetails=[];
  const recordSource=(method,source,amount)=>{
    if(method==='Half Cash with Half Banking'){const cash=Math.floor(amount/2);receiptSources.Cash[source]+=cash;receiptSources.Banking[source]+=amount-cash;}
    else receiptSources[Object.hasOwn(receiptSources,method)?method:'Unassigned'][source]+=amount;
  };
  const add=(method,column,amount)=>{
    if(method==='Half Cash with Half Banking'){
      const cash=Math.floor(amount/2);breakdown.Cash[column]+=cash;breakdown.Banking[column]+=amount-cash;
    }else breakdown[Object.hasOwn(breakdown,method)?method:'Unassigned'][column]+=amount;
  };
  let revenue=0,saleReceipts=0,bookedSales=0,outstanding=0,outstandingTotal=0,cogs=0,missingCost=0,costMismatch=0,uncertainPaymentDates=0,receiptIssues=0,legacyDeliveryReceipts=0,legacyDeliveryCount=0,legacyDeliveryOutstanding=0,deliveryLinkIssues=0,orderAdvanceReceipts=0,orderAdvanceHeld=0,orderOutstanding=0;
  for(const s of sales){
    const total=saleTotal(s),booked=within(s.date);
    if(booked){
      bookedSales+=total;
      const h=historicalCost(s);cogs+=h.cost;if(h.missing)missingCost++;if(h.mismatch)costMismatch++;
    }
    const {receipts,legacy}=saleReceiptView(s,total);
    let paidAsOf=0,allPaid=0,anyReceiptInRange=false,issue=false,uncertain=false;
    for(const [receiptIndex,p] of receipts.entries()){
      if(!p||!validMoney(p.amount)){issue=true;continue;}
      const amount=Number(p.amount);if(amount===0)continue;
      if(!validDate(p.date)){uncertain=true;issue=true;}
      if(!knownReceiptMethod(p.paymentType))issue=true;
      if(validDate(p.date)&&validDate(s.date)&&p.date<s.date&&!(s.customOrderId&&receiptIndex<s.orderAdvanceCount&&validDate(s.orderConfirmedDate)&&p.date>=s.orderConfirmedDate))issue=true;
      allPaid+=amount;
      if(asOf(p.date))paidAsOf+=amount;
      const advance=!!(s.customOrderId&&receiptIndex<s.orderAdvanceCount);
      if(advance&&validDate(p.date))advanceDetails.push({orderId:String(s.customOrderId),date:p.date,amount,paymentType:p.paymentType||'Unassigned'});
      if(within(p.date)){if(advance)orderAdvanceReceipts+=amount;else saleReceipts+=amount;revenue+=amount;add(p.paymentType,'inflow',amount);recordSource(p.paymentType,advance?'advances':'sales',amount);anyReceiptInRange=true;}
    }
    if(legacy&&receipts.some(p=>validMoney(p?.amount)&&Number(p.amount)>0))uncertain=true;
    if(Array.isArray(s.payments)&&(!validMoney(s.remaining)||!equalMoney(total-allPaid,Number(s.remaining))))issue=true;
    if(!Array.isArray(s.payments)&&validMoney(s.remaining)&&!equalMoney(total-allPaid,Number(s.remaining)))issue=true;
    if(allPaid>total&&!equalMoney(allPaid,total))issue=true;
    if(uncertain&&(booked||anyReceiptInRange||receipts.some(p=>!validDate(p?.date))))uncertainPaymentDates++;
    if(issue&&(booked||anyReceiptInRange||asOf(s.date)))receiptIssues++;
    if(asOf(s.date)){const unpaid=Math.max(0,total-paidAsOf);outstandingTotal+=unpaid;if(booked)outstanding+=unpaid;}
  }
  // Before handover, the confirmed order receipt is a cash advance, not booked sales.
  // After handover, the SAME dated receipt is classified as an advance via the sale.
  for(const o of asArray(customOrders)){
    if(!['confirmed','production','ready','posted'].includes(o.stage)&&!(o.stage==='cancelled'&&range&&o.confirmedDate&&o.statusDate>range.to))continue;
    const posted=o.stage==='posted';
    if(validDate(o.confirmedDate)&&asOf(o.confirmedDate)&&(!posted||range&&o.postedDate>range.to)){
      const paidAsOf=asArray(o.receipts).filter(p=>validDate(p.date)&&asOf(p.date)).reduce((n,p)=>n+num(p.amount),0);
      orderAdvanceHeld+=paidAsOf;orderOutstanding+=Math.max(0,num(o.total)-paidAsOf);
    }
    if(posted)continue;
    for(const p of asArray(o.receipts)){
      if(!p||!validMoney(p.amount)||!validDate(p.date)||!knownReceiptMethod(p.paymentType)){receiptIssues++;continue;}
      const a=Number(p.amount);if(a>0)advanceDetails.push({orderId:String(o.id),date:p.date,amount:a,paymentType:p.paymentType});
      if(within(p.date)){orderAdvanceReceipts+=a;revenue+=a;add(p.paymentType,'inflow',a);recordSource(p.paymentType,'advances',a);}
    }
  }
  for(const p of deliveries){
    // Linked records are fulfillment projections of sales, NEVER another receipt.
    if(p.saleId!==undefined&&p.saleId!==null){
      if(within(p.pickupDate)&&!sales.some(s=>String(s.id)===String(p.saleId)))deliveryLinkIssues++;
      continue;
    }
    if(!within(p.pickupDate))continue;
    legacyDeliveryCount++;
    const received=p.isCompleted?Math.max(0,num(p.fullPrice)):Math.max(0,num(p._originalDeposit??p.deposit));
    legacyDeliveryOutstanding+=p.isCompleted?0:Math.max(0,num(p.remaining));
    legacyDeliveryReceipts+=received;revenue+=received;add(p.paymentType||'Unassigned','inflow',received);recordSource(p.paymentType,'legacy',received);
    if(received>0)uncertainPaymentDates++;
  }
  let expense=0,purchase=0;
  for(const e of expenses){if(!within(e.date))continue;const a=num(e.amount);expense+=a;add(e.paymentType||'Unassigned','outflow',a);}
  for(const p of purchases){if(!within(p.date))continue;const a=num(p.amount);purchase+=a;add(p.paymentType||'Unassigned','outflow',a);}
  const grossProfit=bookedSales-cogs,netProfit=grossProfit-expense;
  return {revenue,saleReceipts,orderAdvanceReceipts,orderAdvanceHeld,orderOutstanding,bookedSales,outstanding,outstandingTotal,cogs,grossProfit,netProfit,bookedGrossProfit:grossProfit,bookedNetProfit:netProfit,expenses:expense,purchases:purchase,netCashFlow:revenue-expense-purchase,cashNetChange:breakdown.Cash.inflow-breakdown.Cash.outflow,missingCost,profitProvisional:missingCost>0,costMismatch,uncertainPaymentDates,receiptIssues,legacyDeliveryReceipts,legacyDeliveryCount,legacyDeliveryOutstanding,deliveryLinkIssues,breakdown,receiptSources,advanceDetails};
}
function linkedDelivery(db,saleId,required=false){
  const matches=asArray(db.preorders).filter(p=>p.saleId!==undefined&&p.saleId!==null&&String(p.saleId)===String(saleId));
  if(matches.length>1||(required&&matches.length!==1))throw Error('invalid-linked-delivery');
  return matches[0];
}
function findSale(db,saleId){
  if(!Number.isSafeInteger(saleId)||saleId<=0)throw Error('invalid-sale-id');
  const matches=asArray(db.sales).filter(s=>s.id===saleId);
  if(matches.length!==1)throw Error('unknown-sale');
  return matches[0];
}
function validatePaymentHistory(s,total,paid,receiptDate){
  if(!Array.isArray(s.payments))throw Error('invalid-payment-history');
  let sum=0;
  for(const p of s.payments){
    if(!p||!validDate(p.date)||p.date<s.date||p.date>receiptDate||!validMoney(p.amount)||Number(p.amount)<=0||!knownReceiptMethod(p.paymentType))throw Error('invalid-payment-history');
    sum+=Number(p.amount);
  }
  if(!equalMoney(sum,paid)||sum>total&&!equalMoney(sum,total))throw Error('invalid-payment-history');
}
// A collection is independent of a delivery completion. Only management may
// collect the exact currently outstanding amount (no zero/duplicate receipt).
function collectSaleBalance(db,role,saleId,input){
  if(!management(role))throw Error('permission-denied');
  const next=clone(db),s=findSale(next,saleId),receiptDate=date(input?.date),method=payment(input?.paymentType);
  if(s.customOrderId)throw Error('custom-order-use-order-payment');
  date(s.date);if(receiptDate<s.date)throw Error('invalid-payment-date');
  const total=saleTotal(s);
  if(!validMoney(total)||total<=0||!validMoney(s.remaining)||Number(s.remaining)>total)throw Error('invalid-sale-balance');
  const remaining=Number(s.remaining);if(remaining<=0)throw Error('sale-already-paid');
  const paid=total-remaining;
  const link=linkedDelivery(next,saleId,s.fulfillment==='delivery');
  if(link&&(link.isCompleted||!validMoney(link.fullPrice)||!equalMoney(Number(link.fullPrice),total)||!validMoney(link.remaining)||!equalMoney(Number(link.remaining),remaining)))throw Error('invalid-linked-delivery');
  if(!Array.isArray(s.payments)){
    const old=legacyReceipt(s,total);
    // Validate against stored balance; do not guess if old deposit and
    // outstanding are internally inconsistent.
    if(!equalMoney(old.amount,paid)||paid>0&&!PAYMENTS.has(s.paymentType))throw Error('invalid-legacy-payment-balance');
    s.payments=old.amount>0?[old]:[];s.legacyPaymentDateAssumed=true;
  }
  validatePaymentHistory(s,total,paid,receiptDate);
  s.payments.push({date:receiptDate,amount:remaining,paymentType:method});
  s.remaining=0;
  if(link){link.deposit=link.fullPrice;link.remaining=0;}
  return next;
}
// Full-paid delivery completion never records another receipt. COD completion
// collects only the still-outstanding amount and marks completion atomically.
function settleSaleDelivery(db,role,saleId,input,id){
  if(!management(role))throw Error('permission-denied');
  const rawSale=findSale(db,saleId),rawLink=linkedDelivery(db,saleId,true),receiptDate=date(input?.date);
  if(rawSale.customOrderId)throw Error('custom-order-use-order-handover');
  date(rawSale.date);if(receiptDate<rawSale.date)throw Error('invalid-payment-date');
  if(rawSale.fulfillment!=='delivery')throw Error('invalid-linked-delivery');
  if(rawLink.isCompleted)throw Error('delivery-already-completed');
  if(!validMoney(rawSale.remaining))throw Error('invalid-sale-balance');
  const next=Number(rawSale.remaining)>0?collectSaleBalance(db,role,saleId,input):clone(db);
  const s=findSale(next,saleId),link=linkedDelivery(next,saleId,true),total=saleTotal(s);
  if(!validMoney(total)||total<=0||!validMoney(link.fullPrice)||!equalMoney(Number(link.fullPrice),total)||!validMoney(link.remaining)||Number(link.remaining)!==0)throw Error('invalid-linked-delivery');
  validatePaymentHistory(s,total,total,receiptDate);
  link.isCompleted=true;link.isArrived=true;link.completedAt=receiptDate;
  return next;
}
function snapshot(db, role, {from,to}) {
  requireRole(role); date(from); date(to); if(from>to || Date.parse(to)-Date.parse(from)>366*86400000) throw new Error('invalid-range');
  const within = d => typeof d === 'string' && d>=from && d<=to;
  const gm = management(role);
  const stocks = asArray(db.stocks).map((s,index)=>safeStock(s,db,index,gm));
  const sales = asArray(db.sales).filter(s=>within(s.date)).map(s=>({...pick(s,['id','custName','itemName','qty','total','paymentType','deliveryType','date','deposit','remaining','custPhone','custAddress','fulfillment','deliveryDate','payments','legacyPaymentDateAssumed',...(gm?['totalCogs','customOrderId','orderAdvanceCount','orderConfirmedDate']:[])]),...(!gm&&Array.isArray(s.payments)?{payments:s.payments.map(p=>pick(p,['date','amount','paymentType']))}:{}),items:saleItems(s).map(i=>pick(i,['itemName','qty','unitPrice',...(gm?['cogs']:[])]))}));
  const expenses = asArray(db.expenses).filter(e=>within(e.date)).map(e=>pick(e,['id','title','category','paymentType','amount','date']));
  const workers = asArray(db.workers).map(w=>({...pick(w,['id','name','role']),attendance:Object.fromEntries(Object.entries(w.attendance||{}).filter(([d])=>within(d)))}));
  const deliveries=asArray(db.preorders).filter(p=>within(p.pickupDate)).map(p=>pick(p,['id','custName','phone','where','pickupDate','day','note','isArrived','isCompleted','deposit','fullPrice','remaining','saleId','fulfillment','deliveryType','paymentType','completedAt']));
  const purchases=asArray(db.purchases).filter(p=>within(p.date)).map(p=>pick(p,['id','title','supplier','amount','date','paymentType']));
  const suppliers=asArray(db.suppliers).map(p=>pick(p,['id','name','phone']));
  const result={role,from,to,stocks,sales,expenses,workers,deliveries,purchases,suppliers};
  if(gm){
    // Derived display only. Canonical balances/completion remain unchanged for settlement.
    const paymentAt=(sale)=>{
      const {receipts,legacy}=saleReceiptView(sale,saleTotal(sale));
      const dated=receipts.filter(p=>p&&validDate(p.date)&&p.date<=to&&validMoney(p.amount));
      return {remaining:Math.max(0,saleTotal(sale)-dated.reduce((sum,p)=>sum+num(p.amount),0)),
        receipts:dated.map(p=>pick(p,['date','amount','paymentType'])),uncertain:legacy||receipts.some(p=>!p||!validDate(p.date)||!validMoney(p.amount))};
    };
    const rawSales=new Map(asArray(db.sales).map(s=>[String(s.id),s]));
    for(const row of sales){const raw=rawSales.get(String(row.id));if(raw)row.reportPayment=paymentAt(raw);}
    for(const row of deliveries){
      const raw=row.saleId!=null?rawSales.get(String(row.saleId)):null;
      if(raw)row.reportPayment=paymentAt(raw);
      if(row.isCompleted)row.reportStatus=validDate(row.completedAt)?(row.completedAt<=to?'Completed':'Pending'):'Completed · date uncertain';
      else row.reportStatus=row.isArrived?'Arrived · date unrecorded':'Pending';
    }
    result.finance={...financial(asArray(db.sales),asArray(db.expenses),asArray(db.purchases),asArray(db.preorders),{from,to},asArray(db.customOrders)),stockCostMissing:stocks.filter(s=>num(s.cogs)<=0).length};
  }
  // No raw document, unknown fields, PIN, capital, or other settings are ever returned.
  return result;
}
function addRecord(db, role, action, input, id) {
  requireRole(role); const next=clone(db); const i=input||{};
  for(const name of ['stocks','sales','expenses','workers','preorders','purchases','suppliers']) if(!Array.isArray(next[name])) next[name]=[];
  if(action==='stock'){
    const sku=string(i.sku,'sku',true,80); if(next.stocks.some(s=>String(s.sku).toLowerCase()===sku.toLowerCase())) throw new Error('duplicate-sku');
    if(!CATEGORIES.has(i.category)) throw new Error('invalid-category');
    if(!management(role) && Object.hasOwn(i,'cogs')) throw new Error('permission-denied');
    if(i.photoId!==undefined&&(typeof i.photoId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(i.photoId)))throw new Error('invalid-photo-reference');
    next.stocks.push({sku,category:i.category,name:string(i.name,'name'),qty:positive(i.qty,'quantity',true,true),salePrice:positive(i.salePrice,'price'),cogs:management(role)?positive(i.cogs??0,'cost',false,true):0,...(i.photoId?{photoId:i.photoId}:{})});
  }else if(action==='expense'){
    next.expenses.push({id,title:string(i.title,'title'),category:string(i.category,'category'),paymentType:payment(i.paymentType),amount:positive(i.amount,'amount'),date:date(i.date)});
  }else if(action==='purchase'){
    next.purchases.push({id,title:string(i.title,'title'),supplier:string(i.supplier??'','supplier',false),paymentType:payment(i.paymentType),amount:positive(i.amount,'amount'),date:date(i.date)});
  }else if(action==='supplier'){
    const name=string(i.name,'supplier'),phone=string(i.phone,'phone',true,80);
    if(!/^[+0-9 ()-]+$/.test(phone))throw Error('invalid-phone');
    if(next.suppliers.some(s=>s.name===name&&s.phone===phone))throw Error('duplicate-supplier');
    next.suppliers.push({id,name,phone});
  }else if(action==='sale'){
    if(!Array.isArray(i.items)||!i.items.length||i.items.length>30) throw new Error('invalid-items');
    const items=[];
    for(const line of i.items){
      if(role==='admin'&&line.stockIndex===null){
        if(line.cogs!==undefined&&line.cogs!==0)throw Error('invalid-item-field');
        items.push({stockIndex:null,itemName:string(line.itemName,'item'),qty:positive(line.qty,'quantity',true),unitPrice:positive(line.unitPrice,'price'),cogs:0});
        continue;
      }
      if(Object.hasOwn(line,'cogs')||Object.hasOwn(line,'stockIndex')) throw new Error('invalid-item-field');
      const sku=string(line.sku,'sku',true,80), idx=next.stocks.findIndex(s=>s.sku===sku);
      if(idx<0) throw new Error('unknown-stock');
      const st=next.stocks[idx], qty=positive(line.qty,'quantity',true), unitPrice=positive(line.unitPrice,'price');
      if(num(st.qty)<qty) throw new Error('insufficient-stock');
      st.qty-=qty; items.push({stockIndex:idx,itemName:st.name,qty,unitPrice,cogs:validMoney(st.cogs)?Number(st.cogs):0});
    }
    const qty=items.reduce((a,l)=>a+l.qty,0), total=items.reduce((a,l)=>a+l.qty*l.unitPrice,0), totalCogs=items.reduce((a,l)=>a+l.qty*l.cogs,0);
    if(!Number.isFinite(total)||total>1e12||!Number.isFinite(totalCogs)||totalCogs>Number.MAX_SAFE_INTEGER) throw new Error('invalid-total');
    const deliveryType=string(i.deliveryType,'delivery-type'); if(!['Full Paid','Deposit + COD','Door to Door'].includes(deliveryType)) throw new Error('invalid-delivery-type');
    const fulfillment=i.fulfillment??(deliveryType==='Full Paid'?'pickup':'delivery');
    if(!['pickup','delivery'].includes(fulfillment)||fulfillment==='pickup'&&deliveryType!=='Full Paid')throw Error('invalid-fulfillment');
    const saleDate=date(i.date),deliveryDate=fulfillment==='delivery'?i.deliveryDate:undefined;
    if(fulfillment==='delivery'&&(!validDate(deliveryDate)||deliveryDate<saleDate))throw Error('invalid-delivery-date');
    const deposit=deliveryType==='Full Paid'?0:positive(i.deposit??0,'deposit',false,true); if(deliveryType!=='Full Paid'&&deposit>=total) throw new Error('invalid-deposit');
    if(!Number.isSafeInteger(id)||id<=0||next.sales.some(s=>String(s.id)===String(id)))throw Error('invalid-sale-id');
    const method=payment(i.paymentType),custName=string(i.custName??'','customer',fulfillment==='delivery'),custPhone=string(i.custPhone??'','phone',fulfillment==='delivery',80),custAddress=string(i.custAddress??'','address',fulfillment==='delivery');
    const received=deliveryType==='Full Paid'?total:deposit,remaining=total-received,itemName=items.map(l=>`${l.itemName} (${l.qty})`).join(', ');
    next.sales.push({id,stockIndex:items.length===1?items[0].stockIndex:null,items,custName,custPhone,custAddress,itemName,qty,unitPrice:total/qty,total,totalCogs,paymentType:method,deliveryType,deposit,remaining,date:saleDate,cogs:totalCogs/qty,fulfillment,...(deliveryDate?{deliveryDate}:{}),payments:received>0?[{date:saleDate,amount:received,paymentType:method}]:[]});
    if(fulfillment==='delivery'){
      if(next.preorders.some(p=>p.saleId!==undefined&&String(p.saleId)===String(id)))throw Error('duplicate-linked-delivery');
      const deliveryId=nextRecordId(next,id+1);
      if(!Number.isSafeInteger(deliveryId))throw Error('invalid-delivery-id');
      next.preorders.push({id:deliveryId,saleId:id,custName,phone:custPhone,where:custAddress,pickupDate:deliveryDate,day:new Date(deliveryDate+'T00:00:00Z').toLocaleDateString('en-US',{weekday:'long',timeZone:'UTC'}),note:itemName,itemDesc:itemName,deposit:received,fullPrice:total,remaining,isArrived:false,isCompleted:false,fulfillment:'delivery',deliveryType,paymentType:method});
    }
  }else if(action==='attendance'){
    const w=next.workers.find(w=>String(w.id)===String(i.workerId)); if(!w) throw new Error('unknown-worker');
    const d=date(i.date); if(!ATTENDANCE.has(i.status)) throw new Error('invalid-attendance');
    w.attendance={...(w.attendance||{})};
    if(w.attendance[d] && w.attendance[d]!==i.status) throw new Error('existing-attendance-requires-owner-review');
    w.attendance[d]=i.status;
  }else if(action==='delivery'){
    next.preorders.push({id,custName:string(i.custName,'customer'),phone:string(i.phone??'','phone',false,80),where:string(i.where,'destination'),pickupDate:date(i.pickupDate),day:string(i.day??'','day',false),note:string(i.note??'','note',false),itemDesc:string(i.note||i.where,'item'),deposit:0,fullPrice:0,remaining:0,isArrived:false,isCompleted:false});
  }else throw new Error('permission-denied');
  return next;
}
function staffView(db,to){if(typeof window!=='undefined'){if(!window.SanMawLedgerValidation)throw Error('Ledger validation unavailable. Refresh POS.');window.SanMawLedgerValidation.assertOrdinaryLedger(db);}date(to);const from=new Date(Date.parse(to)-365*86400000).toISOString().slice(0,10);const v=snapshot(db,'staff',{from,to});const nextYear=new Date(Date.parse(to)+365*86400000).toISOString().slice(0,10);v.deliveries.push(...snapshot(db,'staff',{from:to,to:nextYear}).deliveries.filter(p=>p.pickupDate>to));const saleMap=new Map(asArray(db.sales).filter(s=>s.customOrderId).map(s=>[String(s.id),s]));
for(const s of v.sales){const raw=saleMap.get(String(s.id));if(!raw)continue;const paid=asArray(raw.payments).filter(r=>validDate(r.date)&&r.date<=to);s.payments=paid.map(r=>pick(r,['date','amount','paymentType']));s.remaining=Math.max(0,saleTotal(raw)-paid.reduce((n,r)=>n+num(r.amount),0));s.deposit=asArray(raw.payments).slice(0,raw.orderAdvanceCount).filter(r=>validDate(r.date)&&r.date<=to).reduce((n,r)=>n+num(r.amount),0);}
for(const d of v.deliveries){const s=saleMap.get(String(d.saleId));if(!s)continue;const paid=asArray(s.payments).filter(r=>validDate(r.date)&&r.date<=to).reduce((n,r)=>n+num(r.amount),0);d.deposit=paid;d.remaining=Math.max(0,saleTotal(s)-paid);if(d.completedAt>to){d.isCompleted=false;d.isArrived=false;}}
if(typeof window!=='undefined')window.SanMawLedgerValidation.assertStaffProjection(v);return v;}
function nextRecordId(db, now=Date.now()){const ids=['sales','expenses','workers','preorders','purchases','suppliers'].flatMap(k=>asArray(db[k]).filter(r=>!r.customOrderId).map(r=>Number(r.id)).filter(Number.isSafeInteger));return ids.reduce((n,id)=>Math.max(n,id+1),now);}
const core={snapshot,addRecord,requireRole,staffView,nextRecordId,soldStock,stockFingerprint,applyStockChange,applyDirectStockChange,financial,collectSaleBalance,settleSaleDelivery};
if (typeof module==='object' && module.exports) module.exports=core;
else window.SanMawCore=core;

},
"m1":function(module,exports,require){
'use strict';
(() => {
// These checks deliberately validate data, never rewrite it. Error messages
// contain a constant collection/row/field path, not customer or credential data.
const fail=(path,reason)=>{throw Error('ledger-integrity: '+path+' ('+reason+'); no data changed. Admin review required.');};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const absent=v=>v===undefined||v===null||v==='';
const MAX=Number.MAX_SAFE_INTEGER,PM=new Set(['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking','Unassigned']);
const ordinaryKeys=['stocks','sales','expenses','purchases','preorders','workers','suppliers','approvals'];
const P=path=>String(path); // internal static field paths only
function object(v,p){if(!rec(v))fail(p,'expected record');return v;}
function array(v,p){if(!Array.isArray(v))fail(p,'expected list');return v;}
function text(v,p,{optional=false}={}){if(optional&&absent(v))return;if(typeof v!=='string')fail(p,'expected text');}
function boolean(v,p,{optional=false}={}){if(optional&&absent(v))return;if(typeof v!=='boolean')fail(p,'expected boolean');}
function number(v,p,{optional=false,min=0,integer=false,max=MAX}={}){
 if(optional&&absent(v))return null;
 // Older Admin versions sometimes persisted decimal strings. Accept them only
 // if unambiguously numeric, finite and within the supported safe range.
 if(!(typeof v==='number'||typeof v==='string'&&/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())))fail(p,'invalid number');
 const n=Number(v);if(!Number.isFinite(n)||n<min||n>max||integer&&!Number.isSafeInteger(n))fail(p,'invalid amount/quantity');
 return n;
}
function day(v,p,{optional=false}={}){
 if(optional&&absent(v))return null;
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)fail(p,'invalid date');
 return v;
}
function identifier(v,p,{optional=false}={}){
 if(optional&&absent(v))return;
 if(typeof v==='number'){number(v,p,{min:1,integer:true});return;}
 if(typeof v!=='string'||!v.trim()||v.length>160)fail(p,'invalid record id');
}
function fields(o,p,keys,fn){for(const k of keys)if(own(o,k))fn(o[k],p+'.'+k,{optional:true});}
function match(a,b){return Math.abs(a-b)<=Math.max(1e-7,Number.EPSILON*Math.max(Math.abs(a),Math.abs(b))*8);}
function unique(rows,key,p,normalize=String){
 const seen=new Set();rows.forEach((r,i)=>{if(absent(r[key]))return;const v=normalize(r[key]);if(seen.has(v))fail(p+'['+i+'].'+key,'duplicate identifier');seen.add(v);});
}
function dateRow(o,p,key='date'){day(o[key],p+'.'+key);}
function stock(o,p){
 object(o,p);if(typeof o.sku!=='string'||!o.sku.trim())fail(p+'.sku','missing SKU');
 text(o.name,p+'.name');number(o.qty,p+'.qty',{integer:true});number(o.salePrice,p+'.salePrice');
 fields(o,p,['category','photoId'],text);fields(o,p,['cogs'],number);
 if(!absent(o.photoId)&&!/^[A-Za-z0-9_-]{1,80}$/.test(o.photoId))fail(p+'.photoId','invalid photograph reference');
 if(own(o,'hasSales'))boolean(o.hasSales,p+'.hasSales');
}
function saleLine(o,p){
 object(o,p);const qty=number(o.qty,p+'.qty',{min:1,integer:true}),price=number(o.unitPrice,p+'.unitPrice');
 fields(o,p,['itemName','sku'],text);if(!absent(o.stockIndex))number(o.stockIndex,p+'.stockIndex',{integer:true});
 const c=number(o.cogs,p+'.cogs',{optional:true});
 if(!Number.isFinite(qty*price)||qty*price>MAX||c!==null&&qty*c>MAX)fail(p,'line total outside safe range');
 return {qty,price,c};
}
function receipt(o,p,saleDate,custom){
 object(o,p);const d=day(o.date,p+'.date'),a=number(o.amount,p+'.amount',{min:Number.MIN_VALUE});
 if(!PM.has(o.paymentType))fail(p+'.paymentType','unknown explicit receipt method');
 if(!custom&&d<saleDate)fail(p+'.date','receipt before sale');
 fields(o,p,['receiptId'],text);
 return a;
}
function sale(o,p,{projected=false}={}){
 object(o,p);const saleDate=day(o.date,p+'.date');
 fields(o,p,['id'],identifier);fields(o,p,['custName','custPhone','custAddress','itemName','paymentType','deliveryType','fulfillment','customOrderId'],text);
 fields(o,p,['deliveryDate','orderConfirmedDate'],day);
 fields(o,p,['legacyPaymentDateAssumed'],boolean);
 if(!absent(o.stockIndex))number(o.stockIndex,p+'.stockIndex',{integer:true});
 if(own(o,'orderAdvanceCount'))number(o.orderAdvanceCount,p+'.orderAdvanceCount',{integer:true});
 const q=number(o.qty,p+'.qty',{optional:true,min:1,integer:true}),price=number(o.unitPrice,p+'.unitPrice',{optional:true}),c=number(o.cogs,p+'.cogs',{optional:true});
 let computed=null,knownCost=null;
 if(own(o,'items')&&o.items!==null){
   const rows=array(o.items,p+'.items');
   if(rows.length){
     const lines=rows.map((x,i)=>saleLine(x,p+'.items['+i+']'));
     computed=lines.reduce((n,x)=>n+x.qty*x.price,0);
     const lineQty=lines.reduce((n,x)=>n+x.qty,0);
     if(q!==null&&q!==lineQty)fail(p+'.qty','inconsistent item quantity');
     // A genuine zero or missing historical line cost is unknown, not evidence
     // of a trustworthy mismatch. The financial report still marks provisional.
     if(lines.every(x=>x.c!==null&&x.c>0))knownCost=lines.reduce((n,x)=>n+x.qty*x.c,0);
   }
 }
 // Legacy single-line records may only carry aggregate total. If quantity and
 // price exist they are still validated, but do not infer a conflict from a
 // historical average unit price or unrecorded discount.
 if(computed===null&&q!==null&&price!==null)computed=q*price;
 if(knownCost===null&&(!Array.isArray(o.items)||!o.items.length)&&q!==null&&c!==null&&c>0)knownCost=q*c;
 const stored=number(o.total,p+'.total',{optional:true}),total=stored??computed;
 if(total===null||!Number.isFinite(total)||total<0||total>MAX)fail(p+'.total','no reliable sale amount');
 // Legacy aggregate-only sale rows are normalized by staffView into one
 // synthetic line with zero unit price. The canonical ledger has already been
 // checked; do not deny Staff access because of that historical display shape.
 const aggregateOnlyProjection=projected&&Array.isArray(o.items)&&o.items.length===1&&computed===0&&stored>0;
 if(Array.isArray(o.items)&&o.items.length&&stored!==null&&computed!==null&&!match(stored,computed)&&!aggregateOnlyProjection)fail(p+'.total','inconsistent item total');
 const aggregate=number(o.totalCogs,p+'.totalCogs',{optional:true});
 if(aggregate!==null&&knownCost!==null&&!match(aggregate,knownCost))fail(p+'.totalCogs','inconsistent historical line cost');
 const deposit=number(o.deposit,p+'.deposit',{optional:true}),remaining=number(o.remaining,p+'.remaining',{optional:true});
 if(deposit!==null&&deposit>total&&!match(deposit,total)||remaining!==null&&remaining>total&&!match(remaining,total))fail(p,'deposit or outstanding exceeds sale total');
 const custom=!!o.customOrderId||o.deliveryType==='Custom Order';
 if(own(o,'payments')&&o.payments!==null){
   const list=array(o.payments,p+'.payments');
   const sum=list.reduce((n,x,i)=>n+receipt(x,p+'.payments['+i+']',saleDate,custom),0);
   if(!Number.isFinite(sum)||sum>total&&!match(sum,total)||remaining===null||!match(total-sum,remaining))fail(p+'.payments','receipt total does not match remaining balance');
 }else if(deposit!==null&&remaining!==null&&remaining>0&&!match(deposit+remaining,total)){
   fail(p,'legacy deposit and remaining balance do not match');
 }
 return total;
}
function cashRow(o,p){
 object(o,p);dateRow(o,p);number(o.amount,p+'.amount');
 fields(o,p,['id'],identifier);fields(o,p,['title','category','supplier','paymentType'],text);
}
function delivery(o,p){
 object(o,p);day(o.pickupDate??o.date,p+'.pickupDate');if(!absent(o.date))day(o.date,p+'.date');
 fields(o,p,['id','saleId'],identifier);
 fields(o,p,['custName','phone','custPhone','where','location','day','note','itemDesc','fulfillment','deliveryType','paymentType','customOrderId'],text);
 fields(o,p,['completedAt'],day);fields(o,p,['isArrived','isCompleted'],boolean);
 const dep=number(o.deposit,p+'.deposit',{optional:true}),full=number(o.fullPrice,p+'.fullPrice',{optional:true}),rem=number(o.remaining,p+'.remaining',{optional:true}),original=number(o._originalDeposit,p+'._originalDeposit',{optional:true});
 if(full!==null&&[dep,rem,original].some(n=>n!==null&&n>full&&!match(n,full)))fail(p,'delivery payments exceed total');
 if(full!==null&&dep!==null&&rem!==null&&o.saleId!=null&&!match(dep+rem,full))fail(p,'linked delivery balance mismatch');
 // Legacy unlinked delivery completion may lack an actual completion date.
}
function worker(o,p){
 object(o,p);fields(o,p,['id'],identifier);text(o.name,p+'.name');fields(o,p,['role'],text);fields(o,p,['salary','wage'],number);
 if(!absent(o.attendance)){object(o.attendance,p+'.attendance');for(const [d,s]of Object.entries(o.attendance)){day(d,p+'.attendance.date');if(!['present','absent','leave'].includes(s))fail(p+'.attendance','invalid status');}}
}
function supplier(o,p){object(o,p);fields(o,p,['id'],identifier);text(o.name,p+'.name');fields(o,p,['phone'],text);}
function approval(o,p){
 object(o,p);fields(o,p,['id','targetId'],identifier);
 fields(o,p,['type','custName','detail','actionType'],text);
 if(!absent(o.targetIndex))number(o.targetIndex,p+'.targetIndex',{integer:true});
 if(!absent(o.newData)){
  if(o.type==='sale_edit')sale(o.newData,p+'.newData');
  else if(o.type==='expense_edit')cashRow(o.newData,p+'.newData');
  else if(o.type==='preorder_edit')delivery(o.newData,p+'.newData');
  else if(o.type==='stock_edit')stock(o.newData,p+'.newData');
  else object(o.newData,p+'.newData');
 }
}
const validators={stocks:stock,sales:sale,expenses:cashRow,purchases:cashRow,preorders:delivery,workers:worker,suppliers:supplier,approvals:approval};
function rows(raw,k,required=false){
 if(!own(raw,k)){if(required)fail(k,'missing list');return [];}
 return array(raw[k],k);
}
function validateRows(raw,keys){
 for(const k of keys){const rs=rows(raw,k,k==='stocks'||k==='sales');rs.forEach((r,i)=>validators[k](r,k+'['+i+']'));if(k==='stocks')unique(rs,'sku',k,x=>String(x).toLowerCase());else unique(rs,'id',k);}
}
function assertFinancialRows(sales,expenses,purchases,deliveries){
 const raw={sales,expenses,purchases,preorders:deliveries};
 validateRows(raw,['sales','expenses','purchases','preorders']);return true;
}
function assertOrdinaryLedger(raw){
 object(raw,'ledger');validateRows(raw,ordinaryKeys);
 const sales=rows(raw,'sales',true),preorders=rows(raw,'preorders');
 const linked=new Set(),saleMap=new Map(sales.filter(s=>!absent(s.id)).map(s=>[String(s.id),s]));
 preorders.forEach((d,i)=>{
  if(absent(d.saleId))return;const p='preorders['+i+']',key=String(d.saleId),s=saleMap.get(key);
  if(!s||linked.has(key))fail(p+'.saleId','missing or duplicate linked sale');
  linked.add(key);
  const total=sale(s,'linkedSale');
  const full=number(d.fullPrice,p+'.fullPrice',{optional:true}),rem=number(d.remaining,p+'.remaining',{optional:true}),saleRem=number(s.remaining,'linkedSale.remaining',{optional:true});
  if(full!==null&&!match(total,full)||rem!==null&&saleRem!==null&&!match(rem,saleRem))fail(p,'linked sale amount or balance mismatch');
  if(d.isCompleted===true&&!s.customOrderId&&saleRem!==null&&saleRem>0)fail(p,'ordinary completed delivery has unpaid balance');
 });
 // Fulfillment was introduced with explicit receipt records. Older rows lacking
 // that modern pair are not required to have a link invented retroactively.
 for(const [i,s]of sales.entries())if(s.fulfillment==='delivery'&&Array.isArray(s.payments)&&!linked.has(String(s.id)))fail('sales['+i+'].fulfillment','missing linked delivery');
 if(own(raw,'settings')&&!absent(raw.settings)){object(raw.settings,'settings');fields(raw.settings,'settings',['mainCapital','pettyCashTarget'],number);}
 return true;
}
// A projection uses a structural allow-list recursively, so a private field
// nested in an ostensibly public text, amount or row is rejected, not hidden.
const set=s=>new Set(s.split(' '));
const projection={
 stocks:set('sku category name qty salePrice photoId hasSales'),
 sales:set('id custName itemName qty total paymentType deliveryType date deposit remaining custPhone custAddress fulfillment deliveryDate payments legacyPaymentDateAssumed items'),
 expenses:set('id title category paymentType amount date'),
 workers:set('id name role attendance'),
 deliveries:set('id custName phone where pickupDate day note isArrived isCompleted deposit fullPrice remaining saleId fulfillment deliveryType paymentType completedAt'),
 purchases:set('id title supplier amount date paymentType'),
 suppliers:set('id name phone')
};
const scalarFields=set('id sku category name qty salePrice photoId hasSales custName itemName total paymentType deliveryType date deposit remaining custPhone custAddress fulfillment deliveryDate legacyPaymentDateAssumed title amount role phone where pickupDate day note isArrived isCompleted fullPrice saleId completedAt supplier');
function allowKeys(o,p,keys){object(o,p);for(const k of Object.keys(o))if(!keys.has(k))fail(p,'unexpected field in Staff projection');}
function scalar(v,p){if(v!==null&&typeof v!=='string'&&typeof v!=='boolean'&&typeof v!=='number')fail(p,'nested value in scalar Staff field');if(typeof v==='number'&&!Number.isFinite(v))fail(p,'nonfinite Staff field');}
function projectRow(o,p,keys){
 allowKeys(o,p,keys);
 for(const [k,v]of Object.entries(o)){
  if(scalarFields.has(k)){scalar(v,p+'.'+k);continue;}
  if(k==='items'||k==='payments'){
   if(k==='payments'&&v===null)continue;
   const sub=k==='items'?set('itemName qty unitPrice'):set('date amount paymentType');
   array(v,p+'.'+k).forEach((line,i)=>{const lp=p+'.'+k+'['+i+']';allowKeys(line,lp,sub);for(const value of Object.values(line))scalar(value,lp);if(k==='items'){number(line.qty,lp+'.qty',{integer:true,min:1});number(line.unitPrice,lp+'.unitPrice');fields(line,lp,['itemName'],text);}else{day(line.date,lp+'.date');number(line.amount,lp+'.amount',{min:Number.MIN_VALUE});if(!PM.has(line.paymentType))fail(lp+'.paymentType','invalid method');}});
  }else if(k==='attendance'){
   object(v,p+'.attendance');for(const [d,status]of Object.entries(v)){day(d,p+'.attendance.date');if(!['present','absent','leave'].includes(status))fail(p+'.attendance','invalid attendance');}
  }else fail(p,'unexpected nested Staff field');
 }
}
function assertStaffProjection(v){
 allowKeys(v,'staffProjection',set('role from to stocks sales expenses workers deliveries purchases suppliers publishedAt'));
 if(v.role!=='staff')fail('staffProjection.role','incorrect role');
 day(v.from,'staffProjection.from');day(v.to,'staffProjection.to');if(v.from>v.to)fail('staffProjection','invalid range');
 for(const [k,allowed]of Object.entries(projection)){const rs=(!own(v,k)&&['purchases','suppliers'].includes(k))?[]:array(v[k],'staffProjection.'+k);rs.forEach((o,i)=>{const p='staffProjection.'+k+'['+i+']';projectRow(o,p,allowed);validators[k==='deliveries'?'preorders':k](o,p,{projected:true});});}
 // The server timestamp is the only nested non-row object. Validate its own
 // enumerable keys; never accept a private object disguised as a timestamp.
 if(own(v,'publishedAt')&&v.publishedAt!==null){
  const t=object(v.publishedAt,'staffProjection.publishedAt');
  allowKeys(t,'staffProjection.publishedAt',set('seconds nanoseconds'));
  if(!Number.isSafeInteger(t.seconds)||!Number.isSafeInteger(t.nanoseconds)||t.nanoseconds<0||t.nanoseconds>=1e9)fail('staffProjection.publishedAt','invalid timestamp');
 }
 return true;
}
// Private backup includes financial/customer records by design. It must never
// include authentication material in arbitrary nested ledger/approval fields.
const secretKeys=new Set('pin adminpin staffpin password passwd passphrase passwordhash pwd token authtoken accesstoken refreshtoken idtoken sessiontoken sessioncookie cookie secret clientsecret apikey privatekey credential credentials authorization otp verificationcode'.split(' '));
function assertBackupPrivacy(bundle){
 object(bundle,'backup');
 const walk=(v,p)=>{
  if(typeof v==='number'&&!Number.isFinite(v))fail(p,'nonfinite backup value');
  if(Array.isArray(v))v.forEach((x,i)=>walk(x,p+'['+i+']'));
  else if(rec(v))for(const [k,x]of Object.entries(v)){
   const n=k.toLowerCase().replace(/[^a-z0-9]/g,'');
   if(secretKeys.has(n)||/(?:password|passwd|passphrase|credential|accesstoken|refreshtoken|authtoken|sessioncookie|privatekey|clientsecret)$/.test(n))fail(p,'unexpected authentication field');
   // Never echo an untrusted key: it may itself contain sensitive data.
   walk(x,p+'.field');
  }
 };
 walk(bundle,'backup');
 if(bundle.financialSettings){allowKeys(bundle.financialSettings,'backup.financialSettings',set('mainCapital pettyCashTarget'));fields(bundle.financialSettings,'backup.financialSettings',['mainCapital','pettyCashTarget'],number);}
 if(bundle.ledger&&bundle.photos){
  const photos=object(bundle.photos,'backup.photos');
  for(const [id,value]of Object.entries(photos)){if(!/^[A-Za-z0-9_-]{1,80}$/.test(id)||typeof value!=='string'||value.length<8||value.length>140000||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))fail('backup.photos','invalid photo');}
  for(const s of bundle.ledger.stocks||[])if(s.photoId&&!own(photos,s.photoId))fail('backup.photos','missing referenced photo');
 }
 return true;
}
const api={assertOrdinaryLedger,assertFinancialRows,assertStaffProjection,assertBackupPrivacy};
if(typeof module==='object'&&module.exports)module.exports=api;else window.SanMawLedgerValidation=api;
})();

},
"m2":function(module,exports,require){
'use strict';
// Admin settings remain on legacy main_data, operational arrays are frozen.
// A separate safe manager-facing projection contains numeric settings only.
function makeSettingsService({db,api,role}){
 const {doc,getDoc,runTransaction}=api,legacy=doc(db,'sanmaw_furniture_store','main_data'),safe=doc(db,'sanmaw_pos_financial_settings','current');
 const keys=['mainCapital','pettyCashTarget'],editable=['adminPin','staffPin',...keys];
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const publicFinance=s=>Object.fromEntries(keys.filter(k=>Object.hasOwn(s,k)).map(k=>[k,s[k]]));
 function validate(s){for(const [k,v] of Object.entries(s)){if(!editable.includes(k))continue;if(k==='adminPin'&&(typeof v!=='string'||!/^\d{4}$/.test(v)))throw Error('Admin PIN must be four digits');if(k==='staffPin'&&(typeof v!=='string'||v.length>20))throw Error('Invalid staff PIN');if(keys.includes(k)&&(!Number.isFinite(v)||v<0||v>1e12))throw Error('Invalid financial setting')}}
 async function load(){
  if(role!=='admin'){const q=await getDoc(safe);const s=q.exists()?q.data():{};if(Object.keys(s).some(k=>!keys.includes(k)))throw Error('Unexpected manager settings field');validate(s);return s;}
  const q=await getDoc(legacy);if(!q.exists())throw Error('Original settings document missing; no fallback PIN');return q.data().settings??{};
 }
 async function save(expected,next){
  if(role!=='admin')throw Error('Admin required');
  return runTransaction(db,async tx=>{
   const q=await tx.get(legacy),projection=await tx.get(safe);if(!q.exists())throw Error('Original settings document missing');const old=q.data().settings??{};
   if(stable(old)!==stable(expected))throw Error('Settings changed; refresh');const merged={...old};
   for(const k of editable)if(Object.hasOwn(next,k))merged[k]=next[k];
   if(Object.keys(next).some(k=>!editable.includes(k)&&stable(next[k])!==stable(old[k])))throw Error('Unexpected settings field');
   validate(merged);
   const pub=publicFinance(merged);if(stable(old)!==stable(merged))tx.update(legacy,{settings:merged});
   if(!projection.exists()||stable(projection.data())!==stable(pub))tx.set(safe,pub);
   return {settings:merged,financialSettings:pub};
  });
 }
 return {load,save};
}
module.exports={makeSettingsService};

},
"m3":function(module,exports,require){
'use strict';
// Shared backup format; no Node-only dependencies.
const TOP=['basketInventory','stockChanges','stockSkuKeys','basketDrafts','basketReceipts','basketDeliveries','saleMetadataChanges','customOrderRecords','customOrderActions','customOrderReceipts','expenses','purchases','outflowChanges','workerRecords','attendanceChanges','supplierRecords','supplierChanges','standaloneDeliveries','standaloneDeliveryChanges','approvalRequests','sanmaw_opening_cash','sanmaw_cash_closings','basketReturns','basketReturnSales','pickupHandovers','publicBasketReturns','customReturns','customReturnSales','publicStock','publicSales','publicDeliveries','publicCustomSales','publicWorkers','publicSuppliers','publicStandaloneDeliveries'];
const SUB={basketReturnSales:['lines'],basketDrafts:['groups'],workerRecords:['attendance'],publicSales:['groups','receipts'],publicCustomSales:['receipts'],publicWorkers:['attendance']};
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
function serial(v){
 if(v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number'){if(typeof v==='number'&&!Number.isFinite(v))throw Error('Invalid numeric backup field');return v}
 if(v&&typeof v.toMillis==='function'&&Number.isSafeInteger(v.seconds)&&Number.isInteger(v.nanoseconds))return {$timestamp:[v.seconds,v.nanoseconds]};
 if(Array.isArray(v))return v.map(serial);
 if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,serial(x)]));
 throw Error('Unsupported backup field');
}
function validPath(path){if(!Array.isArray(path)||path.some(v=>typeof v!=='string'||!v||v.includes('/'))||![2,4].includes(path.length))return false;if(path[0]==='publicOutflows')return path.length===4&&['expenses','purchases'].includes(path[1])&&path[2]==='rows';if(!TOP.includes(path[0]))return false;return path.length===2||SUB[path[0]]?.includes(path[2]);}
async function exportRows({db,api}){
 const {collection,getDocsFromServer}=api,rows=[];
 async function list(path){const s=await getDocsFromServer(collection(db,...path));for(const d of s.docs)rows.push({path:[...path,d.id],data:serial(d.data())});return s.docs.map(d=>d.id);}
 for(const top of TOP){const ids=await list([top]);if(SUB[top])for(const id of ids)for(const sub of SUB[top])await list([top,id,sub]);}
 await list(['publicOutflows','expenses','rows']);await list(['publicOutflows','purchases','rows']);
 return rows.sort((a,b)=>a.path.join('/').localeCompare(b.path.join('/')));
}
function photoRefs(rows){
 const refs=new Map();
 const add=(id,photoId)=>{if(!photoId)return;if(refs.has(photoId)&&refs.get(photoId)!==id)throw Error('Photo linked to different stock IDs');refs.set(photoId,id)};
 for(const r of rows){if(r.path[0]==='basketInventory')add(r.path[1],r.data.photoId);if(r.path[0]==='stockChanges'){add(r.data.stockId,r.data.before?.photoId);add(r.data.stockId,r.data.after?.photoId)}}
 return [...refs].map(([photoId,id])=>({id,photoId}));
}
module.exports={TOP,SUB,stable,serial,validPath,exportRows,photoRefs};

},
"m4":function(module,exports,require){
'use strict';
// Cross-link validation for return records in v4 backup, previous v4 remains valid.
const {stable}=require('./return-backup-format.cjs');
const M=['Cash','K Pay','UAB Pay','Banking'];
const need=(x,m)=>{if(!x)throw Error(m)};
const amt=n=>Number.isSafeInteger(n)&&n>=0&&n<=1e12;
const isDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
function validateReturnRows(rows){
 const map=new Map(rows.map(r=>[r.path.join('/'),r.data])),get=(...p)=>{const x=map.get(p.join('/'));need(x,'Missing return backup link: '+p[0]);return x};
 const all=col=>rows.filter(r=>r.path.length===2&&r.path[0]===col).map(r=>({id:r.path[1],...r.data}));
 const sumMethods=e=>{need(e.methods&&Object.keys(e.methods).length===4&&M.every(m=>amt(e.methods[m]))&&M.reduce((n,m)=>n+e.methods[m],0)===e.refund,'Invalid backup refund methods');};
 const ordinary=all('basketReturns'),custom=all('customReturns');
 const bas=all('basketReturnSales'),cas=all('customReturnSales');
 need(bas.length===new Set(ordinary.map(e=>e.saleId)).size&&cas.length===new Set(custom.map(e=>e.orderId)).size,'Return aggregate count mismatch');
 for(const a of bas){
  const d=get('basketDrafts',a.id),del=d.saleMeta.fulfillment==='delivery'?get('basketDeliveries',a.id):null,actual=del?del.completedDate:get('pickupHandovers',a.id).date,pub=get('publicBasketReturns',a.id),events=ordinary.filter(e=>e.saleId===a.id);
  need(events.length&&d.state==='posted'&&d.received===d.total&&d.remaining===0&&(del?del.status==='completed':d.saleMeta.fulfillment==='pickup'&&isDate(actual)),'Invalid return backup source');
  let credited=0,refunded=0,cogs=0,lastDate='';const qty=new Map();
  for(const e of events){
   const g=get('basketDrafts',a.id,'groups',e.groupId),l=g.items[e.stockId],key=e.groupId+'_'+e.stockId;sumMethods(e);
   need(g.state==='settled'&&l&&!l.manual&&amt(e.qty)&&e.qty>0&&e.unitPrice===l.unitPrice&&e.unitCogs===l.unitCogs&&e.credit===e.qty*l.unitPrice&&e.refund===e.credit&&isDate(e.date)&&e.date>=actual&&e.date>=d.lastPaymentDate,'Return backup source mismatch');
   const n=(qty.get(key)||0)+e.qty;need(n<=l.qty,'Return backup quantity exceeded');qty.set(key,n);
   if(e.condition==='sellable'){const s=get('stockChanges',e.id);need(s.op==='return'&&s.stockId===e.stockId&&s.reason===e.reason&&s.before.unitCogs===e.unitCogs&&s.after.unitCogs===e.unitCogs&&s.after.onHand-s.before.onHand===e.qty&&s.after.revision===e.stockRevision&&e.cogsReversed===e.unitCogs*e.qty,'Return backup stock mismatch');}
   else need(e.condition==='damaged'&&e.cogsReversed===0&&e.stockRevision===0,'Invalid return backup disposition');
   credited+=e.credit;refunded+=e.refund;cogs+=e.cogsReversed;lastDate=e.date>lastDate?e.date:lastDate;
  }
  need(a.credited===credited&&a.refunded===refunded&&a.cogsReversed===cogs&&a.count===events.length&&a.lastDate===lastDate&&events.some(e=>e.id===a.lastReturnId&&e.date===lastDate)&&credited<=d.total&&cogs<=d.cogs,'Return backup aggregate mismatch');
  need(stable(pub)===stable({credited:a.credited,refunded:a.refunded,count:a.count,lastDate:a.lastDate}),'Public return backup mismatch');
  const lines=rows.filter(r=>r.path.length===4&&r.path[0]==='basketReturnSales'&&r.path[1]===a.id&&r.path[2]==='lines');
  need(lines.length===qty.size&&lines.every(r=>qty.get(r.path[3])===r.data.qty&&events.some(e=>e.id===r.data.lastReturnId&&e.groupId+'_'+e.stockId===r.path[3])),'Return backup counter mismatch');
 }
 need(rows.filter(r=>r.path.length===4&&r.path[0]==='basketReturnSales').every(r=>map.has('basketReturnSales/'+r.path[1])),'Orphan return counter');
 need(all('stockChanges').filter(e=>e.op==='return').every(e=>ordinary.some(r=>r.id===e.id&&r.condition==='sellable')),'Orphan return stock audit');
 for(const a of cas){
  const o=get('customOrderRecords',a.id),p=get('publicCustomSales',a.id),events=custom.filter(e=>e.orderId===a.id).sort((a,b)=>a.returnSequence-b.returnSequence),rs=all('customOrderReceipts').filter(r=>r.orderId===a.id).sort((a,b)=>a.sequence-b.sequence);
  need(o.stage==='posted'&&events.length&&rs.length===o.paymentCount&&rs.every((r,i)=>r.sequence===i+1)&&rs.reduce((n,r)=>n+r.amount,0)===o.paid,'Custom return backup source mismatch');
  let qty=0,credited=0,refunded=0,lastDate='',lastCount=0;
  for(let i=0;i<events.length;i++){
   const e=events[i];sumMethods(e);
   need(e.returnSequence===i+1&&Number.isInteger(e.paymentCount)&&e.paymentCount>=lastCount&&e.paymentCount<=rs.length&&isDate(e.date)&&e.date>=o.postedDate&&e.date>=lastDate,'Custom return backup sequence mismatch');
   const paid=rs.slice(0,e.paymentCount).reduce((n,r)=>n+r.amount,0),remaining=o.total-paid-credited+refunded;
   need(rs.slice(0,e.paymentCount).every(r=>r.date<=e.date)&&rs.slice(e.paymentCount).every(r=>r.date>=e.date)&&e.paidBefore===paid&&e.remainingBefore===remaining&&remaining>=0&&amt(e.qty)&&e.qty>0&&e.unitPrice===o.unitPrice&&e.unitCogs===o.unitCost&&e.credit===e.qty*o.unitPrice&&e.refund===Math.max(0,e.credit-remaining)&&e.condition==='inspectionHold'&&e.cogsReversed===0,'Custom return backup credit mismatch');
   qty+=e.qty;credited+=e.credit;refunded+=e.refund;lastDate=e.date;lastCount=e.paymentCount;need(qty<=o.qty&&credited<=o.total&&refunded<=paid,'Custom return backup limits exceeded');
  }
  need(a.qty===qty&&a.credited===credited&&a.refunded===refunded&&a.count===events.length&&a.lastDate===lastDate&&a.lastReturnId===events.at(-1).id&&p.remaining===o.total-o.paid-credited+refunded&&p.remaining>=0&&p.returnQty===qty&&p.returnCredits===credited&&p.refunds===refunded,'Custom return backup aggregate mismatch');
 }
 return true;
}
module.exports={validateReturnRows};

},
"m5":function(module,exports,require){
'use strict';
// Browser export of verified independent-record v4. No restore button and no
// hidden download or production mutation. Existing legacy backup stays active
// until this format is independently verified and cutover occurs.
const {stable,serial,validPath,exportRows,photoRefs}=require('./return-backup-format.cjs');
async function digest(s){const bytes=new TextEncoder().encode(s),hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')}
const {validateReturnRows}=require('./validate-return-rows.cjs');
const hash=v=>digest(stable(v));
const validJpeg=v=>typeof v==='string'&&v.length>=8&&v.length<=140000&&/^[A-Za-z0-9+/]+={0,2}$/.test(v);
async function validateBackup(bundle){
 if(!bundle||bundle.schema!=='san-maw-record-backup-v4'||!/^\d{4}-\d{2}-\d{2}$/.test(bundle.businessDate)||!Array.isArray(bundle.rows)||!Array.isArray(bundle.photos))throw Error('Invalid v4 backup');
 const {sha256,...rest}=bundle;if(sha256!==await hash(rest))throw Error('Backup checksum mismatch');
 const financial=bundle.financialSettings??{};if(Object.keys(financial).some(k=>!['mainCapital','pettyCashTarget'].includes(k))||Object.values(financial).some(v=>!Number.isFinite(v)||v<0))throw Error('Invalid financial settings');
 const paths=new Set();for(const r of bundle.rows){if(!validPath(r.path)||paths.has(r.path.join('/'))||!r.data||typeof r.data!=='object')throw Error('Invalid backup document');paths.add(r.path.join('/'))}
 validateReturnRows(bundle.rows);const refs=new Map(photoRefs(bundle.rows).map(r=>[r.photoId,r.id])),seen=new Set();for(const p of bundle.photos){if(seen.has(p.id)||refs.get(p.id)!==p.stockId||!validJpeg(p.jpeg)||p.sha256!==await digest(p.jpeg))throw Error('Photo checksum or stock link mismatch');seen.add(p.id)}
 if(seen.size!==refs.size)throw Error('Missing referenced photo');
 return true;
}
async function makeBackup({db,api,businessDate,financialSettings={},previous=null,onProgress=()=>{}}){
 const a=await exportRows({db,api});onProgress('Verifying ledger records…');
 const b=await exportRows({db,api});if(await hash(a)!==await hash(b))throw Error('Records changed during backup; retry when quiet');
 const refs=photoRefs(b),old=new Map();if(previous){await validateBackup(previous);for(const p of previous.photos)old.set(p.id,p)}
 let reused=0,fetched=0,encodedBytes=0;const photos=[];
 for(const {id:stockId,photoId:id} of refs){let p=old.get(id);
  if(p&&p.stockId===stockId&&validJpeg(p.jpeg)&&p.sha256===await digest(p.jpeg))reused++;
  else{const x=await api.getDoc(api.doc(db,'sanmaw_stock_photos',id));if(!x.exists())throw Error('Missing referenced photo');const y=x.data();if(y.stockId!==stockId||!validJpeg(y.jpeg))throw Error('Photo/stock mismatch');p={id,stockId,jpeg:y.jpeg,sha256:await digest(y.jpeg),updatedAt:serial(y.updatedAt)};fetched++}
  encodedBytes+=p.jpeg.length;photos.push(p);if(photos.length%25===0)onProgress('Verifying photos '+photos.length+' / '+refs.length);
 }
 const d={schema:'san-maw-record-backup-v4',businessDate,financialSettings,rows:b,photos,photoStats:{fetched,reused,encodedBytes}},bundle={...d,sha256:await hash(d)};
 await validateBackup(bundle);return bundle;
}
module.exports={makeBackup,validateBackup};

},
"m6":function(module,exports,require){
'use strict';
// Read-only projection of a confirmed grouped transaction to v3.5.0's reporting
// interface. Fulfillment completion and all UI mutation paths are separate gates.
const P=require('../custom-order-v3435/files/pos-core.js');
const money=(n,min=0)=>Number.isSafeInteger(n)&&n>=min&&n<=1e12;
function need(ok,msg){if(!ok)throw Error(msg)}
function project({id,header,groups,receipts,deliveryRecord}){
 need(header&&typeof id==='string','Missing basket');
 if(header.state!=='posted'){need(receipts.length===0,'Unposted basket has receipts');return null;}
 const ids=Object.keys(header.plan).filter(k=>header.plan[k].length).sort(),items=[];
 need(ids.length===Object.keys(groups).length,'Missing/extra group');
 for(const g of ids){
  const row=groups[g];need(row&&['reserved','settled'].includes(row.state),'Invalid posted group state');
  need(JSON.stringify(row.itemIds)===JSON.stringify(header.plan[g]),'Group plan differs');
  let total=0,cogs=0;const seen=new Set();
  row.itemIds.forEach((k,i)=>{
   const line=row.items[k];need(line&&typeof line.itemName==='string'&&line.itemName.length>0&&typeof line.sku==='string'&&(line.manual?line.sku===''&&line.unitCogs===0:line.sku.length>0)&&line.idx===i&&!seen.has(k)&&money(line.qty,1)&&money(line.unitPrice,1)&&money(line.unitCogs),'Invalid group line');
   seen.add(k);total+=line.qty*line.unitPrice;cogs+=line.qty*line.unitCogs;
   if(header.intent){const l=header.intent[g][i];need(l.stockId===k&&l.qty===line.qty&&l.unitPrice===line.unitPrice&&!!l.manual===!!line.manual&&(!line.manual||l.itemName===line.itemName),'Draft intent differs');}
   items.push({stockIndex:null,stockRecordId:line.manual?null:k,itemName:line.itemName,sku:line.sku,qty:line.qty,unitPrice:line.unitPrice,cogs:line.unitCogs}); // Name and SKU are committed with reservation, not read from current inventory.
  });
  need(row.total===total&&row.cogs===cogs,'Group totals differ');
 }
 const total=items.reduce((n,r)=>n+r.qty*r.unitPrice,0),cost=items.reduce((n,r)=>n+r.qty*r.cogs,0),qty=items.reduce((n,r)=>n+r.qty,0);
 need(total===header.total&&cost===header.cogs&&money(total,1)&&money(cost),'Posted totals differ');
 const rids=new Set();
 for(const r of receipts){need(r.id&&r.draftId===id&&!rids.has(r.id)&&money(r.amount,1)&&typeof r.date==='string'&&r.date>=header.date&&['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'].includes(r.method),'Receipt mismatch');rids.add(r.id);}
 const paid=receipts.reduce((n,r)=>n+r.amount,0);
 need(paid===header.received&&total-paid===header.remaining&&receipts.length===header.paymentCount&&(header.paymentCount?receipts.some(r=>r.id===header.lastPaymentId):header.lastPaymentId===''),'Receipt reconciliation error');
 const initial=header.initialPaymentId?receipts.find(r=>r.id===header.initialPaymentId):null;
 need(!header.initialPaymentId||initial,'Missing initial receipt');
 const all=[...receipts].sort((a,b)=>a.id===header.initialPaymentId?-1:b.id===header.initialPaymentId?1:a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
 const m=header.saleMeta;
 const sale={id,metaRevision:header.metaRevision??0,stockIndex:null,items,custName:m.customer,custPhone:m.phone,custAddress:m.address,itemName:items.map(x=>x.itemName).join(', '),qty,unitPrice:total/qty,total,totalCogs:cost,paymentType:initial?.method||all[0]?.method||'Unassigned',deliveryType:m.paymentStatus,deposit:m.paymentStatus==='Full Paid'?0:initial?.amount??0,remaining:header.remaining,date:header.date,cogs:cost/qty,fulfillment:m.fulfillment,...(m.fulfillment==='delivery'?{deliveryDate:m.dueDate}:{}),payments:all.map(p=>({date:p.date,amount:p.amount,paymentType:p.method}))};
 // The authoritative linked delivery status is separate from receipt history.
 const delivery=m.fulfillment==='delivery'?{id:'delivery-'+id,saleId:id,custName:m.customer,phone:m.phone,where:m.address,pickupDate:m.dueDate,deposit:paid,fullPrice:total,remaining:header.remaining,isArrived:false,isCompleted:false,fulfillment:'delivery',deliveryType:m.paymentStatus,paymentType:sale.paymentType}:null;
 if(deliveryRecord!==undefined){need(!!delivery===!!deliveryRecord,'Delivery link mismatch');if(delivery){need(deliveryRecord.saleId===id&&deliveryRecord.dueDate===m.dueDate&&['scheduled','completed'].includes(deliveryRecord.status),'Invalid delivery link');if(deliveryRecord.status==='completed'){need(header.remaining===0&&typeof deliveryRecord.completedDate==='string'&&deliveryRecord.completedDate>=header.date,'Invalid delivery completion');delivery.isArrived=true;delivery.isCompleted=true;delivery.completedAt=deliveryRecord.completedDate;}}}
 return {sale,delivery};
}
function report(baskets,expenses,purchases,range){
 const records=baskets.map(project).filter(Boolean);
 return P.financial(records.map(x=>x.sale),expenses.filter(r=>(r.status??'active')==='active'),purchases.filter(r=>(r.status??'active')==='active'),records.map(x=>x.delivery).filter(Boolean),range);
}
module.exports={project,report};

},
"m7":function(module,exports,require){
'use strict';
function publicCustom(o){return {date:o.postedDate,custName:o.custName,custPhone:o.custPhone,custAddress:o.custAddress,itemName:o.itemName,qty:o.qty,unitPrice:o.unitPrice,total:o.total,remaining:o.total-o.paid,paid:o.paid,advanceCount:o.advanceCount,paymentCount:o.paymentCount,fulfillment:o.fulfillment,dueDate:o.promisedDate}}
function publicCustomReceipt(r){return {date:r.date,amount:r.amount,paymentType:r.paymentType,sequence:r.sequence}}
function publicOutflow(kind,o){return o.status==='void'?{status:'void',date:o.date}:{status:'active',title:o.title,date:o.date,amount:o.amount,paymentType:o.paymentType,...(kind==='expenses'?{category:o.category}:{supplier:o.supplier})}}
function publicWorker(w){return {name:w.name,role:w.role}}
function publicAttendance(a){return {date:a.date,status:a.status}}
function publicSupplier(s){return {name:s.name,phone:s.phone}}
module.exports={publicCustom,publicCustomReceipt,publicOutflow,publicWorker,publicAttendance,publicSupplier};

},
"m8":function(module,exports,require){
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

},
"m9":function(module,exports,require){
'use strict';
const {publicCustom,publicCustomReceipt}=require('../../public-ops.cjs');
// Staged independent custom order header, immutable action events and receipts.
// Uses the actual old report semantics (quote is not sale, posted stage is sale).
const old=require('../../../custom-order-v3435/files/custom-orders.js');
function publicWithReturn(o,a){const p=publicCustom(o);if(!a?.qty)return p;return {...p,remaining:p.remaining-a.credited+a.refunded,returnQty:a.qty,returnCredits:a.credited,refunds:a.refunded};}
function makeCustomService({db,api,actorUid,role}){
 if(db.app.options.projectId!=='sanmawfurniture-72d7f')throw Error('Incorrect POS project');
 if(!['admin','gm'].includes(role))throw Error('Manager access required');
 const {doc,runTransaction,serverTimestamp}=api;
 const head=id=>doc(db,'customOrderRecords',id),act=id=>doc(db,'customOrderActions',id),rec=id=>doc(db,'customOrderReceipts',id);
 const id=x=>{if(typeof x!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(x))throw Error('Invalid ID');return x};
 const day=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid date');return x};
 const amount=x=>{if(!Number.isSafeInteger(x)||x<=0||x>1e12)throw Error('Invalid amount');return x};
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const same=(a,b)=>stable(a)===stable(b);
 const quoteKeys=['custName','custPhone','custAddress','itemName','specification','qty','unitPrice','total','fulfillment','promisedDate'];
 const quote=(input,quoteDate)=>{
  // Reuse exactly the existing business validation for quoted data.
  const base={customOrders:[],customOrderIds:[],customSaleWitnesses:[],customDeliveryWitnesses:[],sales:[],preorders:[],lastCustomNumericId:old.RESERVED_ID};
  const q=old.transition(base,role,'create',{...input,date:quoteDate},quoteDate,'quote-validation','order-validation',0).order;
  return Object.fromEntries(quoteKeys.map(k=>[k,q[k]]));
 };
 async function transition(orderId,actionId,action,input,expectedRevision){
  id(orderId);id(actionId);const date=day(input.date);
  return runTransaction(db,async tx=>{
   const h=head(orderId),a=act(actionId),hs=await tx.get(h),as=await tx.get(a),before=hs.exists()?hs.data():null;
   let payload;
   if(action==='create'||action==='edit')payload=quote(input,action==='create'?date:before?.quoteDate??date);
   else if(action==='pay'){const d=amount(input.amount);if(!old.methods.includes(input.paymentType))throw Error('Invalid method');payload={amount:d,paymentType:input.paymentType};}
   else if(action==='post')payload={unitCost:amount(input.unitCost)};else if(['confirm','production','ready','cancel'].includes(action))payload={};else throw Error('Invalid action');
   if(as.exists()){const prior=as.data();if(prior.orderId!==orderId||prior.action!==action||prior.date!==date||prior.revision!==expectedRevision+1||!same(prior.payload,payload))throw Error('Action ID already used');return {already:true};}
   let next,returned=null;
   if(action==='create'){
    if(before||expectedRevision!==0)throw Error('Order ID already used');
    next={id:orderId,revision:1,lastActionId:actionId,stage:'quotation',quoteDate:date,statusDate:date,confirmedDate:'',postedDate:'',...payload,paid:0,paymentCount:0,lastPaymentId:'',lastPaymentDate:'',advanceCount:0,unitCost:0,createdAt:serverTimestamp()};
   }else{
    if(!before||before.revision!==expectedRevision||before.stage==='cancelled')throw Error('Order changed; refresh');
    next={...before,revision:before.revision+1,lastActionId:actionId};
    if(action==='edit'){
     if(before.stage!=='quotation'||before.paid!==0||date<before.statusDate)throw Error('Quotation locked');
     Object.assign(next,payload,{statusDate:date});
    }else if(['confirm','production','ready','cancel'].includes(action)){
     const stages={confirm:['quotation','confirmed'],production:['confirmed','production'],ready:['production','ready']};
     if(date<before.statusDate)throw Error('Invalid status date');
     if(action==='cancel'){if(before.stage==='posted'||before.paid!==0)throw Error('Order cannot be cancelled');next.stage='cancelled';}
     else {if(before.stage!==stages[action][0])throw Error('Invalid order transition');next.stage=stages[action][1];if(action==='confirm')next.confirmedDate=date;}
     next.statusDate=date;
    }else if(action==='pay'){
     const returnedSnap=await tx.get(doc(db,'customReturnSales',orderId));returned=returnedSnap.exists()?returnedSnap.data():null;
     if(!['confirmed','production','ready','posted'].includes(before.stage)||date<before.confirmedDate||before.lastPaymentDate&&date<before.lastPaymentDate||before.stage==='posted'&&date<before.postedDate||before.paid+payload.amount>before.total-(returned?.credited||0)+(returned?.refunded||0)||returned&&date<returned.lastDate)throw Error('Invalid payment');
     const pr=rec(actionId),ps=await tx.get(pr);if(ps.exists())throw Error('Receipt already exists');
     next.paid+=payload.amount;next.paymentCount++;next.lastPaymentId=actionId;next.lastPaymentDate=date;
     const v={orderId,date,amount:payload.amount,paymentType:payload.paymentType,sequence:next.paymentCount,actorUid,createdAt:serverTimestamp()};tx.set(pr,v);tx.set(doc(db,'publicCustomSales',orderId,'receipts',actionId),publicCustomReceipt(v));
    }else if(action==='post'){
     if(before.stage!=='ready'||date<before.statusDate||before.lastPaymentDate&&date<before.lastPaymentDate||payload.unitCost*before.qty>1e12)throw Error('Handover not ready');
     Object.assign(next,{stage:'posted',postedDate:date,statusDate:date,advanceCount:before.paymentCount,unitCost:payload.unitCost});
    }
   }
   tx.set(h,next);if(next.stage==='posted')tx.set(doc(db,'publicCustomSales',orderId),publicWithReturn(next,returned));tx.set(a,{orderId,action,date,payload,revision:next.revision,actorUid,createdAt:serverTimestamp()});return {already:false,order:next};
  });
 }
 return {transition};
}
function projectCustom({header,actions,receipts}){
 const sorted=[...actions].sort((a,b)=>a.revision-b.revision),rs=[...receipts].sort((a,b)=>a.sequence-b.sequence);
 const need=(x,msg)=>{if(!x)throw Error(msg)};
 need(sorted.length===header.revision&&new Set(sorted.map(a=>a.id)).size===sorted.length&&sorted.every((a,i)=>a.orderId===header.id&&a.revision===i+1)&&sorted.at(-1)?.id===header.lastActionId,'Custom order history mismatch');
 need(rs.length===header.paymentCount&&new Set(rs.map(r=>r.id)).size===rs.length&&rs.every((r,i)=>r.orderId===header.id&&r.sequence===i+1&&sorted.some(a=>a.id===r.id&&a.action==='pay'&&a.date===r.date&&a.payload.amount===r.amount&&a.payload.paymentType===r.paymentType))&&rs.reduce((n,r)=>n+r.amount,0)===header.paid&&header.paid<=header.total&&(!rs.length||rs.at(-1).id===header.lastPaymentId),'Custom receipts mismatch');
 const order={...header,history:sorted.map(a=>({action:a.action,date:a.date,actionId:a.id})),actionIds:sorted.map(a=>a.id),receipts:rs.map(r=>({date:r.date,amount:r.amount,paymentType:r.paymentType,receiptId:r.id})),saleId:header.stage==='posted'?'custom-sale-'+header.id:0,deliveryId:header.stage==='posted'&&header.fulfillment==='delivery'?'custom-delivery-'+header.id:0};
 const sale=order.stage==='posted'?old.saleFrom(order):null,delivery=order.deliveryId?old.deliveryFrom(order):null;
 return {order,sale,delivery};
}
module.exports={makeCustomService,projectCustom,publicWithReturn};

},
"m10":function(module,exports,require){
'use strict';
// Standalone delivery schedules are strictly zero-value operational records.
// Financial/COD deliveries must be tied to a sale instead.
function safeDelivery(v){return {custName:v.custName,phone:v.phone,where:v.where,pickupDate:v.pickupDate,day:v.day,note:v.note,isArrived:v.isArrived,isCompleted:v.isCompleted,completedAt:v.completedAt,status:v.status}}
function makeStandaloneDelivery({db,api,actorUid,role}){
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const {doc,runTransaction,serverTimestamp}=api;
 const key=x=>{if(typeof x!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(x))throw Error('Invalid ID');return x};
 const text=(s,max,required=true)=>{if(typeof s!=='string'||s.length>max||(required&&!s.trim())||/[<>\x00-\x1f]/.test(s))throw Error('Invalid text');return s.trim()};
 const date=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid date');return x};
 const fields=p=>({custName:text(p.custName,250),phone:text(p.phone??'',80,false),where:text(p.where,250),pickupDate:date(p.pickupDate),day:text(p.day??'',120,false),note:text(p.note??'',500,false)});
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const auditSnap=v=>({...safeDelivery(v),revision:v.revision});
 async function mutate(id,changeId,op,p,expectedRevision){
  key(id);key(changeId);if(!['create','edit','arrive','complete','reopen','archive'].includes(op)||op!=='create'&&role!=='admin')throw Error('Admin approval required for delivery change');
  const r=doc(db,'standaloneDeliveries',id),a=doc(db,'standaloneDeliveryChanges',changeId);
  return runTransaction(db,async tx=>{
   const [rs,as]=await Promise.all([tx.get(r),tx.get(a)]),old=rs.exists()?rs.data():null;
   let patch=op==='create'?{...fields(p),isArrived:false,isCompleted:false,completedAt:'',status:'active'}:op==='edit'?fields(p):op==='arrive'?{isArrived:!!p.isArrived}:op==='complete'?{isCompleted:true,completedAt:date(p.date)}:op==='reopen'?{isCompleted:false,completedAt:''}:{status:'archived'};
   if(as.exists()){const e=as.data();if(e.deliveryId!==id||e.op!==op||(e.before?.revision??0)!==expectedRevision||Object.entries(patch).some(([k,v])=>!Object.hasOwn(e.after,k)||stable(e.after[k])!==stable(v)))throw Error('Delivery action ID already used');return {already:true};}
   if(op==='create'){if(old||expectedRevision!==0)throw Error('Delivery ID already used');}
   else{
    if(!old||old.revision!==expectedRevision||old.status!=='active')throw Error('Delivery changed; refresh');
    if(op==='complete'&&old.isCompleted||op==='reopen'&&!old.isCompleted)throw Error('Delivery state changed');
   }
   const next={...(old||{actorUid,createdAt:serverTimestamp()}),...patch,revision:expectedRevision+1,lastChangeId:changeId};
   tx.set(r,next);tx.set(doc(db,'publicStandaloneDeliveries',id),safeDelivery(next));tx.set(a,{deliveryId:id,op,before:old?auditSnap(old):null,after:auditSnap(next),actorUid,createdAt:serverTimestamp()});return {already:false};
  });
 }
 return {mutate};
}
function projectStandalone(id,r){return {id,revision:r.revision??0,custName:r.custName,phone:r.phone,where:r.where,pickupDate:r.pickupDate,day:r.day,note:r.note,itemDesc:r.note||r.where,deposit:0,fullPrice:0,remaining:0,isArrived:r.isArrived,isCompleted:r.isCompleted,...(r.completedAt?{completedAt:r.completedAt}:{})}}
module.exports={makeStandaloneDelivery,projectStandalone,safeDelivery};

},
"m11":function(module,exports,require){
'use strict';
// Staged date-scoped report reads: no inventory or photo documents are needed
// to compute profit/cash flow because the committed sale lines contain COGS.
// Historical cutoff includes sales still outstanding at cutoff, even if later
// settled. The old overall report remains a separately explicit, large query.
const P=require('../../../custom-order-v3435/files/pos-core.js'),G=require('../../grouped-report-adapter.cjs'),C=require('./custom-return-order-client.cjs'),{projectStandalone}=require('../../standalone-delivery.cjs');
function makeScopedReportReader({db,api}){
 const {doc,collection,getDoc,getDocsFromServer,query,where,orderBy}=api;
 let reads=0;
 const map=r=>{reads+=Math.max(1,r.docs.length);return r.docs.map(d=>({id:d.id,...d.data()}))};
 async function list(path,...constraints){return map(await getDocsFromServer(constraints.length?query(collection(db,...path),...constraints):collection(db,...path)))}
 async function get(path){const r=await getDoc(doc(db,...path));reads++;if(!r.exists())throw Error('Referenced record missing; retry report');return {id:r.id,...r.data()}}
 const dates=(f,from,to)=>[where(f,'>=',from),where(f,'<=',to),orderBy(f)];
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 async function once(range,today){
  const {from,to}=range;
  // Current unpaid or settled after the cutoff => relevant for outstanding.
  // Period receipts may reference sales from any date, and delivery date
  // filters may reference an older paid sale. Include those links.
  const [period,unpaid,laterPaid,periodReceipts,dues,standalone,expenses,purchases,postedCustom,openCustom,laterCustom,customOutstanding,customReceipts,customDue,futureAdvances,openDues,openStandalone,quotedPeriod,statusPeriod,customReturnHistory]=await Promise.all([
   list(['basketDrafts'],...dates('date',from,to)),
   list(['basketDrafts'],where('remaining','>',0)),
   list(['basketDrafts'],where('lastPaymentDate','>',to)),
   list(['basketReceipts'],...dates('date',from,to)),
   list(['basketDeliveries'],...dates('dueDate',from,to)),
   list(['standaloneDeliveries'],...dates('pickupDate',from,to)),
   list(['expenses'],...dates('date',from,to)),list(['purchases'],...dates('date',from,to)),
   list(['customOrderRecords'],...dates('postedDate',from,to)),
   list(['customOrderRecords'],where('stage','in',['quotation','confirmed','production','ready'])),
   list(['customOrderRecords'],where('lastPaymentDate','>',to)),
   list(['publicCustomSales'],where('remaining','>',0)),
   list(['customOrderReceipts'],...dates('date',from,to)),
   list(['publicCustomSales'],...dates('dueDate',from,to)),
   list(['customOrderReceipts'],where('date','>',today)),
   list(['basketDeliveries'],where('status','==','scheduled')),list(['standaloneDeliveries'],where('isCompleted','==',false)),
   list(['customOrderRecords'],...dates('quoteDate',from,to)),list(['customOrderRecords'],...dates('statusDate',from,to)),list(['customReturns'],where('date','<=',to))
  ]);
  const headMap=new Map([...period,...unpaid,...laterPaid].filter(h=>h.state==='posted').map(h=>[h.id,h]));
  for(const id of new Set([...periodReceipts.map(r=>r.draftId),...dues.map(r=>r.saleId),...openDues.map(r=>r.saleId)]))if(!headMap.has(id))headMap.set(id,await get(['basketDrafts',id]));
  const customMap=new Map([...postedCustom,...openCustom,...laterCustom,...quotedPeriod,...statusPeriod].map(o=>[o.id,o]));
  for(const id of new Set([...customOutstanding.map(x=>x.id),...customReceipts.map(r=>r.orderId),...customDue.map(r=>r.id),...futureAdvances.map(r=>r.orderId),...customReturnHistory.map(r=>r.orderId)]))if(!customMap.has(id))customMap.set(id,await get(['customOrderRecords',id]));
  // Include orders that have a future handover and were confirmed by cutoff,
  // even if fully prepaid before the selected day.
  for(const o of await list(['customOrderRecords'],where('postedDate','>',to)))customMap.set(o.id,o);
  // A future-date cancellation is open at a historical cutoff.
  for(const o of await list(['customOrderRecords'],where('stage','==','cancelled')))if(o.confirmedDate&&o.statusDate>to)customMap.set(o.id,o);
  const sales=[],preorders=[],orders=[];
  for(const h of headMap.values()){
   const [groups,receipts]=await Promise.all([list(['basketDrafts',h.id,'groups']),list(['basketReceipts'],where('draftId','==',h.id))]);
   const dr=h.saleMeta.fulfillment==='delivery'?await get(['basketDeliveries',h.id]):null;
   const x=G.project({id:h.id,header:h,groups:Object.fromEntries(groups.map(g=>[g.id,g])),receipts,deliveryRecord:dr});if(x){sales.push(x.sale);if(x.delivery)preorders.push(x.delivery);}
  }
  for(const h of customMap.values()){
   const [actions,receipts]=await Promise.all([list(['customOrderActions'],where('orderId','==',h.id)),list(['customOrderReceipts'],where('orderId','==',h.id))]);
   const x=C.projectCustom({header:h,actions,receipts});orders.push(x.order);if(x.sale)sales.push(x.sale);if(x.delivery)preorders.push(x.delivery);
  }
  for(const d of [...new Map([...standalone,...openStandalone].map(r=>[r.id,r])).values()].filter(d=>d.status==='active'))preorders.push(projectStandalone(d.id,d));
  const f=P.financial(sales,expenses.filter(r=>r.status==='active'),purchases.filter(r=>r.status==='active'),preorders,range,orders);
  // Old receiptPanel renders only selected-period or future-dated advances.
  // Trim irrelevant old detail rows without changing money totals.
  f.advanceDetails=f.advanceDetails.filter(r=>(r.date>=from&&r.date<=to)||r.date>today).sort((a,b)=>a.date.localeCompare(b.date)||a.orderId.localeCompare(b.orderId)||a.amount-b.amount);
  return {financial:f,sales,preorders,orders,expenses:expenses.filter(r=>r.status==='active'),purchases:purchases.filter(r=>r.status==='active')};
 }
 async function load(range,today){reads=0;const a=await once(range,today),b=await once(range,today);if(stable(a)!==stable(b))throw Error('Report records changed during read; retry');return {...b,reads,readNote:'Document-read lower-bound, excludes rules/index lookups'};}
 return {load};
}
module.exports={makeScopedReportReader};

},
"m12":function(module,exports,require){
'use strict';
// Read-only dated return adjustment.
// Gross receipts retained; refunds recorded separately as actual cash outflow.
const {makeScopedReportReader}=require('./scoped-return-base.cjs');
const {project}=require('../../grouped-report-adapter.cjs');
const {projectCustom}=require('./custom-return-order-client.cjs');
const METHODS=['Cash','K Pay','UAB Pay','Banking'];
const need=(v,m)=>{if(!v)throw Error(m)};
const amount=v=>Number.isSafeInteger(v)&&v>=0&&v<=1e12;
const day=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
function applyReturns(f,events,range){
 const a=structuredClone(f),credits=events.reduce((n,e)=>n+e.credit,0),refunds=events.reduce((n,e)=>n+e.refund,0),reversal=events.reduce((n,e)=>n+e.cogsReversed,0);
 need(events.every(e=>day(e.date)&&e.date>=range.from&&e.date<=range.to&&amount(e.credit)&&amount(e.refund)&&amount(e.cogsReversed)&&(e.orderId?e.refund<=e.credit:e.credit===e.refund)&&METHODS.every(m=>amount(e.methods[m]))&&METHODS.reduce((n,m)=>n+e.methods[m],0)===e.refund),'Invalid return adjustment');
 need([credits,refunds,reversal].every(amount),'Return report totals exceed supported range');
 const byMethod=Object.fromEntries(METHODS.map(m=>[m,events.reduce((n,e)=>n+e.methods[m],0)]));
 a.grossSales=f.bookedSales;a.returnCredits=credits;a.refunds=refunds;a.cogsReversed=reversal;a.refundsByMethod=byMethod;a.netReceived=f.revenue-refunds;
 a.bookedSales-=credits;a.cogs-=reversal;a.grossProfit=a.bookedSales-a.cogs;a.netProfit=a.grossProfit-a.expenses;a.bookedGrossProfit=a.grossProfit;a.bookedNetProfit=a.netProfit;
 for(const m of METHODS)a.breakdown[m].outflow+=byMethod[m];
 a.netCashFlow-=refunds;a.cashNetChange=a.breakdown.Cash.inflow-a.breakdown.Cash.outflow;
 return a;
}
function makeReturnReport({db,api}){
 need(db.app.options.projectId==='sanmawfurniture-72d7f','Incorrect POS project');
 const {collection,doc,getDocsFromServer,getDocFromServer,query,where,orderBy}=api;
 let reads=0;
 const list=async(path,...q)=>{const r=await getDocsFromServer(q.length?query(collection(db,...path),...q):collection(db,...path));reads+=Math.max(1,r.docs.length);return r.docs.map(d=>({id:d.id,...d.data()}));};
 const get=async(...path)=>{const s=await getDocFromServer(doc(db,...path));reads++;need(s.exists(),'Missing return linkage');return s.data()};
 async function verified(range){
  const period=await list(['basketReturns'],where('date','>=',range.from),where('date','<=',range.to),orderBy('date'));
  for(const saleId of new Set(period.map(e=>e.saleId))){
   const [header,groups,receipts,all,anchor,lines,pub]=await Promise.all([
    get('basketDrafts',saleId),list(['basketDrafts',saleId,'groups']),list(['basketReceipts'],where('draftId','==',saleId)),
    list(['basketReturns'],where('saleId','==',saleId)),get('basketReturnSales',saleId),list(['basketReturnSales',saleId,'lines']),get('publicBasketReturns',saleId)
   ]);
   const delivery=header.saleMeta.fulfillment==='delivery'?await get('basketDeliveries',saleId):null;
   const actual=delivery?delivery.completedDate:(await get('pickupHandovers',saleId)).date;
   project({id:saleId,header,groups:Object.fromEntries(groups.map(g=>[g.id,g])),receipts,deliveryRecord:delivery});
   need(header.state==='posted'&&header.remaining===0&&header.received===header.total&&(delivery?delivery.status==='completed':header.saleMeta.fulfillment==='pickup'&&day(actual)),'Return source is not fulfilled and fully paid');
   const byLine=new Map();let credited=0,refunded=0,cogsReversed=0,latest='';
   for(const e of all){
    const g=groups.find(g=>g.id===e.groupId),l=g?.items[e.stockId],lineKey=e.groupId+'_'+e.stockId;
    need(g?.state==='settled'&&l&&!l.manual&&amount(e.qty)&&e.qty>0&&e.unitPrice===l.unitPrice&&e.unitCogs===l.unitCogs&&e.credit===l.unitPrice*e.qty&&e.refund===e.credit&&day(e.date)&&e.date>=actual&&e.date>=header.lastPaymentDate&&Object.keys(e.methods).length===4&&METHODS.every(m=>amount(e.methods[m]))&&METHODS.reduce((n,m)=>n+e.methods[m],0)===e.refund,'Return disagrees with original sale');
    need((e.condition==='damaged'&&e.cogsReversed===0&&e.stockRevision===0)||(e.condition==='sellable'&&e.cogsReversed===l.unitCogs*e.qty&&e.stockRevision>0),'Return disposition mismatch');
    if(e.condition==='sellable'){const audit=await get('stockChanges',e.id);need(audit.op==='return'&&audit.stockId===e.stockId&&audit.reason===e.reason&&audit.before.unitCogs===e.unitCogs&&audit.after.unitCogs===e.unitCogs&&audit.after.onHand-audit.before.onHand===e.qty&&audit.after.revision===e.stockRevision,'Return stock history mismatch')}
    const n=(byLine.get(lineKey)||0)+e.qty;need(n<=l.qty,'Return exceeds sold qty');byLine.set(lineKey,n);credited+=e.credit;refunded+=e.refund;cogsReversed+=e.cogsReversed;if(e.date>latest)latest=e.date;
   }
   need(anchor.credited===credited&&anchor.refunded===refunded&&anchor.cogsReversed===cogsReversed&&anchor.count===all.length&&anchor.lastDate===latest&&all.some(e=>e.id===anchor.lastReturnId&&e.date===latest)&&credited<=header.total&&cogsReversed<=header.cogs,'Return sale aggregate mismatch');
   need(stable(pub)===stable({credited:anchor.credited,refunded:anchor.refunded,count:anchor.count,lastDate:anchor.lastDate}),'Public return summary differs');
   need(lines.length===byLine.size&&lines.every(l=>byLine.get(l.id)===l.qty&&all.some(e=>e.id===l.lastReturnId&&e.groupId+'_'+e.stockId===l.id)),'Return quantity aggregate mismatch');
   need(stable(period.filter(e=>e.saleId===saleId).sort((a,b)=>a.id.localeCompare(b.id)))===stable(all.filter(e=>e.date>=range.from&&e.date<=range.to).sort((a,b)=>a.id.localeCompare(b.id))),'Return period changed during read');
  }
  return period.sort((a,b)=>a.id.localeCompare(b.id));
 }

 async function customVerified(range){
  const history=await list(['customReturns'],where('date','<=',range.to)),adjustments=[];
  for(const orderId of new Set(history.map(e=>e.orderId))){
   const [header,actions,receipts,all,anchor,publicSale]=await Promise.all([
    get('customOrderRecords',orderId),list(['customOrderActions'],where('orderId','==',orderId)),list(['customOrderReceipts'],where('orderId','==',orderId)),
    list(['customReturns'],where('orderId','==',orderId)),get('customReturnSales',orderId),get('publicCustomSales',orderId)
   ]);
   const h={...header,id:orderId};projectCustom({header:h,actions,receipts});
   need(h.stage==='posted','Custom return source not handed over');
   const rs=receipts.sort((a,b)=>a.sequence-b.sequence),events=all.sort((a,b)=>a.returnSequence-b.returnSequence);
   let qty=0,credited=0,refunded=0,asOfCredit=0,asOfRefund=0,lastDate='',priorPaymentCount=0;
   for(let i=0;i<events.length;i++){
    const e=events[i];
    need(e.returnSequence===i+1&&Number.isInteger(e.paymentCount)&&e.paymentCount>=priorPaymentCount&&e.paymentCount<=rs.length,'Custom return sequence mismatch');
    const paid=rs.slice(0,e.paymentCount).reduce((n,r)=>n+r.amount,0),remaining=h.total-paid-credited+refunded;
    need(e.paidBefore===paid&&e.remainingBefore===remaining&&remaining>=0&&e.date>=h.postedDate&&day(e.date)&&e.date>=lastDate&&rs.slice(0,e.paymentCount).every(r=>r.date<=e.date)&&rs.slice(e.paymentCount).every(r=>r.date>=e.date),'Custom return receipt-time mismatch');
    need(amount(e.qty)&&e.qty>0&&e.unitPrice===h.unitPrice&&e.unitCogs===h.unitCost&&e.credit===e.qty*h.unitPrice&&e.refund===Math.max(0,e.credit-remaining)&&e.condition==='inspectionHold'&&e.cogsReversed===0&&Object.keys(e.methods).length===4&&METHODS.every(m=>amount(e.methods[m]))&&METHODS.reduce((n,m)=>n+e.methods[m],0)===e.refund,'Custom credit or refund mismatch');
    qty+=e.qty;credited+=e.credit;refunded+=e.refund;lastDate=e.date;priorPaymentCount=e.paymentCount;
    need(qty<=h.qty&&credited<=h.total&&refunded<=paid,'Custom return exceeds quantity or payment');
    if(e.date<=range.to){asOfCredit+=e.credit;asOfRefund+=e.refund;}
   }
   need(anchor.qty===qty&&anchor.credited===credited&&anchor.refunded===refunded&&anchor.count===events.length&&anchor.lastDate===lastDate&&anchor.lastReturnId===events.at(-1).id,'Custom aggregate mismatch');
   need(publicSale.remaining===h.total-h.paid-credited+refunded&&publicSale.returnQty===qty&&publicSale.returnCredits===credited&&publicSale.refunds===refunded&&publicSale.remaining>=0,'Custom public balance differs');
   need(stable(history.filter(e=>e.orderId===orderId).sort((a,b)=>a.id.localeCompare(b.id)))===stable(events.filter(e=>e.date<=range.to).sort((a,b)=>a.id.localeCompare(b.id))),'Custom return history changed during read');
   const paidAsOf=rs.filter(r=>r.date<=range.to).reduce((n,r)=>n+r.amount,0),reduction=asOfCredit-asOfRefund;
   need(reduction>=0&&h.total-paidAsOf>=reduction,'Custom outstanding as-of mismatch');
   adjustments.push({orderId,booked:h.postedDate>=range.from&&h.postedDate<=range.to,reduction});
  }
  return {events:history.filter(e=>e.date>=range.from).sort((a,b)=>a.id.localeCompare(b.id)),adjustments:adjustments.sort((a,b)=>a.orderId.localeCompare(b.orderId)),history:history.sort((a,b)=>a.id.localeCompare(b.id))};
 }
 async function load(range,today){
   reads=0;const [a,c]=await Promise.all([verified(range),customVerified(range)]),base=await makeScopedReportReader({db,api}).load(range,today),[b,d]=await Promise.all([verified(range),customVerified(range)]);
   need(stable(a)===stable(b)&&stable(c)===stable(d),'Return events changed during report');
   const f=applyReturns(base.financial,[...b,...d.events],range);
   for(const a of d.adjustments){
    need(base.sales.some(s=>s.customOrderId===a.orderId),'Missing custom order in as-of report');
    f.outstandingTotal-=a.reduction;if(a.booked)f.outstanding-=a.reduction;
   }
   need(f.outstandingTotal>=0&&f.outstanding>=0,'Historical outstanding adjustment invalid');
   return {...base,financial:f,returns:[...b,...d.events],customReturnHistory:d.history,reads:base.reads+reads};
 }
 return {load};
}
module.exports={makeReturnReport,applyReturns};

},
"m13":function(module,exports,require){
'use strict';
const P=require('../../../custom-order-v3435/files/pos-core.js'),V=require('../../../custom-order-v3435/files/ledger-validation.js'),{makeReturnReport}=require('./return-report-pilot.cjs');
function makeManagerRangeReader({db,api,inventorySession}){
 const {collection,query,where,orderBy,getDocsFromServer}=api,finance=makeReturnReport({db,api});
 const map=r=>r.docs.map(x=>({id:x.id,...x.data()}));
 async function list(path,...q){return map(await getDocsFromServer(q.length?query(collection(db,...path),...q):collection(db,...path)))}
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 async function operations(range){
  const [workers,suppliers]=await Promise.all([list(['workerRecords']),list(['supplierRecords'])]);
  const ws=[];for(const w of workers){const a=await list(['workerRecords',w.id,'attendance'],where('date','>=',range.from),where('date','<=',range.to),orderBy('date'));ws.push({id:w.id,name:w.name,role:w.role,attendance:Object.fromEntries(a.map(x=>[x.date,x.status])),attendanceRevisions:Object.fromEntries(a.map(x=>[x.date,x.revision]))})}
  return {workers:ws,suppliers:suppliers.map(({id,name,phone,revision})=>({id,name,phone,revision}))};
 }
 async function load(range,today){
  const [f,a,ops]=await Promise.all([finance.load(range,today),inventorySession.read(),operations(range)]);
  const [b,ops2]=await Promise.all([inventorySession.read(),operations(range)]);
  if(stable(a)!==stable(b)||stable(ops)!==stable(ops2))throw Error('Records changed during refresh; retry');
  const stocks=b.filter(r=>r.status==='active').map(s=>({id:s.id,sku:s.sku,name:s.name,category:s.category,qty:s.onHand-s.reserved,salePrice:s.salePrice,cogs:s.unitCogs,...(s.photoId?{photoId:s.photoId}:{}),hasSales:s.soldEver,revision:s.revision}));
  const idx=new Map(stocks.map((s,i)=>[s.id,i]));
  const sales=f.sales.map(s=>({...s,items:s.items.map(l=>({...l,stockIndex:l.stockRecordId==null?null:idx.get(l.stockRecordId)??null}))}));
  const out=(r,k)=>({id:r.id,revision:r.revision,title:r.title,date:r.date,amount:r.amount,paymentType:r.paymentType,...(k==='expenses'?{category:r.category}:{supplier:r.supplier})});
  const ledger={stocks,sales,preorders:f.preorders,customOrders:f.orders,expenses:f.expenses.map(r=>out(r,'expenses')),purchases:f.purchases.map(r=>out(r,'purchases')),...ops,approvals:[]};
  V.assertOrdinaryLedger(ledger);
  const gm=P.snapshot(ledger,'gm',range); // existing as-of row and report definitions
  return {ledger,financial:{...f.financial,stockCostMissing:gm.finance.stockCostMissing},scoped:true,returns:f.returns,customReturnHistory:f.customReturnHistory};
 }
 return {load};
}
module.exports={makeManagerRangeReader};

},
"m14":function(module,exports,require){
'use strict';
// One confirmed inventory subscription per authorized manager session. A
// monotonic version on every catalogue/reserve/settle write prevents a delayed
// listener snapshot from overriding a newer direct server fetch. No images.
function makeInventorySession({db,api,timeoutMs=30000}){
 const {collection,doc,subscribeCollection,getDoc}=api;
 if(typeof subscribeCollection!=='function')throw Error('Inventory subscription unavailable');
 let cache=new Map(),observedIds=new Set(),ready=false,closed=false,stop=null,error=null,waiters=[];
 const version=r=>r.readVersion??0;
 function merge(row){
  if(!row?.id||!Number.isSafeInteger(version(row))||version(row)<0)throw Error('Invalid stock read version');
  const old=cache.get(row.id);
  if(!old||version(row)>version(old))cache.set(row.id,row);
  else if(version(row)===version(old)){
   // A same-version differing record can mean a legacy or invalid writer.
   const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
   if(stable(row)!==stable(old))throw Error('Stock version mismatch; re-open session');
  }
 }
 const flush=()=>{for(const w of waiters.splice(0)){clearTimeout(w.timer);error?w.reject(error):w.resolve()}};
 function start(){
  if(stop||closed)return;
  stop=subscribeCollection(collection(db,'basketInventory'),s=>{
   if(closed)return;
   if(s.fromCache||s.pending){ready=false;return}
   try{
    const {rows}=s;
    // Initial snapshot establishes all rows; canonical records are never
    // hard-deleted; archived records remain. Unexpected omission is a
    // security/integrity concern rather than a silent stock disappearance.
    const observed=new Set(rows.map(r=>r.id));for(const id of observedIds)if(!observed.has(id)&&!s.initial)throw Error('Stock snapshot omitted an existing record');
    for(const r of rows)merge(r);observedIds=observed;ready=true;error=null;flush();
   }catch(e){ready=false;error=e;flush()}
  },e=>{ready=false;error=e;flush()});
 }
 async function read(){
  if(closed)throw Error('Inventory session closed');start();
  if(!ready){if(error)throw error;await new Promise((resolve,reject)=>{const entry={resolve,reject};entry.timer=setTimeout(()=>{waiters=waiters.filter(w=>w!==entry);reject(Error('No confirmed server inventory snapshot; reconnect'))},timeoutMs);waiters.push(entry)})}
  if(!ready||closed)throw Error('Inventory is not currently confirmed');
  return Array.from(cache.values()).sort((a,b)=>a.id.localeCompare(b.id)).map(x=>({...x}));
 }
 async function refreshIds(ids){
  await read();
  const distinct=[...new Set(ids.filter(Boolean))];
  for(const id of distinct){const s=await getDoc(doc(db,'basketInventory',id));if(!s.exists())throw Error('Committed stock record missing');merge({id:s.id,...s.data()});}
 }
 function close(){closed=true;ready=false;error=Error('Inventory session ended');stop?.();stop=null;cache.clear();observedIds.clear();flush()}
 return {read,refreshIds,close};
}
module.exports={makeInventorySession};

},
"m15":function(module,exports,require){
'use strict';
// Bounded inventory reads. No photo payloads fetched by a stock list/search.
// Exact manager SKU lookup uses the case-insensitive canonical SKU index.
function makeCatalogReader({db,api,role}){
 const {doc,collection,getDoc,getDocsFromServer,query,where,orderBy,limit,startAfter}=api;
 const staff=role==='staff';if(!staff&&!['admin','gm'].includes(role))throw Error('Role required');
 const coll=staff?'publicStock':'basketInventory',skuField=staff?'sku':'skuKey';
 const map=docs=>docs.map(x=>({id:x.id,...x.data()}));
 const pick=(r,ks)=>Object.fromEntries(ks.filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]]));
 const shape=r=>staff?pick(r,['id','sku','name','category','qty','salePrice','photoId','hasSales']):{id:r.id,sku:r.sku,name:r.name,category:r.category,qty:r.onHand-r.reserved,salePrice:r.salePrice,cogs:r.unitCogs,photoId:r.photoId,hasSales:r.soldEver,revision:r.revision};
 const token=(r,field)=>field==='name'?[r.name,r[skuField]]:[r[skuField]];
 function upper(s){const a=Array.from(s);for(let i=a.length-1;i>=0;i--){const v=a[i].codePointAt(0);if(v<0x10ffff){a[i]=String.fromCodePoint(v+1);return a.slice(0,i+1).join('')}}throw Error('Invalid search text')}
 async function page({size=50,field='sku',prefix='',cursor=null}={}){
  if(!Number.isInteger(size)||size<1||size>100||!['sku','name'].includes(field)||typeof prefix!=='string'||prefix.length>100)throw Error('Invalid inventory search');
  const f=field==='sku'?skuField:'name',p=!staff&&field==='sku'?prefix.trim().toLowerCase():prefix.trim(),opts=[where('status','==','active')];
  if(p)opts.push(where(f,'>=',p),where(f,'<',upper(p)));
  opts.push(orderBy(f));if(field==='name')opts.push(orderBy(skuField));
  if(cursor!==null){if(!Array.isArray(cursor)||cursor.length!==(field==='name'?2:1)||cursor.some(v=>typeof v!=='string'))throw Error('Invalid cursor');opts.push(startAfter(...cursor))}
  opts.push(limit(size+1));
  const rows=map((await getDocsFromServer(query(collection(db,coll),...opts))).docs),shown=rows.slice(0,size);
  return {rows:shown.map(shape),next:rows.length>size?token(shown.at(-1),field):null,reads:Math.max(1,rows.length)};
 }
 async function exactSku(sku){
  if(typeof sku!=='string'||!sku.trim()||sku.length>80)throw Error('Invalid SKU');
  if(staff){const rs=map((await getDocsFromServer(query(collection(db,coll),where('status','==','active'),where('sku','==',sku.trim()),limit(2)))).docs);if(rs.length>1)throw Error('SKU collision');return rs.length?shape(rs[0]):null}
  const key=sku.trim().toLowerCase();if(key.includes('/')||['.','..'].includes(key)||/^__.*__$/.test(key))throw Error('Invalid SKU');
  const claim=await getDoc(doc(db,'stockSkuKeys',key));if(!claim.exists())return null;
  const snap=await getDoc(doc(db,coll,claim.data().stockId));if(!snap.exists())throw Error('SKU index points to missing stock');
  const r={id:snap.id,...snap.data()};return r.status==='active'&&r.skuKey===key?shape(r):null;
 }
 return {page,exactSku};
}
module.exports={makeCatalogReader};

},
"m16":function(module,exports,require){
/* Date-specific opening cash reconciliation. Admin and GM only; distinct from the ledger. */
'use strict';
(() => {
 const COLLECTION='sanmaw_opening_cash', MAX=1e12, MAX_REVISION=101;
 const roles=['admin','gm'];
 const money=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=MAX;
 const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d.slice(0,4)!=='0000'&&
    Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Yangon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const fmt=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:6})+' Ks';
 const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
 // Accept a real Firestore Timestamp only. Isolated fixtures may use an object
 // that implements the same API. Keep nanoseconds for exact backup comparisons.
 const time=t=>{
   if(!t||typeof t.toDate!=='function'||!Number.isSafeInteger(t.seconds)||!Number.isInteger(t.nanoseconds)||t.nanoseconds<0||t.nanoseconds>=1e9)throw Error('Invalid opening cash timestamp.');
   const iso=t.toDate().toISOString();
   return {seconds:t.seconds,nanoseconds:t.nanoseconds,iso};
 };
 const validHistory=(h)=>exact(h,['amount','at','role'])&&money(h.amount)&&roles.includes(h.role);
 function normalized(row,dateId){
   if(!exact(row,['date','amount','revision','updatedAt','updatedByRole','history'])||!validDate(dateId)||row.date!==dateId||
      !money(row.amount)||!Number.isInteger(row.revision)||row.revision<1||row.revision>MAX_REVISION||
      !roles.includes(row.updatedByRole)||!Array.isArray(row.history)||row.history.length!==row.revision-1||
      !row.history.every(validHistory))throw Error('Invalid opening cash record. Contact Admin.');
   return {date:row.date,amount:row.amount,revision:row.revision,updatedAt:time(row.updatedAt),updatedByRole:row.updatedByRole,
       history:row.history.map(h=>({amount:h.amount,at:time(h.at),role:h.role}))};
 }
 const stampEqual=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 function canonical(snapshot,dateId){
   if(!snapshot.exists)return {raw:null,safe:null};
   const raw=snapshot.data();return {raw,safe:normalized(raw,dateId)};
 }
 async function getAll(store){
   // Daily rows are small and separate; all rows, not selected-period only.
   const snapshot=await store.collection(COLLECTION).get({source:'server'});
   if(!snapshot||!Array.isArray(snapshot.docs))throw Error('Unable to verify opening cash backup.');
   return snapshot.docs.map(d=>normalized(d.data(),d.id)).sort((a,b)=>a.date.localeCompare(b.date));
 }
 function makeController({root,store,serverTime,viewer,todayFn=today}){
   if(!root)throw Error('Opening cash panel missing.');
   const get=k=>root.querySelector('[data-cash-'+k+']');
   const amount=get('amount'), save=get('save'), reload=get('reload'), day=get('date'), status=get('status'),
         opening=get('confirmed'), net=get('net'), expected=get('expected'), detail=get('detail'), history=get('history');
   let seq=0, selected=null, cashNet=null, seen=undefined, loaded=false, busy=false, reading=false, dirty=false, session=null;
   const roleNow=()=>viewer()?.role;
   const sessionNow=()=>viewer()?.key;
   const valid=()=>selected&&validDate(selected)&&selected<=todayFn()&&roles.includes(roleNow())&&session===sessionNow();
   const current=(key,token)=>key===sessionNow()&&key===session&&token===seq&&valid();
   function lock(){
      const enabled=valid()&&loaded&&!busy;
      amount.disabled=!enabled;
      reload.disabled=!valid()||busy;
      save.disabled=!enabled||!dirty||amount.value.trim()===''||!money(Number(amount.value))||
        (seen?.revision>=MAX_REVISION);
   }
   function draw(){
      day.textContent=selected?selected+' · MMT':'Select Daily (one date)';
      net.textContent=cashNet===null?'Unknown':fmt(cashNet);
      opening.textContent=loaded&&seen?fmt(seen.amount):'Unknown';
      expected.textContent=loaded&&seen&&cashNet!==null?fmt(seen.amount+cashNet):'Unknown';
      history.replaceChildren();detail.hidden=!(loaded&&seen);
      if(loaded&&seen){
         const rows=[{amount:seen.amount,at:seen.updatedAt,role:seen.updatedByRole},...seen.history.slice().reverse()];
         for(const row of rows){
           const li=document.createElement('li');
           const local=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Yangon',dateStyle:'medium',timeStyle:'short'}).format(new Date(row.at.iso));
           li.textContent=fmt(row.amount)+' · '+row.role.toUpperCase()+' · '+local+' MMT';
           history.appendChild(li);
         }
      }
      lock();
   }
   function reset(){
      ++seq;selected=null;session=null;cashNet=null;seen=undefined;loaded=false;busy=false;reading=false;dirty=false;
      amount.value='';status.textContent='Select one business date. No amount is assumed.';draw();
   }
   async function load(){
      if(!valid())return;
      const token=++seq,key=session,date=selected;busy=true;reading=true;loaded=false;dirty=false;seen=undefined;amount.value='';
      status.textContent='Checking saved opening cash…';draw();
      try{
         const result=canonical(await store().doc(COLLECTION+'/'+date).get({source:'server'}),date);
         if(!current(key,token))return;seen=result.safe;loaded=true;
         amount.value=seen?String(seen.amount):'';
         status.textContent=seen?'Confirmed opening cash. Change only to correct it.':'Not recorded. Enter counted opening cash (0 is valid) and save.';
      }catch(err){
         if(!current(key,token))return;loaded=false;seen=undefined;amount.value='';
         status.textContent='Unable to verify opening cash. Reload before saving.';
      }finally{
         if(current(key,token)){busy=false;reading=false;draw();}
      }
   }
   function setDate(date,netAmount,{force=false}={}){
      const key=sessionNow(),chosen=validDate(date)&&date<=todayFn()&&roles.includes(roleNow())?date:null;
      const updatedNet=typeof netAmount==='number'&&Number.isFinite(netAmount)?netAmount:null;
      if(!chosen){
         reset();status.textContent=validDate(date)&&date>todayFn()?'Future date: opening cash cannot be recorded.':'Select Daily (one date) to reconcile physical cash.';
         // Display cash-method movement for the selected report range, while expected remains unknown.
         cashNet=updatedNet;draw();return Promise.resolve();
      }
      if(selected!==chosen||session!==key){
         reset();selected=chosen;session=key;cashNet=updatedNet;
         return load();
      }
      cashNet=updatedNet;draw();
      if(force&&!dirty&&(!busy||reading))return load();
      return Promise.resolve();
   }
   amount.addEventListener('input',()=>{
      if(!valid()||!loaded||busy)return;dirty=true;
      status.textContent=amount.value.trim()===''?'Enter the actual counted cash (0 is valid).':'Not saved yet. Expected cash uses the last confirmed amount.';
      lock();
   });
   reload.addEventListener('click',()=>{if(!busy)load();});
   save.addEventListener('click',async()=>{
      if(!valid()||!loaded||busy||!dirty||amount.value.trim()===''||!money(Number(amount.value)))return;
      const newAmount=Number(amount.value),token=seq,key=session,date=selected,previous=seen,role=roleNow();
      if(previous&&newAmount===previous.amount){dirty=false;status.textContent='Already confirmed. No duplicate was created.';draw();return;}
      if(previous?.revision>=MAX_REVISION){status.textContent='Correction limit reached. Contact Admin.';return;}
      busy=true;reading=false;status.textContent='Saving confirmed opening cash…';draw();
      try{
         const ref=store().doc(COLLECTION+'/'+date);
         await store().runTransaction(async tx=>{
            if(!current(key,token)||role!==roleNow())throw Error('Session or date changed. Reopen.');
            const existing=canonical(await tx.get(ref),date);
            if(!current(key,token)||role!==roleNow())throw Error('Session or date changed. Reopen.');
            if(!stampEqual(existing.safe,previous))throw Error('Opening cash changed. Reload first.');
            const prior=existing.raw;
            const h=prior?[...prior.history,{amount:prior.amount,at:prior.updatedAt,role:prior.updatedByRole}]:[];
            tx.set(ref,{date,amount:newAmount,revision:(prior?.revision||0)+1,updatedAt:serverTime(),updatedByRole:role,history:h});
         });
         if(!current(key,token))return;
         const verified=canonical(await ref.get({source:'server'}),date).safe;
         if(!current(key,token))return;
         if(!verified||verified.revision!==(previous?.revision||0)+1||verified.amount!==newAmount||verified.updatedByRole!==role)throw Error('Unable to verify saved opening cash. Reload first.');
         seen=verified;loaded=true;dirty=false;amount.value=String(verified.amount);status.textContent='Opening cash saved and confirmed.';
      }catch(err){
         if(!current(key,token))return;loaded=false;seen=undefined;dirty=false;amount.value='';
         status.textContent=String(err.message||'Save not confirmed.')+' Reload to verify before retrying.';
      }finally{
         if(current(key,token)){busy=false;draw();}
      }
   });
   reset();
   return {setDate,reset,reload:load};
 }
 const api={makeController,getAll,normalized,validDate,money};
 if(typeof module==='object'&&module.exports)module.exports=api;else window.SanMawOpeningCash=api;
})();

},
"m17":function(module,exports,require){
'use strict';
const {publicCustom,publicCustomReceipt}=require('./public-ops.cjs');
// Staged independent custom order header, immutable action events and receipts.
// Uses the actual old report semantics (quote is not sale, posted stage is sale).
const old=require('../custom-order-v3435/files/custom-orders.js');
function makeCustomService({db,api,actorUid,role}){
 if(!['admin','gm'].includes(role))throw Error('Manager access required');
 const {doc,runTransaction,serverTimestamp}=api;
 const head=id=>doc(db,'customOrderRecords',id),act=id=>doc(db,'customOrderActions',id),rec=id=>doc(db,'customOrderReceipts',id);
 const id=x=>{if(typeof x!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(x))throw Error('Invalid ID');return x};
 const day=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid date');return x};
 const amount=x=>{if(!Number.isSafeInteger(x)||x<=0||x>1e12)throw Error('Invalid amount');return x};
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const same=(a,b)=>stable(a)===stable(b);
 const quoteKeys=['custName','custPhone','custAddress','itemName','specification','qty','unitPrice','total','fulfillment','promisedDate'];
 const quote=(input,quoteDate)=>{
  // Reuse exactly the existing business validation for quoted data.
  const base={customOrders:[],customOrderIds:[],customSaleWitnesses:[],customDeliveryWitnesses:[],sales:[],preorders:[],lastCustomNumericId:old.RESERVED_ID};
  const q=old.transition(base,role,'create',{...input,date:quoteDate},quoteDate,'quote-validation','order-validation',0).order;
  return Object.fromEntries(quoteKeys.map(k=>[k,q[k]]));
 };
 async function transition(orderId,actionId,action,input,expectedRevision){
  id(orderId);id(actionId);const date=day(input.date);
  return runTransaction(db,async tx=>{
   const h=head(orderId),a=act(actionId),hs=await tx.get(h),as=await tx.get(a),before=hs.exists()?hs.data():null;
   let payload;
   if(action==='create'||action==='edit')payload=quote(input,action==='create'?date:before?.quoteDate??date);
   else if(action==='pay'){const d=amount(input.amount);if(!old.methods.includes(input.paymentType))throw Error('Invalid method');payload={amount:d,paymentType:input.paymentType};}
   else if(action==='post')payload={unitCost:amount(input.unitCost)};else if(['confirm','production','ready','cancel'].includes(action))payload={};else throw Error('Invalid action');
   if(as.exists()){const prior=as.data();if(prior.orderId!==orderId||prior.action!==action||prior.date!==date||prior.revision!==expectedRevision+1||!same(prior.payload,payload))throw Error('Action ID already used');return {already:true};}
   let next;
   if(action==='create'){
    if(before||expectedRevision!==0)throw Error('Order ID already used');
    next={id:orderId,revision:1,lastActionId:actionId,stage:'quotation',quoteDate:date,statusDate:date,confirmedDate:'',postedDate:'',...payload,paid:0,paymentCount:0,lastPaymentId:'',lastPaymentDate:'',advanceCount:0,unitCost:0,createdAt:serverTimestamp()};
   }else{
    if(!before||before.revision!==expectedRevision||before.stage==='cancelled')throw Error('Order changed; refresh');
    next={...before,revision:before.revision+1,lastActionId:actionId};
    if(action==='edit'){
     if(before.stage!=='quotation'||before.paid!==0||date<before.statusDate)throw Error('Quotation locked');
     Object.assign(next,payload,{statusDate:date});
    }else if(['confirm','production','ready','cancel'].includes(action)){
     const stages={confirm:['quotation','confirmed'],production:['confirmed','production'],ready:['production','ready']};
     if(date<before.statusDate)throw Error('Invalid status date');
     if(action==='cancel'){if(before.stage==='posted'||before.paid!==0)throw Error('Order cannot be cancelled');next.stage='cancelled';}
     else {if(before.stage!==stages[action][0])throw Error('Invalid order transition');next.stage=stages[action][1];if(action==='confirm')next.confirmedDate=date;}
     next.statusDate=date;
    }else if(action==='pay'){
     if(!['confirmed','production','ready','posted'].includes(before.stage)||date<before.confirmedDate||before.lastPaymentDate&&date<before.lastPaymentDate||before.stage==='posted'&&date<before.postedDate||before.paid+payload.amount>before.total)throw Error('Invalid payment');
     const pr=rec(actionId),ps=await tx.get(pr);if(ps.exists())throw Error('Receipt already exists');
     next.paid+=payload.amount;next.paymentCount++;next.lastPaymentId=actionId;next.lastPaymentDate=date;
     const v={orderId,date,amount:payload.amount,paymentType:payload.paymentType,sequence:next.paymentCount,actorUid,createdAt:serverTimestamp()};tx.set(pr,v);tx.set(doc(db,'publicCustomSales',orderId,'receipts',actionId),publicCustomReceipt(v));
    }else if(action==='post'){
     if(before.stage!=='ready'||date<before.statusDate||before.lastPaymentDate&&date<before.lastPaymentDate||payload.unitCost*before.qty>1e12)throw Error('Handover not ready');
     Object.assign(next,{stage:'posted',postedDate:date,statusDate:date,advanceCount:before.paymentCount,unitCost:payload.unitCost});
    }
   }
   tx.set(h,next);if(next.stage==='posted')tx.set(doc(db,'publicCustomSales',orderId),publicCustom(next));tx.set(a,{orderId,action,date,payload,revision:next.revision,actorUid,createdAt:serverTimestamp()});return {already:false,order:next};
  });
 }
 return {transition};
}
function projectCustom({header,actions,receipts}){
 const sorted=[...actions].sort((a,b)=>a.revision-b.revision),rs=[...receipts].sort((a,b)=>a.sequence-b.sequence);
 const need=(x,msg)=>{if(!x)throw Error(msg)};
 need(sorted.length===header.revision&&new Set(sorted.map(a=>a.id)).size===sorted.length&&sorted.every((a,i)=>a.orderId===header.id&&a.revision===i+1)&&sorted.at(-1)?.id===header.lastActionId,'Custom order history mismatch');
 need(rs.length===header.paymentCount&&new Set(rs.map(r=>r.id)).size===rs.length&&rs.every((r,i)=>r.orderId===header.id&&r.sequence===i+1&&sorted.some(a=>a.id===r.id&&a.action==='pay'&&a.date===r.date&&a.payload.amount===r.amount&&a.payload.paymentType===r.paymentType))&&rs.reduce((n,r)=>n+r.amount,0)===header.paid&&header.paid<=header.total&&(!rs.length||rs.at(-1).id===header.lastPaymentId),'Custom receipts mismatch');
 const order={...header,history:sorted.map(a=>({action:a.action,date:a.date,actionId:a.id})),actionIds:sorted.map(a=>a.id),receipts:rs.map(r=>({date:r.date,amount:r.amount,paymentType:r.paymentType,receiptId:r.id})),saleId:header.stage==='posted'?'custom-sale-'+header.id:0,deliveryId:header.stage==='posted'&&header.fulfillment==='delivery'?'custom-delivery-'+header.id:0};
 const sale=order.stage==='posted'?old.saleFrom(order):null,delivery=order.deliveryId?old.deliveryFrom(order):null;
 return {order,sale,delivery};
}
module.exports={makeCustomService,projectCustom};

},
"m18":function(module,exports,require){
'use strict';
// Read-side bridge for the staged independent collection schema. Raw manager
// records are never sent to Staff. A trusted writer/public projection is still
// required before staff can use a live independent-record app.
const {projectStandalone}=require('./standalone-delivery.cjs');
const Opening=require('../custom-order-v3435/files/opening-cash.js');
const P=require('../custom-order-v3435/files/pos-core.js'),V=require('../custom-order-v3435/files/ledger-validation.js'),G=require('./grouped-report-adapter.cjs'),C=require('./custom-record-client.cjs');
function unique(rows,kind){const ids=new Set();for(const r of rows){if(!r.id||ids.has(r.id))throw Error('Duplicate '+kind);ids.add(r.id)}return ids}
function projectRecords(raw,range,today){
 const stocks=raw.inventory.filter(s=>s.status==='active').map(s=>({id:s.id,sku:s.sku,name:s.name,category:s.category,qty:s.onHand-s.reserved,salePrice:s.salePrice,cogs:s.unitCogs,...(s.photoId?{photoId:s.photoId}:{}),hasSales:s.soldEver,revision:s.revision}));
 const stockIndex=new Map(stocks.map((s,i)=>[s.id,i]));
 unique(stocks,'stock');unique(raw.baskets,'basket');unique(raw.orders.map(x=>({id:x.header.id})),'custom order');unique(raw.expenses,'expense');unique(raw.purchases,'purchase');
 const sales=[],preorders=[],customOrders=[];
 for(const b of raw.baskets){const v=G.project(b);if(!v)continue;v.sale.items.forEach(x=>{if(x.stockRecordId===null){x.stockIndex=null;return;}const idx=stockIndex.get(x.stockRecordId);if(idx===undefined)throw Error('Posted sale lacks stable stock');x.stockIndex=idx});sales.push(v.sale);if(v.delivery)preorders.push(v.delivery);}
 for(const o of raw.orders){const v=C.projectCustom(o);customOrders.push(v.order);if(v.sale)sales.push(v.sale);if(v.delivery)preorders.push(v.delivery);}
 for(const r of (raw.standalone??[]).filter(r=>r.status==='active'))preorders.push(projectStandalone(r.id,r));
 const row=(r,kind)=>({id:r.id,revision:r.revision,title:r.title,date:r.date,amount:r.amount,paymentType:r.paymentType,...(kind==='expenses'?{category:r.category}:{supplier:r.supplier})});
 const ledger={stocks,sales,preorders,customOrders,expenses:raw.expenses.filter(r=>r.status==='active').map(r=>row(r,'expenses')),purchases:raw.purchases.filter(r=>r.status==='active').map(r=>row(r,'purchases')),workers:raw.workers??[],suppliers:raw.suppliers??[],approvals:raw.approvals??[]};
 V.assertOrdinaryLedger(ledger);
 const financial=P.financial(ledger.sales,ledger.expenses,ledger.purchases,ledger.preorders,range,ledger.customOrders);
 const staff=P.staffView(ledger,today);V.assertStaffProjection(staff);
 return {ledger,financial,staff,openingCash:raw.openingCash??[],scheduledCustomDeliveries:customOrders.filter(o=>o.fulfillment==='delivery'&&['confirmed','production','ready'].includes(o.stage))};
}
function makeReader({db,api,inventorySession=null}){
 const {collection,getDocsFromServer}=api;
 // Double-read and compare content so a mixed snapshot is not silently accepted.
 // This is conservative detection for the small shop, not a globally atomic
 // cross-collection snapshot. A cutover must still use a quiet write barrier.
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 async function list(...path){const r=await getDocsFromServer(collection(db,...path));return r.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id))}
 async function readOnce(){
  const [inventory,heads,receipts,deliveries,orders,actions,orderReceipts,expenses,purchases,workers,suppliers,cash,standalone]=await Promise.all(['basketInventory','basketDrafts','basketReceipts','basketDeliveries','customOrderRecords','customOrderActions','customOrderReceipts','expenses','purchases','workerRecords','supplierRecords','sanmaw_opening_cash','standaloneDeliveries'].map(x=>x==='basketInventory'&&inventorySession?inventorySession.read():list(x)));
  const baskets=[];
  for(const h of heads){const groups=await list('basketDrafts',h.id,'groups');baskets.push({id:h.id,header:h,groups:Object.fromEntries(groups.map(g=>[g.id,g])),receipts:receipts.filter(r=>r.draftId===h.id),deliveryRecord:deliveries.find(d=>d.saleId===h.id)??null});}
  if(receipts.some(r=>!heads.some(h=>h.id===r.draftId))||deliveries.some(r=>!heads.some(h=>h.id===r.saleId))||actions.some(a=>!orders.some(o=>o.id===a.orderId))||orderReceipts.some(r=>!orders.some(o=>o.id===r.orderId)))throw Error('Orphan record detected');
  const staffWorkers=[];for(const w of workers){const a=await list('workerRecords',w.id,'attendance');staffWorkers.push({id:w.id,name:w.name,role:w.role,attendance:Object.fromEntries(a.map(x=>[x.date,x.status])),attendanceRevisions:Object.fromEntries(a.map(x=>[x.date,x.revision]))})}
  const openingCash=cash.map(({id,...data})=>Opening.normalized(data,id));
  return {inventory,baskets,standalone,workers:staffWorkers,suppliers:suppliers.map(({id,name,phone,revision})=>({id,name,phone,revision})),openingCash,orders:orders.map(header=>({header,actions:actions.filter(a=>a.orderId===header.id),receipts:orderReceipts.filter(r=>r.orderId===header.id)})),expenses,purchases};
 }
 async function readVerified(){const a=await readOnce(),b=await readOnce();if(stable(a)!==stable(b))throw Error('Records changed during report; refresh after save');return b}
 return {readOnce,readVerified,projectRecords};
}
module.exports={makeReader,projectRecords};

},
"m19":function(module,exports,require){
'use strict';
// Exact allow-listed projection; no cost or private accounting metadata.
function publicStock(s){return {sku:s.sku,name:s.name,category:s.category,qty:s.onHand-s.reserved,salePrice:s.salePrice,photoId:s.photoId||'',hasSales:s.soldEver,status:s.status}}
module.exports={publicStock};

},
"m20":function(module,exports,require){
'use strict';
function publicSale(s){return {date:s.date,total:s.total,received:s.received,remaining:s.remaining,paymentCount:s.paymentCount,initialPaymentId:s.initialPaymentId,lastPaymentDate:s.lastPaymentDate,saleMeta:s.saleMeta,groupKeys:Object.keys(s.plan).filter(g=>s.plan[g].length).sort()}}
function publicGroup(g){return {lines:g.itemIds.map(id=>{const l=g.items[id];return {itemName:l.itemName,sku:l.sku,qty:l.qty,unitPrice:l.unitPrice}})}}
function publicReceipt(r){return {amount:r.amount,paymentType:r.method,date:r.date}}
function publicDelivery(d){return {saleId:d.saleId,status:d.status,dueDate:d.dueDate,completedDate:d.completedDate??''}}
module.exports={publicSale,publicGroup,publicReceipt,publicDelivery};

},
"m21":function(module,exports,require){
'use strict';
const {publicStock}=require('./public-stock.cjs');
const {publicSale,publicGroup,publicReceipt,publicDelivery}=require('./public-sale.cjs');
// Staged Firestore transaction service: receives an isolated SDK instance.
// This is not wired to the live POS or an auth provider.
function createGroupedService({db,api,actorUid,role}){
 if(!['admin','gm'].includes(role))throw Error('Manager access required');
 const {doc,runTransaction,serverTimestamp,getDoc}=api;
 const draft=id=>doc(db,'basketDrafts',id),group=(id,g)=>doc(db,'basketDrafts',id,'groups',g),stock=k=>doc(db,'basketInventory',k),receipt=k=>doc(db,'basketReceipts',k),delivery=k=>doc(db,'basketDeliveries',k);
 const money=(n,min=0)=>{if(!Number.isSafeInteger(n)||n<min||n>1e12)throw Error('Invalid amount');return n;};
 const validId=id=>{if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error('Invalid identifier');return id;};
 const date=d=>{if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||Number.isNaN(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)throw Error('Invalid date');return d;};
 const read=(x,label)=>{if(!x.exists())throw Error('Missing '+label);return x.data()};
 const groupKeys=p=>Object.keys(p).filter(g=>p[g].length).sort();
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const same=(a,b)=>stable(a)===stable(b);
 const payment=(p,minimum=1)=>{validId(p.id);money(p.amount,minimum);date(p.date);if(!['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'].includes(p.method))throw Error('Invalid method');return p};
 function prepare(lines){
  if(!Array.isArray(lines)||!lines.length||lines.length>(role==='admin'?30:10))throw Error('Invalid SKU count');
  const ids=lines.map(l=>{validId(l.stockId);money(l.qty,1);money(l.unitPrice,1);if(l.manual===true&&(role!=='admin'||typeof l.itemName!=='string'||!l.itemName.trim()||l.itemName.length>250||/[<>\x00-\x1f]/.test(l.itemName)))throw Error('Manual sale line requires Admin and item name');return l.stockId;});if(role!=='admin'&&new Set(ids).size!==ids.length)throw Error('Duplicate SKU');
  const clean=lines.map(({stockId,qty,unitPrice,manual,itemName})=>({stockId,qty,unitPrice,...(manual===true?{manual:true,itemName:itemName.trim()}:{})}));
  // Keep deterministic existing layout when all IDs are distinct. A repeated
  // SKU at a different unit price gets its own group, preserving exact price.
  if(new Set(ids).size===ids.length)return Object.fromEntries(Array.from({length:Math.ceil(clean.length/5)},(_,i)=>['g'+i,clean.slice(i*5,i*5+5)]));
  const groups=Array.from({length:6},()=>[]),byStock=new Map();
  for(const l of clean){if(!byStock.has(l.stockId))byStock.set(l.stockId,[]);byStock.get(l.stockId).push(l);}
  for(const list of [...byStock.values()].sort((a,b)=>b.length-a.length)){
    if(list.length>6)throw Error('At most 6 different price lines for one SKU; combine identical unit prices');
    for(const l of list){const group=groups.filter(g=>g.length<5&&!g.some(x=>x.stockId===l.stockId)).sort((a,b)=>a.length-b.length)[0];if(!group)throw Error('Sale contains too many separate price lines');group.push(l);}
  }
  return Object.fromEntries(groups.filter(g=>g.length).map((g,i)=>['g'+i,g]));
 }
 function metadata(m,d){
  if(!m||!['Full Paid','Deposit + COD'].includes(m.paymentStatus)||!['pickup','delivery'].includes(m.fulfillment))throw Error('Invalid fulfillment');
  const out={customer:m.customer??'',phone:m.phone??'',address:m.address??'',fulfillment:m.fulfillment,dueDate:m.dueDate??'',paymentStatus:m.paymentStatus};
  for(const [k,max] of [['customer',250],['phone',80],['address',250]])if(typeof out[k]!=='string'||out[k].length>max||/[<>\x00-\x1f]/.test(out[k]))throw Error('Invalid customer fields');
  if(out.fulfillment==='pickup'){if(out.dueDate||out.paymentStatus!=='Full Paid')throw Error('Invalid pickup');}
  else if(!out.customer.trim()||!out.phone.trim()||!out.address.trim()||date(out.dueDate)<d)throw Error('Delivery details required');
  return out;
 }
 async function start(id,d,lines,meta){
  validId(id);date(d);const saleMeta=metadata(meta,d),groups=prepare(lines),plan=Object.fromEntries(Object.entries(groups).map(([g,a])=>[g,a.map(l=>l.stockId)]));
  await runTransaction(db,async tx=>{const r=draft(id),snap=await tx.get(r);
    if(snap.exists()){const old=snap.data();if(old.actorUid!==actorUid||old.date!==d||!same(old.saleMeta,saleMeta)||!same(old.intent,groups)||!same(groupKeys(old.plan),groupKeys(plan))||groupKeys(plan).some(g=>!same(old.plan[g],plan[g])))throw Error('Draft ID already used');return;}
    tx.set(r,{actorUid,date:d,plan,intent:groups,saleMeta,state:'draft',createdAt:serverTimestamp()});
  });return groups;
 }
 async function reserve(id,g,lines){
  return runTransaction(db,async tx=>{
   const dr=read(await tx.get(draft(id)),'draft'),gr=group(id,g),existing=await tx.get(gr);
   if(!same(dr.intent[g],lines)||!same(dr.plan[g],lines.map(l=>l.stockId)))throw Error('Group plan mismatch');
   if(existing.exists()){const old=existing.data();if(!same(old.itemIds,dr.plan[g])||lines.some(l=>old.items[l.stockId]?.qty!==l.qty||old.items[l.stockId]?.unitPrice!==l.unitPrice))throw Error('Group retry mismatch');return {already:true};}
   if(dr.state!=='draft')throw Error('Draft not reservable');
   const refs=lines.map(l=>l.manual?null:stock(l.stockId)),snaps=await Promise.all(refs.map(r=>r?tx.get(r):null)),items={},amounts=[],costs=[];
   for(let i=0;i<lines.length;i++){const l=lines[i];if(l.manual){if(role!=='admin')throw Error('Manual sale requires Admin');items[l.stockId]={idx:i,qty:l.qty,unitPrice:l.unitPrice,unitCogs:0,itemName:l.itemName,sku:'',manual:true};amounts.push(money(l.qty*l.unitPrice));costs.push(0);continue;}const s=read(snaps[i],'stock');money(l.qty,1);money(l.unitPrice,1);money(s.unitCogs);if(s.status!=='active'||s.onHand-s.reserved<l.qty)throw Error('Insufficient available stock');items[l.stockId]={idx:i,qty:l.qty,unitPrice:l.unitPrice,unitCogs:s.unitCogs,itemName:s.name,sku:s.sku};amounts.push(money(l.qty*l.unitPrice));costs.push(money(l.qty*s.unitCogs));const next={...s,reserved:s.reserved+l.qty,readVersion:(s.readVersion??0)+1,marker:{draftId:id,groupId:g,op:'reserve'}};tx.set(refs[i],next);tx.set(doc(db,'publicStock',l.stockId),publicStock(next));}
   const groupData={actorUid,itemIds:dr.plan[g],items,amounts,costs,total:money(amounts.reduce((n,x)=>n+x,0),1),cogs:money(costs.reduce((n,x)=>n+x,0)),state:'reserved',createdAt:serverTimestamp()};tx.set(gr,groupData);tx.set(doc(db,'publicSales',id,'groups',g),publicGroup(groupData));return {already:false};
  });
 }
 async function post(id,initial=null){
  if(initial)payment(initial);
  return runTransaction(db,async tx=>{
   const dref=draft(id),d=read(await tx.get(dref),'draft'),rs=initial?await tx.get(receipt(initial.id)):null;
   if(d.state==='posted'){
    // Verify the original receipt by its immutable ID, even after later receipts.
    if(d.initialPaymentId!==(initial?.id??''))throw Error('Posted initial receipt ID differs');
    if(initial){const p=read(rs,'initial receipt');if(p.draftId!==id||p.amount!==initial.amount||p.method!==initial.method||p.date!==initial.date)throw Error('Posted receipt retry mismatch');}
    return {already:true};
   }
   if(d.state!=='draft')throw Error('Cannot post cancelled draft');
   const gs=await Promise.all(groupKeys(d.plan).map(g=>tx.get(group(id,g))));
   const rows=gs.map(x=>read(x,'reservation'));if(rows.some(x=>x.state!=='reserved'))throw Error('Reservation not ready');
   const total=money(rows.reduce((n,r)=>n+r.total,0),1),cogs=money(rows.reduce((n,r)=>n+r.cogs,0)),received=initial?.amount??0;
   if((d.saleMeta.paymentStatus==='Full Paid'?received!==total:received>=total)||initial&&(initial.date<d.date||rs.exists()))throw Error('Invalid initial receipt');
   const change={state:'posted',total,cogs,received,remaining:total-received,paymentCount:initial?1:0,lastPaymentId:initial?.id??'',initialPaymentId:initial?.id??'',lastPaymentDate:initial?.date??'',postedAt:serverTimestamp()};tx.update(dref,change);tx.set(doc(db,'publicSales',id),publicSale({...d,...change}));
   if(d.saleMeta.fulfillment==='delivery'){const v={saleId:id,status:'scheduled',dueDate:d.saleMeta.dueDate,createdAt:serverTimestamp()};tx.set(delivery(id),v);tx.set(doc(db,'publicDeliveries',id),publicDelivery(v));}
   if(initial){const v={draftId:id,amount:initial.amount,method:initial.method,date:initial.date,actorUid,createdAt:serverTimestamp()};tx.set(receipt(initial.id),v);tx.set(doc(db,'publicSales',id,'receipts',initial.id),publicReceipt(v));}
   return {already:false,total,cogs,received};
  });
 }
 async function collect(id,p){
  payment(p);return runTransaction(db,async tx=>{
   const dref=draft(id),d=read(await tx.get(dref),'draft'),r=receipt(p.id),old=await tx.get(r);
   if(old.exists()){const v=old.data();if(v.draftId!==id||v.amount!==p.amount||v.date!==p.date||v.method!==p.method)throw Error('Payment retry mismatch');return {already:true};}
   if(d.state!=='posted'||p.amount>d.remaining||p.date<d.date||d.lastPaymentDate&&p.date<d.lastPaymentDate)throw Error('Invalid receipt');
   const change={received:d.received+p.amount,remaining:d.remaining-p.amount,paymentCount:d.paymentCount+1,lastPaymentId:p.id,lastPaymentDate:p.date};tx.update(dref,change);tx.set(doc(db,'publicSales',id),publicSale({...d,...change}));
   const v={draftId:id,amount:p.amount,method:p.method,date:p.date,actorUid,createdAt:serverTimestamp()};tx.set(r,v);tx.set(doc(db,'publicSales',id,'receipts',p.id),publicReceipt(v));return {already:false};
  });
 }
 async function completeDelivery(id,day,p=null){
  date(day);if(p)payment(p);
  return runTransaction(db,async tx=>{
   const dref=draft(id),d=read(await tx.get(dref),'sale'),dr=delivery(id),row=read(await tx.get(dr),'delivery'),r=p?receipt(p.id):null,existing=r?await tx.get(r):null;
   if(row.status==='completed'){
    if(row.completedDate!==day)throw Error('Delivery already completed on a different date');
    if(p){const old=read(existing,'receipt');if(old.draftId!==id||old.amount!==p.amount||old.method!==p.method||old.date!==p.date)throw Error('Delivery payment retry mismatch');}
    return {already:true};
   }
   if(d.state!=='posted'||d.saleMeta.fulfillment!=='delivery'||row.status!=='scheduled'||day<d.date||day<d.lastPaymentDate)throw Error('Invalid delivery completion');
   if(d.remaining>0){
    if(!p||p.amount!==d.remaining||p.date!==day||existing.exists())throw Error('Outstanding balance must be collected exactly once');
    const change={received:d.total,remaining:0,paymentCount:d.paymentCount+1,lastPaymentId:p.id,lastPaymentDate:p.date};tx.update(dref,change);tx.set(doc(db,'publicSales',id),publicSale({...d,...change}));
    const v={draftId:id,amount:p.amount,method:p.method,date:p.date,actorUid,createdAt:serverTimestamp()};tx.set(r,v);tx.set(doc(db,'publicSales',id,'receipts',p.id),publicReceipt(v));
   }else if(p)throw Error('No unpaid balance on delivery');
   const update={status:'completed',completedDate:day,completedAt:serverTimestamp()};tx.update(dr,update);tx.set(doc(db,'publicDeliveries',id),publicDelivery({...row,...update}));return {already:false};
  });
 }
 async function processGroup(id,g){
  return runTransaction(db,async tx=>{
   const d=read(await tx.get(draft(id)),'draft'),gr=group(id,g),snap=await tx.get(gr);
   if(!['posted','cancelled'].includes(d.state))throw Error('Draft is pending');
   if(!snap.exists()){if(d.state==='cancelled')return {already:true};throw Error('Missing posted reservation');}
   const row=snap.data(),op=d.state==='posted'?'settle':'release',next=op==='settle'?'settled':'released';
   if(row.state===next)return {already:true};if(row.state!=='reserved')throw Error('Invalid reservation state');
   const refs=row.itemIds.map(k=>row.items[k].manual?null:stock(k)),ss=await Promise.all(refs.map(r=>r?tx.get(r):null));
   for(let i=0;i<refs.length;i++){const k=row.itemIds[i],l=row.items[k];if(l.manual)continue;const s=read(ss[i],'stock');if(s.reserved<l.qty||s.onHand<l.qty)throw Error('Stock reconciliation required');const updated={...s,reserved:s.reserved-l.qty,onHand:s.onHand-(op==='settle'?l.qty:0),soldEver:op==='settle'||s.soldEver,readVersion:(s.readVersion??0)+1,marker:{draftId:id,groupId:g,op}};tx.set(refs[i],updated);tx.set(doc(db,'publicStock',k),publicStock(updated));}
   tx.update(gr,{state:next,processedAt:serverTimestamp()});return {already:false};
  });
 }
 async function recover(id){
  const d=read(await getDoc(draft(id)),'draft');if(!['posted','cancelled'].includes(d.state))return {state:d.state,pending:true};
  for(const g of groupKeys(d.plan))await processGroup(id,g);return {state:d.state,pending:false};
 }
 async function cancel(id){
  await runTransaction(db,async tx=>{const r=draft(id),d=read(await tx.get(r),'draft');if(d.state==='cancelled')return;if(d.state!=='draft')throw Error('Posted sale requires correction');tx.update(r,{state:'cancelled'});});return recover(id);
 }
 return {start,reserve,post,collect,completeDelivery,processGroup,recover,cancel};
}
module.exports={createGroupedService};

},
"m22":function(module,exports,require){
'use strict';
const {publicStock}=require('./public-stock.cjs');
const {publicOutflow}=require('./public-ops.cjs');
// Isolated per-record stock and outflow mutation adapter. A caller supplies
// an authenticated staged Firestore SDK instance, never a service credential.
function makeCatalogService({db,api,actorUid,role}){
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const {doc,runTransaction,serverTimestamp}=api;
 const st=k=>doc(db,'basketInventory',k),audit=k=>doc(db,'stockChanges',k),claim=k=>doc(db,'stockSkuKeys',k);
 const id=k=>{if(typeof k!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(k))throw Error('Invalid ID');return k};
 const number=(n,min=0)=>{if(!Number.isSafeInteger(n)||n<min||n>1e12)throw Error('Amount requires review');return n};
 const str=(x,max,required=true)=>{if(typeof x!=='string'||x.length>max||(required&&!x.trim())||/[<>\x00-\x1f]/.test(x))throw Error('Invalid text');return x.trim()};
 const day=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid date');return x};
 const method=x=>{if(!['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'].includes(x))throw Error('Invalid payment method');return x};
 const categories=['ကျွန်း','Sofa','Blockboard','Particle board','General'];
 const snapshot=s=>Object.fromEntries(['sku','skuKey','name','category','salePrice','unitCogs','onHand','photoId','status','revision','soldEver'].map(k=>[k,s[k]]));
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const same=(a,b)=>stable(a)===stable(b);
 function fields(input){
  const sku=str(input.sku,80),skuKey=sku.toLowerCase();
  if(skuKey.includes('/')||['.','..'].includes(skuKey)||/^__.*__$/.test(skuKey))throw Error('SKU requires a safe identifier');
  const cat=input.category;if(!categories.includes(cat))throw Error('Invalid category');
  return {sku,skuKey,name:str(input.name,250),category:cat,salePrice:number(input.salePrice,1),unitCogs:number(input.cogs??input.unitCogs??0),onHand:number(input.qty??input.onHand),photoId:input.photoId?id(input.photoId):''};
 }
 async function mutate(stockId,changeId,op,input,reason,expectedRevision,photo=null){
  id(stockId);id(changeId);reason=str(reason,250);
  if(photo&&(!['create','edit'].includes(op)||typeof photo.jpeg!=='string'||photo.jpeg.length<8||photo.jpeg.length>60000||!/^[A-Za-z0-9+/]+={0,2}$/.test(photo.jpeg)||photo.id!==input.photoId))throw Error('Compress photo before saving');if(!['create','edit','restock','archive'].includes(op))throw Error('Unknown stock operation');
  return runTransaction(db,async tx=>{
   const sref=st(stockId),aref=audit(changeId),ss=await tx.get(sref),as=await tx.get(aref);
   const old=ss.exists()?ss.data():null;
   let next;
   if(as.exists()){
    const prior=as.data();
    if(prior.stockId!==stockId||prior.op!==op||prior.reason!==reason||(prior.before?.revision??0)!==expectedRevision)throw Error('Stock adjustment ID already used');
    // Retry must convey the same exact intended mutation, not a different edit.
    const predicted=op==='create'||op==='edit'?{...fields(input)}:op==='restock'?{onHand:prior.before.onHand+number(input.qty,1)}:{status:'archived'};
    if(Object.entries(predicted).some(([k,v])=>prior.after[k]!==v))throw Error('Stock adjustment retry mismatch');
    // An already accepted photo must not be replaced again on retry.
    if(photo){const ps=await tx.get(doc(db,'sanmaw_stock_photos',photo.id));if(!ps.exists()||ps.data().stockId!==stockId||ps.data().jpeg!==photo.jpeg)throw Error('Photo changed; verify before retry');}
    return {already:true,record:prior.after};
   }
   if(op==='create'){
    if(old||expectedRevision!==0)throw Error('Stock ID already used');
    next={...fields(input),status:'active',soldEver:false,revision:1,readVersion:1,reserved:0,marker:{},lastChangeId:changeId};
   }else{
    if(!old||old.revision!==expectedRevision||old.status!=='active')throw Error('Stock changed; refresh');
    if(old.reserved!==0)throw Error('Stock is reserved by a pending sale; finish or cancel it first');
    if(op==='archive'&&old.soldEver)throw Error('Sold stock cannot be deleted');
    next={...old,...(op==='edit'?fields(input):op==='restock'?{onHand:number(old.onHand+number(input.qty,1))}:{status:'archived'}),revision:old.revision+1,readVersion:(old.readVersion??0)+1,lastChangeId:changeId};
   }
   if(next.status==='active'&&next.photoId){
    const pRef=doc(db,'sanmaw_stock_photos',next.photoId),pSnap=await tx.get(pRef);
    if(pSnap.exists()&&pSnap.data().stockId!==stockId)throw Error('Photo belongs to another product');
    if(photo&&pSnap.exists())throw Error('Photo ID already exists; select a new photo');
    if(!photo&&!pSnap.exists())throw Error('Referenced photo missing');
  }
  if(next.status==='active'){
    const cref=claim(next.skuKey),cs=await tx.get(cref);
    if(!cs.exists())tx.set(cref,{stockId});
    else if(cs.data().stockId!==stockId){
      const other=await tx.get(st(cs.data().stockId));if(!other.exists()||other.data().status==='active'&&other.data().skuKey===next.skuKey)throw Error('SKU already exists');
      tx.set(cref,{stockId});
    }
   }
   if(photo)tx.set(doc(db,'sanmaw_stock_photos',photo.id),{stockId,jpeg:photo.jpeg,updatedAt:serverTimestamp()});
   tx.set(sref,next);tx.set(doc(db,'publicStock',stockId),publicStock(next));tx.set(aref,{stockId,op,before:old?snapshot(old):null,after:snapshot(next),reason,actorUid,createdAt:serverTimestamp()});return {already:false,record:snapshot(next)};
  });
 }
 function outflowFields(kind,input){
  if(!['expenses','purchases'].includes(kind))throw Error('Invalid outflow type');
  return {title:str(input.title,250),date:day(input.date),amount:number(input.amount,1),paymentType:method(input.paymentType),...(kind==='expenses'?{category:str(input.category,250)}:{supplier:str(input.supplier??'',250,false)})};
 }
 async function addOutflow(kind,recordId,input){
  id(recordId);const data=outflowFields(kind,input),ref=doc(db,kind,recordId);
  return runTransaction(db,async tx=>{const snap=await tx.get(ref);if(snap.exists()){
   const old=snap.data();if(!same(data,Object.fromEntries(Object.keys(data).map(k=>[k,old[k]]))))throw Error('Outflow ID already used');return {already:true};
  }
  const row={...data,actorUid,createdAt:serverTimestamp(),revision:1,status:'active',lastChangeId:''};tx.set(ref,row);tx.set(doc(db,'publicOutflows',kind,'rows',recordId),publicOutflow(kind,row));return {already:false};
  });
 }
 return {mutate,addOutflow};
}
module.exports={makeCatalogService};

},
"m23":function(module,exports,require){
'use strict';
const {publicOutflow}=require('./public-ops.cjs');
// Admin-only reviewed correction. It is a revision, not a second cash movement.
function makeOutflowCorrections({db,api,actorUid,role}){
 if(role!=='admin')throw Error('Admin approval required');
 const {doc,runTransaction,serverTimestamp}=api;
 const key=s=>{if(typeof s!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(s))throw Error('Invalid identifier');return s};
 const text=(s,max,required=true)=>{if(typeof s!=='string'||s.length>max||(required&&!s.trim())||/[<>\x00-\x1f]/.test(s))throw Error('Invalid text');return s.trim()};
 const day=s=>{if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw Error('Invalid date');return s};
 const clean=(kind,input)=>{
  if(!Number.isSafeInteger(input.amount)||input.amount<=0||input.amount>1e12)throw Error('Invalid amount');
  if(!['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'].includes(input.paymentType))throw Error('Invalid method');
  return {title:text(input.title,250),date:day(input.date),amount:input.amount,paymentType:input.paymentType,...(kind==='expenses'?{category:text(input.category,250)}:{supplier:text(input.supplier??'',250,false)})};
 };
 const snap=(kind,x)=>({...Object.fromEntries(['title','date','amount','paymentType',kind==='expenses'?'category':'supplier'].map(k=>[k,x[k]])),revision:x.revision??1,status:x.status??'active'});
 async function correct(kind,id,changeId,op,input,reason,expectedRevision){
  if(!['expenses','purchases'].includes(kind)||!['edit','void'].includes(op))throw Error('Unsupported correction');
  key(id);key(changeId);reason=text(reason,250);
  const ref=doc(db,kind,id),event=doc(db,'outflowChanges',changeId);
  return runTransaction(db,async tx=>{
   const r=await tx.get(ref),e=await tx.get(event);if(!r.exists())throw Error('Missing outflow');const old=r.data();
   if(e.exists()){
    const a=e.data();const changes=op==='edit'?clean(kind,input):{status:'void'};
    if(a.kind!==kind||a.recordId!==id||a.op!==op||a.reason!==reason||a.before.revision!==expectedRevision||Object.entries(changes).some(([k,v])=>a.after[k]!==v))throw Error('Correction ID already used');
    return {already:true};
   }
   if((old.revision??1)!==expectedRevision||(old.status??'active')!=='active')throw Error('Outflow changed; refresh');
   const next={...old,...(op==='edit'?clean(kind,input):{}),revision:expectedRevision+1,status:op==='void'?'void':'active',lastChangeId:changeId};
   tx.set(ref,next);tx.set(doc(db,'publicOutflows',kind,'rows',id),publicOutflow(kind,next));tx.set(event,{kind,recordId:id,op,before:snap(kind,old),after:snap(kind,next),reason,actorUid,createdAt:serverTimestamp()});return {already:false};
  });
 }
 return {correct};
}
function activeOutflows(rows){return rows.filter(r=>(r.status??'active')==='active')}
module.exports={makeOutflowCorrections,activeOutflows};

},
"m24":function(module,exports,require){
'use strict';
const {publicWorker,publicAttendance,publicSupplier}=require('./public-ops.cjs');
// Staged independent staff directory, dated attendance and supplier records.
function makeOperationsRecords({db,api,actorUid,role}){
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const {doc,runTransaction,serverTimestamp}=api;
 const key=x=>{if(typeof x!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(x))throw Error('Invalid identifier');return x};
 const text=(s,max,required=true)=>{if(typeof s!=='string'||s.length>max||(required&&!s.trim())||/[<>\x00-\x1f]/.test(s))throw Error('Invalid text');return s.trim()};
 const day=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid date');return x};
 async function createWorker(id,input){
  if(role!=='admin')throw Error('Admin required to create worker');key(id);
  const d={name:text(input.name,250),role:text(input.role??'',250,false)},ref=doc(db,'workerRecords',id);
  return runTransaction(db,async tx=>{const s=await tx.get(ref);if(s.exists()){const old=s.data();if(old.name!==d.name||old.role!==d.role)throw Error('Worker ID already used');return {already:true}}tx.set(ref,{...d,actorUid,createdAt:serverTimestamp()});tx.set(doc(db,'publicWorkers',id),publicWorker(d));return {already:false}});
 }
 async function attendance(workerId,date,status,changeId,expectedRevision){
  key(workerId);day(date);key(changeId);if(!['present','absent','leave'].includes(status))throw Error('Invalid attendance');
  return runTransaction(db,async tx=>{
   const w=doc(db,'workerRecords',workerId),r=doc(db,'workerRecords',workerId,'attendance',date),a=doc(db,'attendanceChanges',changeId);
   const ws=await tx.get(w),s=await tx.get(r),e=await tx.get(a);if(!ws.exists())throw Error('Unknown worker');
   if(e.exists()){const old=e.data();if(old.workerId!==workerId||old.date!==date||old.after!==status||old.revision!==expectedRevision+1)throw Error('Attendance ID already used');return {already:true}}
   const prev=s.exists()?s.data():null;if((prev?.revision??0)!==expectedRevision)throw Error('Attendance changed; refresh');
   if(prev&&prev.status===status)return {already:true};if(prev&&role!=='admin')throw Error('Attendance correction needs Admin review');
   tx.set(r,{workerId,date,status,revision:expectedRevision+1,lastChangeId:changeId,actorUid,updatedAt:serverTimestamp()});tx.set(doc(db,'publicWorkers',workerId,'attendance',date),publicAttendance({date,status}));
   tx.set(a,{workerId,date,before:prev?.status??null,after:status,revision:expectedRevision+1,actorUid,createdAt:serverTimestamp()});return {already:false};
  });
 }
 async function supplier(id,input){
  key(id);const d={name:text(input.name,250),phone:text(input.phone,80)};if(!/^[+0-9 ()-]+$/.test(d.phone))throw Error('Invalid phone');
  const r=doc(db,'supplierRecords',id);
  return runTransaction(db,async tx=>{const s=await tx.get(r);if(s.exists()){const old=s.data();if(old.name!==d.name||old.phone!==d.phone)throw Error('Supplier ID already used');return {already:true}}tx.set(r,{...d,revision:1,lastChangeId:'',actorUid,createdAt:serverTimestamp()});tx.set(doc(db,'publicSuppliers',id),publicSupplier(d));return {already:false}});
 }
 async function editSupplier(id,changeId,input,expectedRevision){
  if(role!=='admin')throw Error('Admin required');key(id);key(changeId);const d={name:text(input.name,250),phone:text(input.phone,80)};if(!/^[+0-9 ()-]+$/.test(d.phone))throw Error('Invalid phone');
  const r=doc(db,'supplierRecords',id),a=doc(db,'supplierChanges',changeId);
  return runTransaction(db,async tx=>{const s=await tx.get(r),e=await tx.get(a);if(!s.exists())throw Error('Unknown supplier');const old=s.data();
   if(e.exists()){const p=e.data();if(p.supplierId!==id||p.revision!==expectedRevision+1||p.after.name!==d.name||p.after.phone!==d.phone)throw Error('Supplier change ID already used');return {already:true}}
   if(old.revision!==expectedRevision)throw Error('Supplier changed; refresh');
   tx.set(r,{...old,...d,revision:old.revision+1,lastChangeId:changeId});tx.set(doc(db,'publicSuppliers',id),publicSupplier(d));tx.set(a,{supplierId:id,before:{name:old.name,phone:old.phone},after:d,revision:old.revision+1,actorUid,createdAt:serverTimestamp()});return {already:false};
  });
 }
 return {createWorker,attendance,supplier,editSupplier};
}
module.exports={makeOperationsRecords};

},
"m25":function(module,exports,require){
'use strict';
// Translate a single legacy Admin form mutation into a staged record operation.
// Explicitly allow only fully implemented independent-record workflows.
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const equal=(a,b)=>stable(a)===stable(b);
const keys=['stocks','sales','preorders','expenses','purchases','suppliers','workers','approvals','customOrders','settings'];
function oneChange(before,after,kind){
 const old=before[kind]||[],next=after[kind]||[],map=new Map(old.map(r=>[String(r.id),r])),nextMap=new Map(next.filter(r=>r.id!=null).map(r=>[String(r.id),r]));
 const added=next.filter(r=>r.id==null||!map.has(String(r.id))),removed=old.filter(r=>!nextMap.has(String(r.id))),changed=next.filter(r=>r.id!=null&&map.has(String(r.id))&&!equal(map.get(String(r.id)),r));
 if(added.length+removed.length+changed.length!==1)throw Error('Only one record mutation is supported in this stage');
 if(added.length)return {op:'create',row:added[0]};if(removed.length)return {op:'remove',row:removed[0]};return {op:'edit',row:changed[0],old:map.get(String(changed[0].id))};
}
function prepareMutation(before,after,token,photoWrite=null){
 const changed=keys.filter(k=>!equal(before[k],after[k]));
 // Stock archive can remap old UI stockIndex values; stable committed refs are
 // unaffected. Do not allow any unrelated sales changes.
 let kind=changed.length===1?changed[0]:null;
 if(changed.length===2&&changed.includes('stocks')&&changed.includes('sales')){
  const x=oneChange(before,after,'stocks');
  const normalize=(ledger)=>ledger.sales.map(s=>{
    const stableStock=i=>i==null?null:ledger.stocks[i]?.id??'missing';
    return {...s,stockIndex:stableStock(s.stockIndex),items:(s.items||[]).map(l=>({...l,stockIndex:stableStock(l.stockIndex)}))};
  });
  if(x.op==='remove'&&equal(normalize(before),normalize(after)))kind='stocks';
 }
 if(changed.includes('sales')&&changed.every(k=>['sales','preorders'].includes(k))){
  const x=oneChange(before,after,'sales');
  if(x.op!=='edit'||!Number.isSafeInteger(x.old.metaRevision))throw Error('Only posted ordinary sale metadata correction is supported');
  const fields=['custName','custPhone','custAddress','deliveryDate'],filtered=r=>Object.fromEntries(Object.entries(r).filter(([k])=>!fields.includes(k)));
  if(!equal(filtered(x.row),filtered(x.old)))throw Error('Posted sale accounting fields cannot change');
  const oldLinks=before.preorders.filter(p=>String(p.saleId)===String(x.row.id)),newLinks=after.preorders.filter(p=>String(p.saleId)===String(x.row.id));
  if(oldLinks.length!==newLinks.length||oldLinks.length>1)throw Error('Invalid linked delivery');
  const other=rows=>rows.filter(p=>String(p.saleId)!==String(x.row.id));
  if(!equal(other(before.preorders),other(after.preorders)))throw Error('Unrelated delivery changed');
  if(oldLinks.length){const a=oldLinks[0],b=newLinks[0],allowed=['custName','phone','where','pickupDate','day'],rest=r=>Object.fromEntries(Object.entries(r).filter(([k])=>!allowed.includes(k)));
   if(!equal(rest(a),rest(b))||b.custName!==x.row.custName||b.phone!==x.row.custPhone||b.where!==x.row.custAddress||b.pickupDate!==x.row.deliveryDate)throw Error('Invalid linked delivery edit');
  }
  return {kind:'saleMetadata',id:String(x.row.id),change:'change-'+token,revision:x.old.metaRevision,data:{customer:x.row.custName,phone:x.row.custPhone,address:x.row.custAddress,dueDate:x.row.deliveryDate??''}};
 }
 if(!['stocks','expenses','purchases','suppliers','workers','preorders'].includes(kind))throw Error('This action is not yet connected to the isolated record store');
 const x=oneChange(before,after,kind),{op,row,old}=x,id=row.id==null?kind+'-'+token:String(row.id),change='change-'+token;
 if(kind==='preorders'){
  if(row.saleId!=null||row.fullPrice!==0||row.deposit!==0||row.remaining!==0)throw Error('Financial or linked delivery requires its sale workflow');
  let action=op==='remove'?'archive':op;
  if(op==='edit'&&old.isCompleted!==row.isCompleted)action=row.isCompleted?'complete':'reopen';
  else if(op==='edit'&&old.isArrived!==row.isArrived)action='arrive';
  return {kind:'standalone',id,change,op:action,revision:op==='create'?0:Number((old||row).revision),data:action==='complete'?{date:row.completedAt}:row};
 }
 if(kind==='stocks'){
  let photo=null;
  if(photoWrite?.jpeg){if(photoWrite.id!==row.photoId||photoWrite.jpeg.length>60000)throw Error('Compressed photo does not match stock');photo={id:photoWrite.id,jpeg:photoWrite.jpeg};}
  if(row.photoId&&(op==='create'||op==='edit'&&row.photoId!==old.photoId)&&!photo)throw Error('New photo must be saved with stock');
  return {kind,id,change,op:op==='remove'?'archive':op,revision:op==='create'?0:Number((old||row).revision),data:row,photo};
 }
 if(kind==='expenses'||kind==='purchases')return {kind,id,change,op:op==='remove'?'void':op,revision:op==='create'?0:Number((old||row).revision),data:row};
 if(kind==='suppliers'){if(op==='remove')throw Error('Supplier removal not connected');return {kind,id,change,op,revision:op==='create'?0:Number(old.revision),data:row};}
 if(op==='remove')throw Error('Worker removal not connected');
 if(op==='create')return {kind:'workerCreate',id,data:row};
 if(row.name!==old.name||row.role!==old.role)throw Error('Worker metadata edit not connected');
 const days=[...new Set([...Object.keys(old.attendance||{}),...Object.keys(row.attendance||{})])].filter(d=>old.attendance?.[d]!==row.attendance?.[d]);
 if(days.length!==1||!row.attendance[days[0]])throw Error('Only one attendance status may change');
 const date=days[0];return {kind:'attendance',id,change,date,status:row.attendance[date],revision:old.attendanceRevisions?.[date]??0};
}
async function applyMutation(facade,x){
 const reason='POS manual correction';
 if(x.kind==='saleMetadata')return facade.metadata.editMetadata(x.id,x.change,x.data,x.revision,reason);
 if(x.kind==='standalone')return facade.standalone.mutate(x.id,x.change,x.op,x.data,x.revision);
 if(x.kind==='stocks')return facade.catalog.mutate(x.id,x.change,x.op,x.data,reason,x.revision,x.photo);
 if(['expenses','purchases'].includes(x.kind))return x.op==='create'?facade.catalog.addOutflow(x.kind,x.id,x.data):facade.corrections.correct(x.kind,x.id,x.change,x.op,x.data,reason,x.revision);
 if(x.kind==='suppliers')return x.op==='create'?facade.operations.supplier(x.id,x.data):facade.operations.editSupplier(x.id,x.change,x.data,x.revision);
 if(x.kind==='workerCreate')return facade.operations.createWorker(x.id,x.data);
 if(x.kind==='attendance')return facade.operations.attendance(x.id,x.date,x.status,x.change,x.revision);
 throw Error('Unknown staged mutation');
}
module.exports={prepareMutation,applyMutation};

},
"m26":function(module,exports,require){
'use strict';
// Correct customer/address/due date without changing any accounting field,
// receipt or inventory history. Admin-only, immutable change event.
const {publicSale,publicDelivery}=require('./public-sale.cjs');
function makeSaleMetadata({db,api,actorUid,role}){
 if(role!=='admin')throw Error('Admin approval required');
 const {doc,runTransaction,serverTimestamp}=api;
 const key=id=>{if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error('Invalid ID');return id};
 const text=(s,max,required=false)=>{if(typeof s!=='string'||s.length>max||(required&&!s.trim())||/[<>\x00-\x1f]/.test(s))throw Error('Invalid customer field');return s.trim()};
 const day=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)throw Error('Invalid delivery date');return x};
 const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 async function editMetadata(id,changeId,input,expectedRevision,reason='Customer or delivery correction'){
  key(id);key(changeId);reason=text(reason,250,true);
  return runTransaction(db,async tx=>{
   const r=doc(db,'basketDrafts',id),ar=doc(db,'saleMetadataChanges',changeId),rs=await tx.get(r),es=await tx.get(ar);if(!rs.exists())throw Error('Sale missing');const old=rs.data();
   if(old.state!=='posted')throw Error('Only posted sale metadata may be changed');
   const delivery=old.saleMeta.fulfillment==='delivery',meta={...old.saleMeta,customer:text(input.customer,250,delivery),phone:text(input.phone,80,delivery),address:text(input.address,250,delivery),dueDate:delivery?day(input.dueDate):''};
   if(delivery&&meta.dueDate<old.date)throw Error('Delivery due date before sale');
   if(es.exists()){const e=es.data();if(e.saleId!==id||e.beforeRevision!==expectedRevision||stable(e.after)!==stable(meta)||e.reason!==reason)throw Error('Change ID already used');return {already:true};}
   if(stable(old.saleMeta)===stable(meta))return {already:true,noChange:true};
   if((old.metaRevision??0)!==expectedRevision)throw Error('Sale metadata changed; refresh');
   const dr=delivery?doc(db,'basketDeliveries',id):null,ds=dr?await tx.get(dr):null;
   if(dr&&!ds.exists())throw Error('Linked delivery missing');
   if(dr&&ds.data().status==='completed'&&meta.dueDate!==old.saleMeta.dueDate)throw Error('Completed delivery due date cannot change');
   const change={saleMeta:meta,metaRevision:expectedRevision+1,lastMetaChangeId:changeId};
   tx.update(r,change);tx.set(doc(db,'publicSales',id),publicSale({...old,...change}));
   if(dr&&meta.dueDate!==old.saleMeta.dueDate){const due={dueDate:meta.dueDate};tx.update(dr,due);tx.set(doc(db,'publicDeliveries',id),publicDelivery({...ds.data(),...due}));}
   tx.set(ar,{saleId:id,before:old.saleMeta,after:meta,beforeRevision:expectedRevision,afterRevision:expectedRevision+1,reason,actorUid,createdAt:serverTimestamp()});
   return {already:false};
  });
 }
 return {editMetadata};
}
module.exports={makeSaleMetadata};

},
"m27":function(module,exports,require){
'use strict';
(() => {
// These checks deliberately validate data, never rewrite it. Error messages
// contain a constant collection/row/field path, not customer or credential data.
const fail=(path,reason)=>{throw Error('ledger-integrity: '+path+' ('+reason+'); no data changed. Admin review required.');};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const absent=v=>v===undefined||v===null||v==='';
const MAX=Number.MAX_SAFE_INTEGER,PM=new Set(['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking','Unassigned']);
const ordinaryKeys=['stocks','sales','expenses','purchases','preorders','workers','suppliers','approvals'];
const P=path=>String(path); // internal static field paths only
function object(v,p){if(!rec(v))fail(p,'expected record');return v;}
function array(v,p){if(!Array.isArray(v))fail(p,'expected list');return v;}
function text(v,p,{optional=false}={}){if(optional&&absent(v))return;if(typeof v!=='string')fail(p,'expected text');}
function boolean(v,p,{optional=false}={}){if(optional&&absent(v))return;if(typeof v!=='boolean')fail(p,'expected boolean');}
function number(v,p,{optional=false,min=0,integer=false,max=MAX}={}){
 if(optional&&absent(v))return null;
 // Older Admin versions sometimes persisted decimal strings. Accept them only
 // if unambiguously numeric, finite and within the supported safe range.
 if(!(typeof v==='number'||typeof v==='string'&&/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())))fail(p,'invalid number');
 const n=Number(v);if(!Number.isFinite(n)||n<min||n>max||integer&&!Number.isSafeInteger(n))fail(p,'invalid amount/quantity');
 return n;
}
function day(v,p,{optional=false}={}){
 if(optional&&absent(v))return null;
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)fail(p,'invalid date');
 return v;
}
function identifier(v,p,{optional=false}={}){
 if(optional&&absent(v))return;
 if(typeof v==='number'){number(v,p,{min:1,integer:true});return;}
 if(typeof v!=='string'||!v.trim()||v.length>160)fail(p,'invalid record id');
}
function fields(o,p,keys,fn){for(const k of keys)if(own(o,k))fn(o[k],p+'.'+k,{optional:true});}
function match(a,b){return Math.abs(a-b)<=Math.max(1e-7,Number.EPSILON*Math.max(Math.abs(a),Math.abs(b))*8);}
function unique(rows,key,p,normalize=String){
 const seen=new Set();rows.forEach((r,i)=>{if(absent(r[key]))return;const v=normalize(r[key]);if(seen.has(v))fail(p+'['+i+'].'+key,'duplicate identifier');seen.add(v);});
}
function dateRow(o,p,key='date'){day(o[key],p+'.'+key);}
function stock(o,p){
 object(o,p);if(typeof o.sku!=='string'||!o.sku.trim())fail(p+'.sku','missing SKU');
 text(o.name,p+'.name');number(o.qty,p+'.qty',{integer:true});number(o.salePrice,p+'.salePrice');
 fields(o,p,['category','photoId'],text);fields(o,p,['cogs'],number);
 if(!absent(o.photoId)&&!/^[A-Za-z0-9_-]{1,80}$/.test(o.photoId))fail(p+'.photoId','invalid photograph reference');
 if(own(o,'hasSales'))boolean(o.hasSales,p+'.hasSales');
}
function saleLine(o,p){
 object(o,p);const qty=number(o.qty,p+'.qty',{min:1,integer:true}),price=number(o.unitPrice,p+'.unitPrice');
 fields(o,p,['itemName','sku'],text);if(!absent(o.stockIndex))number(o.stockIndex,p+'.stockIndex',{integer:true});
 const c=number(o.cogs,p+'.cogs',{optional:true});
 if(!Number.isFinite(qty*price)||qty*price>MAX||c!==null&&qty*c>MAX)fail(p,'line total outside safe range');
 return {qty,price,c};
}
function receipt(o,p,saleDate,custom){
 object(o,p);const d=day(o.date,p+'.date'),a=number(o.amount,p+'.amount',{min:Number.MIN_VALUE});
 if(!PM.has(o.paymentType))fail(p+'.paymentType','unknown explicit receipt method');
 if(!custom&&d<saleDate)fail(p+'.date','receipt before sale');
 fields(o,p,['receiptId'],text);
 return a;
}
function sale(o,p,{projected=false}={}){
 object(o,p);const saleDate=day(o.date,p+'.date');
 fields(o,p,['id'],identifier);fields(o,p,['custName','custPhone','custAddress','itemName','paymentType','deliveryType','fulfillment','customOrderId'],text);
 fields(o,p,['deliveryDate','orderConfirmedDate'],day);
 fields(o,p,['legacyPaymentDateAssumed'],boolean);
 if(!absent(o.stockIndex))number(o.stockIndex,p+'.stockIndex',{integer:true});
 if(own(o,'orderAdvanceCount'))number(o.orderAdvanceCount,p+'.orderAdvanceCount',{integer:true});
 const q=number(o.qty,p+'.qty',{optional:true,min:1,integer:true}),price=number(o.unitPrice,p+'.unitPrice',{optional:true}),c=number(o.cogs,p+'.cogs',{optional:true});
 let computed=null,knownCost=null;
 if(own(o,'items')&&o.items!==null){
   const rows=array(o.items,p+'.items');
   if(rows.length){
     const lines=rows.map((x,i)=>saleLine(x,p+'.items['+i+']'));
     computed=lines.reduce((n,x)=>n+x.qty*x.price,0);
     const lineQty=lines.reduce((n,x)=>n+x.qty,0);
     if(q!==null&&q!==lineQty)fail(p+'.qty','inconsistent item quantity');
     // A genuine zero or missing historical line cost is unknown, not evidence
     // of a trustworthy mismatch. The financial report still marks provisional.
     if(lines.every(x=>x.c!==null&&x.c>0))knownCost=lines.reduce((n,x)=>n+x.qty*x.c,0);
   }
 }
 // Legacy single-line records may only carry aggregate total. If quantity and
 // price exist they are still validated, but do not infer a conflict from a
 // historical average unit price or unrecorded discount.
 if(computed===null&&q!==null&&price!==null)computed=q*price;
 if(knownCost===null&&(!Array.isArray(o.items)||!o.items.length)&&q!==null&&c!==null&&c>0)knownCost=q*c;
 const stored=number(o.total,p+'.total',{optional:true}),total=stored??computed;
 if(total===null||!Number.isFinite(total)||total<0||total>MAX)fail(p+'.total','no reliable sale amount');
 // Legacy aggregate-only sale rows are normalized by staffView into one
 // synthetic line with zero unit price. The canonical ledger has already been
 // checked; do not deny Staff access because of that historical display shape.
 const aggregateOnlyProjection=projected&&Array.isArray(o.items)&&o.items.length===1&&computed===0&&stored>0;
 if(Array.isArray(o.items)&&o.items.length&&stored!==null&&computed!==null&&!match(stored,computed)&&!aggregateOnlyProjection)fail(p+'.total','inconsistent item total');
 const aggregate=number(o.totalCogs,p+'.totalCogs',{optional:true});
 if(aggregate!==null&&knownCost!==null&&!match(aggregate,knownCost))fail(p+'.totalCogs','inconsistent historical line cost');
 const deposit=number(o.deposit,p+'.deposit',{optional:true}),remaining=number(o.remaining,p+'.remaining',{optional:true});
 if(deposit!==null&&deposit>total&&!match(deposit,total)||remaining!==null&&remaining>total&&!match(remaining,total))fail(p,'deposit or outstanding exceeds sale total');
 const custom=!!o.customOrderId||o.deliveryType==='Custom Order';
 const hasReturns=projected&&own(o,'returnCredits');
 const credits=hasReturns?number(o.returnCredits,p+'.returnCredits',{integer:true,max:total}):0,refunds=hasReturns?number(o.refunds,p+'.refunds',{integer:true,max:credits}):0;
 if(hasReturns&&custom){const qty=number(o.returnQty,p+'.returnQty',{integer:true,min:1,max:q??MAX});if(qty<1)fail(p,'invalid returned quantity');}

 if(own(o,'payments')&&o.payments!==null){
   const list=array(o.payments,p+'.payments');
   const sum=list.reduce((n,x,i)=>n+receipt(x,p+'.payments['+i+']',saleDate,custom),0);
   if(!Number.isFinite(sum)||sum>total&&!match(sum,total)||remaining===null||refunds>sum||!match(total-sum-credits+refunds,remaining))fail(p+'.payments','receipt total does not match remaining balance');
 }else if(deposit!==null&&remaining!==null&&remaining>0&&!match(deposit+remaining,total)){
   fail(p,'legacy deposit and remaining balance do not match');
 }
 return total;
}
function cashRow(o,p){
 object(o,p);dateRow(o,p);number(o.amount,p+'.amount');
 fields(o,p,['id'],identifier);fields(o,p,['title','category','supplier','paymentType'],text);
}
function delivery(o,p,{projected=false}={}){
 object(o,p);day(o.pickupDate??o.date,p+'.pickupDate');if(!absent(o.date))day(o.date,p+'.date');
 fields(o,p,['id','saleId'],identifier);
 fields(o,p,['custName','phone','custPhone','where','location','day','note','itemDesc','fulfillment','deliveryType','paymentType','customOrderId'],text);
 fields(o,p,['completedAt'],day);fields(o,p,['isArrived','isCompleted'],boolean);
 const dep=number(o.deposit,p+'.deposit',{optional:true}),full=number(o.fullPrice,p+'.fullPrice',{optional:true}),rem=number(o.remaining,p+'.remaining',{optional:true}),original=number(o._originalDeposit,p+'._originalDeposit',{optional:true});
 if(full!==null&&[dep,rem,original].some(n=>n!==null&&n>full&&!match(n,full)))fail(p,'delivery payments exceed total');
 const credits=projected&&own(o,'returnCredits')?number(o.returnCredits,p+'.returnCredits',{integer:true,max:full??MAX}):0;
 const refunds=projected&&own(o,'refunds')?number(o.refunds,p+'.refunds',{integer:true,max:credits}):0;
 if(full!==null&&dep!==null&&rem!==null&&o.saleId!=null&&(!match(dep+rem,full-credits+refunds)||refunds>dep))fail(p,'linked delivery balance mismatch');
 // Legacy unlinked delivery completion may lack an actual completion date.
}
function worker(o,p){
 object(o,p);fields(o,p,['id'],identifier);text(o.name,p+'.name');fields(o,p,['role'],text);fields(o,p,['salary','wage'],number);
 if(!absent(o.attendance)){object(o.attendance,p+'.attendance');for(const [d,s]of Object.entries(o.attendance)){day(d,p+'.attendance.date');if(!['present','absent','leave'].includes(s))fail(p+'.attendance','invalid status');}}
}
function supplier(o,p){object(o,p);fields(o,p,['id'],identifier);text(o.name,p+'.name');fields(o,p,['phone'],text);}
function approval(o,p){
 object(o,p);fields(o,p,['id','targetId'],identifier);
 fields(o,p,['type','custName','detail','actionType'],text);
 if(!absent(o.targetIndex))number(o.targetIndex,p+'.targetIndex',{integer:true});
 if(!absent(o.newData)){
  if(o.type==='sale_edit')sale(o.newData,p+'.newData');
  else if(o.type==='expense_edit')cashRow(o.newData,p+'.newData');
  else if(o.type==='preorder_edit')delivery(o.newData,p+'.newData');
  else if(o.type==='stock_edit')stock(o.newData,p+'.newData');
  else object(o.newData,p+'.newData');
 }
}
const validators={stocks:stock,sales:sale,expenses:cashRow,purchases:cashRow,preorders:delivery,workers:worker,suppliers:supplier,approvals:approval};
function rows(raw,k,required=false){
 if(!own(raw,k)){if(required)fail(k,'missing list');return [];}
 return array(raw[k],k);
}
function validateRows(raw,keys){
 for(const k of keys){const rs=rows(raw,k,k==='stocks'||k==='sales');rs.forEach((r,i)=>validators[k](r,k+'['+i+']'));if(k==='stocks')unique(rs,'sku',k,x=>String(x).toLowerCase());else unique(rs,'id',k);}
}
function assertFinancialRows(sales,expenses,purchases,deliveries){
 const raw={sales,expenses,purchases,preorders:deliveries};
 validateRows(raw,['sales','expenses','purchases','preorders']);return true;
}
function assertOrdinaryLedger(raw){
 object(raw,'ledger');validateRows(raw,ordinaryKeys);
 const sales=rows(raw,'sales',true),preorders=rows(raw,'preorders');
 const linked=new Set(),saleMap=new Map(sales.filter(s=>!absent(s.id)).map(s=>[String(s.id),s]));
 preorders.forEach((d,i)=>{
  if(absent(d.saleId))return;const p='preorders['+i+']',key=String(d.saleId),s=saleMap.get(key);
  if(!s||linked.has(key))fail(p+'.saleId','missing or duplicate linked sale');
  linked.add(key);
  const total=sale(s,'linkedSale');
  const full=number(d.fullPrice,p+'.fullPrice',{optional:true}),rem=number(d.remaining,p+'.remaining',{optional:true}),saleRem=number(s.remaining,'linkedSale.remaining',{optional:true});
  if(full!==null&&!match(total,full)||rem!==null&&saleRem!==null&&!match(rem,saleRem))fail(p,'linked sale amount or balance mismatch');
  if(d.isCompleted===true&&!s.customOrderId&&saleRem!==null&&saleRem>0)fail(p,'ordinary completed delivery has unpaid balance');
 });
 // Fulfillment was introduced with explicit receipt records. Older rows lacking
 // that modern pair are not required to have a link invented retroactively.
 for(const [i,s]of sales.entries())if(s.fulfillment==='delivery'&&Array.isArray(s.payments)&&!linked.has(String(s.id)))fail('sales['+i+'].fulfillment','missing linked delivery');
 if(own(raw,'settings')&&!absent(raw.settings)){object(raw.settings,'settings');fields(raw.settings,'settings',['mainCapital','pettyCashTarget'],number);}
 return true;
}
// A projection uses a structural allow-list recursively, so a private field
// nested in an ostensibly public text, amount or row is rejected, not hidden.
const set=s=>new Set(s.split(' '));
const projection={
 stocks:set('sku category name qty salePrice photoId hasSales'),
 sales:set('id custName itemName qty total paymentType deliveryType date deposit remaining custPhone custAddress fulfillment deliveryDate payments legacyPaymentDateAssumed items returnQty returnCredits refunds'),
 expenses:set('id title category paymentType amount date'),
 workers:set('id name role attendance'),
 deliveries:set('id custName phone where pickupDate day note isArrived isCompleted deposit fullPrice remaining saleId fulfillment deliveryType paymentType completedAt returnCredits refunds'),
 purchases:set('id title supplier amount date paymentType'),
 suppliers:set('id name phone')
};
const scalarFields=set('id sku category name qty salePrice photoId hasSales custName itemName total paymentType deliveryType date deposit remaining custPhone custAddress fulfillment deliveryDate legacyPaymentDateAssumed title amount role phone where pickupDate day note isArrived isCompleted fullPrice saleId completedAt supplier returnQty returnCredits refunds');
function allowKeys(o,p,keys){object(o,p);for(const k of Object.keys(o))if(!keys.has(k))fail(p,'unexpected field in Staff projection');}
function scalar(v,p){if(v!==null&&typeof v!=='string'&&typeof v!=='boolean'&&typeof v!=='number')fail(p,'nested value in scalar Staff field');if(typeof v==='number'&&!Number.isFinite(v))fail(p,'nonfinite Staff field');}
function projectRow(o,p,keys){
 allowKeys(o,p,keys);
 for(const [k,v]of Object.entries(o)){
  if(scalarFields.has(k)){scalar(v,p+'.'+k);continue;}
  if(k==='items'||k==='payments'){
   if(k==='payments'&&v===null)continue;
   const sub=k==='items'?set('itemName qty unitPrice'):set('date amount paymentType');
   array(v,p+'.'+k).forEach((line,i)=>{const lp=p+'.'+k+'['+i+']';allowKeys(line,lp,sub);for(const value of Object.values(line))scalar(value,lp);if(k==='items'){number(line.qty,lp+'.qty',{integer:true,min:1});number(line.unitPrice,lp+'.unitPrice');fields(line,lp,['itemName'],text);}else{day(line.date,lp+'.date');number(line.amount,lp+'.amount',{min:Number.MIN_VALUE});if(!PM.has(line.paymentType))fail(lp+'.paymentType','invalid method');}});
  }else if(k==='attendance'){
   object(v,p+'.attendance');for(const [d,status]of Object.entries(v)){day(d,p+'.attendance.date');if(!['present','absent','leave'].includes(status))fail(p+'.attendance','invalid attendance');}
  }else fail(p,'unexpected nested Staff field');
 }
}
function assertStaffProjection(v){
 allowKeys(v,'staffProjection',set('role from to stocks sales expenses workers deliveries purchases suppliers publishedAt'));
 if(v.role!=='staff')fail('staffProjection.role','incorrect role');
 day(v.from,'staffProjection.from');day(v.to,'staffProjection.to');if(v.from>v.to)fail('staffProjection','invalid range');
 for(const [k,allowed]of Object.entries(projection)){const rs=(!own(v,k)&&['purchases','suppliers'].includes(k))?[]:array(v[k],'staffProjection.'+k);rs.forEach((o,i)=>{const p='staffProjection.'+k+'['+i+']';projectRow(o,p,allowed);validators[k==='deliveries'?'preorders':k](o,p,{projected:true});});}
 // The server timestamp is the only nested non-row object. Validate its own
 // enumerable keys; never accept a private object disguised as a timestamp.
 if(own(v,'publishedAt')&&v.publishedAt!==null){
  const t=object(v.publishedAt,'staffProjection.publishedAt');
  allowKeys(t,'staffProjection.publishedAt',set('seconds nanoseconds'));
  if(!Number.isSafeInteger(t.seconds)||!Number.isSafeInteger(t.nanoseconds)||t.nanoseconds<0||t.nanoseconds>=1e9)fail('staffProjection.publishedAt','invalid timestamp');
 }
 return true;
}
// Private backup includes financial/customer records by design. It must never
// include authentication material in arbitrary nested ledger/approval fields.
const secretKeys=new Set('pin adminpin staffpin password passwd passphrase passwordhash pwd token authtoken accesstoken refreshtoken idtoken sessiontoken sessioncookie cookie secret clientsecret apikey privatekey credential credentials authorization otp verificationcode'.split(' '));
function assertBackupPrivacy(bundle){
 object(bundle,'backup');
 const walk=(v,p)=>{
  if(typeof v==='number'&&!Number.isFinite(v))fail(p,'nonfinite backup value');
  if(Array.isArray(v))v.forEach((x,i)=>walk(x,p+'['+i+']'));
  else if(rec(v))for(const [k,x]of Object.entries(v)){
   const n=k.toLowerCase().replace(/[^a-z0-9]/g,'');
   if(secretKeys.has(n)||/(?:password|passwd|passphrase|credential|accesstoken|refreshtoken|authtoken|sessioncookie|privatekey|clientsecret)$/.test(n))fail(p,'unexpected authentication field');
   // Never echo an untrusted key: it may itself contain sensitive data.
   walk(x,p+'.field');
  }
 };
 walk(bundle,'backup');
 if(bundle.financialSettings){allowKeys(bundle.financialSettings,'backup.financialSettings',set('mainCapital pettyCashTarget'));fields(bundle.financialSettings,'backup.financialSettings',['mainCapital','pettyCashTarget'],number);}
 if(bundle.ledger&&bundle.photos){
  const photos=object(bundle.photos,'backup.photos');
  for(const [id,value]of Object.entries(photos)){if(!/^[A-Za-z0-9_-]{1,80}$/.test(id)||typeof value!=='string'||value.length<8||value.length>140000||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))fail('backup.photos','invalid photo');}
  for(const s of bundle.ledger.stocks||[])if(s.photoId&&!own(photos,s.photoId))fail('backup.photos','missing referenced photo');
 }
 return true;
}
const api={assertOrdinaryLedger,assertFinancialRows,assertStaffProjection,assertBackupPrivacy};
if(typeof module==='object'&&module.exports)module.exports=api;else window.SanMawLedgerValidation=api;
})();

},
"m28":function(module,exports,require){
'use strict';
// Staff reads only allow-listed public collections; canonical costs never
// reach this client. Date-filtered records and paginated inventory avoid the
// whole-shop full inventory scan for each Staff refresh.
const {projectStandalone}=require('../../standalone-delivery.cjs');
const V=require('./staff-return-validation.cjs');
function makeStaffReader({db,api}){
 const {collection,doc,getDocsFromServer,getDoc,query,where,orderBy,limit,startAfter}=api;
 const map=r=>r.docs.map(d=>({id:d.id,...d.data()}));
 async function list(...path){return map(await getDocsFromServer(collection(db,...path)))}
 async function dateList(path,field,from,to){return map(await getDocsFromServer(query(collection(db,...path),where(field,'>=',from),where(field,'<=',to),orderBy(field))))}
 const pick=(o,ks)=>Object.fromEntries(ks.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
 const money=n=>Number.isSafeInteger(n)&&n>=0;
 function assert(test,msg){if(!test)throw Error(msg)}
 async function stockPage(afterSku=null,size=100){
  if(!Number.isInteger(size)||size<1||size>200)throw Error('Invalid page size');
  const opts=[where('status','==','active'),orderBy('sku'),limit(size+1)];if(afterSku!==null)opts.splice(2,0,startAfter(afterSku));
  const rows=map(await getDocsFromServer(query(collection(db,'publicStock'),...opts))),shown=rows.slice(0,size);
  return {stocks:shown.map(r=>pick(r,['sku','name','category','qty','salePrice','photoId','hasSales'])),nextSku:rows.length>size?shown.at(-1).sku:null};
 }
 async function ordinary(h){
  const gs=await list('publicSales',h.id,'groups'),rs=await list('publicSales',h.id,'receipts'),ret=await getDoc(doc(db,'publicBasketReturns',h.id)),a=ret.exists()?ret.data():null;
  assert(gs.length===h.groupKeys.length&&gs.every(g=>h.groupKeys.includes(g.id)), 'Sale lines syncing; retry');
  assert(rs.length===h.paymentCount&&rs.reduce((n,r)=>n+r.amount,0)===h.received&&h.total-h.received===h.remaining,'Sale payments syncing; retry');
  const lines=gs.sort((a,b)=>a.id.localeCompare(b.id)).flatMap(g=>g.lines.map(l=>pick(l,['itemName','qty','unitPrice'])));
  assert(lines.length&&lines.reduce((n,l)=>n+l.qty*l.unitPrice,0)===h.total&&money(h.remaining),'Sale totals mismatch');
  if(a)assert(money(a.credited)&&a.credited<=h.total&&a.refunded===a.credited,'Return summary mismatch');
  const sorted=rs.sort((a,b)=>(a.id===h.initialPaymentId?-1:b.id===h.initialPaymentId?1:a.date.localeCompare(b.date)||a.id.localeCompare(b.id)));
  const initial=sorted.find(r=>r.id===h.initialPaymentId),m=h.saleMeta;
  return {id:h.id,custName:m.customer,custPhone:m.phone,custAddress:m.address,itemName:lines.map(l=>l.itemName).join(', '),qty:lines.reduce((n,l)=>n+l.qty,0),total:h.total,paymentType:initial?.paymentType??'Unassigned',deliveryType:m.paymentStatus,date:h.date,deposit:m.paymentStatus==='Full Paid'?0:(initial?.amount??0),remaining:h.remaining,...(a?{returnCredits:a.credited,refunds:a.refunded}:{}),fulfillment:m.fulfillment,...(m.fulfillment==='delivery'?{deliveryDate:m.dueDate}:{}),payments:sorted.map(r=>pick(r,['date','amount','paymentType'])),items:lines};
 }
 async function custom(h,today){
  const rs=(await list('publicCustomSales',h.id,'receipts')).sort((a,b)=>a.sequence-b.sequence);
  assert(rs.length===h.paymentCount&&rs.every((r,i)=>r.sequence===i+1)&&rs.reduce((n,r)=>n+r.amount,0)===h.paid&&h.total-h.paid-(h.returnCredits||0)+(h.refunds||0)===h.remaining,'Custom payments syncing; retry');
  const visible=rs.filter(r=>r.date<=today),paid=visible.reduce((n,r)=>n+r.amount,0),advance=visible.filter(r=>r.sequence<=h.advanceCount).reduce((n,r)=>n+r.amount,0);
  return {id:'custom-sale-'+h.id,custName:h.custName,custPhone:h.custPhone,custAddress:h.custAddress,itemName:h.itemName,qty:h.qty,total:h.total,paymentType:visible[0]?.paymentType??'Unassigned',deliveryType:'Custom Order',date:h.date,deposit:advance,remaining:h.total-paid-(h.returnCredits||0)+(h.refunds||0),...(h.returnQty?{returnQty:h.returnQty,returnCredits:h.returnCredits,refunds:h.refunds}:{}),fulfillment:h.fulfillment,...(h.fulfillment==='delivery'?{deliveryDate:h.dueDate}:{}),payments:visible.map(r=>pick(r,['date','amount','paymentType'])),items:[{itemName:h.itemName,qty:h.qty,unitPrice:h.unitPrice}]};
 }
 function delivery(s,id,due,completed){return {id,saleId:s.id,custName:s.custName,phone:s.custPhone,where:s.custAddress,pickupDate:due,day:'',note:s.itemName,isArrived:!!completed,isCompleted:!!completed,deposit:s.total-s.remaining-(s.returnCredits||0)+(s.refunds||0),fullPrice:s.total,remaining:s.remaining,...(s.returnCredits?{returnCredits:s.returnCredits,refunds:s.refunds}:{}),fulfillment:'delivery',deliveryType:s.deliveryType,paymentType:s.paymentType,...(completed?{completedAt:completed}:{})}}
 async function load({from,to,today,afterSku=null,pageSize=100}){
  const [page,headers,customHeaders,dels,customDue,expenses,purchases,workers,suppliers,standalone]=await Promise.all([
   stockPage(afterSku,pageSize),dateList(['publicSales'],'date',from,to),dateList(['publicCustomSales'],'date',from,to),dateList(['publicDeliveries'],'dueDate',from,to),dateList(['publicCustomSales'],'dueDate',from,to),dateList(['publicOutflows','expenses','rows'],'date',from,to),dateList(['publicOutflows','purchases','rows'],'date',from,to),list('publicWorkers'),list('publicSuppliers'),dateList(['publicStandaloneDeliveries'],'pickupDate',from,to)]);
  const smap=new Map(),cmap=new Map();const sales=[],deliveries=[];
  for(const h of headers){const s=await ordinary(h);sales.push(s);smap.set(h.id,s);}
  for(const h of customHeaders){const s=await custom(h,today);sales.push(s);cmap.set(h.id,s);}
  for(const d of dels){
   let s=smap.get(d.saleId);if(!s){const snap=await getDoc(doc(db,'publicSales',d.saleId));assert(snap.exists(),'Missing public sale; retry');s=await ordinary({id:snap.id,...snap.data()});smap.set(d.saleId,s);}
   assert(s.fulfillment==='delivery'&&s.deliveryDate===d.dueDate,'Delivery schedule differs');
   deliveries.push(delivery(s,'delivery-'+d.saleId,d.dueDate,d.status==='completed'?d.completedDate:''));
  }
  for(const h of customDue.filter(x=>x.fulfillment==='delivery'&&x.date<=today)){let s=cmap.get(h.id);if(!s)s=await custom(h,today);deliveries.push(delivery(s,'custom-delivery-'+h.id,h.dueDate,h.date));}
  for(const r of standalone.filter(x=>x.status==='active'))deliveries.push(pick(projectStandalone(r.id,r),['id','custName','phone','where','pickupDate','day','note','isArrived','isCompleted','deposit','fullPrice','remaining','completedAt']));
  const ws=[];for(const w of workers){const a=await dateList(['publicWorkers',w.id,'attendance'],'date',from,to);ws.push({id:w.id,name:w.name,role:w.role,attendance:Object.fromEntries(a.map(r=>[r.date,r.status]))})}
  const v={role:'staff',from,to,stocks:page.stocks,sales,deliveries,expenses:expenses.filter(r=>r.status==='active').map(r=>pick(r,['id','title','category','paymentType','amount','date'])),purchases:purchases.filter(r=>r.status==='active').map(r=>pick(r,['id','title','supplier','paymentType','amount','date'])),workers:ws,suppliers:suppliers.map(r=>pick(r,['id','name','phone']))};
  V.assertStaffProjection(v);
  return {view:v,nextSku:page.nextSku};
 }
 return {load,stockPage};
}
module.exports={makeStaffReader};

},
"m29":function(module,exports,require){
'use strict';
// Verified fulfilled ordinary-sale return transaction.
// Not exposed in UI; not yet connected to reports, closing, or backup.
const {publicStock}=require('../../public-stock.cjs');
const snapshot=s=>Object.fromEntries(['sku','skuKey','name','category','salePrice','unitCogs','onHand','photoId','status','revision','soldEver'].map(k=>[k,s[k]]));
const methods=['Cash','K Pay','UAB Pay','Banking'];
const money=(n,min=0)=>{if(!Number.isSafeInteger(n)||n<min||n>1e12)throw Error('Invalid amount');return n;};
const id=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v))throw Error('Invalid ID');return v};
const date=d=>{if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)throw Error('Invalid date');return d};
const required=(s,label)=>{if(!s.exists())throw Error('Missing '+label);return s.data()};
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
function createPilot({db,api,actorUid,role}){
 if(db.app.options.projectId!=='sanmawfurniture-72d7f')throw Error('Incorrect POS project');
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const {doc,runTransaction,serverTimestamp}=api;
 const ref=(...p)=>doc(db,...p);
 async function record({returnId,saleId,groupId,stockId,qty,condition,refundMethods,reason,day}){
  [returnId,saleId,groupId,stockId].forEach(id);if(!/^g[0-5]$/.test(groupId))throw Error('Invalid group');
  money(qty,1);date(day);
  const today=new Date(Date.now()+390*60000).toISOString().slice(0,10);
  if(day>today)throw Error('Future actual refund date');
  if(!['damaged','sellable'].includes(condition))throw Error('Inspect return disposition');
  if(typeof reason!=='string'||!reason.trim()||reason.length>250)throw Error('Reason required');reason=reason.trim();
  if(!refundMethods||Object.keys(refundMethods).some(m=>!methods.includes(m)))throw Error('Invalid refund method');
  const payment=Object.fromEntries(methods.map(m=>[m,money(refundMethods[m]??0)]));
  return runTransaction(db,async tx=>{
   const er=ref('basketReturns',returnId),old=await tx.get(er);
   if(old.exists()){const e=old.data();if(e.saleId!==saleId||e.groupId!==groupId||e.stockId!==stockId||e.qty!==qty||e.condition!==condition||!same(e.methods,payment)||e.reason!==reason||e.date!==day)throw Error('Return retry mismatch');return {already:true,event:e}}
   const dr=ref('basketDrafts',saleId),gr=ref('basketDrafts',saleId,'groups',groupId),vr=ref('basketDeliveries',saleId),ar=ref('basketReturnSales',saleId),lr=ref('basketReturnSales',saleId,'lines',groupId+'_'+stockId),sr=ref('basketInventory',stockId),audit=ref('stockChanges',returnId);
   const ds=await tx.get(dr),d=required(ds,'sale');
   const actual=d.saleMeta.fulfillment==='delivery'?vr:ref('pickupHandovers',saleId);
   const [gs,vs,as,ls,ss,aus]=await Promise.all([gr,actual,ar,lr,...(condition==='sellable'?[sr,audit]:[])].map(r=>tx.get(r)));
   const g=required(gs,'group'),v=required(vs,'actual handover');
   const a=as.exists()?as.data():{credited:0,refunded:0,cogsReversed:0,count:0,lastDate:''},returned=ls.exists()?ls.data().qty:0,l=g.items[stockId];
   if(d.state!=='posted'||d.remaining!==0||d.received!==d.total||(d.saleMeta.fulfillment==='delivery'?(v.status!=='completed'||v.saleId!==saleId||day<v.completedDate):(d.saleMeta.fulfillment!=='pickup'||day<v.date))||day<d.date||day<d.lastPaymentDate||day<a.lastDate||g.state!=='settled'||!l||l.manual)throw Error('Fully paid, fulfilled stock sale required');
   if(returned+qty>l.qty)throw Error('Return exceeds sold quantity');
   const credit=money(qty*l.unitPrice,1),refund=money(Object.values(payment).reduce((a,b)=>a+b,0)),cogsReversed=condition==='sellable'?money(qty*l.unitCogs):0;
   if(refund!==credit||a.credited+credit>d.total||a.cogsReversed+cogsReversed>d.cogs)throw Error('Refund or historical amount mismatch');
   let stockRevision=0;
   if(condition==='sellable'){
    const s=required(ss,'stock');
    if(aus.exists()||s.status!=='active'||s.reserved!==0||s.unitCogs!==l.unitCogs)throw Error('Stock cost or reservation changed; separate reconciliation required');
    const next={...s,onHand:money(s.onHand+qty),revision:s.revision+1,readVersion:s.readVersion+1,lastChangeId:returnId};
    stockRevision=next.revision;
    tx.set(sr,next);tx.set(ref('publicStock',stockId),publicStock(next));
    tx.set(audit,{stockId,op:'return',before:snapshot(s),after:snapshot(next),reason,actorUid,createdAt:serverTimestamp()});
   }
   const event={saleId,groupId,stockId,qty,unitPrice:l.unitPrice,unitCogs:l.unitCogs,credit,refund,cogsReversed,condition,methods:payment,reason,date:day,stockRevision,actorUid,createdAt:serverTimestamp()};
   const next={credited:a.credited+credit,refunded:a.refunded+refund,cogsReversed:a.cogsReversed+cogsReversed,count:a.count+1,lastDate:day,lastReturnId:returnId};
   tx.set(er,event);tx.set(ar,next);tx.set(ref('publicBasketReturns',saleId),{credited:next.credited,refunded:next.refunded,count:next.count,lastDate:next.lastDate});tx.set(lr,{qty:returned+qty,lastReturnId:returnId});
   return {already:false,event};
  });
 }
 async function confirmPickup({saleId,actualDate,confirmed}){
  id(saleId);date(actualDate);if(confirmed!==true||actualDate>new Date(Date.now()+390*60000).toISOString().slice(0,10))throw Error('Confirm actual non-future customer pickup explicitly');
  return runTransaction(db,async tx=>{
   const dr=ref('basketDrafts',saleId),wr=ref('pickupHandovers',saleId),[ds,ws]=await Promise.all([tx.get(dr),tx.get(wr)]),d=required(ds,'sale');
   if(d.state!=='posted'||d.saleMeta.fulfillment!=='pickup'||d.remaining!==0||d.received!==d.total||actualDate<d.date||actualDate<d.lastPaymentDate)throw Error('Fully paid pickup required');
   if(ws.exists()){if(ws.data().date!==actualDate)throw Error('Actual pickup already confirmed on another date');return {already:true};}
   tx.set(wr,{date:actualDate,actorUid,createdAt:serverTimestamp()});return {already:false};
  });
 }
 return {record,confirmPickup};
}
module.exports={createPilot};

},
"m30":function(module,exports,require){
'use strict';
const {publicWithReturn}=require('./custom-return-order-client.cjs');
const methods=['Cash','K Pay','UAB Pay','Banking'];
const money=(n,min=0)=>{if(!Number.isSafeInteger(n)||n<min||n>1e12)throw Error('Invalid amount');return n;};
const id=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v))throw Error('Invalid ID');return v};
const date=d=>{if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)throw Error('Invalid date');return d};
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
function makeCustomReturnPilot({db,api,actorUid,role}){
 if(db.app.options.projectId!=='sanmawfurniture-72d7f')throw Error('Incorrect POS project');
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const {doc,runTransaction,serverTimestamp}=api;
 async function record({returnId,orderId,qty,refundMethods,reason,day}){
  [returnId,orderId].forEach(id);money(qty,1);date(day);if(day>new Date(Date.now()+390*60000).toISOString().slice(0,10))throw Error('Future actual return');
  if(typeof reason!=='string'||!reason.trim()||reason.length>250)throw Error('Reason required');reason=reason.trim();
  if(!refundMethods||Object.keys(refundMethods).some(m=>!methods.includes(m)))throw Error('Invalid refund method');
  const payment=Object.fromEntries(methods.map(m=>[m,money(refundMethods[m]??0)]));
  return runTransaction(db,async tx=>{
   const er=doc(db,'customReturns',returnId),ar=doc(db,'customReturnSales',orderId),or=doc(db,'customOrderRecords',orderId);
   const [es,as,os]=await Promise.all([tx.get(er),tx.get(ar),tx.get(or)]);
   if(es.exists()){const e=es.data();if(e.orderId!==orderId||e.qty!==qty||!same(e.methods,payment)||e.reason!==reason||e.date!==day)throw Error('Return retry mismatch');return {already:true,event:e}}
   if(!os.exists())throw Error('Missing order');const o=os.data(),a=as.exists()?as.data():{qty:0,credited:0,refunded:0,count:0,lastDate:''};
   if(o.stage!=='posted'||day<o.postedDate||day<o.lastPaymentDate||day<a.lastDate||a.qty+qty>o.qty)throw Error('Posted, actually handed-over order and available return quantity required');
   const remaining=o.total-o.paid-a.credited+a.refunded,credit=money(o.unitPrice*qty,1),refund=money(Object.values(payment).reduce((n,v)=>n+v,0));
   if(remaining<0||refund!==Math.max(0,credit-remaining)||a.credited+credit>o.total||a.refunded+refund>o.paid)throw Error('Refund must equal credit above remaining receivable');
   const event={orderId,qty,unitPrice:o.unitPrice,unitCogs:o.unitCost,credit,refund,cogsReversed:0,condition:'inspectionHold',methods:payment,reason,date:day,paymentCount:o.paymentCount,paidBefore:o.paid,returnSequence:a.count+1,remainingBefore:remaining,actorUid,createdAt:serverTimestamp()};
   const next={qty:a.qty+qty,credited:a.credited+credit,refunded:a.refunded+refund,count:a.count+1,lastDate:day,lastReturnId:returnId};
   tx.set(er,event);tx.set(ar,next);tx.set(doc(db,'publicCustomSales',orderId),publicWithReturn(o,next));return {already:false,event,remaining:remaining-credit+refund};
  });
 }
 return {record};
}
module.exports={makeCustomReturnPilot};

},
"m31":function(module,exports,require){
'use strict';
const {createPilot}=require('./return-pilot.cjs'),{makeCustomReturnPilot}=require('./custom-return-pilot.cjs');
const {project}=require('../../grouped-report-adapter.cjs'),{projectCustom}=require('./custom-return-order-client.cjs');
const key=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
function makeReturnService(ctx){
 const {db,api,role}=ctx;
 if(db.app.options.projectId!=='sanmawfurniture-72d7f'||!['admin','gm'].includes(role))throw Error('Manager session required');
 const {doc,collection,getDocFromServer,getDocsFromServer,query,where}=api;
 const get=async(...p)=>{const r=await getDocFromServer(doc(db,...p));return r.exists()?r.data():null;};
 const list=async(p,...q)=>{const s=await getDocsFromServer(q.length?query(collection(db,...p),...q):collection(db,...p));return s.docs.map(d=>({id:d.id,...d.data()}))};
 const need=(v,m)=>{if(!v)throw Error(m)};
 const basket=createPilot(ctx),custom=makeCustomReturnPilot(ctx);
 async function preview(kind,id,today){
  need(key(id)&&/^\d{4}-\d{2}-\d{2}$/.test(today),'Valid original sale/order ID and business date required');
  if(kind==='custom'){
   const [h,actions,receipts,a]=await Promise.all([get('customOrderRecords',id),list(['customOrderActions'],where('orderId','==',id)),list(['customOrderReceipts'],where('orderId','==',id)),get('customReturnSales',id)]);
   need(h?.stage==='posted'&&h.postedDate<=today&&(!h.lastPaymentDate||h.lastPaymentDate<=today),'Actually handed-over custom order required');
   projectCustom({header:{...h,id},actions,receipts});
   const outstanding=h.total-h.paid-(a?.credited||0)+(a?.refunded||0),available=h.qty-(a?.qty||0);
   need(outstanding>=0&&available>=0,'Invalid return balance');
   return {kind,id,itemName:h.itemName,actualDate:h.postedDate,minDate:[h.postedDate,h.lastPaymentDate,a?.lastDate].filter(Boolean).sort().at(-1),outstanding,lines:[{key:'custom',itemName:h.itemName,available,unitPrice:h.unitPrice,unitCogs:h.unitCost,restockAllowed:false}],creditToDate:a?.credited||0,refundToDate:a?.refunded||0,requiresPickup:false};
  }
  need(kind==='basket','Unknown sale type');
  const [h,groups,receipts,a,counters]=await Promise.all([get('basketDrafts',id),list(['basketDrafts',id,'groups']),list(['basketReceipts'],where('draftId','==',id)),get('basketReturnSales',id),list(['basketReturnSales',id,'lines'])]);
  need(h?.state==='posted'&&h.received===h.total&&h.remaining===0&&h.date<=today&&h.lastPaymentDate<=today,'Fully paid actual stock sale required');
  const delivery=h.saleMeta.fulfillment==='delivery'?await get('basketDeliveries',id):null,pickup=h.saleMeta.fulfillment==='pickup'?await get('pickupHandovers',id):null;
  project({id,header:h,groups:Object.fromEntries(groups.map(g=>[g.id,g])),receipts,deliveryRecord:delivery});
  need(h.saleMeta.fulfillment==='pickup'||delivery?.status==='completed'&&delivery.completedDate<=today,'Actual delivery completion required');
  const lines=[];
  for(const g of groups.filter(g=>g.state==='settled'))for(const stockId of g.itemIds){
   const l=g.items[stockId];if(l.manual)continue;
   const counter=counters.find(c=>c.id===g.id+'_'+stockId),s=await get('basketInventory',stockId),available=l.qty-(counter?.qty||0);
   need(available>=0,'Return quantity mismatch');
   lines.push({key:g.id+'_'+stockId,groupId:g.id,stockId,itemName:l.itemName,available,unitPrice:l.unitPrice,unitCogs:l.unitCogs,restockAllowed:s?.status==='active'&&s.reserved===0&&s.unitCogs===l.unitCogs});
  }
  const actualDate=delivery?delivery.completedDate:pickup?.date||'',minDate=[h.date,h.lastPaymentDate,actualDate,a?.lastDate].filter(Boolean).sort().at(-1);
  return {kind,id,itemName:lines.map(l=>l.itemName).join(', '),actualDate,minDate,outstanding:0,requiresPickup:h.saleMeta.fulfillment==='pickup'&&!pickup,lines,creditToDate:a?.credited||0,refundToDate:a?.refunded||0};
 }
 async function save(input){return input.kind==='custom'?custom.record(input):input.kind==='basket'?basket.record(input):Promise.reject(Error('Unknown return type'))}
 async function status(input){
  need(key(input?.returnId)&&['custom','basket'].includes(input.kind),'Valid return reference required');
  const e=await get(input.kind==='custom'?'customReturns':'basketReturns',input.returnId);
  if(!e)return {found:false};
  const methods=['Cash','K Pay','UAB Pay','Banking'];
  const exact=e.qty===input.qty&&e.reason===input.reason&&e.date===input.day&&methods.every(m=>e.methods[m]===(input.refundMethods[m]||0))
    &&(input.kind==='custom'?e.orderId===input.orderId:e.saleId===input.saleId&&e.groupId===input.groupId&&e.stockId===input.stockId&&e.condition===input.condition);
  need(exact,'Return ID exists with a different payload; manager review required');
  return {found:true,event:e};
 }
 return {preview,save,status,confirmPickup:basket.confirmPickup};
}
module.exports={makeReturnService};

},
"m32":function(module,exports,require){
'use strict';
// Staged request/approval journal. Staff can submit only. A manager claims a
// request, uses stable operation IDs, and the rules verify committed evidence
// before the terminal accepted status. Interrupted requests remain processing.
const P=require('../custom-order-v3435/files/pos-core.js'),{makeCatalogReader}=require('./catalog-reader.cjs'),{createGroupedService}=require('./grouped-client.cjs'),{makeCatalogService}=require('./catalog-client.cjs'),{makeOperationsRecords}=require('./operations-records.cjs');
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const same=(a,b)=>stable(a)===stable(b);
const {makeStandaloneDelivery}=require('./standalone-delivery.cjs');
const supported=['delivery','sale','stock','stock_edit','stock_delete','expense','purchase','attendance','supplier'];
function requestService({db,api,actorUid,role}){
 const {doc,runTransaction,serverTimestamp,getDoc,collection,query,where,getDocsFromServer}=api;
 const key=id=>{if(typeof id!=='string'||!/^[A-Za-z0-9_-]{8,48}$/.test(id))throw Error('Invalid request ID');return id};
 const ref=id=>doc(db,'approvalRequests',key(id));
 const read=async id=>{const x=await getDoc(ref(id));if(!x.exists())throw Error('Request missing');return x.data()};
 async function submit(id,action,payload){
  if(role!=='staff')throw Error('Staff request only');if(!supported.includes(action))throw Error('Action not yet migrated');
  payload=JSON.parse(JSON.stringify(payload,(_,x)=>typeof x==='string'?x.trim():x));
  return runTransaction(db,async tx=>{const r=ref(id),s=await tx.get(r);if(s.exists()){const x=s.data();if(x.actorUid!==actorUid||x.action!==action||!same(x.payload,payload))throw Error('Request ID already used');return {already:true,status:x.status}}
  tx.set(r,{actorUid,action,payload,status:'pending',createdAt:serverTimestamp()});return {already:false,status:'pending'};});
 }
 async function list(){
  const c=collection(db,'approvalRequests');
  const rows=role==='staff'?[await getDocsFromServer(query(c,where('actorUid','==',actorUid)))]:await Promise.all(['pending','processing'].map(x=>getDocsFromServer(query(c,where('status','==',x)))));
  return rows.flatMap(r=>r.docs.map(d=>({id:d.id,...d.data()}))).filter(r=>!r.staffDismissedAt);
 }
 async function dismiss(id){if(role!=='staff')throw Error('Staff request only');return runTransaction(db,async tx=>{const r=ref(id),s=await tx.get(r);if(!s.exists()||s.data().actorUid!==actorUid||!['accepted','rejected'].includes(s.data().status))throw Error('Only own reviewed requests can be dismissed');if(s.data().staffDismissedAt)return {already:true};tx.update(r,{staffDismissedAt:serverTimestamp()});return {already:false};});}
 if(role==='staff')return {submit,read,list,dismiss};
 if(!['admin','gm'].includes(role))throw Error('Manager required');
 const ctx={db,api,actorUid,role},catalog=makeCatalogService(ctx),sales=createGroupedService(ctx),ops=makeOperationsRecords(ctx),delivery=makeStandaloneDelivery(ctx),reader=makeCatalogReader(ctx);
 // Approval needs only the exact requested stock records. Canonical write transactions
 // still enforce reservations, exact quantities/prices, historical COGS and revisions.
 async function requestLedger(items){const skus=[...new Set(items.map(i=>i.sku))],stocks=await Promise.all(skus.map(s=>reader.exactSku(s)));if(stocks.some(s=>!s))throw Error('Requested stock missing; review again');return {stocks,sales:[],preorders:[],expenses:[],purchases:[],workers:[],suppliers:[],approvals:[]};}
 async function claim(id){
  const q=await read(id);if(q.status==='accepted')return {already:true,status:'accepted'};if(q.status==='rejected')throw Error('Request was rejected');if(q.status==='processing'&&q.managerUid!==actorUid)throw Error('Request belongs to another processing manager');
  let targetId='',targetRevision=0;
  if(q.status==='pending'&&['stock_edit','stock_delete'].includes(q.action)){
   const st=await reader.exactSku(q.payload.targetSku);
   if(!st||!same(P.stockFingerprint(st),q.payload.before))throw Error('Stock changed; request must be reviewed again');
   targetId=st.id;targetRevision=st.revision;
  }
  return runTransaction(db,async tx=>{const r=ref(id),s=await tx.get(r),x=s.data();if(x.status==='accepted')return {already:true,status:'accepted'};
   if(x.status==='processing'){if(x.managerUid!==actorUid)throw Error('Request belongs to another processing manager');return x;}
   if(x.status!=='pending'||!same(x.payload,q.payload)||x.action!==q.action)throw Error('Request changed');const next={...x,status:'processing',managerUid:actorUid,targetId,targetRevision,claimedAt:serverTimestamp()};tx.update(r,{status:'processing',managerUid:actorUid,targetId,targetRevision,claimedAt:next.claimedAt});return next;
  });
 }
 async function reject(id,reason){
  if(typeof reason!=='string'||!reason.trim()||reason.length>250)throw Error('Rejection reason required');
  return runTransaction(db,async tx=>{const r=ref(id),s=await tx.get(r);if(!s.exists()||s.data().status!=='pending')throw Error('Only a pending request may be rejected');tx.update(r,{status:'rejected',managerUid:actorUid,reason,finalizedAt:serverTimestamp()});});
 }
 async function apply(id){
  const q=await claim(id);if(q.already)return q;
  const p=q.payload,op='req-'+id;
  if(q.action==='sale'){
   let plan,d,initial;const existing=await getDoc(doc(db,'basketDrafts',op));
   if(existing.exists()){
    d=existing.data();if(d.actorUid!==actorUid||d.state==='cancelled')throw Error('Request sale draft requires review');plan=d.intent;
    const received=p.deliveryType==='Full Paid'?p.items.reduce((n,i)=>n+i.qty*i.unitPrice,0):p.deposit;
    initial=received?{id:op+'-receipt',date:p.date,method:p.paymentType,amount:received}:null;
   }else{
    const l=await requestLedger(p.items),sale=P.addRecord(l,role,'sale',p,P.nextRecordId(l)).sales.at(-1);
    const lines=sale.items.map(x=>({stockId:l.stocks[x.stockIndex].id,qty:x.qty,unitPrice:x.unitPrice}));
    const meta={customer:sale.custName,phone:sale.custPhone,address:sale.custAddress,fulfillment:sale.fulfillment,dueDate:sale.deliveryDate??'',paymentStatus:sale.deliveryType==='Full Paid'?'Full Paid':'Deposit + COD'};
    initial=sale.payments.length?{id:op+'-receipt',date:sale.payments[0].date,method:sale.payments[0].paymentType,amount:sale.payments[0].amount}:null;
    plan=await sales.start(op,sale.date,lines,meta);
   }
   for(const [k,ls] of Object.entries(plan))await sales.reserve(op,k,ls);
   await sales.post(op,initial);await sales.recover(op);
  }else if(q.action==='expense'||q.action==='purchase'){
   await catalog.addOutflow(q.action==='expense'?'expenses':'purchases',op,p);
  }else if(q.action==='stock'){
   const photo=p.jpeg?{id:op+'-photo',jpeg:p.jpeg}:null;
   await catalog.mutate(op,op+'-change','create',{sku:p.sku,name:p.name,category:p.category,qty:p.qty,salePrice:p.salePrice,cogs:0,photoId:photo?.id??''},'Staff request '+id,0,photo);
  }else if(q.action==='stock_edit'||q.action==='stock_delete'){
   const st=await getDoc(doc(db,'basketInventory',q.targetId));if(!st.exists())throw Error('Stock missing');
   const old=st.data(),photo=p.jpeg?{id:op+'-photo',jpeg:p.jpeg}:null;
   const patch={sku:p.sku,name:p.name,category:p.category,qty:p.qty,salePrice:p.salePrice,cogs:old.unitCogs,photoId:photo?.id??(p.removePhoto?'':old.photoId)};
   await catalog.mutate(q.targetId,op+'-change',q.action==='stock_delete'?'archive':'edit',q.action==='stock_delete'?{}:patch,'Staff request '+id,q.targetRevision,photo);
  }else if(q.action==='attendance'){
   await ops.attendance(p.workerId,p.date,p.status,op+'-change',0);
  }else if(q.action==='supplier'){
   await ops.supplier(op,p);
  }else if(q.action==='delivery'){
   await delivery.mutate(op,op+'-change','create',p,0);
  }else throw Error('Action not migrated');
  // The Firestore rule below checks immutable evidence before accepting.
  await runTransaction(db,async tx=>{const r=ref(id),s=await tx.get(r);const x=s.data();if(x.status==='accepted')return;if(x.status!=='processing'||x.managerUid!==actorUid)throw Error('Approval ownership changed');tx.update(r,{status:'accepted',resultId:op,finalizedAt:serverTimestamp()});});
  return {already:false,status:'accepted',resultId:op};
 }
 return {read,list,claim,reject,apply};
}
module.exports={requestService,supported};

},
"m33":function(module,exports,require){
'use strict';
// Browser bridge for staged app only. Uses the Firebase v8/v9 compat interface
// already used by index.html and operations.html, not a second auth session.
const P=require('../../../custom-order-v3435/files/pos-core.js');
const V=require('../../../custom-order-v3435/files/ledger-validation.js');
if(typeof window!=='undefined'&&!window.SanMawLedgerValidation)window.SanMawLedgerValidation=V;
const {makeSettingsService}=require('../../settings-client.cjs');
const {makeBackup:makeBrowserBackup,validateBackup}=require('./return-browser-record-backup.cjs');
const {makeManagerRangeReader}=require('./return-manager-range-reader.cjs');
const {makeInventorySession}=require('../../inventory-session.cjs');
const {makeCatalogReader}=require('../../catalog-reader.cjs');
const {makeReturnReport}=require('./return-report-pilot.cjs');
const {makeReader,projectRecords}=require('../../record-reader.cjs');
const {createGroupedService}=require('../../grouped-client.cjs');
const {makeCatalogService}=require('../../catalog-client.cjs');
const {makeOutflowCorrections}=require('../../outflow-corrections.cjs');
const {makeCustomService}=require('./custom-return-order-client.cjs');
const {makeOperationsRecords}=require('../../operations-records.cjs');
const {prepareMutation,applyMutation}=require('../../browser-mutation-adapter.cjs');
const {makeSaleMetadata}=require('../../sale-metadata.cjs');
const {makeStandaloneDelivery}=require('../../standalone-delivery.cjs');
const {makeStaffReader}=require('./staff-return-reader.cjs');
const {makeReturnService}=require('./return-preview.cjs');
const {requestService}=require('../../staff-approvals.cjs');
function compatAPI(firebase){
 const snap=s=>({id:s.id,exists:()=>s.exists,data:()=>s.data()});
 return {doc:(db,...path)=>db.doc(path.join('/')),collection:(db,...path)=>db.collection(path.join('/')),
  serverTimestamp:()=>firebase.firestore.FieldValue.serverTimestamp(),
  query:(ref,...constraints)=>constraints.reduce((r,c)=>c(r),ref),
  where:(field,op,value)=>r=>r.where(field,op,value),
  orderBy:(field,dir='asc')=>r=>r.orderBy(field,dir),
  limit:n=>r=>r.limit(n),startAfter:(...v)=>r=>r.startAfter(...v),
  subscribeCollection:(ref,cb,fail)=>{let initial=true;return ref.onSnapshot({includeMetadataChanges:true},s=>{const pending=s.metadata.hasPendingWrites,fromCache=s.metadata.fromCache;cb({rows:s.docs.map(d=>({id:d.id,...d.data()})),pending,fromCache,initial});if(!pending&&!fromCache)initial=false;},fail)},
  getDoc:async ref=>snap(await ref.get({source:'server'})),
  getDocFromServer:async ref=>snap(await ref.get({source:'server'})),
  getDocsFromServer:async ref=>({docs:(await ref.get({source:'server'})).docs.map(snap)}),
  runTransaction:(db,f)=>db.runTransaction(t=>f({get:async r=>snap(await t.get(r)),set:(r,v)=>t.set(r,v),update:(r,v)=>t.update(r,v)}))};
}
function makeBrowserFacade({firebase,store,user,role}){
 const project=store.app?.options?.projectId;
 if(project!=='sanmawfurniture-72d7f')throw Error('Incorrect POS project');
 if(!user?.uid||!['admin','gm'].includes(role))throw Error('Manager session required');
 const api=compatAPI(firebase),ctx={db:store,api,actorUid:user.uid,role};
 const inventorySession=makeInventorySession(ctx),reader=makeReader({...ctx,inventorySession}),sales=createGroupedService(ctx),catalog=makeCatalogService(ctx),custom=makeCustomService(ctx),operations=makeOperationsRecords(ctx);
 const managerRange=makeManagerRangeReader({...ctx,inventorySession}),returnService=makeReturnService(ctx),reportReader=()=>makeReturnReport(ctx);
 let current=null,loadGeneration=0;
 async function load(range,today){
   const token=++loadGeneration;
   const map=async name=>Object.fromEntries((await api.getDocsFromServer(api.collection(store,name))).docs.map(d=>{const a=d.data();return [d.id,{credited:a.credited,refunded:a.refunded,qty:a.qty||0,lastDate:a.lastDate}]}).sort((a,b)=>a[0].localeCompare(b[0])));
   const summaries=async()=>{const [basket,customRows]=await Promise.all([map('basketReturnSales'),map('customReturnSales')]);return {basket,custom:customRows};};
   const before=await summaries();let next;
   if(role==='gm'){next=await managerRange.load(range,today)}
   else{const raw=await reader.readVerified();next=projectRecords(raw,range,today);const f=await reportReader().load(range,today);next.financial=f.financial;next.returns=f.returns;next.customReturnHistory=f.customReturnHistory;}
   const after=await summaries();if(JSON.stringify(before)!==JSON.stringify(after))throw Error('Return balances changed during refresh; retry');
   next.returnSummary=after;if(token===loadGeneration)current=next;return structuredClone(next)
 }
 function summary(kind,id){return structuredClone(current?.returnSummary?.[kind]?.[id]||{credited:0,refunded:0,qty:0,lastDate:''});}
 function latestFinancial(){if(!current)throw Error('Load verified records first');return structuredClone(current.financial);}
 function asOfCustom(id,to){const rows=(current?.customReturnHistory||[]).filter(e=>e.orderId===id&&e.date<=to);return {credited:rows.reduce((n,e)=>n+e.credit,0),refunded:rows.reduce((n,e)=>n+e.refund,0)}}
 const returns={preview:returnService.preview,confirmPickup:returnService.confirmPickup,status:returnService.status,save:async input=>{const result=await returnService.save(input);if(input.kind==='basket'&&input.condition==='sellable')await inventorySession.refreshIds([input.stockId]);return result;},summary,asOfCustom};
 function prepareSale(input,operationId,receiptId){
  if(!current)throw Error('Load verified records first');if(!/^[A-Za-z0-9_-]{1,80}$/.test(operationId)||!/^[A-Za-z0-9_-]{1,80}$/.test(receiptId))throw Error('Stable operation identifiers required');
  const data=current.ledger,validated=P.addRecord(data,role,'sale',input,P.nextRecordId(data)).sales.at(-1);
  const lines=validated.items.map((l,i)=>l.stockIndex===null?{stockId:'manual-'+i,qty:l.qty,unitPrice:l.unitPrice,manual:true,itemName:l.itemName}:{stockId:data.stocks[l.stockIndex].id,qty:l.qty,unitPrice:l.unitPrice});
  if(lines.some(l=>!Number.isSafeInteger(l.unitPrice)))throw Error('Fractional price requires migration review');
  const meta={customer:validated.custName,phone:validated.custPhone,address:validated.custAddress,fulfillment:validated.fulfillment,dueDate:validated.deliveryDate??'',paymentStatus:validated.deliveryType==='Full Paid'?'Full Paid':'Deposit + COD'};
  const initial=validated.payments.length?{id:receiptId,date:validated.payments[0].date,amount:validated.payments[0].amount,method:validated.payments[0].paymentType}:null;
  return {id:operationId,date:validated.date,lines,meta,initial};
 }
 async function submitPreparedSale(intent,onProgress=()=>{}){
  const groups=await sales.start(intent.id,intent.date,intent.lines,intent.meta);onProgress('draft');
  for(const [g,ls]of Object.entries(groups)){await sales.reserve(intent.id,g,ls);onProgress('reserved '+g);}
  const confirmation=await sales.post(intent.id,intent.initial);onProgress('posted');
  try{await sales.recover(intent.id);await inventorySession.refreshIds(intent.lines.filter(l=>!l.manual).map(l=>l.stockId));return {posted:true,recoveryPending:false,already:confirmation.already}}
  catch(e){return {posted:true,recoveryPending:true,already:confirmation.already,message:String(e.message||e)}}
 }
 const settings=makeSettingsService(ctx),approval=requestService(ctx),facade={load,settings,backup:async({businessDate,previous,onProgress})=>{const service=makeSettingsService({...ctx,role:'gm'}),financialSettings=await service.load();const result=await makeBrowserBackup({...ctx,businessDate,previous,onProgress,financialSettings});if(JSON.stringify(Object.entries(financialSettings).sort())!==JSON.stringify(Object.entries(await service.load()).sort()))throw Error('Financial settings changed during backup; retry');return result},validateBackup,close:()=>{inventorySession.close();current=null;++loadGeneration},inventory:makeCatalogReader(ctx),report:(range,today)=>reportReader().load(range,today),returns,latestFinancial,getLedger:()=>{if(!current)throw Error('Load verified records first');return structuredClone(current.ledger);},prepareSale,submitPreparedSale,sales,catalog,custom,operations,approvals:{...approval,apply:async id=>{const result=await approval.apply(id),q=await approval.read(id),op='req-'+id;let ids=[];if(q.action==='stock')ids=[op];else if(['stock_edit','stock_delete'].includes(q.action))ids=[q.targetId];else if(q.action==='sale'){const draft=await api.getDoc(api.doc(store,'basketDrafts',op));if(!draft.exists())throw Error('Approved sale missing');ids=Object.values(draft.data().intent).flat().filter(l=>!l.manual).map(l=>l.stockId)}await inventorySession.refreshIds(ids);return result}},standalone:makeStandaloneDelivery(ctx),metadata:role==='admin'?makeSaleMetadata(ctx):null,corrections:role==='admin'?makeOutflowCorrections(ctx):null,prepareMutation,applyMutation:async intent=>{const v=await applyMutation(facade,intent);if(intent.kind==='stocks')await inventorySession.refreshIds([intent.id]);return v}};return facade;
}
function makeStaffBrowserFacade({firebase,store,user,role}){
 const project=store.app?.options?.projectId;
 if(project!=='sanmawfurniture-72d7f'||!user?.uid||role!=='staff')throw Error('Staff session required');
 const api=compatAPI(firebase),ctx={db:store,api,actorUid:user.uid,role:'staff'},reader=makeStaffReader(ctx),requests=requestService(ctx);
 return {load:reader.load,stockPage:reader.stockPage,inventory:makeCatalogReader(ctx),requests};
}
module.exports={makeBrowserFacade,makeStaffBrowserFacade,compatAPI};

}};const graph={"m0":{},"m1":{},"m2":{},"m3":{},"m4":{"./return-backup-format.cjs":"m3"},"m5":{"./return-backup-format.cjs":"m3","./validate-return-rows.cjs":"m4"},"m6":{"../custom-order-v3435/files/pos-core.js":"m0"},"m7":{},"m8":{},"m9":{"../../public-ops.cjs":"m7","../../../custom-order-v3435/files/custom-orders.js":"m8"},"m10":{},"m11":{"../../../custom-order-v3435/files/pos-core.js":"m0","../../grouped-report-adapter.cjs":"m6","./custom-return-order-client.cjs":"m9","../../standalone-delivery.cjs":"m10"},"m12":{"./scoped-return-base.cjs":"m11","../../grouped-report-adapter.cjs":"m6","./custom-return-order-client.cjs":"m9"},"m13":{"../../../custom-order-v3435/files/pos-core.js":"m0","../../../custom-order-v3435/files/ledger-validation.js":"m1","./return-report-pilot.cjs":"m12"},"m14":{},"m15":{},"m16":{},"m17":{"./public-ops.cjs":"m7","../custom-order-v3435/files/custom-orders.js":"m8"},"m18":{"./standalone-delivery.cjs":"m10","../custom-order-v3435/files/opening-cash.js":"m16","../custom-order-v3435/files/pos-core.js":"m0","../custom-order-v3435/files/ledger-validation.js":"m1","./grouped-report-adapter.cjs":"m6","./custom-record-client.cjs":"m17"},"m19":{},"m20":{},"m21":{"./public-stock.cjs":"m19","./public-sale.cjs":"m20"},"m22":{"./public-stock.cjs":"m19","./public-ops.cjs":"m7"},"m23":{"./public-ops.cjs":"m7"},"m24":{"./public-ops.cjs":"m7"},"m25":{},"m26":{"./public-sale.cjs":"m20"},"m27":{},"m28":{"../../standalone-delivery.cjs":"m10","./staff-return-validation.cjs":"m27"},"m29":{"../../public-stock.cjs":"m19"},"m30":{"./custom-return-order-client.cjs":"m9"},"m31":{"./return-pilot.cjs":"m29","./custom-return-pilot.cjs":"m30","../../grouped-report-adapter.cjs":"m6","./custom-return-order-client.cjs":"m9"},"m32":{"../custom-order-v3435/files/pos-core.js":"m0","./catalog-reader.cjs":"m15","./grouped-client.cjs":"m21","./catalog-client.cjs":"m22","./operations-records.cjs":"m24","./standalone-delivery.cjs":"m10"},"m33":{"../../../custom-order-v3435/files/pos-core.js":"m0","../../../custom-order-v3435/files/ledger-validation.js":"m1","../../settings-client.cjs":"m2","./return-browser-record-backup.cjs":"m5","./return-manager-range-reader.cjs":"m13","../../inventory-session.cjs":"m14","../../catalog-reader.cjs":"m15","./return-report-pilot.cjs":"m12","../../record-reader.cjs":"m18","../../grouped-client.cjs":"m21","../../catalog-client.cjs":"m22","../../outflow-corrections.cjs":"m23","./custom-return-order-client.cjs":"m9","../../operations-records.cjs":"m24","../../browser-mutation-adapter.cjs":"m25","../../sale-metadata.cjs":"m26","../../standalone-delivery.cjs":"m10","./staff-return-reader.cjs":"m28","./return-preview.cjs":"m31","../../staff-approvals.cjs":"m32"}};const cache={};function load(id){if(cache[id])return cache[id].exports;const m={exports:{}};cache[id]=m;modules[id](m,m.exports,p=>load(graph[id][p]));return m.exports;}window.SanMawRecordFacade=load("m33");})();
