const maxNames=200,maxBytes=2*1024*1024;
const headers={
  operator:/^(?:操作(?:人|员|人员|者)|经办人)(?:姓名)?$|^operator(?:name)?$/,
  checker:/^(?:复核|审核|校验)(?:人|员|人员|者)(?:姓名)?$|^(?:checker|reviewer)(?:name)?$/,
  name:/^(?:(?:人员|员工|成员|真实)?姓名|名字|人员|成员|name|fullname)$/
};

function uniqueNames(values){
  const names=new Set();
  for(const value of values){
    if(value==null)continue;
    if(typeof value!=='string')throw Error('姓名列只能包含文本，不能使用公式');
    for(const part of value.split(/[\r\n\t,，、;；]+/)){
      if(/[\p{Cc}<>]/u.test(part))throw Error('姓名不能包含控制字符或尖括号');
      const name=part.trim();
      if(!name)continue;
      if(name==='其他')throw Error('“其他”是保留选项，不能用作姓名');
      if(/^[=+@-]/.test(name))throw Error('姓名不能使用公式');
      if([...name].length>40)throw Error('每个姓名最多 40 个字符');
      names.add(name);
      if(names.size>maxNames)throw Error(`每栏最多 ${maxNames} 个手工姓名`);
    }
  }
  return [...names];
}

function nameColumn(row,key){
  const labels=row.map(value=>typeof value==='string'?value.replace(/[\s_*]/g,'').toLowerCase():'');
  for(const pattern of [headers[key],headers.name]){
    const column=labels.findIndex(label=>pattern.test(label));
    if(column>=0)return column;
  }
  const other=key==='operator'?'checker':'operator';
  if(labels.some(label=>headers[other].test(label)))throw Error(`未找到${key==='operator'?'操作人':'复核人'}姓名列，请核对名单`);
  return -1;
}

function tableNames(rows,key){
  if(!rows.length)return [];
  const column=nameColumn(rows[0],key);
  return uniqueNames(rows.slice(column<0?0:1).map(row=>row[Math.max(0,column)]));
}

// CSV 要区分引号内的逗号、换行与列/行分隔符，列数不一致时不做部分导入。
function csvRows(text,separator){
  const rows=[];
  let row=[],cell='',quoted=false,closed=false;
  for(let i=0;i<=text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch===undefined)throw Error('CSV 格式错误：引号未闭合');
      if(ch!=='"')cell+=ch;
      else if(text[i+1]==='"'){cell+='"';i++;}
      else {quoted=false;closed=true;}
    }else if(ch===separator || ch==='\n' || ch==='\r' || ch===undefined){
      row.push(cell);cell='';closed=false;
      if(ch===separator)continue;
      if(row.some(value=>value.trim())){
        if(rows.length && row.length!==rows[0].length)throw Error('CSV 格式错误：各行列数不一致');
        rows.push(row);
      }
      row=[];
      if(ch==='\r' && text[i+1]==='\n')i++;
    }else if(closed || (ch==='"' && cell))throw Error('CSV 格式错误：请检查引号');
    else if(ch==='"')quoted=true;
    else cell+=ch;
  }
  return rows;
}

let excelReady;
function loadExcel(){
  if(window.ExcelJS?.Workbook)return window.ExcelJS;
  if(!excelReady)excelReady=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=new URL('./exceljs.min.js',import.meta.url).href;
    script.onerror=()=>{
      script.remove();excelReady=undefined;
      reject(Error('未能加载 Excel 组件，请重试'));
    };
    script.onload=()=>window.ExcelJS?.Workbook?resolve(window.ExcelJS):script.onerror();
    document.head.append(script);
  });
  return excelReady;
}

async function readNames(file,key){
  if(file.size>maxBytes)throw Error('名单文件不能超过 2 MB');
  if(!/\.(txt|csv|xlsx)$/i.test(file.name))throw Error('请选择 TXT、CSV 或 XLSX 文件');
  const bytes=await file.arrayBuffer();
  if(/\.xlsx$/i.test(file.name)){
    const ExcelJS=await loadExcel(),book=new ExcelJS.Workbook();
    try{await book.xlsx.load(bytes);}catch{throw Error('XLSX 格式错误，请检查工作簿');}
    const sheet=book.worksheets[0],rows=[];
    if(!sheet || sheet.rowCount>5001 || sheet.columnCount>256)throw Error('请检查首张表，最多 5001 行、256 列');
    sheet.eachRow(row=>{
      const cells=row.values.slice(1);
      if(cells.some(cell=>cell?.formula!=null || cell?.sharedFormula!=null))throw Error('名单不能使用公式');
      if(cells.some(cell=>cell!=null && String(cell).trim()))rows.push(cells);
    });
    return tableNames(rows,key);
  }
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('请使用 UTF-8 编码的文本文件');}
  const first=text.trimStart().split(/[\r\n]/,1)[0];
  const separator=first.match(/[\t,，;；、]/)?.[0];
  if(/\.txt$/i.test(file.name)){
    if(nameColumn(first.split(separator),key)<0)return uniqueNames([text]);
    if(!separator)return uniqueNames([text.trimStart().slice(first.length)]);
  }
  return tableNames(csvRows(text,separator || ','),key);
}

// 由“成员与权限”挂载，传入同源管理接口及宿主已有的带 CSRF 校验的 fetch。
export async function mountMemberOptions(root,url,request=fetch){
  const form=document.createElement('form');
  form.className='yz-member-options';
  form.innerHTML=`<style>
    .yz-member-options .lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:16px}
    .yz-member-options fieldset{min-width:0;margin:0;border:1px solid #d4dfda;border-radius:6px;padding:10px 14px}
    .yz-member-options legend{font-weight:600;padding:0 5px}
    .yz-member-options label{display:flex;align-items:center;gap:8px;min-height:34px;overflow-wrap:anywhere;cursor:pointer}
    .yz-member-options input{accent-color:#17694f;flex:none}
    .yz-member-options .people{max-height:180px;overflow:auto;border-top:1px solid #d4dfda;margin-top:6px}
    .yz-member-options .name-bar{display:flex;align-items:center;justify-content:space-between;gap:4px 8px;flex-wrap:wrap}
    .yz-member-options .name-editor{border-top:1px solid #d4dfda;margin-top:8px;padding:10px 0 6px}
    .yz-member-options .name-editor label{font-weight:600;cursor:text}
    .yz-member-options .name-bar small{font-size:12px;color:#526159}
    .yz-member-options textarea{display:block;box-sizing:border-box;width:100%;resize:vertical;margin:7px 0;padding:7px 9px;min-height:72px;border:1px solid #b8cdc1;border-radius:5px;font:inherit;color:inherit}
    .yz-member-options textarea[aria-invalid=true]{border-color:#b42318}
    .yz-member-options .feedback{font-size:13px;color:#17694f;overflow-wrap:anywhere}
    .yz-member-options .feedback.error{color:#b42318}
    .yz-member-options .names{display:flex;gap:5px;flex-wrap:wrap;max-height:128px;overflow:auto}
    .yz-member-options .names:not(:empty){margin-top:7px}
    .yz-member-options .names span{display:flex;align-items:center;min-width:0;overflow-wrap:anywhere;padding-left:8px;border-radius:4px;background:#eaf3ee}
    .yz-member-options .names button{background:transparent;border:0;font-size:18px;line-height:1;padding:5px 8px}
    .yz-member-options .names button:hover{color:#b42318}
    .yz-member-options footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px}
    .yz-member-options button{background:white;color:#17694f;font:inherit;padding:6px 12px;border-radius:5px;border:1px solid #d4dfda;cursor:pointer}
    .yz-member-options button[type=submit]{background:#17694f;color:white}
    .yz-member-options button:disabled{opacity:.55;cursor:default}
  </style><div class="lists"></div><footer><button type="submit" disabled>保存名单</button>
    <button type="button" hidden>重新读取</button><span role="status"></span></footer>`;
  root.replaceChildren(form);
  const lists=form.querySelector('.lists'),save=form.querySelector('[type=submit]');
  const reload=form.querySelector('[type=button]'),status=form.querySelector('[role=status]');
  let revision,changes,accountOnly,importing=0;

  function sync(){
    const invalid=!!lists.querySelector('[aria-invalid=true]'),changed=!!Object.keys(changes).length;
    form.dataset.dirty=String(!!importing || invalid || changed);
    save.disabled=!!importing || invalid || !changed;
    reload.disabled=!!importing;
    status.textContent=importing?'读取名单文件中…':invalid?'请核对手工姓名':changed?'尚未保存':'';
  }

  function draw(data){
    revision=data.revision;changes={};lists.replaceChildren();
    accountOnly=!('operatorNames' in data || 'checkerNames' in data);
    const seen=new Set(),duplicates=new Set();
    for(const {name} of data.members){if(seen.has(name))duplicates.add(name);seen.add(name);}
    const accountNames=new Map(data.members.map(({id,name})=>[id,name]));
    for(const [key,title] of [['operator','操作人'],['checker','复核人']]){
      const namesKey=key+'Names',savedNames=data[namesKey] ?? [];
      const field=document.createElement('fieldset');
      field.innerHTML=`<legend>${title}候选名单</legend><label><input type="checkbox">使用默认名单</label>
        <div class="people"></div>
        <div class="name-editor">
          <div class="name-bar"><label for="yz-${namesKey}">手工姓名（无需账号）</label>
            <button type="button" title="TXT、CSV、XLSX，最大 2 MB">上传名单</button>
            <input type="file" hidden accept=".txt,.csv,.xlsx" aria-label="${title}名单文件"></div>
          <textarea id="yz-${namesKey}" name="${namesKey}" rows="3" aria-label="${title}手工姓名" placeholder="输入或粘贴姓名，用逗号或换行分隔"></textarea>
          <div class="feedback" role="alert"></div>
        </div>
        <div class="name-bar"><small></small><strong></strong></div><div class="names"></div>`;
      const useDefault=field.querySelector('input'),people=field.querySelector('.people');
      useDefault.name=key+'Default';useDefault.checked=data[key]===null;
      const selected=new Set(data[key]);
      for(const {id,name} of data.members){
        const label=document.createElement('label'),box=document.createElement('input');
        box.type='checkbox';box.name=key;box.value=id;box.checked=selected.has(id);
        label.append(box,duplicates.has(name)?`${name}（${id}）`:name);people.append(label);
      }
      if(!data.members.length)people.textContent='暂无启用成员';
      const editor=field.querySelector('textarea'),file=field.querySelector('[type=file]');
      const feedback=field.querySelector('.feedback'),preview=field.querySelector('.names');
      const count=field.querySelector('small'),total=field.querySelector('strong');
      let draft=savedNames.join('\n');
      editor.value=useDefault.checked?'':draft;
      function message(text,error=false){
        feedback.textContent=text;feedback.classList.toggle('error',error);
      }
      function update(){
        people.hidden=useDefault.checked;
        delete changes[key];delete changes[namesKey];
        preview.replaceChildren();message('');
        let names;
        try{
          names=uniqueNames([editor.value]);editor.removeAttribute('aria-invalid');
        }catch(e){
          editor.setAttribute('aria-invalid','true');message(e.message,true);
          count.textContent='';total.textContent='';sync();return;
        }
        const ids=Array.from(people.querySelectorAll(':checked'),box=>box.value);
        count.textContent=`手工姓名 ${names.length} / ${maxNames}`;
        const size=new Set([...ids.map(id=>accountNames.get(id)),...names]).size;
        total.textContent=useDefault.checked?'默认名单':`去重后共 ${size} 人`;
        for(const name of names){
          const tag=document.createElement('span'),remove=document.createElement('button');
          remove.type='button';remove.textContent='×';remove.title='删除 '+name;remove.setAttribute('aria-label',remove.title);
          remove.onclick=()=>{editor.value=names.filter(n=>n!==name).join('\n');update();};
          tag.append(name,remove);preview.append(tag);
        }
        if(useDefault.checked){
          if(data[key]!==null)changes[key]=null;
        }else if(data[key]===null || ids.length!==selected.size || ids.some(id=>!selected.has(id)) ||
            names.length!==savedNames.length || names.some((name,i)=>name!==savedNames[i])){
          changes[key]=ids;changes[namesKey]=names;
        }
        sync();
      }
      useDefault.onchange=()=>{
        if(useDefault.checked){draft=editor.value;editor.value='';}
        else editor.value=draft;
        update();
      };
      people.onchange=update;
      editor.oninput=()=>{useDefault.checked=false;update();};
      field.querySelector('button').onclick=()=>file.click();
      file.onchange=async()=>{
        const source=file.files[0];
        if(!source || field.disabled)return;
        file.value='';field.disabled=true;importing++;sync();message('读取中…');
        try{
          const before=uniqueNames([editor.value]),incoming=await readNames(source,key);
          if(!incoming.length)throw Error('文件中未找到姓名');
          // 整批校验通过后再替换编辑内容，已有账号勾选保持不变。
          const merged=uniqueNames([...before,...incoming]);
          editor.value=merged.join('\n');useDefault.checked=false;update();
          message(`已新增 ${merged.length-before.length} 人`);
        }catch(e){message(e.message || '未能读取名单文件',true);}
        finally{field.disabled=false;importing--;sync();}
      };
      lists.append(field);update();
    }
  }

  async function load(update,payload=changes){
    save.disabled=true;reload.hidden=true;
    for(const field of lists.children)field.disabled=true;
    status.textContent=update?'保存中…':'读取中…';
    try{
      const response=await request(url,{credentials:'same-origin',cache:'no-store',...(update && {
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision,...payload})
      })});
      const data=await response.json();
      if(!response.ok || !data.ok){
        // 仅旧接口明确拒绝新增字段、且没有手工姓名时，才可退回纯账号提交。
        if(update && accountOnly && payload===changes && response.status===400 && data.error==='请核对名单和版本' &&
            (changes.operatorNames || changes.checkerNames) && !changes.operatorNames?.length && !changes.checkerNames?.length){
          const {operator,checker}=changes;
          return load(true,{operator,checker});
        }
        if(response.status===403 || response.status===401){lists.replaceChildren();changes={};sync();}
        else if(update){for(const field of lists.children)field.disabled=false;sync();}
        status.textContent=data.error || '名单读取失败';reload.hidden=false;return;
      }
      draw(data);status.textContent=update?'名单已保存':'';
    }catch{
      if(update){for(const field of lists.children)field.disabled=false;sync();}
      status.textContent='未能确认名单，请重新读取';reload.hidden=false;
    }
  }
  form.onsubmit=e=>{e.preventDefault();if(!save.disabled)load(true);};
  reload.onclick=()=>load(false);
  await load(false);
}
