'use strict';
(function(){
 const fmt=n=>Number(n||0).toLocaleString('en-US')+' Ks';
 const el=(tag,text,cls)=>{const x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x;};
 const button=(text,fn,cls='co-button co-secondary')=>{const b=el('button',text,cls);b.type='button';b.onclick=fn;return b;};
 const field=(host,label,name,type='text')=>{const l=el('label',label),x=el('input');x.name=name;x.type=type;l.append(x);host.append(l);return x;};
 const methods=['Cash','K Pay','UAB Pay','Banking'];
 function create({root,viewer,facade,today,lock,unlock,refresh}){
  let session=null,seq=0,busy=false,preview=null,pending=null,sourceKey='',sources=[];
  const title=el('h3','Returns & Refunds / ပြန်အပ်နှံခြင်း'),hint=el('p','Record one inspected original sale line at a time. No money is transferred by this app.'),pick=el('select'),kind=el('select'),id=el('input'),load=button('Verify original sale',()=>loadPreview()),body=el('div'),status=el('p'),retry=button('Verify / retry pending record',()=>commit(pending), 'co-button'),details=el('details');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');retry.hidden=true;
  const option=(v,t)=>{const x=el('option',t);x.value=v;return x;};kind.append(option('basket','Ordinary sale'),option('custom','Custom order'));id.placeholder='Original sale / order ID';id.autocomplete='off';
  const wrap=(label,x)=>{const l=el('label',label);l.append(x);return l;};
  details.append(el('summary','Record return / refund'),hint,wrap('Select original record from current view',pick),wrap('Record type',kind),wrap('Original record reference',id),load,status,retry,body);
  root.replaceChildren(title,details);
  const storageKey=v=>'sanmaw-v370-return-pending-'+v.uid+'-'+v.role;
  const same=v=>viewer()?.key===v?.key;
  const note=t=>{status.textContent=t};
  function setSources(raw){
   const v=viewer();if(!v){root.hidden=true;root.setAttribute('aria-hidden','true');session=null;preview=null;pending=null;++seq;body.replaceChildren();id.value='';note('');sources=[];sourceKey='';pick.replaceChildren(option('','Choose record or enter ID'));kind.value='basket';retry.hidden=true;details.open=false;return;}
   root.hidden=false;root.removeAttribute('aria-hidden');
   if(session!==v.key){session=v.key;preview=null;pending=null;body.replaceChildren();id.value='';note('');++seq;try{pending=JSON.parse(localStorage.getItem(storageKey(v))||'null');}catch{note('Previous pending record cannot be read. Manager review required.');}retry.hidden=!pending;if(pending)note('A previous return is unconfirmed. Verify or retry the exact saved operation before entering another.');}
   const list=[...(raw.sales||[]).filter(s=>!s.customOrderId).map(s=>({kind:'basket',id:String(s.id),name:s.date+' · '+s.itemName+' · '+s.id})),...(raw.customOrders||[]).filter(s=>s.stage==='posted').map(s=>({kind:'custom',id:String(s.id),name:s.postedDate+' · '+s.itemName+' · '+s.id}))];
   const key=JSON.stringify(list);if(key!==sourceKey){sourceKey=key;sources=list;const old=pick.value;pick.replaceChildren(option('','Choose record or enter ID'));for(let i=0;i<list.length;i++)pick.append(option(String(i),list[i].name));if(old&&list[Number(old)]?.id===id.value)pick.value=old;}
   load.disabled=busy||!!pending;
  }
  pick.onchange=()=>{if(pick.value==='')return;const x=sources[Number(pick.value)];if(x){kind.value=x.kind;id.value=x.id;preview=null;body.replaceChildren();note('Verify the selected record.');}};
  const invalidate=()=>{if(!busy){preview=null;++seq;body.replaceChildren();}};id.oninput=invalidate;kind.onchange=invalidate;
  async function loadPreview(){
   const v=viewer();if(!v||busy||pending)return;const token=++seq;busy=true;load.disabled=true;body.replaceChildren();note('Checking original record and available quantity…');
   try{const p=await facade().returns.preview(kind.value,id.value.trim(),today());if(token!==seq||!same(v))return;preview=p;renderPreview(p);note('Original record verified.');}
   catch(e){if(token===seq&&same(v))note('Not verified: '+String(e.message||e));}
   finally{if(token===seq){busy=false;load.disabled=!!pending;}}
  }
  function renderPreview(p){
   body.replaceChildren();body.append(el('p',p.itemName+' · Original reference '+p.id),el('p','Outstanding before return: '+fmt(p.outstanding)+' · Previous credits '+fmt(p.creditToDate)+' · Previous refunds '+fmt(p.refundToDate)));
   if(p.requiresPickup){
    const box=el('div',undefined,'return-subpanel'),date=field(box,'Actual customer pickup date','pickupDate','date'),check=field(box,'I personally confirm customer received the original goods','pickupConfirmed','checkbox');date.min=p.minDate;date.max=today();date.value=today();
    box.append(button('Record pickup confirmation',async()=>{const v=viewer();if(!v||busy||!check.checked||!date.validity.valid||!date.value)return note('Confirm the actual non-future pickup date.');if(!confirm('Record this actual customer pickup date?'))return;busy=true;try{await facade().returns.confirmPickup({saleId:p.id,actualDate:date.value,confirmed:true});if(same(v)){busy=false;await loadPreview();}}catch(e){if(same(v))note('Pickup not confirmed: '+e.message);}finally{busy=false;}}));body.append(box);return;
   }
   const available=p.lines.filter(l=>l.available>0);
   if(!available.length){body.append(el('p','No returnable quantity remains.'));return;}
   const f=el('form',undefined,'return-form'),lines=el('select');lines.name='line';for(const l of available)lines.append(option(l.key,l.itemName+' · '+l.available+' available · '+fmt(l.unitPrice)+'/unit'));
   f.append(wrap('Original item',lines));
   const qty=field(f,'Returned quantity','qty','number');qty.min=1;qty.step=1;qty.value=1;qty.required=true;
   const condition=el('select');condition.name='condition';f.append(wrap('Inspected condition',condition));
   const date=field(f,'Actual return / refund date (MMT)','day','date');date.min=p.minDate;date.max=today();date.value=today();date.required=true;
   const calc=el('p',undefined,'return-calculation');calc.setAttribute('aria-live','polite');f.append(calc);
   const grid=el('div',undefined,'return-methods');const fields={};for(const m of methods){const x=field(grid,m+' refund (Ks)',m,'number');x.min=0;x.step=1;x.value='0';x.required=true;fields[m]=x;}f.append(grid);
   const reason=field(f,'Return reason / inspection note','reason');reason.maxLength=250;reason.required=true;
   const attest=field(f,'I confirm any refund shown has already been paid by the selected methods, or only credit is required','attest','checkbox');attest.required=true;
   const save=el('button','Record confirmed return','co-button');save.type='submit';f.append(save);
   const selected=()=>available.find(l=>l.key===lines.value);
   function disposition(){const l=selected();condition.replaceChildren();if(p.kind==='custom')condition.append(option('inspectionHold','Bespoke item — inspection hold, no automatic stock'));else{if(l.restockAllowed)condition.append(option('sellable','Inspected sellable — restock'));condition.append(option('damaged','Damaged / not sellable — no stock added'));}qty.max=l.available;qty.value=Math.min(Number(qty.value)||1,l.available);update();}
   function update(){const l=selected(),n=Number(qty.value),credit=n*l.unitPrice,applied=Math.min(p.outstanding,credit),refund=Math.max(0,credit-applied),restock=condition.value==='sellable'?n*l.unitCogs:0;
    calc.textContent='Return credit '+fmt(credit)+' · Balance reduction '+fmt(applied)+' · Actual refund required '+fmt(refund)+' · COGS reversal '+fmt(restock);
    return {l,n,credit,refund};}
   lines.onchange=disposition;qty.oninput=update;condition.onchange=update;disposition();
   f.onsubmit=e=>{e.preventDefault();if(!f.reportValidity()||pending||busy)return;const {l,n,credit,refund}=update(),payments=Object.fromEntries(methods.map(m=>[m,Number(fields[m].value)]));if(!Number.isSafeInteger(n)||n<1||n>l.available||Object.values(payments).some(x=>!Number.isSafeInteger(x)||x<0)||Object.values(payments).reduce((a,b)=>a+b,0)!==refund)return note('Refund method amounts must total exactly '+fmt(refund)+'.');
    if(!reason.value.trim()||!attest.checked)return note('Confirm the actual record and inspection reason.');
    if(!confirm('Record return credit '+fmt(credit)+' and actual refund '+fmt(refund)+'? This does not send money.'))return;
    const input={kind:p.kind,returnId:crypto.randomUUID(),qty:n,refundMethods:payments,reason:reason.value.trim(),day:date.value,...(p.kind==='custom'?{orderId:p.id}:{saleId:p.id,groupId:l.groupId,stockId:l.stockId,condition:condition.value})};
    commit(input);
   };
   body.append(f);
  }
  async function commit(input){
   const v=viewer();if(!v||!input||busy||!lock())return;busy=true;load.disabled=true;const key=storageKey(v);
   try{
    if(pending&&JSON.stringify(pending)!==JSON.stringify(input))throw Error('Another return has an unconfirmed outcome');
    pending=input;localStorage.setItem(key,JSON.stringify(input));retry.hidden=true;root.dataset.busy='true';note('Recording and verifying…');
    const result=await facade().returns.save(input);
    // The transaction verifies a retry against its immutable operation ID.
    localStorage.removeItem(key);pending=null;
    if(same(v)){body.replaceChildren();preview=null;note('Recorded; refreshing verified balances…');try{await refresh();if(same(v))note((result.already?'Already recorded.':'Return recorded.')+' Reference: '+input.returnId);}catch(e){if(same(v))note('Return recorded; view refresh needed. Do not enter again. Reference: '+input.returnId+' · '+e.message);}}
   }catch(e){if(same(v)){
    let found=null;try{found=await facade().returns.status(input);}catch{}
    if(found?.found){localStorage.removeItem(key);pending=null;retry.hidden=true;body.replaceChildren();preview=null;note('Return recorded; refreshing confirmed data.');try{await refresh();if(same(v))note('Already recorded. Reference: '+input.returnId);}catch(err){if(same(v))note('Return recorded; refresh required. Do not enter again.');}}
    else if(found&&found.found===false&&(['permission-denied','invalid-argument'].includes(e.code)||/^(Return exceeds|Refund must equal|Refund or historical amount mismatch|Fully paid|Posted, actually|Stock cost or reservation changed|Missing actual handover|Future actual)/.test(String(e.message||e)))){
      localStorage.removeItem(key);pending=null;retry.hidden=true;preview=null;body.replaceChildren();note('Not saved: '+String(e.message||e)+' · Verify the original record again.');
    }else{retry.hidden=!pending;note('Return not confirmed: '+String(e.message||e)+' · Verify/retry the same reference; do not enter twice.');}
   }}
   finally{busy=false;delete root.dataset.busy;load.disabled=!!pending;unlock();}
  }
  return {setSources,reset:()=>setSources({})};
 }
 window.SanMawReturnUI={create};
})();
