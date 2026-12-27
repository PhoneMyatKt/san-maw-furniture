'use strict';
(() => {
const $=id=>document.getElementById(id), status=m=>{const el=$('status');el.textContent=m;el.dataset.kind=/failed|unable|could not|cannot|expired|invalid|not saved|permission/i.test(m)?'error':/sign in|checking|account/i.test(m)?'neutral':'ok';};
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Yangon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const pay=['Cash','K Pay','UAB Pay','Banking','Half Cash with Half Banking'];
const fmt=n=>Number(n||0).toLocaleString('en-US')+' Ks';
const privateKeys=['cogs','totalCogs'];
let auth,store,role=null,data=null,pending=null,epoch=0,submitting=false,ownerStaffMode=false,stockTarget=null,staffPane="stock";
let refreshSequence=0,queueSequence=0;
let staffPendingStock=new Map(),staffPendingNew=[],staffPendingReady=false;
const skuKey=v=>String(v??'').trim().toLowerCase();
const isManager=()=>role==='gm';
let gmOrders=null;
const gmCash=typeof SanMawOpeningCash!=='undefined'?SanMawOpeningCash.makeController({
 root:$('gmOpeningCashPanel'),store:()=>store,serverTime:()=>serverTime(),
 viewer:()=>isManager()&&auth?.currentUser?{role:'gm',key:auth.currentUser.uid+':'+epoch}:null,todayFn:today
}):null;
function invalidateOpeningCash(){gmCash?.reset();}

const requestedStaffMode=new URLSearchParams(location.search).get('mode')==='staff';
const STAFF_SESSION_MS=30*24*60*60*1000;
let staffExpiry=0,expiredStaff=false;
async function requireSession(){
 if(role!=='staff')return true;
 if(staffExpiry>Date.now())return true;
 expiredStaff=true;await auth.signOut();return false;
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&role==='staff')requireSession().catch(()=>status('Session expired. Sign in again.'));});
setInterval(()=>{if(role==='staff')requireSession().catch(()=>status('Session expired. Sign in again.'));},60000);
const main=()=>store.doc('sanmaw_furniture_store/main_data');
const view=()=>store.doc('sanmaw_staff_view/current');
const serverTime=()=>firebase.firestore.FieldValue.serverTimestamp();
const entries=()=>store.collection('sanmaw_staff_entries');
const stockApprovals=()=>store.collection('sanmaw_stock_approvals');
const stockChange=a=>a==='stock_edit'||a==='stock_delete';
const labels={stock:'Stock အသစ်',sale:'အရောင်း',expense:'ဆိုင်သုံးစရိတ်',purchase:'ကုန်ဝယ်',supplier:'Supplier',attendance:'Attendance',delivery:'ပို့ဆောင်မှု',stock_edit:'Stock ပြင်ဆင်ရန်',stock_delete:'Stock ဖျက်ရန်'};
const paneTitles={all:'လုပ်ငန်းအခြေအနေ',stock:'ပရိဘောဂ စတော့',sales:'အရောင်းစာရင်း',expenses:'ဆိုင်သုံးစရိတ်',purchases:'ကုန်ဝယ်စာရင်း',attendance:'အလုပ်သမား Attendance',delivery:'ပို့ဆောင်မှုစာရင်း',suppliers:'Supplier Contacts',queue:'တင်ထားသောစာရင်း',orders:'Custom Orders / Quotation',entry:'စာရင်းအသစ်သွင်းရန်'};
let returnPane='stock';
function menuExpanded(open){
 $('workspaceSidebar').dataset.expanded=String(open);
 $('mobileMenuToggle').setAttribute('aria-expanded',String(open));
}
$('mobileMenuToggle').onclick=()=>menuExpanded($('workspaceSidebar').dataset.expanded!=='true');
$('menuJump').onclick=()=>{menuExpanded(true);$('workspaceSidebar').scrollIntoView?.({block:'start',behavior:'instant'});};
$('dateToggle').onclick=()=>{
 const container=$('range').closest('.range'),open=container.dataset.compact==='true';
 container.dataset.compact=String(!open);$('dateToggle').setAttribute('aria-expanded',String(open));$('dateToggle').textContent=open?'ရက်စွဲ ပိတ်ရန်':'ရက်စွဲ ရွေးရန်';
};
function pane(name){
 if((name==='all'||name==='orders')&&!isManager())name='stock';
 if(!Object.hasOwn(paneTitles,name))name=isManager()?'all':'stock';
 staffPane=name;
 for(const el of document.querySelectorAll('[data-panel]')){
   const panel=el.dataset.panel;
   el.hidden=((panel==='finance'||panel==='overview'||panel==='orders')&&!isManager())||!(isManager()&&name==='all'||panel===name);
 }
 for(const b of document.querySelectorAll('[data-pane]'))b.setAttribute('aria-current',b.dataset.pane===name?'page':'false');
 $('paneTitle').textContent=paneTitles[name];$('mobileCurrent').textContent=paneTitles[name];
 const compact=['all','stock','suppliers','entry'].includes(name);
 $('range').closest('.range').dataset.compact=String(compact);
 $('dateToggle').setAttribute('aria-expanded',String(!compact));$('dateToggle').textContent=compact?'ရက်စွဲ ရွေးရန်':'ရက်စွဲ ပိတ်ရန်';menuExpanded(false);
 $('closeEntry').hidden=name==='all';
}
function navigate(name){
 if(name==='entry'&&staffPane!=='entry'){
   returnPane=staffPane;stockTarget=null;
   if(stockChange($('action').value))$('action').value='sale';
   showFields();
 }
 pane(name);
 $('paneTitle').scrollIntoView?.({block:'nearest',behavior:'instant'});
}
function openEntry(action,stock=null){
 if(!isManager()&&stockChange(action)&&(!staffPendingReady||staffPendingStock.has(skuKey(stock?.sku)))){status('Stock request pending or still being checked. Refresh request status.');return;}
 $('staffOutcome').hidden=true;
 if(staffPane!=='entry')returnPane=staffPane;
 stockTarget=stock;$('recordStatus').textContent='';$('action').value=action;showFields();pane('entry');
 $('entryPanel').scrollIntoView?.({behavior:'instant',block:'start'});
}
function editButtons(s){
 const el=make('div');el.className='stock-actions';
 if(!isManager()){
   const requests=staffPendingStock.get(skuKey(s.sku));
   if(requests?.length){const badge=make('span','Pending');badge.className='request-badge pending stock-pending-badge';const what=make('small',requests.map(a=>a==='stock_edit'?'Edit request':'Delete request').filter((a,i,all)=>all.indexOf(a)===i).join(' / '));what.className='stock-pending-label';el.append(badge,what);return el;}
   if(!staffPendingReady){const loading=make('small','Checking approvals…');loading.className='stock-pending-label';el.append(loading);return el;}
 }
 const edit=make('button','ပြင်ရန်');edit.className='secondary';edit.onclick=()=>openEntry('stock_edit',s);const del=make('button','ဖျက်ရန်');del.className='danger';del.disabled=s.hasSales!==false;del.title=del.disabled?'အရောင်းမှတ်တမ်းရှိသော သို့မဟုတ် မစစ်ဆေးရသေးသော Stock ဖျက်၍မရပါ။':'';del.onclick=()=>openEntry('stock_delete',s);el.append(edit,del);return el;
}
for(const b of document.querySelectorAll('[data-pane]'))b.onclick=()=>navigate(b.dataset.pane);
for(const b of document.querySelectorAll('[data-add]'))b.onclick=()=>openEntry(b.dataset.add);
$('closeEntry').onclick=()=>navigate(returnPane==='entry'?(isManager()?'all':'stock'):returnPane);
$('bottomMore').onclick=()=>{menuExpanded(true);$('workspaceSidebar').scrollIntoView?.({block:'start',behavior:'instant'});};

function publish(tx,canonical){tx.set(view(),{...SanMawCore.staffView(canonical,today()),publishedAt:serverTime()});}
const ledgerKeys=['stocks','sales','preorders','expenses','purchases','suppliers','workers','approvals'];
function requireData(d){if(!d.exists)throw Error('POS record missing. No data was reset.');return d.data();}
function requireLedger(d){
 const raw=requireData(d);if(!raw||!Array.isArray(raw.stocks)||!Array.isArray(raw.sales)||ledgerKeys.some(k=>Object.hasOwn(raw,k)&&!Array.isArray(raw[k])))throw Error('POS data invalid; no write performed.');
 SanMawLedgerValidation.assertOrdinaryLedger(raw);return raw;
}

function make(tag,text){const x=document.createElement(tag);if(text!==undefined)x.textContent=text;return x;}
function empty(root,message='မှတ်တမ်းမရှိပါ။'){const p=make('p',message);p.className='empty-state';root.append(p);}
function recordTable(cols){
 const t=make('table');t.className='record-table';const head=make('thead'),h=make('tr');
 for(const label of cols){const th=make('th',label);th.scope='col';h.append(th);}
 head.append(h);const body=make('tbody');t.append(head,body);return {t,body};
}
function cell(label,value){const td=make('td');td.dataset.label=label;if(value instanceof Node)td.append(value);else td.textContent=String(value??'—');return td;}
function table(id,cols,rows){
 const root=$(id);root.replaceChildren();
 if(!rows.length){empty(root);return;}
 const {t,body}=recordTable(cols.map(c=>c[0]));
 for(const r of rows){const row=make('tr');for(const [label,key,fn] of cols)row.append(cell(label,fn?fn(r[key],r):r[key]??'—'));body.append(row);}
 root.append(t);
}
function renderFinance(f){
 const root=$('financialSummary');root.replaceChildren();
 const receipts=make('div');receipts.className='receipt-panel';receipts.id='gmReportReceipts';SanMawCustomOrderUI.receiptPanel(receipts,f,{from:data.from,to:data.to,today:today()});root.append(receipts);
 $('gmCashSalesReceived').textContent=fmt(f.receiptSources?.Cash?.sales);$('gmCashOrderDeposits').textContent=fmt(f.receiptSources?.Cash?.advances);$('gmCashOutflows').textContent=fmt(f.breakdown?.Cash?.outflow);
 const grid=make('div');grid.className='metric-grid';
 // Keep the existing financial labels and values, so accessibility and reports retain the same source.
 const metrics=[
  ['Total received (all methods)',f.revenue,'hero','collected'],['Order advances received',f.orderAdvanceReceipts,'',''],['Open order advances held',f.orderAdvanceHeld,'',''],['Open order balance',f.orderOutstanding,'',''],
  ['Net profit',f.netProfit,Number(f.netProfit)<0?'loss':'profit','booked'],
  ['Gross profit',f.grossProfit,Number(f.grossProfit)<0?'loss':'','booked'],
  ['Booked sales',f.bookedSales,'',''],['Sale receipts (excl. order advances)',f.saleReceipts,'','collected'],['Period sales outstanding',f.outstanding,'',''],['Total outstanding',f.outstandingTotal,'',''],
  ['COGS',f.cogs,'',''],['Expenses',f.expenses,'',''],['Purchases',f.purchases,'',''],['Net cash flow',f.netCashFlow,Number(f.netCashFlow)<0?'loss':'',''],['Cash net movement',f.cashNetChange,Number(f.cashNetChange)<0?'loss':'','']
 ];
 for(const [name,value,kind,note] of metrics){
   const box=make('div');box.className='metric-card '+kind;
   const label=make('span',name+': ');label.className='metric-label';
   const number=make('strong',fmt(value));number.className='metric-number';
   box.append(label,number);if(note){const sub=make('small',note==='collected'?'Collected payments on receipt dates':'Booked sales basis (not collected cash)');sub.className='metric-note';box.append(sub);}grid.append(box);
 }
 root.append(grid);
 const title=make('h3','Payment breakdown · actual receipts and outflows');title.className='summary-heading';root.append(title);
 const pg=make('div');pg.className='payment-grid';
 for(const [method,v] of Object.entries(f.breakdown||{})){
   const c=make('div');c.className='payment-card';
   const inc=make('span','+'+fmt(v.inflow));inc.className='in';const out=make('span','−'+fmt(v.outflow));out.className='out';
   const sources=f.receiptSources?.[method]||{};const detail=make('small','Sales: '+fmt(sources.sales)+' · Order deposits: '+fmt(sources.advances)+(sources.legacy?' · Legacy: '+fmt(sources.legacy):''));detail.className='receipt-method-source';c.append(make('strong',method+':'),inc,detail,out,make('small','Net: '+fmt(Number(v.inflow||0)-Number(v.outflow||0))));pg.append(c);
 }
 root.append(pg);
 const notes=make('div');notes.className='finance-notes';
 notes.append(make('div','Sales with missing cost: '+f.missingCost),make('div','Stock with missing cost: '+f.stockCostMissing),make('div','POS records only; actuals must be confirmed.'));
 if(f.legacyDeliveryReceipts)notes.append(make('div','Legacy delivery receipts (cash flow only, excluded from booked profit): '+fmt(f.legacyDeliveryReceipts)));
 if(f.uncertainPaymentDates)notes.append(make('div','Warning: '+f.uncertainPaymentDates+' legacy sale(s) have uncertain payment dates.'));
 if(f.legacyDeliveryCount)notes.append(make('div','Legacy unlinked delivery records: '+f.legacyDeliveryCount+'. Review before interpreting cash flow.'));
 if(f.legacyDeliveryOutstanding)notes.append(make('div','Legacy delivery outstanding: '+fmt(f.legacyDeliveryOutstanding)));
 if(f.receiptIssues)notes.append(make('div','Warning: '+f.receiptIssues+' sale receipt issue(s); reconcile before relying on cash totals.'));
 if(f.costMismatch)notes.append(make('div','Warning: '+f.costMismatch+' sale cost mismatch(es); verify booked profit.'));if(f.profitProvisional)notes.append(make('div','Warning: profit is provisional until missing or inconsistent costs are resolved.'));
 if(f.deliveryLinkIssues)notes.append(make('div','Warning: '+f.deliveryLinkIssues+' delivery link issue(s); review before settlement.'));
 notes.append(make('div','Booked sales use handover/sale dates. Total received includes order advances and later receipts once, on actual receipt dates.'));
 root.append(notes);
}
function renderPendingNewStock(key,cat){
 const panel=$('pendingNewStockPanel'),root=$('pendingNewStock');root.replaceChildren();
 if(isManager()||!staffPendingReady){panel.hidden=true;return;}
 const rows=staffPendingNew.filter(p=>(!cat||p.category===cat)&&(!key||skuKey(p.sku).includes(key)||skuKey(p.name).includes(key)));
 panel.hidden=!rows.length;
 for(const p of rows){
   const card=make('article');card.className='pending-new-card';
   if($('stockMode').value==='category'&&p.jpeg&&SanMawPhotos.validPhoto(p.jpeg)){const img=make('img');img.src=SanMawPhotos.validSrc(p.jpeg);img.alt='Pending product photo';img.className='pending-new-photo';card.append(img);}
   const details=make('div'),badge=make('span','Pending');badge.className='request-badge pending';
   details.append(make('strong',p.name||p.sku||'New stock'),make('p',String(p.sku||'')+' · '+String(p.category||'')+' · Qty '+String(p.qty??'—')+' · '+fmt(p.salePrice)));
   card.append(details,badge);root.append(card);
 }
}
function renderStocks(){
 if(!data)return;const root=$('stocks'),gm=isManager(),key=$('stockSearch').value.trim().toLowerCase(),cat=$('stockFilter').value,rows=data.stocks.filter(s=>(!cat||s.category===cat)&&(!key||String(s.sku).toLowerCase().includes(key)||String(s.name).toLowerCase().includes(key)));
 root.replaceChildren();$('stockResultCount').textContent=rows.length+' of '+data.stocks.length+' products';$('stockRefreshStatus').hidden=gm;renderPendingNewStock(key,cat);if(!rows.length){empty(root,'No confirmed products match your filters.');return;}
 if($('stockMode').value==='category'){for(const [category,items] of SanMawPhotos.group(rows)){const sec=make('div');sec.className='sm-stock-group';sec.append(make('h3',category+' ('+items.length+')'));const grid=make('div');grid.className='sm-stock-group-grid';for(const s of items){const card=make('article');card.className='sm-stock-card';card.append(SanMawPhotos.thumbnail(store,s.photoId,{className:'card',label:s.name}));for(const t of [s.name,'SKU: '+s.sku,'Qty: '+s.qty,'Price: '+fmt(s.salePrice),...(gm?['COGS: '+fmt(s.cogs)]:[])])card.append(make('p',t));card.append(editButtons(s));grid.append(card);}sec.append(grid);root.append(sec);}return;}
 const cols=['SKU','Name','Category','Qty','Price',...(gm?['COGS']:[]),'Actions'];
 const {t,body}=recordTable(cols);t.classList.add('stock-table');
 for(const s of rows){
   const row=make('tr');
   const values=[s.sku,s.name,s.category,s.qty,fmt(s.salePrice),...(gm?[fmt(s.cogs)]:[]),editButtons(s)];
   values.forEach((v,i)=>row.append(cell(cols[i],v)));body.append(row);
 }
 root.append(t);
}
// Inline settlement controls require explicit actual receipt date/method, never infer either from schedule.
let deliverySettlementBusy=false;
function settlementControl(operation,row){
 const root=make('div');root.className='stock-actions';
 const amount=Number(row.remaining||0),saleId=operation==='collect'?row.id:row.saleId;
 const open=make('button',operation==='collect'?'Collect balance / Full Paid':amount>0?'Collect COD & complete':'Complete delivery');open.type='button';open.className='secondary';root.append(open);
 const form=make('div');form.hidden=true;form.className='request-comparison';
 const dateLabel=field('settlementDate',amount>0?'Actual receipt date':'Actual completion date',{type:'date',value:today()});
 const dateInput=dateLabel.querySelector('input');dateInput.max=today();form.append(dateLabel);
 const payLabel=field('settlementMethod','Actual payment method',{options:pay});payLabel.hidden=amount===0;form.append(payLabel);
 const method=payLabel.querySelector('select');
 const info=make('small',amount>0?'Collect exactly '+fmt(amount):'Already paid: no additional revenue.');form.append(info);
 const save=make('button',amount>0?'Confirm '+fmt(amount):'Confirm completion');save.type='button';
 const cancel=make('button','Cancel');cancel.type='button';cancel.className='secondary';form.append(save,cancel);root.append(form);
 open.onclick=()=>{open.hidden=true;form.hidden=false;};cancel.onclick=()=>{form.hidden=true;open.hidden=false;};
 save.onclick=async()=>{
  if(!dateInput.value||dateInput.value>today()){status('Enter the actual date (not a future date).');return;}
  await settleDeliveryAction(operation,{saleId,date:dateInput.value,paymentType:amount>0?method.value:'Cash',amount},save);
 };
 return root;
}
async function settleDeliveryAction(operation,input,button){
 if(!isManager()||deliverySettlementBusy||!await requireSession())return;
 const {saleId,date,paymentType,amount}=input;
 if(!confirm(operation==='collect'?'Record actual collected balance '+fmt(amount)+' on '+date+' via '+paymentType+'?':amount>0?'Collect exact COD balance '+fmt(amount)+' via '+paymentType+' and complete the delivery on '+date+'?':'Mark this already-paid delivery complete on '+date+'? No new receipt.'))return;
 deliverySettlementBusy=true;button.disabled=true;
 const e=epoch,uid=auth.currentUser.uid,requestId=uid+'_'+crypto.randomUUID(),receipt=store.doc('sanmaw_manager_receipts/'+requestId);
 try{
  await store.runTransaction(async tx=>{
    const prior=await tx.get(receipt);if(prior.exists){if(prior.data().action!=='sale_delivery_settlement'||prior.data().recordId!==saleId)throw Error('Request ID mismatch.');return;}
    const raw=requireLedger(await tx.get(main()));
    const saleIndex=raw.sales.findIndex(s=>s.id===saleId),deliveryIndex=(raw.preorders||[]).findIndex(p=>p.saleId===saleId);
    if(saleIndex<0)throw Error('Sale no longer exists. Refresh first.');
    if(operation==='complete'&&deliveryIndex<0)throw Error('Linked delivery no longer exists. Refresh first.');
    if(Number(raw.sales[saleIndex].remaining||0)!==amount)throw Error('Outstanding balance changed. Refresh and verify before proceeding.');
    const next=operation==='collect'?SanMawCore.collectSaleBalance(raw,'gm',saleId,{date,paymentType}):SanMawCore.settleSaleDelivery(raw,'gm',saleId,{date,paymentType});
    next.lastGmDeliveryAction={requestId,saleIndex,deliveryIndex,saleId,date,paymentType,amount,operation};
    tx.set(main(),next);publish(tx,next);tx.set(receipt,{actorUid:uid,action:'sale_delivery_settlement',recordId:saleId,createdAt:serverTime()});
  });
  if(e===epoch){if(await refresh())showFields();status(operation==='collect'?'Balance collected. Sale is paid; delivery status is unchanged.':amount>0?'COD received and delivery completed.':'Delivery completed. No additional receipt.');}
 }catch(err){if(e===epoch){status('Settlement not confirmed: '+String(err.message||'Unknown error')+'. Refresh and verify before retrying.');}}
 finally{deliverySettlementBusy=false;button.disabled=false;}
}
function render(){if(!data)return;const gm=isManager();$('finance').hidden=!gm;if(gm)renderFinance(data.finance);else $('financialSummary').replaceChildren();
 $('stockTotal').textContent=String(data.stocks.length);$('unitTotal').textContent=String(data.stocks.reduce((n,r)=>n+Number(r.qty||0),0));$('salesTotal').textContent=String(data.sales.length);$('deliveryTotal').textContent=String(gm?data.openDeliveryCount??data.deliveries.filter(x=>!x.isCompleted).length:data.deliveries.filter(x=>!x.isCompleted).length);
 $('gmShortcuts').hidden=!gm;$('bottomOverview').hidden=!gm;
 renderStocks();
 table('sales',[['Date','date',(v,r)=>v+(r.customOrderId&&v>today()?' · Future-dated':'')],['Item','itemName'],['Qty','qty'],['Total','total',fmt],['Initial method','paymentType'],['Receipts','payments',(v,r)=>(gm&&r.reportPayment?r.reportPayment.receipts:Array.isArray(v)?v:[]).map(p=>p.date+' · '+p.paymentType+' · '+fmt(p.amount)+(gm&&p.date>today()?' · Future-dated':'')).join('; ')||'—'],['Payment status','remaining',(v,r)=>{const report=gm?r.reportPayment:null,rem=report?report.remaining:Number(v||0);return (rem>0?'Balance due: '+fmt(rem):'Paid')+(report?' · as of '+data.to+(report.uncertain?' · receipt date uncertain':''):' · As of manager sync');}],['Fulfillment','fulfillment',(v,r)=>v==='delivery'?'Delivery':v==='pickup'?'Self pickup':r.deliveryType||'Legacy'],['Delivery date','deliveryDate'],...(gm?[['COGS','totalCogs',fmt],['Action','id',(v,r)=>r.customOrderId?'Use Custom Orders':Number(r.remaining||0)>0?settlementControl('collect',r):'—']]:[])],data.sales);
 table('purchases',[['Date','date'],['Item','title'],['Supplier','supplier'],['Amount','amount',fmt],['Payment','paymentType']],data.purchases||[]);
 const sr=$('suppliers');sr.replaceChildren();if(!(data.suppliers||[]).length)empty(sr,'Supplier စာရင်း မရှိသေးပါ။');else for(const sup of data.suppliers){const box=make('section');box.className='section-heading';const details=make('div');details.append(make('strong',sup.name),make('p',sup.phone));box.append(details);if(/^[+0-9 ()-]+$/.test(sup.phone)){const a=make('a','ခေါ်ဆိုမည်');a.href='tel:'+sup.phone.replace(/[^+0-9]/g,'');box.append(a);}sr.append(box);}
 table('expenses',[['Date','date'],['Title','title'],['Category','category'],['Amount','amount',fmt]],data.expenses);
 table('workers',[['Worker','name'],['Role','role'],['Attendance','attendance',v=>Object.entries(v||{}).map(([d,s])=>d+': '+s).join(', ')||'Not recorded']],data.workers);
 table('deliveries',[['Delivery due date / အပ်ရမည့်ရက်','pickupDate'],...(gm?[['Actual completed date / အပ်နှံပြီးရက်','completedAt']]:[]),['Customer','custName'],['Address','where'],['Phone','phone'],['Day','day'],['Note','note'],['Payment','remaining',(v,r)=>{if(r.saleId==null)return 'Manual / legacy';const report=gm?r.reportPayment:null,rem=report?report.remaining:Number(v||0);return(rem>0?'COD due: '+fmt(rem):'Paid')+(report?' · as of '+data.to+(report.uncertain?' · receipt date uncertain':''):gm?' · linked sale unavailable':' · As of manager sync');}],['Status','isCompleted',(v,r)=>gm&&r.reportStatus?r.reportStatus:(v?'Completed':r.isArrived?'Arrived':'Pending')],...(gm?[['Action','saleId',(v,r)=>v!=null&&!r.isCompleted?settlementControl('complete',r):'—']]:[])],gm?data.deliveries.filter(d=>!(d.deliveryType==='Custom Order'&&d.completedAt>today())):data.deliveries);
 $('gmOrdersNav').hidden=!gm;if(gm){gmOrders ||= SanMawCustomOrderUI.createController({root:$('gmCustomOrders'),viewer:()=>isManager()&&auth?.currentUser?{role:'gm',key:auth.currentUser.uid+':'+epoch}:null,store:()=>store,serverTime,today,lock:()=>!submitting&&!deliverySettlementBusy,onCommitted:(raw)=>{const range=new FormData($('range')),from=range.get('from'),to=range.get('to');if(!from||!to||from>to)return;++refreshSequence;++queueSequence;data=SanMawCore.snapshot(raw,role,{from,to});data.customOrders=raw.customOrders||[];data.openDeliveryCount=(raw.preorders||[]).filter(p=>!p.isCompleted).length+SanMawCustomOrders.scheduledDeliveries(raw,null,today()).length;render();showFields();const cash=Number(data.finance?.breakdown?.Cash?.inflow||0)-Number(data.finance?.breakdown?.Cash?.outflow||0);gmCash?.setDate(from===to?from:null,cash,{force:true}).catch(()=>{});refreshQueue().catch(()=>{});},onRefresh:async()=>{if(await refresh())showFields();}});gmOrders.render(data);SanMawCustomOrderUI.deliveryPanel($('gmCustomDelivery'),data,{from:data.from,to:data.to},()=>navigate('orders'),today());}else{gmOrders?.reset();$('gmCustomDelivery').replaceChildren();}
}
async function refresh(){
 const e=epoch,seq=++refreshSequence;++queueSequence;
 const f=new FormData($('range')),from=f.get('from'),to=f.get('to');
 const current=()=>e===epoch&&seq===refreshSequence&&$('range').elements.from.value===from&&$('range').elements.to.value===to;
 if(!await requireSession()||!current())return;
 if(!isManager())staffPendingReady=false;
 try{
  if(!from||!to||from>to)throw Error('Invalid date range.');status('Checking selected date range…');
  if(isManager()){
   const raw=requireLedger(await main().get({source:'server'})); if(!current())return;
   SanMawCustomOrders.validateLedger(raw);data=SanMawCore.snapshot(raw,role,{from,to});data.customOrders=raw.customOrders||[];
   // The Overview represents all pending fulfillment, including overdue or future dates.
   // Keep the detailed delivery list scoped to the selected scheduled date range.
   data.openDeliveryCount=(raw.preorders||[]).filter(p=>!p.isCompleted).length+SanMawCustomOrders.scheduledDeliveries(raw,null,today()).length;
  } else {
   const doc=await view().get({source:'server'});if(!current())return;
   if(!doc.exists)throw Error('Staff view not published. Ask the manager to refresh it.');
   const v=doc.data();SanMawLedgerValidation.assertStaffProjection(v); if(v.role!=='staff'||v.finance||v.settings||v.stocks.some(s=>privateKeys.some(k=>Object.hasOwn(s,k)))||v.sales.some(s=>privateKeys.some(k=>Object.hasOwn(s,k))||(s.items||[]).some(i=>privateKeys.some(k=>Object.hasOwn(i,k)))))throw Error('Unexpected financial data; stopped.');
   const within=d=>d>=from&&d<=to;
   data={...v,sales:v.sales.filter(s=>within(s.date)),expenses:v.expenses.filter(s=>within(s.date)),workers:v.workers.map(w=>({...w,attendance:Object.fromEntries(Object.entries(w.attendance||{}).filter(([d])=>within(d)))})),deliveries:v.deliveries.filter(p=>within(p.pickupDate)),purchases:(v.purchases||[]).filter(p=>within(p.date)),suppliers:v.suppliers||[]};
  }
  $('dateSummary').textContent=(from===to?from+' · MMT':from+' – '+to+' · MMT')+(to>today()?' · Future-dated records included':'');
  $('role').textContent=role==='gm'?'GM Mode':ownerStaffMode?'Staff Mode (Admin account)':'Staff Mode';render();$('app').hidden=false;$('app').dataset.mode=isManager()?'gm':'staff';$('menuJump').hidden=false;$('headerMode').textContent=$('role').textContent;$('publishView').hidden=!isManager();$('staffNav').hidden=false;$('gmOverview').hidden=!isManager();pane(staffPane);
  status(isManager()?'Live POS records checked.':'Staff view as of '+(data.publishedAt?.toDate?.().toLocaleString()||'last manager sync')+'. Pending submissions are not yet part of the confirmed ledger.');
  if(isManager()&&$('range').elements.from.value===from&&$('range').elements.to.value===to){
    const cash=Number(data.finance?.breakdown?.Cash?.inflow||0)-Number(data.finance?.breakdown?.Cash?.outflow||0);
    // Do not let a failed opening-cash read hide the rest of the POS.
    await gmCash?.setDate(from===to?from:null,cash,{force:true});
  }else invalidateOpeningCash();
  if(!current())return false;await refreshQueue(current);return current();
 }catch(err){if(!current())return;invalidateOpeningCash();data=null;$('app').hidden=true;status('Unable to read POS records: '+String(err.message||'Check permissions or connectivity.'));}
}
// Paginate both owner-specific and manager pending queues so no requests are silently omitted.
async function pagedQueue(collection,field,value){
 const query=collection.where(field,'==',value);const records=[];let last=null;
 do{const page=await (last?query.startAfter(last):query).limit(100).get();records.push(...page.docs);last=page.docs.length===100?page.docs[page.docs.length-1]:null;}while(last);
 return records;
}
const ownQueue=(collection,uid)=>pagedQueue(collection,'actorUid',uid);
async function backupLedger(){
 if(!isManager())return;
 const btn=$('downloadLedgerBackup'),e=epoch;btn.disabled=true;btn.textContent='Preparing verified backup…';
 try{
  const first=requireLedger(await main().get({source:'server'}));SanMawCustomOrders.validateLedger(first);const backupKeys=[...ledgerKeys,'customOrders','customOrderIds','customSaleWitnesses','customDeliveryWitnesses'],ledger=Object.fromEntries(backupKeys.map(k=>[k,first[k]||[]]));
  if(typeof SanMawOpeningCash==='undefined')throw Error('Opening cash backup module missing. Refresh the website.');
  const openingCash=await SanMawOpeningCash.getAll(store);
  const safeSettings={};for(const k of ['mainCapital','pettyCashTarget'])if(typeof first.settings?.[k]==='number'&&Number.isFinite(first.settings[k]))safeSettings[k]=first.settings[k];
  const photos={};const ids=[...new Set(ledger.stocks.map(x=>x.photoId).filter(x=>typeof x==='string'&&SanMawPhotos.validId(x)))];
  // Fetch referenced photographs in batches and fail rather than deliver a silently incomplete backup.
  for(let i=0;i<ids.length;i+=10)await Promise.all(ids.slice(i,i+10).map(async id=>{
    const snap=await store.doc('sanmaw_stock_photos/'+id).get({source:'server'});
    if(!snap.exists||!SanMawPhotos.validPhoto(snap.data().jpeg))throw Error('A referenced product photo could not be backed up.');
    photos[id]=snap.data().jpeg;
  }));
  // Verify referenced image bytes did not change while the snapshot was assembled.
  for(let i=0;i<ids.length;i+=10)await Promise.all(ids.slice(i,i+10).map(async id=>{const snap=await store.doc('sanmaw_stock_photos/'+id).get({source:'server'});if(!snap.exists||snap.data().jpeg!==photos[id])throw Error('Product photo changed during backup; retry after save.');}));
  const latest=requireLedger(await main().get({source:'server'}));
  const latestOpeningCash=await SanMawOpeningCash.getAll(store);
  // Firestore maps need not be enumerated in the same field order each read.
  // Compare actual ledger data rather than the serialization's object-key order.
  const stable=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  SanMawCustomOrders.validateLedger(latest);const latestLedger=Object.fromEntries(backupKeys.map(k=>[k,latest[k]||[]]));if((first.lastCustomNumericId??SanMawCustomOrders.RESERVED_ID)!==(latest.lastCustomNumericId??SanMawCustomOrders.RESERVED_ID))throw Error('Custom order state changed during backup.');
  const latestSettings={};for(const k of ['mainCapital','pettyCashTarget'])if(typeof latest.settings?.[k]==='number'&&Number.isFinite(latest.settings[k]))latestSettings[k]=latest.settings[k];
  if(e!==epoch||!isManager())throw Error('Account changed during backup; sign in again.');
  const changed=backupKeys.filter(k=>stable(ledger[k])!==stable(latestLedger[k]));
  if(changed.length||stable(safeSettings)!==stable(latestSettings))throw Error('POS changed during backup ('+(changed.join(', ')||'financial settings')+'); retry after the current save.');
  if(stable(openingCash)!==stable(latestOpeningCash))throw Error('Opening cash changed during backup; retry after the current save.');
  const bundle={schema:'san-maw-ledger-backup-v3',customOrderState:{lastCustomNumericId:first.lastCustomNumericId??SanMawCustomOrders.RESERVED_ID},createdAt:new Date().toISOString(),businessDate:today(),ledger,financialSettings:safeSettings,photos,counts:Object.fromEntries(backupKeys.map(k=>[k,ledger[k].length])),openingCash,openingCashCount:openingCash.length};
  SanMawLedgerValidation.assertBackupPrivacy(bundle);
  const blob=new Blob([JSON.stringify(bundle)],{type:'application/json'}),url=URL.createObjectURL(blob),a=make('a');
  a.href=url;a.download='San-Maw-POS-Backup-'+bundle.businessDate+'-'+bundle.createdAt.slice(11,19).replaceAll(':','')+'Z.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('Verified POS backup downloaded. Keep it in a private folder.');
 }catch(err){if(e===epoch)status('Backup failed: '+String(err.message||err));}
 finally{btn.disabled=false;btn.textContent='Download data backup';}
}
$('downloadLedgerBackup').onclick=backupLedger;

const terminalStatus=s=>s==='accepted'||s==='rejected';
async function dismissOwnProcessed(collection,docId,button){
 if(!role||isManager()||!await requireSession())return;
 if(!confirm('Approved / Rejected request ကို Staff စာရင်းမှ ဖယ်ရှားမည်။ မူရင်းမှတ်တမ်း မဖျက်ပါ။'))return;
 const e=epoch,uid=auth.currentUser.uid,ref=collection.doc(docId);button.disabled=true;
 try{
  await store.runTransaction(async tx=>{
    const row=requireData(await tx.get(ref));
    if(row.actorUid!==uid||!terminalStatus(row.status))throw Error('Only your own approved or rejected records can be removed.');
    if(!row.staffDismissedAt)tx.update(ref,{staffDismissedAt:serverTime()});
  });
  if(e===epoch){await refreshQueue();$('staffOutcome').textContent='ပြီးဆုံးသော Approval မှတ်တမ်းကို စာရင်းမှ ဖယ်ရှားပြီးပါပြီ။';$('staffOutcome').hidden=false;}
 }catch(err){if(e===epoch){$('staffOutcome').textContent='မဖယ်ရှားနိုင်ပါ: '+String(err.message||'Unknown error');$('staffOutcome').hidden=false;}}
 finally{button.disabled=false;}
}
function assignStaffPending(docs){
 staffPendingStock=new Map();staffPendingNew=[];
 for(const {doc} of docs){
  const row=doc.data(),p=row.payload||{};if(row.status!=='pending')continue;
  if(stockChange(row.action)&&p.targetSku){const k=skuKey(p.targetSku);staffPendingStock.set(k,[...(staffPendingStock.get(k)||[]),row.action]);}
  if(row.action==='stock'&&p.sku)staffPendingNew.push(p);
 }
 staffPendingReady=true;
}
async function refreshQueue(refreshCurrent=()=>true){
 const e=epoch,seq=++queueSequence,uid=auth.currentUser.uid,gm=isManager();
 const current=()=>e===epoch&&seq===queueSequence&&refreshCurrent();
 let docs=[];
 if(gm){const [normal,stock]=await Promise.all([pagedQueue(entries(),'status','pending'),pagedQueue(stockApprovals(),'status','pending')]);docs=[...normal.map(doc=>({doc,source:entries()})),...stock.map(doc=>({doc,source:stockApprovals()}))];}
 else{const [normal,stock]=await Promise.all([ownQueue(entries(),uid),ownQueue(stockApprovals(),uid)]);docs=[...normal.map(doc=>({doc,source:entries()})),...stock.map(doc=>({doc,source:stockApprovals()}))].filter(({doc})=>!doc.data().staffDismissedAt);}
 if(!current())return;
 if(!gm){assignStaffPending(docs);if(data)renderStocks();}
 const root=$('queue');root.replaceChildren();$('queueHint').textContent=gm?'Review staff submissions, including stock edits/deletes. Accepting updates the ledger and staff view together.':'Pending requests remain visible. Approved / Rejected requests can be removed from your list; audit history is retained.';
 const count=docs.filter(({doc})=>doc.data().status==='pending').length;$('queueCount').textContent=String(count);$('queueCount').hidden=count===0;$('mobileQueueCount').textContent=String(count);$('mobileQueueCount').hidden=count===0;$('pendingTotal').textContent=String(count);if(!docs.length){empty(root,'No submissions.');return;}
 for(const {doc,source} of docs){
   const row=doc.data(),card=make('section'),label=row.status==='accepted'?'Approved':row.status==='rejected'?'Rejected':'Pending';
   const heading=make('div');heading.className='request-heading';const title=make('strong',(labels[row.action]||row.action)+(stockChange(row.action)?' · '+String(row.payload.targetSku):''));const badge=make('span',label);badge.className='request-badge '+row.status;heading.append(title,badge);card.append(heading);const meta=make('small',(stockChange(row.action)?'GM / Admin approval · ':'')+(row.submittedAt?.toDate?.().toLocaleString()||''));meta.className='request-time';card.append(meta);
   const safePayload={...row.payload};
   if(stockChange(row.action)){
    const compare=make('div');compare.className='request-comparison';
    const box=(title,v)=>{const n=make('div');n.className='compare-card';n.append(make('small',title),make('strong',v.name||'—'),make('p',(v.sku||'—')+' · '+(v.category||'—')),make('p','Qty: '+String(v.qty??'—')+' · '+fmt(v.salePrice)));return n;};
    compare.append(box('Current product',safePayload.before||{}));
    if(row.action==='stock_edit')compare.append(box('Requested change',safePayload));
    else{const removal=make('div');removal.className='compare-card remove-card';removal.append(make('small','Requested change'),make('strong','Delete product'),make('p','Only permitted if no associated sales.'));compare.append(removal);}
    card.append(compare);
    if(row.action==='stock_edit')card.append(make('small',safePayload.jpeg?'New photo requested':safePayload.removePhoto?'Remove current photo':'Product photo unchanged'));
   }else{
    const dl=make('dl');for(const [k,v] of Object.entries(safePayload)){if(k==='jpeg')continue;
     if(k==='items'&&Array.isArray(v)){dl.append(make('dt','Order items'));const details=make('dd');for(const line of v)details.append(make('p',String(line.sku)+' · '+String(line.qty)+' × '+fmt(line.unitPrice)+' = '+fmt(Number(line.qty)*Number(line.unitPrice))));details.append(make('strong','Order total: '+fmt(v.reduce((sum,line)=>sum+Number(line.qty)*Number(line.unitPrice),0))));dl.append(details);}
     else dl.append(make('dt',k),make('dd',typeof v==='object'&&v!==null?Object.entries(v).map(([key,val])=>key+': '+val).join(' · '):String(v)));}
    card.append(dl);
   }
   if(safePayload.jpeg&&SanMawPhotos.validPhoto(safePayload.jpeg)){const img=make('img');img.alt='Submitted product photo';img.src=SanMawPhotos.validSrc(safePayload.jpeg);img.style.cssText='max-width:150px;border-radius:8px;display:block;margin-top:8px';card.append(img);}
   if(row.reason)card.append(make('p',row.reason));
   if(gm&&row.status==='pending'){
    const accept=make('button','Approve'),reject=make('button','Reject');reject.className='reject';
    const process=async approve=>{accept.disabled=reject.disabled=true;try{if(stockChange(row.action))await resolveStockRequest(doc.id,approve,approve?accept:reject);else await resolveEntry(doc.id,approve,approve?accept:reject);}finally{accept.disabled=reject.disabled=false;}};
    accept.onclick=()=>process(true);reject.onclick=()=>process(false);card.append(accept,reject);
   }else if(!gm&&row.actorUid===uid&&terminalStatus(row.status)){
    const dismiss=make('button','ဖယ်ရှားရန် (Remove)');dismiss.className='secondary';dismiss.title='Staff list only; audit record retained';dismiss.onclick=()=>dismissOwnProcessed(source,doc.id,dismiss);card.append(dismiss);
   }
   root.append(card);
 }
}
function staffInput(action,p,photoId){const {jpeg,...rest}=p;if(action==='sale')return {...rest,items:Array.isArray(p.items)?p.items.map(({sku,qty,unitPrice})=>({sku,qty,unitPrice})):[{sku:p.sku,qty:p.qty,unitPrice:p.unitPrice}]};if(action==='stock'&&jpeg){if(!SanMawPhotos.validPhoto(jpeg))throw Error('Invalid product photo.');return {...rest,photoId};}return rest;}
function storePhoto(tx,action,input,id){if(action==='stock'&&input.jpeg){if(!SanMawPhotos.validPhoto(input.jpeg)||!SanMawPhotos.validId(id))throw Error('Invalid product photo.');tx.set(store.doc('sanmaw_stock_photos/'+id),{jpeg:input.jpeg,updatedAt:serverTime()});}}
async function resolveEntry(id,accept,button){
 if(!isManager()||!confirm(accept?'Accept verified staff submission?':'Reject staff submission?'))return;
 button.disabled=true;const uid=auth.currentUser.uid,ref=entries().doc(id);
 try{await store.runTransaction(async tx=>{
  const row=requireData(await tx.get(ref));if(row.status!=='pending')throw Error('Already processed.');
  if(!accept){tx.update(ref,{status:'rejected',processedBy:uid,processedAt:serverTime(),reason:'Rejected by manager'});return;}
  const raw=requireLedger(await tx.get(main())), recordId=SanMawCore.nextRecordId(raw),next=SanMawCore.addRecord(raw,'staff',row.action,staffInput(row.action,row.payload,id),recordId);
  next.lastStaffEntryApproval={id,action:row.action,recordId};if(row.action==='attendance')next.lastGmAttendance={index:raw.workers.findIndex(w=>String(w.id)===String(row.payload.workerId)),date:row.payload.date,status:row.payload.status,recordId};
  storePhoto(tx,row.action,row.payload,id);tx.set(main(),next);publish(tx,next);tx.update(ref,{status:'accepted',processedBy:uid,processedAt:serverTime(),recordId});
 });status('Submission processed.');if(await refresh())showFields();}catch(err){status('Could not process: '+String(err.message||'Unknown error'));}finally{button.disabled=false;}
}
async function resolveStockRequest(id,approve,button){
 if(!isManager()||!confirm(approve?'Approve this verified stock correction?':'Reject this stock correction?'))return;
 const e=epoch,uid=auth.currentUser.uid,ref=stockApprovals().doc(id);button.disabled=true;
 try{
  await store.runTransaction(async tx=>{
   const row=requireData(await tx.get(ref));if(row.status!=='pending'||!stockChange(row.action))throw Error('Already processed or invalid stock request.');
   if(approve){
    const raw=requireLedger(await tx.get(main())),idx=raw.stocks.findIndex(s=>s.sku===row.payload.targetSku);
    const photoId='req_'+id.replace(/[^A-Za-z0-9_-]/g,'').slice(-70);
    const next=SanMawCore.applyStockChange(raw,'gm',row.action,row.payload,photoId);
    if(row.payload.jpeg){
     if(!SanMawPhotos.validPhoto(row.payload.jpeg)||!SanMawPhotos.validId(photoId))throw Error('Invalid product photo.');
     tx.set(store.doc('sanmaw_stock_photos/'+photoId),{jpeg:row.payload.jpeg,updatedAt:serverTime()});
    }
    next.lastStockApproval={id,index:idx,action:row.action};
    tx.set(main(),next);publish(tx,next);
   }
   tx.update(ref,{status:approve?'accepted':'rejected',processedBy:uid,processedAt:serverTime(),reason:approve?'Approved by GM':'Rejected by GM'});
  });
  if(e===epoch){if(await refresh())showFields();status('Stock request '+(approve?'approved':'rejected')+'.');}
 }catch(err){if(e===epoch){status('Could not process stock request: '+String(err.message||'Unknown error'));}}
 finally{button.disabled=false;}
}
$('publishView').onclick=async()=>{if(!isManager())return;try{await store.runTransaction(async tx=>{const raw=requireLedger(await tx.get(main()));publish(tx,raw);});status('Staff view published.');await refresh();}catch(err){status('Refresh staff view failed.');}};
function field(name,label,{type='text',value='',options,optional=false}={}){const l=make('label',label), x=make(options?'select':'input');x.name=name;x.required=!optional;if(options){for(const o of options){const opt=make('option',typeof o==='object'?o.label:o);opt.value=typeof o==='object'?o.value:o;x.append(opt);}}else{x.type=type;x.value=value;if(type==='number'){x.min='0'; x.step='any';}}l.append(x);return l;}
const MAX_SALE_LINES=10;
function validatedSaleCart(rows,stocks){
 if(!rows||!rows.children.length||rows.children.length>MAX_SALE_LINES)throw Error('Add 1 to '+MAX_SALE_LINES+' products to the order.');
 const items=[],used=new Set();let total=0;
 for(const row of rows.children){
  const f=row.cartInputs,sku=String(f.sku.value||''),qty=Number(f.qty.value),unitPrice=Number(f.price.value);
  const stock=stocks.find(st=>st.sku===sku),key=skuKey(sku);
  if(!stock||!key)throw Error('Choose a valid product on every row.');
  if(used.has(key))throw Error('Each product can appear only once. Change its quantity instead.');used.add(key);
  if(!Number.isSafeInteger(qty)||qty<=0||qty>Number(stock.qty))throw Error('Quantity for '+stock.name+' must be a whole number from 1 to '+stock.qty+'.');
  if(!Number.isFinite(unitPrice)||unitPrice<=0)throw Error('Enter a positive unit price for '+stock.name+'.');
  total+=qty*unitPrice;items.push({sku,qty,unitPrice});
 }
 if(!Number.isFinite(total)||total<=0||total>1e12)throw Error('Order total is invalid or too large.');
 return {items,total};
}
function buildSaleCart(root,onChange){
 const cart=make('section');cart.id='saleCart';cart.className='sale-cart';
 const top=make('div');top.className='sale-cart-heading';const heading=make('h3','Order items'),counter=make('small');counter.id='saleCartCount';
 const add=make('button','+ Add product');add.type='button';add.className='secondary';add.id='addSaleLine';top.append(heading,counter,add);cart.append(top);
 const rows=make('div');rows.id='saleCartRows';cart.append(rows);
 const warning=make('p');warning.id='saleCartFeedback';warning.className='metric-note';warning.setAttribute('aria-live','polite');cart.append(warning);root.append(cart);
 const available=data.stocks.filter(x=>Number(x.qty)>0);
 const entries=()=>Array.from(rows.children);
 const selected=()=>new Set(entries().map(r=>r.cartInputs.sku.value));
 const update=()=>{
  const used=selected();
  for(const row of entries()){
   const f=row.cartInputs,st=data.stocks.find(x=>x.sku===f.sku.value);
   f.qty.max=String(st?.qty??0);
   for(const opt of f.sku.options)opt.disabled=opt.value!==f.sku.value&&used.has(opt.value);
   f.remove.disabled=rows.children.length===1;
   f.subtotal.textContent='Subtotal: '+fmt(Math.max(0,Number(f.qty.value||0)*Number(f.price.value||0)));
  }
  counter.textContent=rows.children.length+' / '+MAX_SALE_LINES+' products';add.disabled=rows.children.length>=MAX_SALE_LINES||!available.some(st=>!used.has(st.sku));
  let total=0;
  try{total=validatedSaleCart(rows,data.stocks).total;warning.textContent='';}
  catch(err){warning.textContent=err.message;total=entries().reduce((sum,r)=>sum+Math.max(0,Number(r.cartInputs.qty.value||0)*Number(r.cartInputs.price.value||0)),0);}
  onChange(total);
 };
 const addRow=()=>{
  const used=selected(),next=available.find(x=>!used.has(x.sku));
  if(!next||rows.children.length>=MAX_SALE_LINES)return;
  const row=make('div');row.className='sale-cart-line';
  const skuLabel=field('cartSku','Product',{options:available.map(st=>({value:st.sku,label:st.sku+' · '+st.name+' ('+st.qty+' left)'}))}),sku=skuLabel.querySelector('select');
  const quantityLabel=field('cartQty','Qty',{type:'number',value:'1'}),qty=quantityLabel.querySelector('input');
  const priceLabel=field('cartPrice','Unit price (Ks)',{type:'number',value:String(next.salePrice??'')}),price=priceLabel.querySelector('input');
  // Cart is serialized explicitly, so repeating form control names never overwrite another item's data.
  for(const input of [sku,qty,price])input.removeAttribute('name');
  sku.value=next.sku;qty.min='1';qty.step='1';price.min='0.000001';
  const remove=make('button','Remove');remove.type='button';remove.className='secondary';remove.setAttribute('aria-label','Remove product');
  const subtotal=make('small');subtotal.className='cart-line-total';row.append(skuLabel,quantityLabel,priceLabel,remove,subtotal);
  row.cartInputs={sku,qty,price,remove,subtotal};rows.append(row);
  sku.addEventListener('change',()=>{const st=data.stocks.find(x=>x.sku===sku.value);price.value=String(st?.salePrice??'');update();});
  for(const x of [qty,price]){x.addEventListener('change',update);x.addEventListener('input',update);}
  remove.onclick=()=>{if(rows.children.length<=1)return;row.remove();update();};update();
 };
 add.onclick=addRow;
 if(available.length)addRow();else{add.disabled=true;counter.textContent='0 / '+MAX_SALE_LINES+' products';warning.textContent='No in-stock products available.';onChange(0);}
 return {rows,update};
}
function showFields(){const a=$('action').value,root=$('fields');root.replaceChildren();if(!data)return;const append=(n,l,o)=>root.append(field(n,l,o));const d=()=>({type:'date',value:today()});const n=()=>({type:'number'});$('entryTitle').textContent=a==='stock_edit'?'Edit product / Stock ပြင်ရန်':a==='stock_delete'?'Delete product / Stock ဖျက်ရန်':'စာရင်းအသစ်သွင်းရန်';
 $('entryHint').textContent=isManager()?'Changes save directly to POS. Stock edits/deletes are audited; sold products cannot be deleted.':stockChange(a)?'Changes require GM / Admin review before updating the confirmed POS.':'New records require GM review before updating the confirmed POS.';
 $('save').textContent=a==='stock_delete'?(isManager()?'Delete product permanently':'Request deletion'):a==='stock_edit'?(isManager()?'Save changes':'Submit edit request'):'Record အတည်ပြုသိမ်းရန်';
 $('save').classList.toggle('danger',a==='stock_delete');
 $('actionPicker').hidden=stockChange(a);
 if(a==='stock_delete'){if(!stockTarget)return;const warn=make('div');warn.className='delete-warning';warn.append(make('strong',stockTarget.name+' · '+stockTarget.sku),make('p','Qty: '+stockTarget.qty+' · '+fmt(stockTarget.salePrice)),make('p',isManager()?'Only unsold stock can be deleted. Stock is removed permanently; the audit record remains.':'Pending request only. Confirmed stock stays unchanged until approved.'));root.append(warn);return;}if(a==='stock'||a==='stock_edit'){const st=a==='stock_edit'?stockTarget:null;if(a==='stock_edit'&&!st)return;append('sku','SKU',{value:st?.sku||''});append('name','ပစ္စည်းအမည်',{value:st?.name||''});append('category','Category',{options:['ကျွန်း','Sofa','Blockboard','Particle board','General']});append('qty','Qty',{type:'number',value:st?.qty??''});append('salePrice','Sale price (Ks)',{type:'number',value:st?.salePrice??''});if(st)root.querySelector('[name=category]').value=st.category;if(isManager())append('cogs','COGS (Ks)',{type:'number',value:st?Number(st.cogs||0):''});const label=make('label','Product photo (optional)'),photo=make('input');photo.type='file';photo.accept='image/*';photo.name='photo';label.append(photo);root.append(label);root.append(make('p','One compressed stock photo, stored separately from financial records.'));if(st?.photoId){root.append(SanMawPhotos.thumbnail(store,st.photoId,{className:'thumb',label:st.name}));const l=make('label','ဓာတ်ပုံဖယ်ရန်'),x=make('input');x.type='checkbox';x.name='removePhoto';l.append(x);root.append(l);}}else if(a==='sale'){append('date','Sale date',d());let cartTotal=0;let toggle=()=>{};
 const cart=buildSaleCart(root,total=>{cartTotal=total;toggle();});
 append('fulfillment','Fulfillment',{options:[{value:'pickup',label:'Self pickup / ဆိုင်ယူ'},{value:'delivery',label:'Delivery / ပို့ဆောင်ရန်'}]});
 append('deliveryType','Payment status',{options:['Full Paid','Deposit + COD']});append('paymentType','Payment method (initial receipt)',{options:pay});
 append('deposit','Initial deposit (Ks)',{type:'number',value:'0'});
 append('custName','Customer',{optional:true});append('custPhone','Phone',{optional:true});append('custAddress','Delivery address',{optional:true});append('deliveryDate','Scheduled delivery date',d());
 const fulfillment=root.querySelector('[name=fulfillment]'),payment=root.querySelector('[name=deliveryType]'),deposit=root.querySelector('[name=deposit]'),saleDate=root.querySelector('[name=date]'),deliveryDate=root.querySelector('[name=deliveryDate]'),name=root.querySelector('[name=custName]'),phone=root.querySelector('[name=custPhone]'),address=root.querySelector('[name=custAddress]');
 const detail=make('p');detail.className='metric-note';detail.id='saleOrderTotals';detail.setAttribute('aria-live','polite');root.append(detail);
 toggle=()=>{const delivery=fulfillment.value==='delivery';if(!delivery)payment.value='Full Paid';payment.querySelector('option[value="Deposit + COD"]').disabled=!delivery;const cod=delivery&&payment.value==='Deposit + COD';deposit.closest('label').hidden=!cod;deposit.disabled=!cod;deposit.required=cod;if(!cod)deposit.value='0';
  for(const input of [name,phone])input.required=delivery;
  for(const input of [address,deliveryDate]){input.required=delivery;input.disabled=!delivery;input.closest('label').hidden=!delivery;}
  deliveryDate.min=saleDate.value;if(deliveryDate.value<saleDate.value)deliveryDate.value=saleDate.value;
  const total=Number.isFinite(cartTotal)?cartTotal:0,initial=cod?Number(deposit.value||0):total;
  deposit.max=String(total);
  detail.textContent='Sale total: '+fmt(total)+' · Received now: '+fmt(initial)+' · Balance due: '+fmt(Math.max(0,total-initial))+(delivery?' · One linked delivery will be created for '+deliveryDate.value+'.':' · No delivery-list entry.');
 };
 for(const x of [fulfillment,payment,deposit,saleDate,deliveryDate]){x.addEventListener('change',toggle);x.addEventListener('input',toggle);}toggle();
 }else if(a==='purchase'){append('date','Date',d());append('title','ကုန်ပစ္စည်းအမည်');append('supplier','Supplier',{optional:true});append('amount','Amount (Ks)',n());append('paymentType','Payment',{options:pay});}else if(a==='supplier'){append('name','Supplier name');append('phone','Phone');}else if(a==='expense'){append('date','Date',d());append('title','Title');append('category','Category');append('amount','Amount (Ks)',n());append('paymentType','Payment',{options:pay});}else if(a==='attendance'){append('date','Date',d());append('workerId','Worker',{options:data.workers.map(w=>({value:String(w.id),label:w.name}))});append('status','Status',{options:[{value:'present',label:'တက်ရောက် (Present)'},{value:'absent',label:'ပျက်ကွက် (Absent)'},{value:'leave',label:'နေ့ဝက် (Half day)'}]});}else{append('pickupDate','Pickup date',d());append('custName','Customer');append('phone','Phone',{optional:true});append('where','Where');append('day','Delivery day / time (optional)',{optional:true});append('note','Note',{optional:true});}}
async function submitRecord(e){if(!role||!data||!await requireSession())return;const action=$('action').value,input=Object.fromEntries(new FormData(e.target));const photo=input.photo;delete input.photo;if(action==='delivery'&&!Object.hasOwn(input,'day'))input.day='';if(action==='sale'){
 let total=0;
 try{const cart=validatedSaleCart($('saleCartRows'),data.stocks);input.items=cart.items;total=cart.total;}
 catch(err){$('recordStatus').textContent=String(err.message||'Invalid order items.');return;}
 delete input.sku;delete input.qty;delete input.unitPrice;
 if(input.fulfillment==='delivery'){
  if(!String(input.custName||'').trim()||!String(input.custPhone||'').trim()||!String(input.custAddress||'').trim()||!input.deliveryDate||input.deliveryDate<input.date){$('recordStatus').textContent='Enter customer name, phone, address and delivery date on or after the sale date.';return;}
  if(input.deliveryType==='Deposit + COD'){const amount=Number(input.deposit);if(!Number.isFinite(amount)||amount<0||amount>=total){$('recordStatus').textContent='Deposit must be at least 0 and less than total; use Full Paid for full payment.';return;}}
  else input.deposit=0;
 }else{input.fulfillment='pickup';input.deliveryType='Full Paid';input.deposit=0;delete input.deliveryDate;input.custAddress='';}
}
if((action==='stock'||action==='stock_edit')&&photo?.size){$('save').disabled=true;$('recordStatus').textContent='Compressing photo…';try{input.jpeg=await SanMawPhotos.compress(photo);}catch(err){$('recordStatus').textContent=err.message;return;}finally{$('save').disabled=false;}}if(stockChange(action)){
 if(!stockTarget){$('recordStatus').textContent='Select a stock item first.';return;}
 if(action==='stock_delete'&&stockTarget.hasSales!==false){$('recordStatus').textContent='Sold stock cannot be deleted.';return;}
 input.targetSku=stockTarget.sku;input.before=SanMawCore.stockFingerprint(stockTarget);if(isManager())input.beforeCogs=Number(stockTarget.cogs||0);if(action==='stock_edit'){input.removePhoto=!!input.removePhoto;if(input.jpeg)input.removePhoto=false;}
 }for(const k of ['qty','salePrice','unitPrice','cogs','deposit','amount'])if(k in input)input[k]=Number(input[k]);const fingerprint=JSON.stringify({action,input});if(pending&&pending.fingerprint!==fingerprint){$('recordStatus').textContent='Previous write outcome uncertain. Refresh and verify before entering a different record.';return;}if(!confirm(stockChange(action)?(action==='stock_delete'?'Delete '+stockTarget.name+' ('+stockTarget.sku+')? Only unsold items are eligible.':'Save edits to '+stockTarget.name+' ('+stockTarget.sku+')?'):'Save this confirmed '+action+' record?'))return;if(!pending)pending={fingerprint,requestId:crypto.randomUUID()};$('save').disabled=true;
try{
 const uid=auth.currentUser.uid,requestId=pending.requestId;
 if(!isManager()&&(stockChange(action)||action==='stock')){
   const [normal,changes]=await Promise.all([ownQueue(entries(),uid),ownQueue(stockApprovals(),uid)]);
   const own=[...normal.map(doc=>({doc})),...changes.map(doc=>({doc}))];assignStaffPending(own);if(data)renderStocks();
   const k=skuKey(stockChange(action)?input.targetSku:input.sku),existing=own.some(({doc})=>{const r=doc.data();return doc.id!==uid+'_'+requestId&&r.status==='pending'&&(stockChange(r.action)?skuKey(r.payload?.targetSku)===k:r.action==='stock'&&skuKey(r.payload?.sku)===k);});
   if(existing){pending=null;$('recordStatus').textContent='This stock already has a Pending approval request. Wait for approval/rejection before requesting again.';return;}
 }
 if(isManager()&&stockChange(action)){
  const id=uid+'_'+requestId, receipt=store.doc('sanmaw_gm_stock_actions/'+id);
  await store.runTransaction(async tx=>{
   const prior=await tx.get(receipt);if(prior.exists){if(prior.data().action!==action||prior.data().payload.targetSku!==input.targetSku)throw Error('Request ID mismatch.');return;}
   const raw=requireLedger(await tx.get(main())),idx=raw.stocks.findIndex(s=>s.sku===input.targetSku),photoId='gm_'+requestId;
   const next=SanMawCore.applyDirectStockChange(raw,'gm',action,input,photoId);
   if(input.jpeg){if(!SanMawPhotos.validPhoto(input.jpeg)||!SanMawPhotos.validId(photoId))throw Error('Invalid product photo.');tx.set(store.doc('sanmaw_stock_photos/'+photoId),{jpeg:input.jpeg,updatedAt:serverTime()});}
   next.lastGmStockAction={id,index:idx,action};
   tx.set(main(),next);publish(tx,next);tx.set(receipt,{actorUid:uid,action,payload:input,processedAt:serverTime()});
  });
  $('recordStatus').textContent=action==='stock_delete'?'Stock deleted. Audit record saved.':'Stock updated. Audit record saved.';
 }else if(isManager()){
  // An idempotency marker is stored in the same transaction as canonical data; retries cannot duplicate a sale.
  const receipt=store.doc('sanmaw_manager_receipts/'+uid+'_'+requestId);
  await store.runTransaction(async tx=>{const r=await tx.get(receipt);if(r.exists){if(r.data().action!==action)throw Error('Request ID mismatch.');return;}const raw=requireLedger(await tx.get(main())),recordId=SanMawCore.nextRecordId(raw),next=SanMawCore.addRecord(raw,role,action,staffInput(action,input,requestId),recordId);if(action==='attendance')next.lastGmAttendance={index:raw.workers.findIndex(w=>String(w.id)===String(input.workerId)),date:input.date,status:input.status,recordId};storePhoto(tx,action,input,requestId);tx.set(main(),next);publish(tx,next);tx.set(receipt,{actorUid:uid,action,recordId,createdAt:serverTime()});});
  $('recordStatus').textContent='Confirmed and saved to POS.';
 }else{
  const ref=(stockChange(action)?stockApprovals():entries()).doc(uid+'_'+requestId);await store.runTransaction(async tx=>{const existing=await tx.get(ref);if(existing.exists){if(existing.data().action!==action)throw Error('Request ID mismatch.');return;}tx.set(ref,{actorUid:uid,action,payload:input,status:'pending',submittedAt:serverTime()});});
  $('recordStatus').textContent=stockChange(action)?'Submitted. GM / Admin approval တောင်းဆိုပြီးပါပြီ။ Original Stock မပြောင်းသေးပါ။':'Submitted. Awaiting manager review; not yet included in profit or confirmed stock.';
 }
 pending=null;await refresh();if(!isManager()){if(stockChange(action)||action==='stock'){stockTarget=null;$('action').value='stock';pane('stock');}else pane('queue');$('staffOutcome').textContent=$('recordStatus').textContent;$('staffOutcome').hidden=false;}else if(action==='sale'&&input.fulfillment==='delivery'){$('staffOutcome').textContent='Sale saved. Linked delivery scheduled for '+input.deliveryDate+'. Select that date in Delivery List to view it.';$('staffOutcome').hidden=false;}else if(stockChange(action)){$('staffOutcome').textContent=$('recordStatus').textContent;$('staffOutcome').hidden=false;stockTarget=null;$('action').value='stock';pane('stock');}showFields();
}catch(err){
 const msg=String(err.message||'error'),code=String(err.code||'');
 const definite=['permission-denied','invalid-argument','already-exists','failed-precondition','not-found'].includes(code)||/PERMISSION_DENIED|permission-denied|INVALID_ARGUMENT|^invalid-|^duplicate-|^unknown-|^insufficient-stock$|^existing-attendance-requires-owner-review$|^stock-has-sales$|^stock-changed-reopen-request$|^stock-cost-changed-reopen$/.test(msg);
 if(definite){pending=null;$('recordStatus').textContent='Not saved: '+msg+'. Correct the form and try again.';}
 else $('recordStatus').textContent='Not confirmed: '+msg+'. If network failed, retry the same record.';
}finally{$('save').disabled=false;}}
$('entry').addEventListener('submit',async e=>{e.preventDefault();if(submitting)return;submitting=true;$('save').disabled=true;try{await submitRecord(e);}finally{submitting=false;$('save').disabled=false;}});
$('showUpcomingDeliveries').onclick=async()=>{const from=today(),to=new Date(Date.parse(from)+30*86400000).toISOString().slice(0,10);$('range').elements.from.value=from;$('range').elements.to.value=to;if(await refresh())showFields();};
$('stockRefreshStatus').onclick=async()=>{if(isManager()||!role)return;const btn=$('stockRefreshStatus');btn.disabled=true;try{await refresh();}finally{btn.disabled=false;}};
$('stockMode').addEventListener('change',renderStocks);$('stockFilter').addEventListener('change',renderStocks);$('stockSearch').addEventListener('input',renderStocks);
const invalidateRangeRead=()=>{++refreshSequence;++queueSequence;invalidateOpeningCash();};
for(const field of [$('range').elements.from,$('range').elements.to]){field.addEventListener('input',invalidateRangeRead);field.addEventListener('change',invalidateRangeRead);}
$('range').addEventListener('submit',async e=>{e.preventDefault();if(await refresh())showFields();});$('action').addEventListener('change',showFields);$('loginForm').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.target);try{await auth.signInWithEmailAndPassword(f.get('email'),f.get('password'));e.target.reset();}catch{status('Login failed. Check credentials.');}});$('signOut').addEventListener('click',()=>auth.signOut());
try{firebase.initializeApp(window.SAN_MAW_FIREBASE_CONFIG);auth=firebase.auth();store=firebase.firestore();auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(()=>status('Session persistence unavailable.'));$('range').elements.from.value=today();$('range').elements.to.value=today();auth.onAuthStateChanged(async user=>{const e=++epoch;gmOrders?.reset();$('gmOrdersNav').hidden=true;$('gmCustomDelivery').replaceChildren();invalidateOpeningCash();SanMawPhotos.clear();role=null;ownerStaffMode=false;staffExpiry=0;staffPane='stock';returnPane='stock';$('headerMode').textContent='Secure POS • Staff & GM';$('queueCount').hidden=true;data=null;pending=null;staffPendingStock=new Map();staffPendingNew=[];staffPendingReady=false;$('pendingNewStockPanel').hidden=true;$('pendingNewStock').replaceChildren();$('app').hidden=true;$('menuJump').hidden=true;$('staffOutcome').hidden=true;$('staffOutcome').textContent='';$('adminReturn').hidden=true;$('financialSummary').textContent='';for(const id of ['stocks','sales','expenses','workers','deliveries','purchases','suppliers','fields'])$(id).replaceChildren();$('login').hidden=!!user;$('signOut').hidden=!user;if(!user){status(expiredStaff?'Staff session expired after 30 days. Sign in again.':'Sign in with the assigned account.');expiredStaff=false;return;}try{const roleDoc=await store.collection('sanmaw_roles').doc(user.uid).get();if(e!==epoch)return;const assigned=roleDoc.exists?roleDoc.data().role:null;if(assigned==='admin'){$('adminReturn').hidden=false;if(!requestedStaffMode){status('Admin account: use the original Admin POS. GM Mode requires the assigned GM account. Sign out to switch.');return;}ownerStaffMode=true;role='staff';}else if(['gm','staff'].includes(assigned)){if(assigned==='gm'&&requestedStaffMode){status('GM account verified. Opening GM Mode…');location.replace('./operations.html');return;}role=assigned;}else{status('Account role not assigned.');return;}staffPane=isManager()?'all':'stock';returnPane=staffPane;if(role==='staff'){const token=await user.getIdTokenResult();if(e!==epoch)return;staffExpiry=Date.parse(token.authTime)+STAFF_SESSION_MS;if(!await requireSession())return;}await refresh();if(e===epoch)showFields();}catch{status('Cannot verify account permissions.');}});}catch{status('POS initialization failed.');}
})();
