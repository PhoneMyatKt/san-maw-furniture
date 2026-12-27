'use strict';
(() => {
 const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
 async function pendingStockRequests(store){
   const query=store.collection('sanmaw_stock_approvals').where('status','==','pending'),docs=[];let last=null;
   do{const page=await (last?query.startAfter(last):query).limit(100).get();docs.push(...page.docs);last=page.docs.length===100?page.docs[page.docs.length-1]:null;}while(last);
   return docs;
 }
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Yangon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 async function resolve({store,uid,id,approve,serverTime}){
   const ref=store.doc('sanmaw_stock_approvals/'+id),main=store.doc('sanmaw_furniture_store/main_data');
   return store.runTransaction(async tx=>{
     const snap=await tx.get(ref);if(!snap.exists)throw Error('Missing approval.');
     const row=snap.data();if(row.status!=='pending')throw Error('Already processed.');
     if(approve){
       const d=await tx.get(main);if(!d.exists)throw Error('Missing ledger.');SanMawLedgerValidation.assertOrdinaryLedger(d.data());
       const photoId='req_'+id.replace(/[^A-Za-z0-9_-]/g,'').slice(-70);
       const next=SanMawCore.applyStockChange(d.data(),'admin',row.action,row.payload,photoId);
       if(row.payload.jpeg){
         if(!SanMawPhotos.validPhoto(row.payload.jpeg))throw Error('Invalid photo.');
         tx.set(store.doc('sanmaw_stock_photos/'+photoId),{jpeg:row.payload.jpeg,updatedAt:serverTime()});
       }
       tx.set(main,next);tx.set(store.doc('sanmaw_staff_view/current'),{...SanMawCore.staffView(next,today()),publishedAt:serverTime()});
     }
     tx.update(ref,{status:approve?'accepted':'rejected',processedBy:uid,processedAt:serverTime(),reason:approve?'Approved by Admin':'Rejected by Admin'});
   });
 }
 async function render({root,store,uid,allowed,serverTime,toast,onBusy,onCount}){
   if(!allowed())return;
   root.replaceChildren(node('p','Approval တောင်းဆိုချက်များကို စစ်ဆေးနေပါသည်…','text-xs text-slate-500'));
   try {
     const docs=await pendingStockRequests(store);
     if(!allowed())return;root.replaceChildren();onCount?.(docs.length);
     if(!docs.length){root.append(node('p','Stock ပြင် / ဖျက်ရန် Approval မရှိသေးပါ။','text-xs text-slate-500'));return;}
     for(const doc of docs){const row=doc.data(),p=row.payload;const card=node('article',undefined,'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3');
       card.append(node('h3',(row.action==='stock_edit'?'Stock ပြင်ရန်':'Stock ဖျက်ရန်')+' · '+p.targetSku,'font-bold text-sm'));
       const summary=v=>[v.name,v.category,'Qty: '+v.qty,'Price: '+Number(v.salePrice).toLocaleString()+' Ks'].join(' • ');
       card.append(node('p','မူလ: '+summary(p.before),'text-xs text-slate-500'));
       if(row.action==='stock_edit')card.append(node('p','အသစ်: '+p.sku+' • '+summary(p),'text-sm font-semibold'),node('p',p.jpeg?'ဓာတ်ပုံအသစ်':p.removePhoto?'ဓာတ်ပုံဖယ်ရန်':'ဓာတ်ပုံမပြောင်းပါ','text-xs text-slate-500'));
       if(p.jpeg&&SanMawPhotos.validPhoto(p.jpeg)){const img=node('img');img.src=SanMawPhotos.validSrc(p.jpeg);img.alt='Requested product photo';img.style.maxWidth='160px';card.append(img);}
       const controls=node('div',undefined,'flex gap-2');const ok=node('button','ခွင့်ပြုမည် (Approve)','bg-emerald-700 text-white rounded-xl px-4 py-2 text-xs font-bold'),no=node('button','ပယ်ချမည်','bg-rose-50 text-rose-700 rounded-xl px-4 py-2 text-xs font-bold');controls.append(ok,no);card.append(controls);root.append(card);
       const process=async approve=>{if(!allowed()||!confirm(approve?'အတည်ပြုမည်လား။':'ပယ်ချမည်လား။'))return;ok.disabled=no.disabled=true;onBusy?.(true);try{await resolve({store,uid,id:doc.id,approve,serverTime});toast('Admin approval saved.','success');}catch(e){toast('မသိမ်းနိုင်ပါ: '+e.message,'error');}finally{onBusy?.(false);if(allowed())await render({root,store,uid,allowed,serverTime,toast,onBusy,onCount});}};
       ok.onclick=()=>process(true);no.onclick=()=>process(false);
     }
   }catch(e){if(allowed())root.replaceChildren(node('p','Approval များကို ဖတ်မရပါ: '+e.message,'text-xs text-rose-600'));}
 }
 window.SanMawStockApprovals={render,resolve};
})();

(()=>{'use strict';
 const labels={stock:'New stock / Stock အသစ်',sale:'Sale / အရောင်း',expense:'Expense / အသုံးစရိတ်',purchase:'Purchase / ကုန်ဝယ်',supplier:'Supplier',attendance:'Attendance',delivery:'Delivery / ပို့ဆောင်မှု'};
 const make=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
 const fmt=v=>Number(v||0).toLocaleString('en-US')+' Ks';const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Yangon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const generations=new WeakMap();
 async function pending(store){const q=store.collection('sanmaw_staff_entries').where('status','==','pending'),docs=[];let last=null;do{const page=await(last?q.startAfter(last):q).limit(100).get();docs.push(...page.docs);last=page.docs.length===100?page.docs.at(-1):null;}while(last);return docs;}
 function requireLedger(snap){if(!snap.exists)throw Error('Missing ledger; no write performed.');const raw=snap.data();if(!raw||!Array.isArray(raw.stocks)||!Array.isArray(raw.sales)||['stocks','sales','preorders','expenses','purchases','suppliers','workers','approvals'].some(k=>Object.hasOwn(raw,k)&&!Array.isArray(raw[k])))throw Error('Invalid ledger; no write performed.');SanMawCustomOrders.validateLedger(raw);SanMawLedgerValidation.assertOrdinaryLedger(raw);return raw;}
 function staffInput(action,p,id){const {jpeg,...rest}=p;if(action==='sale')return {...rest,items:Array.isArray(p.items)?p.items.map(({sku,qty,unitPrice})=>({sku,qty,unitPrice})):[{sku:p.sku,qty:p.qty,unitPrice:p.unitPrice}]};if(action==='stock'&&jpeg){if(!SanMawPhotos.validPhoto(jpeg)||!SanMawPhotos.validId(id))throw Error('Invalid product photo.');return {...rest,photoId:id};}return rest;}
 async function resolve({store,uid,id,approve,serverTime,allowed}){if(!allowed())throw Error('Admin session no longer available.');const ref=store.doc('sanmaw_staff_entries/'+id),main=store.doc('sanmaw_furniture_store/main_data');return store.runTransaction(async tx=>{const entry=await tx.get(ref);if(!entry.exists)throw Error('Missing staff request.');const row=entry.data();if(!allowed()||row.status!=='pending'||!Object.hasOwn(labels,row.action)||!row.payload||typeof row.payload!=='object')throw Error('Already processed, invalid request or session ended.');if(!approve){tx.update(ref,{status:'rejected',processedBy:uid,processedAt:serverTime(),reason:'Rejected by Admin'});return;}
 const raw=requireLedger(await tx.get(main));if(!allowed())throw Error('Admin session ended.');const recordId=SanMawCore.nextRecordId(raw),next=SanMawCore.addRecord(raw,'staff',row.action,staffInput(row.action,row.payload,id),recordId);next.lastStaffEntryApproval={id,action:row.action,recordId};if(row.action==='attendance'){const index=raw.workers.findIndex(w=>String(w.id)===String(row.payload.workerId));if(index<0)throw Error('Worker no longer exists.');next.lastGmAttendance={index,date:row.payload.date,status:row.payload.status,recordId};}if(row.action==='stock'&&row.payload.jpeg){tx.set(store.doc('sanmaw_stock_photos/'+id),{jpeg:row.payload.jpeg,updatedAt:serverTime()});}
 tx.set(main,next);tx.set(store.doc('sanmaw_staff_view/current'),{...SanMawCore.staffView(next,today()),publishedAt:serverTime()});tx.update(ref,{status:'accepted',processedBy:uid,processedAt:serverTime(),recordId});});}
 async function render(opts){const {root,store,uid,allowed,serverTime,toast,onBusy,onCount}=opts;if(!allowed())return;const gen=(generations.get(root)||0)+1;generations.set(root,gen);const current=()=>allowed()&&generations.get(root)===gen;root.replaceChildren(make('p','Checking staff submissions…','text-xs text-slate-500'));try{const docs=await pending(store);if(!current())return;root.replaceChildren();onCount?.(docs.length);if(!docs.length){root.append(make('p','No pending staff entries.','text-xs text-slate-500'));return;}
 for(const doc of docs){const row=doc.data(),p=row.payload||{},card=make('article',undefined,'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3');card.dataset.entryId=doc.id;const head=make('div',undefined,'flex flex-wrap items-center justify-between gap-2');head.append(make('h3',labels[row.action]||'Unknown entry','font-bold text-sm'),make('span','Pending','text-xs font-semibold px-2 py-1 rounded-lg bg-amber-100 text-amber-900'));card.append(head);const details=make('dl',undefined,'grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs');for(const [k,v] of Object.entries(p)){if(k==='jpeg')continue;const field=make('div',undefined,'min-w-0 break-words');field.append(make('dt',k,'font-semibold'),make('dd',undefined,'break-words'));const dd=field.lastChild;if(k==='items'&&Array.isArray(v)){for(const line of v)dd.append(make('p',String(line.sku)+' · '+String(line.qty)+' × '+fmt(line.unitPrice)+' = '+fmt(Number(line.qty)*Number(line.unitPrice))));dd.append(make('strong','Order total: '+fmt(v.reduce((n,line)=>n+Number(line.qty)*Number(line.unitPrice),0))));}else dd.textContent=typeof v==='object'&&v!==null?JSON.stringify(v):String(v??'—');details.append(field);}card.append(details);if(p.jpeg&&SanMawPhotos.validPhoto(p.jpeg)){const img=make('img');img.src=SanMawPhotos.validSrc(p.jpeg);img.alt='Submitted product photo';img.style.cssText='max-width:160px;max-height:160px;object-fit:contain;border-radius:8px';card.append(img);}const actions=make('div',undefined,'flex flex-wrap gap-2'),ok=make('button','Approve','bg-emerald-700 text-white rounded-xl px-4 py-2 text-xs font-bold'),no=make('button','Reject','bg-rose-50 text-rose-700 rounded-xl px-4 py-2 text-xs font-bold');ok.type=no.type='button';ok.dataset.entryAction='approve';no.dataset.entryAction='reject';actions.append(ok,no);card.append(actions);root.append(card);
 const process=async approve=>{if(!current()||!confirm(approve?'Approve this verified staff submission?':'Reject this staff submission?'))return;ok.disabled=no.disabled=true;onBusy?.(true);try{await resolve({store,uid,id:doc.id,approve,serverTime,allowed:opts.sessionAllowed||allowed});toast('Staff submission '+(approve?'approved':'rejected')+'.','success');}catch(e){toast('Could not process: '+e.message,'error');}finally{onBusy?.(false);if(allowed())await render(opts);}};ok.onclick=()=>process(true);no.onclick=()=>process(false);
 }}catch(e){if(current())root.replaceChildren(make('p','Cannot check staff entries: '+e.message,'text-xs text-rose-600'));}}
 window.SanMawStaffEntryApprovals={render,resolve};
})();
