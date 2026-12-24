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
       const d=await tx.get(main);if(!d.exists)throw Error('Missing ledger.');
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
