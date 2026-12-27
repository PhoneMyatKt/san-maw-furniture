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
