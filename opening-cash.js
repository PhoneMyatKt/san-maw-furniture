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
