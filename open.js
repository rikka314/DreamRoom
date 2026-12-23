// Only the HTML and this loader are public plaintext. No analytics or external scripts.
;(()=>{
  const byId=id=>document.getElementById(id)
  const config=byId('doorway').dataset
  const mobile=window.roomPhone=matchMedia('(pointer:coarse)').matches||new URLSearchParams(location.search).has('mobile')
  const directory=mobile?config.phone:config.directory
  const revision=config.revision+(mobile?'/phone':'')
  const status=byId('status'),invite=byId('invite'),progress=byId('download')
  const encoder=new TextEncoder(), decoder=new TextDecoder()
  const valid=/^[A-Za-z0-9_-]{43}$/
  const retry=byId('retry')
  retry.onclick=()=>location.reload()
  invite.onsubmit=e=>{
    e.preventDefault()
    const field=byId('code'), token=field.value.trim().split('#').at(-1)
    field.value=''
    if(!valid.test(token)){status.textContent='链接不完整，请从开头复制到最后一个字符';return}
    history.replaceState(null,'','#'+token)
    start(token)
  }
  addEventListener('hashchange',()=>location.reload())

  async function download(file,key,label,build=revision){
    if(!/^[a-f0-9]{24}\.bin$/.test(file))throw Error('Bad filename')
    for(let attempt=0;attempt<3;attempt++){
      try{
        const response=await fetch('./'+file,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(90000)})
        if(!response.ok)throw Error('Download failed')
        const bytes=new Uint8Array(await response.arrayBuffer())
        const options={name:'AES-GCM',iv:bytes.subarray(0,12),
          additionalData:encoder.encode('DreamRoom/'+build+'/'+label)}
        return await crypto.subtle.decrypt(options,key,bytes.subarray(12))
      }catch(error){
        if(attempt===2||error.name==='OperationError')throw error
        await new Promise(resolve=>setTimeout(resolve,800*(attempt+1)))
      }
    }
  }

  async function start(token){
    if(!crypto.subtle||!window.DecompressionStream||!AbortSignal.timeout){
      status.textContent='请用较新版本的 Chrome、Safari 或 Edge 打开链接'
      return
    }
    if(!valid.test(token)){
      invite.hidden=false
      if(token)status.textContent='邀请链接不完整，请重新粘贴'
      return
    }
    invite.hidden=true
    status.textContent='正在确认邀请…'
    let verified=false
    try{
      const raw=Uint8Array.from(atob(token.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0))
      const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt'])
      const source=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey','deriveBits'])
      raw.fill(0)
      const directoryData=await download(directory,key,'directory')
      verified=true
      const params=purpose=>({name:'HKDF',hash:'SHA-256',salt:encoder.encode('DreamRoom/duet/v1'),info:encoder.encode(purpose)})
      const sessionKey=await crypto.subtle.deriveKey(params('state'),source,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
      const topic=new Uint8Array(await crypto.subtle.deriveBits(params('topic'),source,192))
      window.roomNetwork={key:sessionKey,topic:'dr/v1/'+Array.from(topic,v=>v.toString(16).padStart(2,'0')).join('')}
      const stream=new Blob([directoryData]).stream().pipeThrough(new DecompressionStream('gzip'))
      const {parts,index,size,wardrobe}=await new Response(stream).json()
      let cursor=0,done=0
      const blocks=new Array(parts.length)
      progress.hidden=false
      progress.max=size
      const update=()=>{status.textContent='正在载入房间　'+Math.floor(done/1e6)+' / '+Math.ceil(size/1e6)+' MB'}
      update()
      async function worker(){
        while(cursor<parts.length){
          const i=cursor++
          const buf=await download(parts[i],key,String(i))
          blocks[i]=new Blob([buf])
          progress.value=done+=buf.byteLength
          update()
        }
      }
      await Promise.all(Array.from({length:4},worker))
      if(done!==size)throw Error('Incomplete room')
      status.textContent='正在布置房间…'
      await launch(new Blob(blocks),index,wardrobe,key)
    }catch(e){
      progress.hidden=true
      if(!verified&&e.name==='OperationError'){
        status.textContent='邀请无效，请核对完整链接'
        invite.hidden=false
      }else{
        status.textContent='载入中断，请检查网络后重试'
        retry.hidden=false
        if(byId('stage'))byId('stage').textContent='房间加载失败，请刷新重试'
      }
    }
  }

  async function launch(pack,index,wardrobe,key){
    const files=new Map(),imports=Object.create(null)
    const slice=([mime,offset,length])=>pack.slice(offset,offset+length,mime)
    for(const [name,record] of Object.entries(index)){
      const url=URL.createObjectURL(slice(record))
      if(record[0]==='text/javascript')imports[name==='data/three.module.min.js'?'three':'room/'+name]=url
      else files.set(name,url)
    }
    const pending=new Map(),loaded=new Set()
    async function retrieve(id){
      const item=wardrobe[id]
      const bytes=await download(item.file,key,'looks/'+id,config.revision)
      if(bytes.byteLength!==item.bytes)throw Error('Incomplete character')
      const blob=new Blob([bytes])
      for(const [path,[type,start,length]] of Object.entries(item.assets)){
        files.set(path,URL.createObjectURL(blob.slice(start,start+length,type)))
      }
      loaded.add(id)
    }
    window.roomLooks={
      sizes:Object.fromEntries(Object.entries(wardrobe).filter(([id])=>id!=='preview').map(([id,v])=>[id,v.bytes])),
      ready:id=>loaded.has(id),
      load(id){
        if(!Object.hasOwn(wardrobe,id))return Promise.reject(Error('Unknown character'))
        if(loaded.has(id))return Promise.resolve()
        if(!pending.has(id))pending.set(id,retrieve(id).finally(()=>pending.delete(id)))
        return pending.get(id)
      }
    }
    window.roomAsset=key=>{
      const url=files.get(key.replace(/^\.\//,''))
      if(!url)throw Error('Missing room asset')
      return url
    }
    window.roomFetch=key=>fetch(roomAsset(key))
    const doc=new DOMParser().parseFromString(await slice(index.entry).text(),'text/html')
    const css=doc.querySelector('style').textContent.replace('room/day.webp',roomAsset('data/10/day.webp'))
    const map=document.createElement('script')
    map.type='importmap'
    map.textContent=JSON.stringify({imports})
    document.head.appendChild(map)
    document.title=doc.title
    byId('welcome').textContent=css
    document.body.replaceChildren(...doc.body.childNodes)
    document.body.classList.toggle('touch',mobile)
    await import('room/main.js')
  }
  start(location.hash.slice(1))
})()
