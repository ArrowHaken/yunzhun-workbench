// Compare by stable record ID, never by display position. Keep undecided edits
// with the saved workbook so a second save cannot erase the first edit's base.
const text=value=>String(value ?? '');
const key=(id,field)=>JSON.stringify([id,field]);
function index(rows,idField,issues){
  const result=new Map();
  for(const row of rows){
    const id=text(row[idField]).trim();
    if(!id)issues.missing++;
    else if(result.has(id))issues.duplicates++;
    else result.set(id,row);
  }
  return result;
}
const empty=()=>({missing:0,duplicates:0,leftOnly:0,rightOnly:0,conflicts:0,removed:0});

export function reconcile(pair,{previous,sourceIds}={}){
  const {left,right,idField,fields}=pair;
  const counts=empty(),before=empty();
  const a=index(left,idField,counts),b=index(right,idField,counts);
  const oldA=index(previous?.left || [],idField,before),oldB=index(previous?.right || [],idField,before);
  for(const [ids,now] of [[oldA,a],[oldB,b]])for(const id of ids.keys())if(!now.has(id))counts.removed++;
  const pending=new Map((previous || pair).pending || []),next=new Map(),rows=[];
  const other=new Set(b.keys());
  for(const [id,row] of a){
    const mate=b.get(id),merged={...row};rows.push(merged);
    if(!mate){counts.leftOnly++;continue;}
    other.delete(id);
    for(const field of fields){
      if(field===idField)continue;
      // Missing properties are not edits. A present empty string is a real value.
      if(!Object.hasOwn(mate,field))continue;
      if(!Object.hasOwn(row,field)){merged[field]=mate[field];continue;}
      const k=key(id,field),x=text(row[field]),y=text(mate[field]);
      const l=oldA.get(id),r=oldB.get(id);
      let base=pending.get(k);
      if(base===undefined && l && r && Object.hasOwn(l,field) && Object.hasOwn(r,field) && text(l[field])===text(r[field]))base=text(l[field]);
      if(x===y){
        if(base!==undefined && x!==base)next.set(k,base);
        continue;
      }
      if(base===undefined || (x!==base && y!==base)){
        counts.conflicts++;
        continue;
      }
      merged[field]=x===base?y:x;
      next.set(k,base);
    }
  }
  counts.rightOnly=other.size;
  if(sourceIds){
    const source=new Set(sourceIds),sheet=new Set([...a.keys(),...b.keys()]);
    counts.sheetOnly=[...sheet].filter(id=>!source.has(id)).length;
    counts.sourceOnly=[...source].filter(id=>!sheet.has(id)).length;
  }
  const blocked=!!(counts.missing || counts.duplicates || counts.removed || counts.leftOnly || counts.rightOnly || counts.conflicts);
  return {rows,counts,blocked,pending:[...next]};
}

// Each sheet keeps its own row order, gaps and local-only columns.
export function rowPositions({rows,rowNumbers},output,idField){
  const positions=new Map(rows.map((row,i)=>[text(row[idField]).trim(),rowNumbers[i]]));
  let next=rowNumbers.reduce((n,r)=>Math.max(n,r+1),0);
  return output.map(row=>positions.get(text(row[idField]).trim()) ?? next++);
}

// A remote merge may append rows, but may not drop records or resurrect a cleared value.
export function checkResult(pair,checked,output){
  if(checked.blocked || !Array.isArray(output))return false;
  const issues=empty(),incoming=index(output,pair.idField,issues);
  if(issues.duplicates || issues.missing)return false;
  const intended=new Map(checked.pending);
  return checked.rows.every(row=>{
    const id=text(row[pair.idField]).trim(),saved=incoming.get(id);
    return saved && pair.fields.every(field=>!intended.has(key(id,field)) || text(row[field])===text(saved[field]));
  });
}
