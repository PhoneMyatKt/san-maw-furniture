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
function snapshot(db, role, {from,to}) {
  requireRole(role); date(from); date(to); if(from>to || Date.parse(to)-Date.parse(from)>366*86400000) throw new Error('invalid-range');
  const within = d => typeof d === 'string' && d>=from && d<=to;
  const gm = management(role);
  const stockKeys = ['sku','category','name','qty','salePrice','photoId',...(gm?['cogs']:[])];
  const stocks = asArray(db.stocks).map(s=>{const v=pick(s,stockKeys);if(typeof v.photoId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v.photoId))delete v.photoId;return v;});
  const sales = asArray(db.sales).filter(s=>within(s.date)).map(s=>({...pick(s,['id','custName','itemName','qty','total','paymentType','deliveryType','date','deposit','remaining',...(gm?['totalCogs']:[])]),items:saleItems(s).map(i=>pick(i,['itemName','qty','unitPrice',...(gm?['cogs']:[])]))}));
  const expenses = asArray(db.expenses).filter(e=>within(e.date)).map(e=>pick(e,['id','title','category','paymentType','amount','date']));
  const workers = asArray(db.workers).map(w=>({...pick(w,['id','name','role']),attendance:Object.fromEntries(Object.entries(w.attendance||{}).filter(([d])=>within(d)))}));
  const deliveries=asArray(db.preorders).filter(p=>within(p.pickupDate)).map(p=>pick(p,['id','custName','where','pickupDate','day','note','isArrived','isCompleted','deposit','fullPrice','remaining']));
  const result={role,from,to,stocks,sales,expenses,workers,deliveries};
  if(gm){
    // Use stored cost at time of sale, not a current stock price that may have changed.
    const revenue=sales.reduce((a,s)=>a+(num(s.remaining)>0?num(s.deposit):num(s.total)),0) + asArray(db.preorders).filter(p=>within(p.pickupDate)).reduce((a,p)=>a+(p.isCompleted?num(p.fullPrice):num(p._originalDeposit??p.deposit)),0);
    const cogs=sales.reduce((a,s)=>a+(s.totalCogs!==undefined?num(s.totalCogs):s.items.reduce((sum,i)=>sum+num(i.qty)*num(i.cogs),0)),0);
    const expense=expenses.reduce((a,e)=>a+num(e.amount),0);
    const missingCost=sales.filter(s=>s.items.some(i=>num(i.cogs)<=0)).length;
    const purchases=asArray(db.purchases).filter(p=>within(p.date)).map(p=>pick(p,['id','title','name','category','amount','date','paymentType']));
    result.purchases=purchases;
    result.finance={revenue,cogs,grossProfit:revenue-cogs,expenses:expense,netProfit:revenue-cogs-expense,missingCost,stockCostMissing:stocks.filter(s=>num(s.cogs)<=0).length,purchases:purchases.reduce((a,p)=>a+num(p.amount),0)};
  }
  // No raw document, unknown fields, PIN, capital, or other settings are ever returned.
  return result;
}
function addRecord(db, role, action, input, id) {
  requireRole(role); const next=clone(db); const i=input||{};
  for(const name of ['stocks','sales','expenses','workers','preorders']) if(!Array.isArray(next[name])) next[name]=[];
  if(action==='stock'){
    const sku=string(i.sku,'sku',true,80); if(next.stocks.some(s=>String(s.sku).toLowerCase()===sku.toLowerCase())) throw new Error('duplicate-sku');
    if(!CATEGORIES.has(i.category)) throw new Error('invalid-category');
    if(!management(role) && Object.hasOwn(i,'cogs')) throw new Error('permission-denied');
    if(i.photoId!==undefined&&(typeof i.photoId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(i.photoId)))throw new Error('invalid-photo-reference');
    next.stocks.push({sku,category:i.category,name:string(i.name,'name'),qty:positive(i.qty,'quantity',true,true),salePrice:positive(i.salePrice,'price'),cogs:management(role)?positive(i.cogs??0,'cost',false,true):0,...(i.photoId?{photoId:i.photoId}:{})});
  }else if(action==='expense'){
    next.expenses.push({id,title:string(i.title,'title'),category:string(i.category,'category'),paymentType:payment(i.paymentType),amount:positive(i.amount,'amount'),date:date(i.date)});
  }else if(action==='sale'){
    if(!Array.isArray(i.items)||!i.items.length||i.items.length>30) throw new Error('invalid-items');
    const items=[];
    for(const line of i.items){
      if(Object.hasOwn(line,'cogs')||Object.hasOwn(line,'stockIndex')) throw new Error('invalid-item-field');
      const sku=string(line.sku,'sku',true,80), idx=next.stocks.findIndex(s=>s.sku===sku);
      if(idx<0) throw new Error('unknown-stock');
      const st=next.stocks[idx], qty=positive(line.qty,'quantity',true), unitPrice=positive(line.unitPrice,'price');
      if(num(st.qty)<qty) throw new Error('insufficient-stock');
      st.qty-=qty; items.push({stockIndex:idx,itemName:st.name,qty,unitPrice,cogs:num(st.cogs)});
    }
    const qty=items.reduce((a,l)=>a+l.qty,0), total=items.reduce((a,l)=>a+l.qty*l.unitPrice,0), totalCogs=items.reduce((a,l)=>a+l.qty*l.cogs,0);
    if(!Number.isFinite(total)||total>1e12) throw new Error('invalid-total');
    const deliveryType=string(i.deliveryType,'delivery-type'); if(!['Full Paid','Deposit + COD','Door to Door'].includes(deliveryType)) throw new Error('invalid-delivery-type');
    const deposit=deliveryType==='Full Paid'?0:positive(i.deposit??0,'deposit',false,true); if(deposit>total) throw new Error('invalid-deposit');
    next.sales.push({id,stockIndex:items.length===1?items[0].stockIndex:null,items,custName:string(i.custName??'','customer',false),custPhone:string(i.custPhone??'','phone',false,80),custAddress:string(i.custAddress??'','address',false),itemName:items.map(l=>`${l.itemName} (${l.qty})`).join(', '),qty,unitPrice:total/qty,total,totalCogs,paymentType:payment(i.paymentType),deliveryType,deposit,remaining:deliveryType==='Full Paid'?0:total-deposit,date:date(i.date),cogs:totalCogs/qty});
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
function staffView(db, to) { date(to); const from = new Date(Date.parse(to)-365*86400000).toISOString().slice(0,10); return snapshot(db,'staff',{from,to}); }
function nextRecordId(db, now=Date.now()){const ids=['sales','expenses','workers','preorders','purchases'].flatMap(k=>asArray(db[k]).map(r=>Number(r.id)).filter(Number.isSafeInteger));return ids.reduce((n,id)=>Math.max(n,id+1),now);}
const core={snapshot,addRecord,requireRole,staffView,nextRecordId};
if (typeof module==='object' && module.exports) module.exports=core;
else window.SanMawCore=core;
