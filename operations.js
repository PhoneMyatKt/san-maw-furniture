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
let gmOrders=null,stageFacade=null,staffFacade=null,nextStockSku=null,gmReturnUI=null;const stagePendingKey='sanmaw-v360-gm-pending';
const gmCash=typeof SanMawOpeningCash!=='undefined'?SanMawOpeningCash.makeController({
 root:$('gmOpeningCashPanel'),store:()=>store,serverTime:()=>serverTime(),
 viewer:()=>isManager()&&auth?.currentUser?{role:'gm',key:auth.currentUser.uid+':'+epoch}:null,todayFn:today
}):null;
const gmClosing=typeof SanMawCashClosing!=='undefined'?SanMawCashClosing.makeController({
 root:$('gmCashClosingPanel'),store:()=>store,loadReport:()=>stageFacade.report,serverTime:()=>serverTime(),
 viewer:()=>isManager()&&auth?.currentUser?{role:'gm',uid:auth.currentUser.uid,key:auth.currentUser.uid+':'+epoch}:null,todayFn:today
}):null;
function invalidateOpeningCash(){gmCash?.reset();gmClosing?.reset();}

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
  ['Net booked sales',f.bookedSales,'',''],['Return credits',f.returnCredits,'',''],['Refunds paid',f.refunds,'',''],['Net cash received',f.netReceived,'',''],['Sale receipts (excl. order advances)',f.saleReceipts,'','collected'],['Period sales outstanding',f.outstanding,'',''],['Total outstanding',f.outstandingTotal,'',''],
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
   const sources=f.receiptSources?.[method]||{};const detail=make('small','Sales: '+fmt(sources.sales)+' · Order deposits: '+fmt(sources.advances)+(sources.legacy?' · Legacy: '+fmt(sources.legacy):''));detail.className='receipt-method-source';c.append(make('strong',method+':'),inc,detail,out,make('small','Refunds included: '+fmt(f.refundsByMethod?.[method])),make('small','Net: '+fmt(Number(v.inflow||0)-Number(v.outflow||0))));pg.append(c);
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
let stageGMPage=0,stageGMFilter="";
function renderStocks(){
 if(!data)return;const root=$('stocks'),gm=isManager(),key=$('stockSearch').value.trim().toLowerCase(),cat=$('stockFilter').value;let rows=data.stocks.filter(s=>(!cat||s.category===cat)&&(!key||String(s.sku).toLowerCase().includes(key)||String(s.name).toLowerCase().includes(key)));
 root.replaceChildren();
 const pager=$('stageNextStockPage');
 if(gm){const criteria=key+'|'+cat;if(criteria!==stageGMFilter){stageGMFilter=criteria;stageGMPage=0}const total=rows.length,pages=Math.max(1,Math.ceil(total/50));stageGMPage=Math.min(stageGMPage,pages-1);const start=stageGMPage*50;rows=rows.slice(start,start+50);$('stockResultCount').textContent=(total?start+1:0)+'–'+Math.min(start+50,total)+' / '+total+' products';if(pager){pager.disabled=stageGMPage+1>=pages;pager.textContent='Next →';}$('stagePreviousStockPage')&&($('stagePreviousStockPage').disabled=stageGMPage===0);}
 else{$('stockResultCount').textContent=rows.length+' products on this page';if(pager){pager.disabled=!nextStockSku;pager.textContent='Next →';}}
 $('stockRefreshStatus').hidden=gm;renderPendingNewStock(key,cat);if(!rows.length){empty(root,'No confirmed products match your filters.');return;}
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
 const e=epoch,uid=auth.currentUser.uid,key='sanmaw-v360-gm-settlement',prior=JSON.parse(localStorage.getItem(key)||'null'),fp=JSON.stringify({uid,operation,input});
 try{
  if(prior&&prior.fp!==fp)throw Error('Resume previous settlement before another receipt');
  const pending=prior??{fp,payment:{id:'receipt-'+crypto.randomUUID(),amount,date,method:paymentType}};
  localStorage.setItem(key,JSON.stringify(pending));
  if(operation==='collect')await stageFacade.sales.collect(saleId,pending.payment);else await stageFacade.sales.completeDelivery(saleId,date,amount?pending.payment:null);
  if(!await refresh())throw Error('Verified record refresh failed');
  localStorage.removeItem(key);status('Settlement confirmed');return;
 }catch(err){if(e===epoch){status('Settlement not confirmed: '+String(err.message||'Unknown error')+'. Refresh and verify before retrying.');}}
 finally{deliverySettlementBusy=false;button.disabled=false;}
}
function render(){if(!data)return;const gm=isManager();
 gmReturnUI ||= SanMawReturnUI.create({root:$('gmReturnPanel'),viewer:()=>isManager()&&auth?.currentUser&&stageFacade?{role:'gm',uid:auth.currentUser.uid,key:auth.currentUser.uid+':'+epoch}:null,facade:()=>stageFacade,today,lock:()=>{if(submitting||deliverySettlementBusy||localStorage.getItem(stagePendingKey))return false;submitting=true;return true;},unlock:()=>{submitting=false;},refresh:async()=>{if(!await refresh())throw Error('Refresh required');}});
 gmReturnUI.setSources(data);
 $('finance').hidden=!gm;if(gm)renderFinance(data.finance);else $('financialSummary').replaceChildren();
 $('stockTotal').textContent=String(data.stocks.length);$('unitTotal').textContent=String(data.stocks.reduce((n,r)=>n+Number(r.qty||0),0));$('salesTotal').textContent=String(data.sales.length);$('deliveryTotal').textContent=String(gm?data.openDeliveryCount??data.deliveries.filter(x=>!x.isCompleted).length:data.deliveries.filter(x=>!x.isCompleted).length);
 $('gmShortcuts').hidden=!gm;$('bottomOverview').hidden=!gm;
 renderStocks();
 table('sales',[['Date','date',(v,r)=>v+(r.customOrderId&&v>today()?' · Future-dated':'')],['Item','itemName'],['Qty','qty'],['Total','total',fmt],['Initial method','paymentType'],['Receipts','payments',(v,r)=>(gm&&r.reportPayment?r.reportPayment.receipts:Array.isArray(v)?v:[]).map(p=>p.date+' · '+p.paymentType+' · '+fmt(p.amount)+(gm&&p.date>today()?' · Future-dated':'')).join('; ')||'—'],['Payment status','remaining',(v,r)=>{const report=gm?r.reportPayment:null,adj=gm&&r.customOrderId?stageFacade.returns.asOfCustom(r.customOrderId,data.to):null,rem=report?Math.max(0,report.remaining-(adj?.credited||0)+(adj?.refunded||0)):Number(v||0),ret=gm?stageFacade.returns.summary(r.customOrderId?'custom':'basket',r.customOrderId||String(r.id)):{credited:r.returnCredits,refunded:r.refunds};return (rem>0?'Balance due: '+fmt(rem):ret?.credited?'Settled':'Paid')+(ret?.credited?' · Return '+fmt(ret.credited)+' / refund '+fmt(ret.refunded):'')+(report?' · as of '+data.to+(report.uncertain?' · receipt date uncertain':''):' · As of manager sync');}],['Fulfillment','fulfillment',(v,r)=>v==='delivery'?'Delivery':v==='pickup'?'Self pickup':r.deliveryType||'Legacy'],['Delivery date','deliveryDate'],...(gm?[['COGS','totalCogs',fmt],['Action','id',(v,r)=>r.customOrderId?'Use Custom Orders':Number(r.remaining||0)>0?settlementControl('collect',r):'—']]:[])],data.sales);
 table('purchases',[['Date','date'],['Item','title'],['Supplier','supplier'],['Amount','amount',fmt],['Payment','paymentType']],data.purchases||[]);
 const sr=$('suppliers');sr.replaceChildren();if(!(data.suppliers||[]).length)empty(sr,'Supplier စာရင်း မရှိသေးပါ။');else for(const sup of data.suppliers){const box=make('section');box.className='section-heading';const details=make('div');details.append(make('strong',sup.name),make('p',sup.phone));box.append(details);if(/^[+0-9 ()-]+$/.test(sup.phone)){const a=make('a','ခေါ်ဆိုမည်');a.href='tel:'+sup.phone.replace(/[^+0-9]/g,'');box.append(a);}sr.append(box);}
 table('expenses',[['Date','date'],['Title','title'],['Category','category'],['Amount','amount',fmt]],data.expenses);
 table('workers',[['Worker','name'],['Role','role'],['Attendance','attendance',v=>Object.entries(v||{}).map(([d,s])=>d+': '+s).join(', ')||'Not recorded']],data.workers);
 table('deliveries',[['Delivery due date / အပ်ရမည့်ရက်','pickupDate'],...(gm?[['Actual completed date / အပ်နှံပြီးရက်','completedAt']]:[]),['Customer','custName'],['Address','where'],['Phone','phone'],['Day','day'],['Note','note'],['Payment','remaining',(v,r)=>{if(r.saleId==null)return 'Manual / legacy';const report=gm?r.reportPayment:null,adj=gm&&r.customOrderId?stageFacade.returns.asOfCustom(r.customOrderId,data.to):null,rem=report?Math.max(0,report.remaining-(adj?.credited||0)+(adj?.refunded||0)):Number(v||0);return(rem>0?'COD due: '+fmt(rem):adj?.credited?'Settled':'Paid')+(report?' · as of '+data.to+(report.uncertain?' · receipt date uncertain':''):gm?' · linked sale unavailable':' · As of manager sync');}],['Status','isCompleted',(v,r)=>gm&&r.reportStatus?r.reportStatus:(v?'Completed':r.isArrived?'Arrived':'Pending')],...(gm?[['Action','saleId',(v,r)=>v!=null&&!r.isCompleted?settlementControl('complete',r):'—']]:[])],gm?data.deliveries.filter(d=>!(d.deliveryType==='Custom Order'&&d.completedAt>today())):data.deliveries);
 $('gmOrdersNav').hidden=!gm;if(gm){gmOrders ||= SanMawCustomOrderUI.createController({root:$('gmCustomOrders'),viewer:()=>isManager()&&auth?.currentUser?{role:'gm',key:auth.currentUser.uid+':'+epoch}:null,store:()=>store,serverTime,today,returnSummary:id=>stageFacade?.returns.summary('custom',id),recordWrite:async ({action,input,orderId,revision,actionId})=>{
 const key='sanmaw-v360-custom-gm',prior=JSON.parse(localStorage.getItem(key)||'null'),payload={uid:auth.currentUser.uid,action,input,orderId,revision,actionId};
 if(prior&&JSON.stringify(prior)!==JSON.stringify(payload))throw Error('Previous custom order action pending; resume first');
 localStorage.setItem(key,JSON.stringify(payload));await stageFacade.custom.transition(orderId,actionId,action,input,revision);
 const f=new FormData($('range')),r=await stageFacade.load({from:f.get('from'),to:f.get('to')},today());localStorage.removeItem(key);return r.ledger;
 },lock:()=>!submitting&&!deliverySettlementBusy&&!localStorage.getItem(stagePendingKey),onCommitted:(raw)=>{const range=new FormData($('range')),from=range.get('from'),to=range.get('to');if(!from||!to||from>to)return;++refreshSequence;++queueSequence;data=SanMawCore.snapshot(raw,role,{from,to});data.finance=stageFacade.latestFinancial();data.customOrders=raw.customOrders||[];data.openDeliveryCount=(raw.preorders||[]).filter(p=>!p.isCompleted).length+SanMawCustomOrders.scheduledDeliveries(raw,null,today()).length;render();showFields();const cash=Number(data.finance?.breakdown?.Cash?.inflow||0)-Number(data.finance?.breakdown?.Cash?.outflow||0);gmCash?.setDate(from===to?from:null,cash,{force:true}).catch(()=>{});gmClosing?.setDate(from===to?from:null);refreshQueue().catch(()=>{});},onRefresh:async()=>{if(await refresh())showFields();}});gmOrders.render(data);SanMawCustomOrderUI.deliveryPanel($('gmCustomDelivery'),data,{from:data.from,to:data.to},()=>navigate('orders'),today());}else{gmOrders?.reset();$('gmCustomDelivery').replaceChildren();}
}
async function refresh(){
 const e=epoch,seq=++refreshSequence;++queueSequence;gmClosing?.reset();
 const f=new FormData($('range')),from=f.get('from'),to=f.get('to');
 const current=()=>e===epoch&&seq===refreshSequence&&$('range').elements.from.value===from&&$('range').elements.to.value===to;
 if(!await requireSession()||!current())return;
 if(!isManager())staffPendingReady=false;
 try{
  if(!from||!to||from>to)throw Error('Invalid date range.');status('Checking selected date range…');
  if(isManager()){
   stageFacade ||= SanMawRecordFacade.makeBrowserFacade({firebase,store,user:auth.currentUser,role:'gm'});const state=await stageFacade.load({from,to},today());if(!current())return;const raw=state.ledger;data=SanMawCore.snapshot(raw,role,{from,to});data.finance=stageFacade.latestFinancial();data.customOrders=raw.customOrders||[];
   // The Overview represents all pending fulfillment, including overdue or future dates.
   // Keep the detailed delivery list scoped to the selected scheduled date range.
   data.openDeliveryCount=(raw.preorders||[]).filter(p=>!p.isCompleted).length+SanMawCustomOrders.scheduledDeliveries(raw,null,today()).length;
  } else {
   staffFacade ||= SanMawRecordFacade.makeStaffBrowserFacade({firebase,store,user:auth.currentUser,role:'staff'});
   const r=await staffFacade.load({from,to,today:today(),pageSize:100});if(!current())return;data=r.view;nextStockSku=r.nextSku?[r.nextSku]:null;staffPendingReady=true;

  }
  $('dateSummary').textContent=(from===to?from+' · MMT':from+' – '+to+' · MMT')+(to>today()?' · Future-dated records included':'');
  $('role').textContent=role==='gm'?'GM Mode':ownerStaffMode?'Staff Mode (Admin account)':'Staff Mode';render();$('app').hidden=false;$('app').dataset.mode=isManager()?'gm':'staff';$('menuJump').hidden=false;$('headerMode').textContent=$('role').textContent;$('publishView').hidden=true;$('staffNav').hidden=false;$('gmOverview').hidden=!isManager();pane(staffPane);
  status(isManager()?'Staging POS records checked.':'Staff view as of '+(data.publishedAt?.toDate?.().toLocaleString()||'last manager sync')+'. Pending submissions are not yet part of the confirmed ledger.');
  if(isManager()&&$('range').elements.from.value===from&&$('range').elements.to.value===to){
    const cash=Number(data.finance?.breakdown?.Cash?.inflow||0)-Number(data.finance?.breakdown?.Cash?.outflow||0);
    // Do not let a failed opening-cash read hide the rest of the POS.
    await gmCash?.setDate(from===to?from:null,cash,{force:true});if(current())await gmClosing?.setDate(from===to?from:null);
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
 if(!isManager()||!stageFacade)return;
 const btn=$('downloadLedgerBackup'),e=epoch,uid=auth.currentUser?.uid;btn.disabled=true;btn.textContent='Preparing verified backup…';
 try{
  const file=$('previousRecordBackup')?.files?.[0];let previous=null;
  if(file){btn.textContent='Checking previous backup…';previous=JSON.parse(await file.text());await stageFacade.validateBackup(previous);}
  const bundle=await stageFacade.backup({businessDate:today(),previous,onProgress:msg=>{if(e===epoch)btn.textContent=msg;}});
  if(e!==epoch||auth.currentUser?.uid!==uid||!isManager())throw Error('Account changed during backup; sign in again.');
  const blob=new Blob([JSON.stringify(bundle)],{type:'application/json'}),url=URL.createObjectURL(blob),a=make('a');
  a.href=url;a.download='San-Maw-POS-v4-Backup-'+bundle.businessDate+'-'+new Date().toISOString().slice(11,19).replaceAll(':','')+'Z.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('Verified v4 backup downloaded. '+bundle.photoStats.reused+' unchanged photos reused; '+bundle.photoStats.fetched+' fetched. Keep it private.');
 }catch(err){if(e===epoch)status('Backup failed: '+String(err.message||err));}
 finally{btn.disabled=false;btn.textContent='Download data backup';}
}
$('downloadLedgerBackup').onclick=backupLedger;
const backupOptions=make('details');backupOptions.className='metric-note';const summary=make('summary','Backup photo reuse (optional)');const label=make('label','Select a previous verified v4 backup');const input=make('input');input.type='file';input.accept='application/json,.json';input.id='previousRecordBackup';label.append(input);backupOptions.append(summary,label,make('p','Unchanged verified photos are reused; the download still contains a complete backup. Leave empty for an independent full backup.'));$('downloadLedgerBackup').after(backupOptions);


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
 const rows=gm?await stageFacade.approvals.list():await staffFacade.requests.list();
 docs=rows.map(row=>({doc:{id:row.id,data:()=>({...row,submittedAt:row.createdAt})},source:null}));
 if(!current())return;
 if(!gm){assignStaffPending(docs);if(data)renderStocks();}
 const root=$('queue');root.replaceChildren();$('queueHint').textContent=gm?'Review staff submissions, including stock edits/deletes. Accepting updates the ledger and staff view together.':'Pending requests remain visible. Approved / Rejected requests can be removed from your list; audit history is retained.';
 const count=docs.filter(({doc})=>['pending','processing'].includes(doc.data().status)).length;$('queueCount').textContent=String(count);$('queueCount').hidden=count===0;$('mobileQueueCount').textContent=String(count);$('mobileQueueCount').hidden=count===0;$('pendingTotal').textContent=String(count);if(!docs.length){empty(root,'No submissions.');return;}
 for(const {doc,source} of docs){
   const row=doc.data(),card=make('section'),label=row.status==='accepted'?'Approved':row.status==='rejected'?'Rejected':row.status==='processing'?'Processing':'Pending';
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
   if(gm&&['pending','processing'].includes(row.status)){
    const accept=make('button',row.status==='processing'?'Resume approval':'Approve'),reject=make('button','Reject');reject.className='reject';
    const process=async approve=>{if(!confirm(approve?'Approve and apply this verified request?':'Reject this request?'))return;accept.disabled=reject.disabled=true;try{if(approve)await stageFacade.approvals.apply(doc.id);else await stageFacade.approvals.reject(doc.id,'Rejected by manager');await refresh();showFields();}catch(e){status('Approval not confirmed: '+String(e.message||e));}finally{accept.disabled=reject.disabled=false;}};
    if(row.status==='processing')reject.hidden=true;
    accept.onclick=()=>process(true);reject.onclick=()=>process(false);card.append(accept,reject);
   }else if(!gm&&row.actorUid===uid&&terminalStatus(row.status)){const dismiss=make('button','Dismiss reviewed request');dismiss.type='button';dismiss.className='secondary';dismiss.onclick=async()=>{try{await staffFacade.requests.dismiss(doc.id);await refreshQueue();}catch(e){status('Dismiss not confirmed: '+String(e.message||e));}};card.append(dismiss);
   }
   root.append(card);
 }
}
$('publishView').onclick=()=>refresh();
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
let stageCartCache=new Map();
function stageSaleStocks(){const m=new Map((data?.stocks||[]).map(r=>[r.sku,r]));for(const [k,v] of stageCartCache)m.set(k,v);return [...m.values()]}
function buildSaleCart(root,onChange){stageCartCache=new Map();
 const cart=make('section');cart.id='saleCart';cart.className='sale-cart';
 const top=make('div');top.className='sale-cart-heading';const heading=make('h3','Order items'),counter=make('small');counter.id='saleCartCount';
 const add=make('button','+ Add product');add.type='button';add.className='secondary';add.id='addSaleLine';top.append(heading,counter,add);cart.append(top);
 const rows=make('div');rows.id='saleCartRows';cart.append(rows);
 const warning=make('p');warning.id='saleCartFeedback';warning.className='metric-note';warning.setAttribute('aria-live','polite');cart.append(warning);root.append(cart);
 const available=stageSaleStocks().filter(x=>Number(x.qty)>0);
 const entries=()=>Array.from(rows.children);
 const selected=()=>new Set(entries().map(r=>r.cartInputs.sku.value));
 const update=()=>{
  const used=selected();
  for(const row of entries()){
   const f=row.cartInputs,st=stageSaleStocks().find(x=>x.sku===f.sku.value);
   f.qty.max=String(st?.qty??0);
   for(const opt of f.sku.options)opt.disabled=opt.value!==f.sku.value&&used.has(opt.value);
   f.remove.disabled=rows.children.length===1;
   f.subtotal.textContent='Subtotal: '+fmt(Math.max(0,Number(f.qty.value||0)*Number(f.price.value||0)));
  }
  counter.textContent=rows.children.length+' / '+MAX_SALE_LINES+' products';add.disabled=rows.children.length>=MAX_SALE_LINES;
  let total=0;
  try{total=validatedSaleCart(rows,stageSaleStocks()).total;warning.textContent='';}
  catch(err){warning.textContent=err.message;total=entries().reduce((sum,r)=>sum+Math.max(0,Number(r.cartInputs.qty.value||0)*Number(r.cartInputs.price.value||0)),0);}
  onChange(total);
 };
 const addRow=()=>{
  const used=selected(),next=available.find(x=>!used.has(x.sku));
  if(rows.children.length>=MAX_SALE_LINES)return;
  const row=make('div');row.className='sale-cart-line';
  const skuLabel=field('cartSku','Product',{options:[{value:'',label:'Search or choose product'},...available.slice(0,50).map(st=>({value:st.sku,label:st.sku+' · '+st.name+' ('+st.qty+' left)'}))]}),sku=skuLabel.querySelector('select');
  const quantityLabel=field('cartQty','Qty',{type:'number',value:'1'}),qty=quantityLabel.querySelector('input');
  const priceLabel=field('cartPrice','Unit price (Ks)',{type:'number',value:String(next?.salePrice??'')}),price=priceLabel.querySelector('input');
  // Cart is serialized explicitly, so repeating form control names never overwrite another item's data.
  for(const input of [sku,qty,price])input.removeAttribute('name');
  if(next&&!Array.from(sku.options).some(o=>o.value===next.sku)){const o=make('option',next.sku+' · '+next.name);o.value=next.sku;sku.append(o);}sku.value=next?.sku??'';qty.min='1';qty.step='1';price.min='0.000001';
  const remove=make('button','Remove');remove.type='button';remove.className='secondary';remove.setAttribute('aria-label','Remove product');
  const subtotal=make('small');subtotal.className='cart-line-total';const searchLabel=make('label','Search by SKU or name'),search=make('input');search.type='search';search.placeholder='Type SKU or name';searchLabel.append(search);
  let searchSeq=0,searchTimer=null;
  search.addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(async()=>{const seq=++searchSeq,term=search.value.trim(),previous=sku.value,uid=auth?.currentUser?.uid;try{
    let matches;if(isManager()){const k=term.toLowerCase();matches=stageSaleStocks().filter(st=>Number(st.qty)>0&&(!k||st.sku.toLowerCase().includes(k)||st.name.toLowerCase().includes(k))).slice(0,50)}else{
      if(!staffFacade||!term)return;const [a,b]=await Promise.all([staffFacade.inventory.page({size:30,field:'sku',prefix:term}),staffFacade.inventory.page({size:30,field:'name',prefix:term})]);matches=[...new Map([...a.rows,...b.rows].filter(st=>Number(st.qty)>0).map(st=>[st.sku,st])).values()].slice(0,50);
    }
    if(seq!==searchSeq||auth?.currentUser?.uid!==uid||!row.isConnected)return;
    const current=stageSaleStocks().find(st=>st.sku===previous);for(const st of matches){const {id,...safe}=st;if(!isManager())stageCartCache.set(st.sku,safe)}
    const visible=[...new Map([...(current?[current]:[]),...matches].map(st=>[st.sku,st])).values()];
    const blank=make('option','Choose product');blank.value='';sku.replaceChildren(blank);for(const st of visible){const opt=make('option',st.sku+' · '+st.name+' ('+st.qty+' left)');opt.value=st.sku;sku.append(opt)}
    sku.value=previous;update();
  }catch(e){warning.textContent='Search not confirmed: '+String(e.message||e)}},300)});
 row.append(searchLabel,skuLabel,quantityLabel,priceLabel,remove,subtotal);
  row.cartInputs={sku,qty,price,remove,subtotal};rows.append(row);
  sku.addEventListener('change',()=>{const st=stageSaleStocks().find(x=>x.sku===sku.value);price.value=String(st?.salePrice??'');update();});
  for(const x of [qty,price]){x.addEventListener('change',update);x.addEventListener('input',update);}
  remove.onclick=()=>{if(rows.children.length<=1)return;row.remove();update();};update();
 };
 add.onclick=addRow;
 addRow();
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
 try{const cart=validatedSaleCart($('saleCartRows'),stageSaleStocks());input.items=cart.items;total=cart.total;}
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
 if(!isManager()){
   if(!staffFacade)throw Error('Staff session required');
   const key='sanmaw-v360-staff-pending',prior=JSON.parse(localStorage.getItem(key)||'null'),r=prior??{uid,fingerprint,id:requestId,action,payload:input};
   if(r.uid!==uid||r.fingerprint!==fingerprint)throw Error('Resume previous exact request first');
   localStorage.setItem(key,JSON.stringify(r));
   await staffFacade.requests.submit(r.id,r.action,r.payload);
   localStorage.removeItem(key);pending=null;await refresh();pane('queue');$('staffOutcome').textContent='Submitted for review. No confirmed stock or profit has changed.';$('staffOutcome').hidden=false;return;
 }
 if(!stageFacade)throw Error('Manager access required');
 const prior=JSON.parse(localStorage.getItem(stagePendingKey)||'null');
 let staged=prior;
 if(staged&&(staged.uid!==uid||staged.fingerprint!==fingerprint)){throw Error('Resume previous pending action first');}
 if(!staged){
   if(action==='sale')staged={uid,fingerprint,action,intent:stageFacade.prepareSale(input,'sale-'+requestId,'receipt-'+requestId)};
   else if(action==='expense'||action==='purchase')staged={uid,fingerprint,action,id:requestId,input};
   else{
    const raw=stageFacade.getLedger();let intent=null;
    if(action==='stock'){const id='stock-'+requestId,photo=input.jpeg?{id:'photo-'+requestId,jpeg:input.jpeg}:null;intent={kind:'stocks',id,change:'change-'+requestId,op:'create',revision:0,data:{...input,photoId:photo?.id??''},photo};}
    else if(stockChange(action)){
      const old=raw.stocks.find(st=>st.sku===input.targetSku);if(!old||JSON.stringify(SanMawCore.stockFingerprint(old))!==JSON.stringify(input.before)||Number(old.cogs)!==Number(input.beforeCogs))throw Error('Stock changed; refresh and review');
      const photo=input.jpeg?{id:'photo-'+requestId,jpeg:input.jpeg}:null;
      intent={kind:'stocks',id:old.id,change:'change-'+requestId,op:action==='stock_delete'?'archive':'edit',revision:old.revision,data:{...input,photoId:photo?.id??(input.removePhoto?'':old.photoId||'')},photo};
    }else if(action==='supplier')intent={kind:'suppliers',op:'create',id:'supplier-'+requestId,data:input};
    else if(action==='attendance'){const w=raw.workers.find(x=>String(x.id)===String(input.workerId));if(!w)throw Error('Worker changed; refresh');intent={kind:'attendance',id:w.id,change:'attendance-'+requestId,date:input.date,status:input.status,revision:w.attendanceRevisions?.[input.date]??0};}
    else if(action==='delivery')intent={kind:'standalone',id:'deli-'+requestId,change:'change-'+requestId,op:'create',revision:0,data:input};
    else throw Error('Action not available in this version');
    staged={uid,fingerprint,action:'mutation',intent};
   }
   localStorage.setItem(stagePendingKey,JSON.stringify(staged));
 }
 await resumeStagedGM();
 return;
}catch(err){
 const msg=String(err.message||'error'),code=String(err.code||'');
 const definite=['permission-denied','invalid-argument','already-exists','failed-precondition','not-found'].includes(code)||/PERMISSION_DENIED|permission-denied|INVALID_ARGUMENT|^invalid-|^duplicate-|^unknown-|^insufficient-stock$|^existing-attendance-requires-owner-review$|^stock-has-sales$|^stock-changed-reopen-request$|^stock-cost-changed-reopen$/.test(msg);
 if(definite){pending=null;$('recordStatus').textContent='Not saved: '+msg+'. Correct the form and try again.';}
 else $('recordStatus').textContent='Not confirmed: '+msg+'. If network failed, retry the same record.';
}finally{$('save').disabled=false;}}
async function resumeStagedGM(){
 const staged=JSON.parse(localStorage.getItem(stagePendingKey)||'null');
 if(!staged||!stageFacade||!isManager()||staged.uid!==auth.currentUser?.uid){$('recordStatus').textContent='No pending entry to resume.';return;}
 try{
   if(staged.action==='sale'){const reply=await stageFacade.submitPreparedSale(staged.intent);if(!reply.posted||reply.recoveryPending)throw Error('Sale recovery needs retry');}
   else if(staged.action==='mutation')await stageFacade.applyMutation(staged.intent);else await stageFacade.catalog.addOutflow(staged.action==='expense'?'expenses':'purchases',staged.id,staged.input);
   if(!await refresh())throw Error('Refresh verified records before continuing');
   localStorage.removeItem(stagePendingKey);pending=null;$('recordStatus').textContent='Confirmed and saved to POS.';showFields();
 }catch(e){$('recordStatus').textContent='Operation retained for safe retry: '+String(e.message||e);}
}
document.addEventListener('DOMContentLoaded',()=>{function renderRecovery(){const b=$('stageResumeGM');if(!b)return;try{const r=JSON.parse(localStorage.getItem(isManager()?stagePendingKey:'sanmaw-v360-staff-pending')||'null');b.hidden=!(role&&auth?.currentUser?.uid&&r?.uid===auth.currentUser.uid)}catch{b.hidden=true}}renderRecovery();setInterval(renderRecovery,1000);$('stageResumeGM').onclick=async()=>{
 if(isManager())return resumeStagedGM();
 const key='sanmaw-v360-staff-pending',r=JSON.parse(localStorage.getItem(key)||'null');if(!r||!staffFacade||r.uid!==auth?.currentUser?.uid)return;
 try{await staffFacade.requests.submit(r.id,r.action,r.payload);localStorage.removeItem(key);pending=null;await refresh();pane('queue');}catch(e){status('Request retained: '+String(e.message||e));}
 };
 const controls=$('stockSearch').closest('.stock-controls'),next=make('button','Next →'),previous=make('button','← Previous'),scope=make('select'),label=make('label','Search by');
 next.type=previous.type='button';next.id='stageNextStockPage';previous.id='stagePreviousStockPage';scope.id='stageStaffSearchField';
 for(const [value,name] of [['sku','SKU starts with'],['name','Name starts with']]){const opt=make('option',name);opt.value=value;scope.append(opt)}label.append(scope);controls.append(label,previous,next);
 let cursor=null,history=[],serial=0,searchTimer=null;
 async function staffPage(reset=false,back=false){if(!staffFacade||isManager()||!data)return;const seq=++serial,uid=auth?.currentUser?.uid;try{
 if(reset){cursor=null;history=[]}else if(back){cursor=history.pop()??null}else{if(!nextStockSku)return;history.push(cursor);cursor=nextStockSku}
 const page=await staffFacade.inventory.page({size:50,field:scope.value,prefix:$('stockSearch').value,cursor});
 if(seq!==serial||auth?.currentUser?.uid!==uid||!data)return;
 data.stocks=page.rows.map(({id,...r})=>r);nextStockSku=page.next;previous.disabled=!history.length;renderStocks();
 }catch(e){status('Stock search not confirmed: '+String(e.message||e));}}
 previous.onclick=()=>{if(isManager()){stageGMPage=Math.max(0,stageGMPage-1);renderStocks()}else staffPage(false,true)};
 next.onclick=()=>{if(isManager()){stageGMPage++;renderStocks()}else staffPage()};
 const schedule=()=>{if(isManager())return;clearTimeout(searchTimer);searchTimer=setTimeout(()=>staffPage(true),300)};
 $('stockSearch').addEventListener('input',schedule);scope.addEventListener('change',schedule);
 
});
$('entry').addEventListener('submit',async e=>{e.preventDefault();if(submitting)return;submitting=true;$('save').disabled=true;try{await submitRecord(e);}finally{submitting=false;$('save').disabled=false;}});
$('showUpcomingDeliveries').onclick=async()=>{const from=today(),to=new Date(Date.parse(from)+30*86400000).toISOString().slice(0,10);$('range').elements.from.value=from;$('range').elements.to.value=to;if(await refresh())showFields();};
$('stockRefreshStatus').onclick=async()=>{if(isManager()||!role)return;const btn=$('stockRefreshStatus');btn.disabled=true;try{await refresh();}finally{btn.disabled=false;}};
$('stockMode').addEventListener('change',renderStocks);$('stockFilter').addEventListener('change',renderStocks);$('stockSearch').addEventListener('input',renderStocks);
const invalidateRangeRead=()=>{++refreshSequence;++queueSequence;invalidateOpeningCash();};
for(const field of [$('range').elements.from,$('range').elements.to]){field.addEventListener('input',invalidateRangeRead);field.addEventListener('change',invalidateRangeRead);}
$('range').addEventListener('submit',async e=>{e.preventDefault();if(await refresh())showFields();});$('action').addEventListener('change',showFields);$('loginForm').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.target);try{await auth.signInWithEmailAndPassword(f.get('email'),f.get('password'));e.target.reset();}catch{status('Login failed. Check credentials.');}});$('signOut').addEventListener('click',()=>auth.signOut());
try{firebase.initializeApp(window.SAN_MAW_FIREBASE_CONFIG);auth=firebase.auth();store=firebase.firestore();auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(()=>status('Session persistence unavailable.'));$('range').elements.from.value=today();$('range').elements.to.value=today();auth.onAuthStateChanged(async user=>{const e=++epoch;stageFacade?.close();stageFacade=null;staffFacade=null;nextStockSku=null;gmOrders?.reset();$('gmOrdersNav').hidden=true;$('gmCustomDelivery').replaceChildren();invalidateOpeningCash();SanMawPhotos.clear();role=null;gmReturnUI?.reset();ownerStaffMode=false;staffExpiry=0;staffPane='stock';returnPane='stock';$('headerMode').textContent='Secure POS • Staff & GM';$('queueCount').hidden=true;data=null;pending=null;staffPendingStock=new Map();staffPendingNew=[];staffPendingReady=false;$('pendingNewStockPanel').hidden=true;$('pendingNewStock').replaceChildren();$('app').hidden=true;$('menuJump').hidden=true;$('staffOutcome').hidden=true;$('staffOutcome').textContent='';$('adminReturn').hidden=true;$('financialSummary').textContent='';for(const id of ['stocks','sales','expenses','workers','deliveries','purchases','suppliers','fields'])$(id).replaceChildren();$('login').hidden=!!user;$('signOut').hidden=!user;if(!user){status(expiredStaff?'Staff session expired after 30 days. Sign in again.':'Sign in with the assigned account.');expiredStaff=false;return;}try{const roleDoc=await store.collection('sanmaw_roles').doc(user.uid).get();if(e!==epoch)return;const assigned=roleDoc.exists?roleDoc.data().role:null;if(assigned==='admin'){$('adminReturn').hidden=false;if(!requestedStaffMode){status('Admin account: use the original Admin POS. GM Mode requires the assigned GM account. Sign out to switch.');return;}ownerStaffMode=true;role='staff';}else if(['gm','staff'].includes(assigned)){if(assigned==='gm'&&requestedStaffMode){status('GM account verified. Opening GM Mode…');location.replace('./operations.html');return;}role=assigned;}else{status('Account role not assigned.');return;}staffPane=isManager()?'all':'stock';returnPane=staffPane;if(role==='staff'){const token=await user.getIdTokenResult();if(e!==epoch)return;staffExpiry=Date.parse(token.authTime)+STAFF_SESSION_MS;if(!await requireSession())return;}await refresh();if(e===epoch)showFields();}catch{status('Cannot verify account permissions.');}});}catch{status('POS initialization failed.');}
})();
