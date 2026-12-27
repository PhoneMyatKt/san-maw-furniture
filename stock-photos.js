'use strict';
(() => {
  const MAX_CHARS=140000, TARGET_CHARS=60000, CACHE_LIMIT=96, PREFIX='data:image/jpeg;base64,';
  const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
  const validPhoto=p=>typeof p==='string' && p.length>=8 && p.length<=MAX_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(p);
  const validSrc=p=>validPhoto(p)?PREFIX+p:'';
  let cache=new Map(),generation=0;
  function clear(){cache.clear();generation++;}
  function invalidate(id){cache.delete(id);}
  async function compress(file) {
    if(!file||!file.type.startsWith('image/')||file.size>25*1024*1024)throw Error('Choose an image under 25 MB (JPG, PNG or a supported phone photo).');
    const url=URL.createObjectURL(file);
    try{
      const img=new Image();img.src=url;await img.decode();
      if(!img.naturalWidth||!img.naturalHeight)throw Error('Invalid image.');
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      for(const size of [720,640,560,480,400,320,240,180]) {
        const scale=Math.min(1,size/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
        for(const quality of [.82,.74,.66,.58,.48,.38]){
          const data=canvas.toDataURL('image/jpeg',quality).slice(PREFIX.length);
          if(validPhoto(data)&&data.length<=TARGET_CHARS)return data;
        }
      }
      throw Error('Image too large after compression. Choose a smaller photo.');
    }finally{URL.revokeObjectURL(url);}
  }
  function get(store,id){
    if(!validId(id))return Promise.resolve('');
    if(cache.has(id)){const previous=cache.get(id);cache.delete(id);cache.set(id,previous);return previous;}
    const e=generation,p=store.doc('sanmaw_stock_photos/'+id).get().then(d=>e===generation&&d.exists?validSrc(d.data().jpeg):'').catch(()=>{cache.delete(id);return '';});
    cache.set(id,p);while(cache.size>CACHE_LIMIT)cache.delete(cache.keys().next().value);return p;
  }
  function thumbnail(store,id,{className='',label='Product photo'}={}){
    const box=document.createElement('div');box.className='sm-stock-photo '+className;
    const placeholder=document.createElement('span');placeholder.textContent='No photo';box.append(placeholder);
    if(!validId(id))return box;
    function load(){get(store,id).then(src=>{if(!src||!box.isConnected)return;const im=document.createElement('img');im.alt=label;im.src=src;im.loading='lazy';box.replaceChildren(im);});}
    if(typeof IntersectionObserver==='function'){
      const io=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){io.disconnect();load();}},{rootMargin:'180px'});io.observe(box);
    }else setTimeout(load,0);
    return box;
  }
  function group(stocks){const rows=new Map();for(const s of stocks){const k=s.category||'General';if(!rows.has(k))rows.set(k,[]);rows.get(k).push(s);}return [...rows.entries()].sort(([a],[b])=>a.localeCompare(b));}
  window.SanMawPhotos={MAX_CHARS,TARGET_CHARS,CACHE_LIMIT,validId,validPhoto,validSrc,compress,get,thumbnail,clear,invalidate,group};
})();
