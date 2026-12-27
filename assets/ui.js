'use strict'
const $=id=>document.getElementById(id)
if($('play')){
 const chars=[...'Ref 0014 • Canvas tote'],keys=[...document.querySelectorAll('.keys span')]
 let i=0,tick
 const play=()=>{
  clearInterval(tick);i=0;$('sample').textContent='';$('play').textContent="Stop"
  const step=()=>{keys.forEach(k=>k.classList.remove('hit'));$('sample').textContent+=chars[i];keys[i%7].classList.add('hit')
  if(++i===chars.length){clearInterval(tick);tick=null;$('play').textContent='Replay';keys.forEach(k=>k.classList.remove('hit'))}}
  tick=setInterval(step,95)
 }
 $('play').onclick=()=>{if(!tick)play();else{clearInterval(tick);tick=null;$('play').textContent='Replay'}}
 if(!matchMedia('(prefers-reduced-motion: reduce)').matches)play()
}
const copy=async(id,button)=>{
 const el=$(id)
 try{await navigator.clipboard.writeText(el.value);button.textContent='Copied'}
 catch{el.select();button.textContent='Selected — copy manually'}
 setTimeout(()=>button.textContent='Copy',1800)
}
if($('clean')){
 const run=()=>{
 const initial=$('raw').value
 let v=initial
 if($('nbsp').checked)v=v.replace(/[\u00a0\u202f]/g,' ')
 if($('edges').checked)v=v.split('\n').map(x=>x.replace(/^[ \t]+|[ \t]+$/g,'')).join('\n')
 if($('spaces').checked)v=v.replace(/[ \t]{2,}/g,' ')
 if($('breaks').checked)v=v.replace(/([^\n])\n(?=[^\n])/g,'$1 ')
 $('finished').value=v
 $('result').textContent=(initial===v?'No change. ':'Changes ready. ')+initial.length+' → '+v.length+' UTF-16 units.'
 }
 $('clean').onclick=run;$('copy').onclick=()=>copy('finished',$('copy'))
 $('example').onclick=()=>{$('raw').value='  Canvas\u00a0tote  \nwith long handles\n\n  Navy   blue';run()}
 $('reset').onclick=()=>{$('raw').value='';run()}
 $('raw').oninput=run;document.querySelectorAll('input').forEach(c=>c.onchange=run)
}
if($('estimate')){
 let timer
 const stop=()=>{clearInterval(timer);$('start').disabled=false}
 function run(){
 stop();$('out').textContent=''
 const text=$('text').value,chars=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),x=>x.segment),delay=Number($('speed').value)
 $('result').textContent=chars.length+' characters · '+(chars.length*delay/1000).toFixed(2)+' seconds at '+delay+' ms per character'
 $('start').disabled=!chars.length
 return {chars,delay}
 }
 $('text').oninput=$('speed').oninput=run;$('start').onclick=()=>{const {chars,delay}=run();let i=0;$('start').disabled=true;timer=setInterval(()=>{$('out').textContent+=chars[i++];if(i>=Math.min(140,chars.length))stop()},delay)}
 $('stop').onclick=stop;run()
}
if($('csv')){
 const update=()=>{
 try{
 const s=$('csv').value.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
 if(!s.trim())throw Error('Paste a table or load the sample first.')
 if(s.length>250000)throw Error('Use a sample up to 250,000 characters.')
 const sep=s.split('\n')[0].replace(/"([^"]|"")*"/g,'').includes('\t')?'\t':','
 const rows=[];let row=[],v='',inside=false,end=false
 for(let i=0;i<=s.length;i++){
 const c=s[i]
 if(inside){
 if(!c)throw Error('Unclosed quote near record '+(rows.length+1)+'.')
 if(c!=='"')v+=c
 else if(s[i+1]==='"'){v+='"';i++}
 else {inside=false;end=true}
 }else if(!c||c==='\n'||c===sep){
 if(c===sep||row.length||v||end)row.push(v)
 if(c!==sep&&row.length){rows.push(row);row=[]}
 v='';end=false
 }else if(c==='"'&&!v&&!end)inside=true
 else if(c==='"'||end)throw Error('Unexpected quote or text near record '+(rows.length+1)+'. Quote a full cell and double any interior quotes.')
 else v+=c
 }
 const head=rows.shift().map(x=>x.trim())
 if(head.includes('')||new Set(head).size!==head.length)throw Error('Every column needs a unique, non-empty header.')
 if(!rows.length)throw Error('Include at least one data row below the headers.')
 let blank=0,zeros=0,multi=0,examples=[],bad=[]
 rows.forEach((r,i)=>{
 if(r.length!==head.length){bad.push(i+1);return}
 r.forEach((c,j)=>{if(!c){blank++;if(examples.length<4)examples.push('row '+(i+1)+', column '+(j+1))}
 if(/^0\d+$/.test(c))zeros++
 if(c.includes('\n'))multi++})
 })
 if(bad.length)throw Error('Expected '+head.length+' columns. Check data row(s) '+bad.slice(0,10).join(', ')+'. Quote values containing a delimiter.')
 $('result').textContent=(sep===','?'CSV':'TSV')+' · '+rows.length+' data rows × '+head.length+' columns. Row widths match.\n'+(blank?'Warning: '+blank+' blank cells can clear mapped fields ('+examples.join(' / ')+'). Skip those columns to preserve existing values.':'No blank cells.')+'\n'+zeros+' leading-zero codes. '+multi+' multiline cells. Check those against the destination fields.'
 }catch(e){$('result').textContent=e.message}
 }
 $('scan').onclick=update
 $('file').onchange=async e=>{const f=e.target.files[0];if(!f)return
 $('csv').value='';if(f.size>250000){$('result').textContent='Use a file under 250 KB.';return}
 try{$('csv').value=await f.text();update()}catch{$('result').textContent='Could not read file.'}}
 $('sampleRows').onclick=()=>{$('file').value='';$('csv').value='SKU,Product,Colour\n0014,Canvas tote,Navy\n0015,"Mug, 12 oz",\n0016,Café tin,Coral';update()}
 $('csv').oninput=()=>{$('result').textContent='';$('file').value=''}
 $('clearCsv').onclick=()=>{$('file').value='';$('csv').value='';$('result').textContent=''}
}
if($('practice')){
 let n=0
 const f=$('practice'),rows=[...f.querySelectorAll('tbody tr')],inputs=[...f.querySelectorAll('input')]
 function show(){
 const done=n===3,match=!done&&inputs.every((el,i)=>el.value===rows[n].cells[i].textContent)
 $('review').disabled=!match;$('fill').disabled=done
 rows.forEach((r,i)=>r.classList.toggle('focus',n===i))
 $('result').textContent=done?'All three rows checked. Nothing submitted.':match?'Row '+(n+1)+' matches. Confirm after checking each field.':'Match row '+(n+1)+' of 3. Check the leading zeros.'
 }
 $('fill').onclick=()=>{inputs.forEach((el,i)=>el.value=rows[n].cells[i].textContent);show()}
 $('review').onclick=()=>{show();if(!$('review').disabled){n++;if(n<3)HTMLFormElement.prototype.reset.call(f);show()}}
 $('reset').onclick=()=>{n=0;HTMLFormElement.prototype.reset.call(f);show()}
 f.oninput=show;f.onsubmit=e=>e.preventDefault();show()
}
if($('send')){
 const api=async(op,button,el)=>{
 const out=$(el),b=$(button)
 if(op==='new'&&($('note').value.trim().length<12||/@|https?:|www\./i.test($('note').value))){out.textContent='Use at least 12 characters. Leave out email, links and handles.';return}
 const code=$('code').value.trim()
 if(op==='check'&&!/^[a-f0-9]{32}$/.test(code)){out.textContent='Enter your 32-character code.';return}
 b.disabled=true;out.textContent='Working…'
 try{
 const data=op==='new'?{op,topic:$('topic').value,body:$('note').value.trim(),trap:$('company').value}:{op,code}
 const r=await fetch('https://pastetyper.pages.dev/ticket',{method:'POST',headers:{'content-type':'application/json'},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',body:JSON.stringify(data),signal:AbortSignal.timeout(16000)})
 const d=await r.json()
 if(!r.ok)throw Error(d.error||'Support unavailable. Try again later.')
 if(op==='new'){$('code').value=d.code;$('note').value='';out.textContent='Received. Save this private code now. It expires in 30 days.\n'+d.code;$('status').textContent=''}
 else out.textContent=d.reply?'Paste Typer support\n'+d.reply:'Your request is in the inbox. No reply yet.'
 }catch(e){out.textContent=e.message||'Please try later.'}finally{b.disabled=false}
 }
 $('send').onclick=()=>api('new','send','receipt');$('check').onclick=()=>api('check','check','status');$('copy').onclick=()=>copy('code',$('copy'))
}
