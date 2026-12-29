import { COLUMN_KEYS as main } from './yz-columns.mjs';
import { SEQ_COLUMN_KEYS as seq } from './yz-seq-columns.mjs';
import { findSeqSheet } from './yz-seq-sheet.mjs';

// The editor has one owner per field. The existing storage and sync engine keep
// their original column addresses, including historical copies of shared cells.
const split = main.indexOf('seqdate');
const first = main.slice(0, split);
const second = [...seq.slice(0, seq.indexOf('addG')), ...main.slice(main.indexOf('addG'))];
export const editorColumns = [first,second];
export const identityColumns = [
  {key:'ldate',label:'上机日期',w:108},
  {key:'custname',label:'客户姓名',w:100}
];
const moved = main.slice(split).map((key, i) => ({key, from: split+i, to: second.indexOf(key), alias:seq.indexOf(key)}));
const value = cell => String(cell?.v ?? '');

function check(valid, reason = '工作表列结构已变化，请核对原表') {
  if (!valid) throw new Error(reason);
}

function pair(payload) {
  const left = payload?.sheets?.[0], right = findSeqSheet(payload);
  if (split < 1 || !left || !right || left === right) return null;
  return {left, right};
}

function rowIndex(sheet) {
  const ids = new Map(), occupied = new Set();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r,c] = key.split(':').map(Number);
    check(Number.isInteger(c) && c >= 0 && c < sheet.colCount && Number.isInteger(r) && r >= 0);
    if (value(cell) === '') continue;
    occupied.add(r);
    if (c !== 0) continue;
    const id = value(cell).trim();
    check(id && !ids.has(id), '编号为空或重复，请先核对原表');
    ids.set(id, r);
  }
  check(ids.size === occupied.size, '有记录缺少编号，请先核对原表');
  return ids;
}

function matchRows(left, right) {
  const a = rowIndex(left), b = rowIndex(right);
  check(a.size === b.size && [...a.keys()].every(id => b.has(id)), '两张表的编号不对应，请先核对原表');
  return Array.from(a, ([id,r]) => [id, r, b.get(id)]);
}

function remap(sheet, from, to) {
  check(sheet.colCount === from.length && sheet.cells && typeof sheet.cells === 'object');
  const cells = {}, colWidths = {}, positions = from.map(key => to.indexOf(key));
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r,c] = key.split(':');
    if (positions[c] >= 0) cells[r+':'+positions[c]] = cell;
  }
  for (const [c, width] of Object.entries(sheet.colWidths || {})) {
    if (positions[c] >= 0) colWidths[positions[c]] = width;
  }
  const result = {...sheet, cells, colWidths, colCount:to.length};
  if (sheet.selection) {
    result.selection = {...sheet.selection};
    for (const k of ['c','ac']) result.selection[k] = Math.max(0, positions[sheet.selection[k]] ?? 0);
  }
  return result;
}

function replacePair(payload, pair, a, b) {
  return {...payload, sheets:payload.sheets.map(s => s === pair.left ? a : s === pair.right ? b : s)};
}

// Only the connected editor has the two extra columns. Old clients, snapshots and
// synchronization keep the same addresses. Never copy a display name back to OA.
export function identityLayout(payload, rows, previous) {
  const source = pair(payload);
  check(source && source.left.id==='sheet-1' && source.right===payload.sheets[1]);
  const read = Array.isArray(rows);
  const byRef = read && new Map(rows.map(row=>[row.ref,row]));
  const sheets=editorColumns.map((keys,i)=>{
    const expanded=[keys[0],...identityColumns.map(c=>c.key),...keys.slice(1)];
    const sheet=remap(payload.sheets[i],read?keys:expanded,read?expanded:keys);
    const platform=keys.indexOf('plat'),display=expanded.indexOf('plat');
    if(platform>=0){
      // Widen only the original default; keep custom widths and old-client layout.
      if(read && sheet.colWidths[display]===78)sheet.colWidths[display]=180;
      if(!read && previous?.sheets[i]?.colWidths?.[platform]===78 && sheet.colWidths[platform]===180)sheet.colWidths[platform]=78;
    }
    // The grid formula engine accepts A1 references (including ranges).
    for(const [pos,item] of Object.entries(sheet.cells)){
      if(!value(item).startsWith('='))continue;
      const v=item.v.replace(/"(?:[^"]|"")*"|\b([A-Za-z]+)(\d+)\b/g,(ref,letters,n)=>{
        if(!letters)return ref;
        const index=[...letters.toUpperCase()].reduce((k,ch)=>k*26+ch.charCodeAt(0)-64,0)-1;
        if(!index || index>=(read?keys:expanded).length)return ref;
        if(!read)check(index>identityColumns.length,'公式不能引用只读身份列');
        let name='';
        for(let col=index+(read?1:-1)*identityColumns.length+1;col;col=Math.floor((col-1)/26))
          name=String.fromCharCode(65+(col-1)%26)+name;
        return (letters===letters.toLowerCase()?name.toLowerCase():name)+n;
      });
      sheet.cells[pos]={...item,v};
    }
    if(read){
      identityColumns.forEach((c,k)=>{sheet.colWidths[k+1]=c.w;});
      for(const [ref,r] of rowIndex(sheet)){
        const row=byRef.get(ref);
        if(!row || row.loadExcluded)continue;
        identityColumns.forEach(({key},k)=>{
          if(row[key])sheet.cells[r+':'+(k+1)]={v:row[key]};
        });
      }
    }
    return sheet;
  });
  return replacePair(payload,source,...sheets);
}

export function editorLayout(payload) {
  const source = pair(payload);
  if (!source) return payload;
  const {left,right} = source;
  const a = remap(left, main, first), b = remap(right, seq, second);
  const baseline = new Map(payload.sharedPending || []);
  for (const {from,to} of moved) {
    check(to > 0);
    if (left.colWidths?.[from] && !b.colWidths[to]) b.colWidths[to] = left.colWidths[from];
  }
  for (const [id,r,s] of matchRows(left,right)) {
    for (const {key,from,to,alias} of moved) {
      const old = left.cells[r+':'+from], dest = s+':'+to, current = b.cells[dest];
      if (alias < 0) {
        if (old) b.cells[dest] = old;
        continue;
      }
      const x = value(old), y = value(current);
      if (x === y) continue;
      const base = baseline.get(JSON.stringify([id,key]));
      // A pending explicit clear is different from a never-populated legacy cell.
      if (base === undefined) check(!x || !y, '两表的历史值不一致，请先核对原表');
      else check(x === base || y === base, '两表均有未合并的修改，请先核对原表');
      if (base === undefined ? !y : y === base) {
        if (x) b.cells[dest] = {...current,v:old.v};
        else if (current?.s) b.cells[dest] = {s:current.s};
        else delete b.cells[dest];
      }
    }
  }
  return replacePair(payload, source, a, b);
}

export function storageLayout(previous, submitted) {
  const source = pair(previous);
  if (!source) return submitted;
  const view = pair(submitted);
  check(view && view.left.id === source.left.id && view.right.id === source.right.id);
  // Reject a stale or forged submission if the previous field values are ambiguous.
  editorLayout(previous);
  const {left,right} = view;
  const a = remap(left, first, main), b = remap(right, second, seq);
  const oldMain = rowIndex(source.left);
  for (const {alias,from,to} of moved) {
    const width = alias >= 0 ? source.left.colWidths?.[from] : right.colWidths?.[to];
    if (width) a.colWidths[from] = width;
  }
  const pairs = matchRows(left,right);
  const rowIndexIds = new Set(pairs.map(([id]) => id));
  check([...oldMain.keys()].every(id => rowIndexIds.has(id)), '不能删除或替换原编号');
  // A styled empty row has no matching identity in the other sheet.
  for (const [key,cell] of Object.entries(source.left.cells)) {
    const [r,c] = key.split(':');
    if (Number(c) >= split && !value(source.left.cells[r+':0']) && !value(left.cells[r+':0'])) a.cells[key] = cell;
  }
  for (const [id,r,s] of pairs) {
    for (const {from,to,alias} of moved) {
      const cell = right.cells[s+':'+to];
      const original = source.left.cells[oldMain.get(id)+':'+from];
      if (alias < 0) {
        if (cell) a.cells[r+':'+from] = cell;
        continue;
      }
      // Only one visible value: keep both legacy copies consistent, including clears.
      if (value(original) === value(cell)) {
        if (original) a.cells[r+':'+from] = original;
      } else if (value(cell) !== '') a.cells[r+':'+from] = {...original, v:cell.v};
      else if (original?.s) a.cells[r+':'+from] = {s:original.s};
    }
  }
  return replacePair(submitted, view, {...source.left,...a}, {...source.right,...b});
}
