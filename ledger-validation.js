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
