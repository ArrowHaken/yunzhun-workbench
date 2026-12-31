// One paper layout for the blank Word templates, customer receipts and signed copies.
(() => {
  'use strict';
  const css=`
    yz-sheet{display:block;width:100%;min-width:0;overflow:hidden;color:#000;letter-spacing:0}
    yz-sheet[expanded]{overflow:auto;overscroll-behavior-x:contain}
    yz-sheet .yz-page{box-sizing:border-box;width:595.3pt;min-height:841.9pt;margin:auto;background:white;color:black;
      text-align:left;white-space:normal;overflow-wrap:anywhere;font:10.5pt/20pt SimSun,'宋体','Songti SC',STSong,'Noto Serif CJK SC',serif;
      font-variant-numeric:normal;-webkit-text-size-adjust:none;text-size-adjust:none;letter-spacing:0;print-color-adjust:exact}
    yz-sheet .yz-page *{box-sizing:border-box;letter-spacing:0}
    yz-sheet .yz-intake{padding:36pt}
    yz-sheet .yz-confirmation{padding:36pt}
    yz-sheet .yz-company{text-align:center;font-weight:700;line-height:19pt}
    yz-sheet .yz-intake .yz-company{font-size:14pt;line-height:23pt}
    yz-sheet .yz-title{text-align:center;line-height:18pt;padding-bottom:18pt}
    yz-sheet .yz-intake .yz-title{font-size:12pt;font-weight:bold;line-height:20pt;padding-bottom:1pt}
    yz-sheet .yz-intake .yz-order{text-align:right;white-space:nowrap;line-height:17pt}
    yz-sheet .yz-info{display:grid;grid-template-columns:172.5pt 1fr;line-height:21.5pt;min-height:43pt}
    yz-sheet .yz-info>span{min-width:0;padding-right:3pt}
    yz-sheet .yz-intake .yz-info{grid-template-columns:repeat(3,minmax(0,1fr));column-gap:10pt;line-height:18pt;min-height:0}
    yz-sheet .yz-intake .yz-info>span{padding-right:0}
    yz-sheet .yz-intake .yz-org{grid-column:1/-1;line-break:strict;text-wrap:balance}
    yz-sheet .yz-intake .yz-info>span:nth-child(3){text-align:center}
    yz-sheet .yz-intake .yz-info>span:last-child{text-align:right}
    yz-sheet .yz-confirmation .yz-info{grid-template-columns:142.5pt 150pt 1fr;padding-left:21pt;min-height:22pt}
    yz-sheet .yz-heading{font-weight:bold;line-height:20pt;padding:3pt 0 4.8pt;break-after:avoid}
    yz-sheet .yz-intake .yz-heading{padding:4pt 0 3pt;line-height:17pt}
    yz-sheet .yz-page table{display:table;table-layout:fixed;border-collapse:collapse;border-spacing:0;min-width:0;width:492.7pt;margin:0 auto;
      color:inherit;font:inherit;cursor:auto;box-shadow:none;border:0;background:white}
    yz-sheet .yz-intake table{width:100%}
    yz-sheet .yz-page tr, yz-sheet .yz-page tr:hover{background:white;cursor:auto;break-inside:avoid}
    yz-sheet .yz-page table :is(th,td){position:static;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;min-width:0;
      padding:1pt 2pt;color:black;background:white;text-align:center;vertical-align:middle;box-shadow:none;line-height:16pt;
      border:.75pt solid #1f3864;font-weight:400;font-size:10.5pt;height:23.16pt}
    yz-sheet .yz-page table th{height:43.6pt;line-height:20pt}
    yz-sheet .yz-page th span{display:block}
    yz-sheet .yz-page.yz-intake table th{height:25pt;line-height:16pt;font-weight:bold}
    yz-sheet .yz-intake th span{display:inline}
    yz-sheet .yz-intake table td{line-height:14pt}
    yz-sheet .yz-intake thead{break-inside:avoid}
    yz-sheet .yz-intake .yz-lines+.yz-paragraph{break-after:avoid}
    yz-sheet .yz-page .yz-lines tbody tr:last-child{break-after:avoid}
    yz-sheet .yz-page .yz-lines .yz-total{height:31.2pt;vertical-align:top;line-height:20pt;white-space:normal}
    yz-sheet .yz-total span{display:inline-block;min-width:60pt;line-height:14pt;min-height:14pt;border-bottom:.75pt solid currentColor;vertical-align:baseline}
    yz-sheet .yz-total span:last-child{min-width:39pt}
    yz-sheet .yz-total span:empty:before{content:'\\00a0'}
    yz-sheet .yz-signatures{break-inside:avoid}
    yz-sheet .yz-signatures .yz-heading{padding:8pt 0 4pt}
    yz-sheet .yz-statement{padding-bottom:7.5pt}
    yz-sheet .yz-page table.yz-parties{width:481.9pt}
    yz-sheet .yz-page table.yz-parties td{text-align:left!important;padding:1pt 5.4pt;position:relative;white-space:normal}
    yz-sheet .yz-party-ink{font-size:9pt;vertical-align:middle;display:inline-block;max-width:72pt;line-height:13pt}
    yz-sheet .yz-party-ink img{display:block;width:52pt;height:20pt;object-fit:contain;object-position:left center}
    yz-sheet .yz-party-ink img+span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
    yz-sheet .yz-page #companySeal{position:absolute;z-index:1;width:62pt;height:62pt;right:5pt;top:-19pt;object-fit:contain;pointer-events:none;mix-blend-mode:multiply}
    yz-sheet .yz-day span{display:inline-block;text-align:center;width:21pt}
    yz-sheet .yz-day span:first-child{width:31.5pt}
    yz-sheet .yz-paragraph{margin-top:8.3pt;text-align:justify;line-break:strict;overflow-wrap:anywhere;orphans:2;widows:2}
    yz-sheet .yz-intake .yz-paragraph{margin-top:5pt;line-height:17pt;text-wrap:pretty}
    yz-sheet .yz-list{counter-reset:clause}
    yz-sheet .yz-list .yz-paragraph{padding-left:21.25pt;counter-increment:clause}
    yz-sheet .yz-list .yz-paragraph:before{content:counter(clause) '.';float:left;width:21.25pt;margin-left:-21.25pt;text-align:left}
    yz-sheet .yz-changed{background:#fff4ca}
    @media screen{
      yz-sheet:not([expanded]) .yz-page{transform-origin:top left;transform:scale(var(--paper-scale,1))}
      yz-sheet:not([expanded]){height:var(--paper-height,auto)}
    }
    @page yz-project{size:A4;margin:36pt}
    @page yz-intake{size:A4;margin:36pt}
    @media print{
      yz-sheet,yz-sheet[expanded]{overflow:visible}
      yz-sheet .yz-page{width:100%;min-height:0;margin:0;padding:0}
      yz-sheet .yz-confirmation{page:yz-project}
      yz-sheet .yz-intake{page:yz-intake}
      yz-sheet .yz-changed{background:none}
    }`;

  class Sheet extends HTMLElement {
    connectedCallback(){
      if(!document.getElementById('yz-paper-style')){
        const style=document.createElement('style');style.id='yz-paper-style';style.textContent=css;document.head.append(style);
      }
      const page=this.firstElementChild;
      const zoom=this.closest('.cf-document')?.querySelector('[data-size]');
      this.observer=new ResizeObserver(()=>{
        if(!this.clientWidth || !page.offsetWidth)return;
        const scale=Math.min(1,this.clientWidth/page.offsetWidth);
        if(zoom)zoom.hidden=scale===1;
        this.style.setProperty('--paper-scale',scale);
        this.style.setProperty('--paper-height',Math.ceil(page.offsetHeight*scale)+'px');
      });
      this.observer.observe(this);this.observer.observe(page);
    }
    disconnectedCallback(){this.observer?.disconnect();}
  }
  customElements.define('yz-sheet',Sheet);
  const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const amount=v=>v!=null && v!=='' && Number.isFinite(Number(v))?Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
  const date=value=>{
    if(!value)return '';
    if(/^\d{4}-\d\d-\d\d$/.test(value))return value;
    const d=new Date(value);
    return isNaN(d.getTime())?'':d.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  };
  function mark(id,alt,src){
    if(typeof src!=='string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(src))return '';
    return `<img id="${id}" src="${src}" alt="${alt}">`;
  }
  function signDate(day){
    const [y='',m='',d='']=date(day).split('-');
    return `<div class="yz-day">日期：<span>${y}</span>年<span>${m}</span>月<span>${d}</span>日</div>`;
  }
  function grid(columns,widths,rows,total=''){
    const header=columns.map(label=>`<th scope="col">${escape(label).replace(/^(样本)(数量)$|^(单价|总价)(（元）)$/, '<span>$1$3</span><span>$2$4</span>')}</th>`).join('');
    while(rows.length<2)rows.push(Array(columns.length).fill(''));
    return `<table class="yz-lines"><colgroup>${widths.map(w=>`<col style="width:${w/20}pt">`).join('')}</colgroup><thead><tr>${header}</tr></thead><tbody>`+
      rows.map(row=>`<tr>${row.map(value=>`<td>${escape(value)}</td>`).join('')}</tr>`).join('')+'</tbody>'+
      (total?`<tbody><tr><td colspan="7" class="yz-total">${total}</td></tr></tbody>`:'')+'</table>';
  }
  function intake(p,it,paragraph){
    const names=it?.names || it?.samples || [],parts=(it?.parts || []).filter(x=>x?.name && String(x.amount??'').trim());
    const noSeq=it?.seq===false || it?.noseq===true || it?.seqMode==='不测序';
    const kinds=parts.map(x=>x.name).join('\n') || it?.libraryType;
    const sizes=noSeq?'不测序':parts.map(x=>`${x.amount} ${x.unit || 'G'}`).join('\n') || (it?.amt?`${it.amt} ${it.sequnit || 'G'}`:'');
    const rows=names.map((s,i)=>[i+1,s?.species || it.species,typeof s==='string'?s:s?.name || s?.sampleName,
      s?.type || it.type || it.stype,1,kinds,sizes,s?.remark || (i===0?it.remark:'')]);
    if(it && !rows.length)rows.push([1,it.species,'',it.type || it.stype,it.count || it.sampleCount,kinds,sizes,it.remark]);
    const [title,orderLabel]=p[1].trim().split(/\s+/),[customer,company]=p[3].trim().split(/\s+/),[day,phone]=p[4].trim().split(/\s+/);
    return `<div class="yz-title">${title}</div><div class="yz-order">${orderLabel}${escape(it?.no)}</div>`+
      `<div class="yz-info"><span class="yz-org">${company}${escape(it?.company || it?.org || it?.custorg)}</span>`+
      `<span>${customer}${escape(it?.customer || it?.cust || it?.custname)}</span><span>${day}${date(it?.send || it?.senddate || it?.visitDate)}</span>`+
      `<span>${phone}${escape(it?.phone)}</span></div>`+
      `<div class="yz-heading">${p[5]}</div>`+grid(p.slice(6,14),[600,900,1800,1300,1000,1900,1000,1500],rows)+
      `<div class="yz-paragraph"><strong>${p[30]}</strong></div><div class="yz-list">${[31,32,33,34,35].map(paragraph).join('')}</div>`+paragraph(36);
  }
  function project(p,doc,paragraph){
    const seller=doc?.sellerSignature || {},signed=doc?.signedAt;
    const items=doc?.items?.length?doc.items:doc?.serviceType?[doc]:[];
    const rows=items.map((line,i)=>[i+1,line.serviceType || line.category,line.libraryType || (line.category==='分析'?'':doc.libraryType),
      line.quantity==null?'':`${line.quantity}${line.unit?' '+line.unit:''}`,amount(line.unitPrice),amount(line.total),line.note || (i===0?doc.note:'')]);
    const upper=doc?.uppercaseYuan || '',whole=!upper || upper.endsWith('元整');
    const total=`金额合计：人民币（大写）<span>${escape(whole?upper.slice(0,-2):upper)}</span>${whole?'元整':''}（小写：￥<span>${amount(doc?.total)}</span>）`;
    const [number,day,company]=p[3].trim().split(/\s+/);
    const ink=(image,name)=>`<span class="yz-party-ink">${image}<span>${escape(name)}</span></span>`;
    return `<div class="yz-title">${p[1]}</div><div class="yz-info"><span>${number}${escape(doc?.displayNo || doc?.orderNo)}</span>`+
      `<span>${day}${date(doc?.sendDate)}</span><span>${company}${escape(doc?.companyName)}</span></div><div class="yz-heading">${p[4]}</div>`+
      grid(p.slice(5,12),[836,2958,1669,768,1107,1189,1327],rows,total)+
      `<div class="yz-signatures"><div class="yz-heading">${p[27]}</div>${paragraph(28,'yz-statement')}`+
      `<table class="yz-parties"><tbody><tr><td>${p[29]}</td><td>${p[30]}</td></tr><tr><td>${p[31]}${escape(doc?.companyName)}</td><td>${p[32]}</td></tr>`+
      `<tr><td>${p[33]}${signed?ink(mark('customerSignature','客户签名',doc.signature),doc.signer):''}</td>`+
      `<td>${p[34]}${ink(mark('sellerSignature','销售签名',seller.signature),seller.name)}${mark('companySeal','公司电子章',doc?.companySeal)}</td></tr>`+
      `<tr><td>${p[35]}${escape(doc?.phone)}</td><td>${p[36]}${escape(doc?.providerPhone || seller.phone)}</td></tr>`+
      `<tr><td>${signDate(signed)}</td><td>${signDate(doc?.providerDate)}</td></tr></tbody></table></div>`+
      paragraph(39)+`<div class="yz-list">${[40,41,42,43,44,45].map(paragraph).join('')}</div>`;
  }
  function render(paper,data=null,prior=null){
    if(paper?.layout!==1 || !['confirmation','intake'].includes(paper.key))throw Error('单据版式需要更新');
    const lines=paper.lines.map(escape);
    const paragraph=(i,cls)=>`<div data-paragraph="${i}" class="${typeof cls==='string'?cls:'yz-paragraph'}${prior && prior.lines[i]!==paper.lines[i]?' yz-changed':''}">${lines[i]}</div>`;
    return `<yz-sheet><article class="yz-page yz-${paper.key}" data-version="${escape(paper.version)}"><div class="yz-company">${lines[0]}</div>`+
      (paper.key==='intake'?intake:project)(lines,data,paragraph)+'</article></yz-sheet>';
  }
  window.YzForms={render};
})();
