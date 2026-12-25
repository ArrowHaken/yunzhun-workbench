(function (root) {
  'use strict';
  function object(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  /* 以 remote 为底，把 local 里有、remote 里整个没有的键补回去。
     只补「整格缺失」，两边都有值的格子不动 —— 那种才是别人真改过。
     0 和 false 算有值。 */
  function fillMissing(remote, local) {
    if (remote === undefined) return clone(local);
    if (!object(remote) || !object(local)) return remote;
    var out = clone(remote);
    Object.keys(local).forEach(function (k) {
      out[k] = (k in out) ? fillMissing(out[k], local[k]) : clone(local[k]);
    });
    return out;
  }
  function stable(x) { return JSON.stringify(x, function (k,v) { if (!object(v)) return v; var r={};Object.keys(v).sort().forEach(function(k){r[k]=v[k];});return r; }); }
  function equal(a,b) { return stable(a) === stable(b); }
  function incidental(path) {
    return ['SAMPLES','LIBRARIES','ORDERS'].indexOf(path[0])>=0 &&
      ((path.length===3 && path[2]==='at') || (path.length===5 && path[2]==='st' && ['at','by'].indexOf(path[4])>=0));
  }
  function plan(base,local,remote,choices) {
    var conflicts=[];
    function merge(b,l,r,path) {
      if (incidental(path)) return clone(r===undefined?l:r);
      /* base 和 local 一致 = 这一格本次没动过，原则上听服务器的。
         但服务器整格缺失、本地却有值时不能跟着删掉 ——
         这正是「填好的东西自己消失」：合并把它丢在这里，
         下一次保存再把空值推上去，人就只能重填一遍。 */
      if (equal(b,l)) return fillMissing(r, l);
      if (equal(b,r) || equal(l,r)) return clone(l);
      if ([b,l,r].every(function(v){return v===undefined||object(v);})) {
        var out=clone(r)||{},keys={};
        [b,l].forEach(function(v){Object.keys(v||{}).forEach(function(k){keys[k]=true;});});
        Object.keys(keys).forEach(function(k){
          if (/^(?:__api|version|recordId|__rev|history)$/.test(k)) return;
          var value=merge((b||{})[k],(l||{})[k],(r||{})[k],path.concat(k));
          if(value===undefined)delete out[k];else out[k]=value;
        });return out;
      }
      var id=JSON.stringify(path), choice=(choices||{})[id];
      if(choice==='local')return clone(l);
      if(choice==='remote')return clone(r);
      conflicts.push({id:id,path:path,base:clone(b),local:clone(l),remote:clone(r)});
      return clone(r);
    }
    var result=clone(remote);
    ['ORD','D','LD'].forEach(function(k){result[k]=merge(base[k],local[k],remote[k],[k]);});
    ['ORDERS','SAMPLES','LIBRARIES'].forEach(function(k){
      function find(rows,id){return (rows||[]).filter(function(x){return x.id===id;})[0];}
      result[k]=(remote[k]||[]).map(function(row){var l=find(local[k],row.id);return l?merge(find(base[k],row.id),l,row,[k,row.id]):clone(row);});
    });
    return {state:result,conflicts:conflicts};
  }
  function completed(meta) { return meta && (meta.state==='已提交'||meta.state==='passed'); }
  function completions(base,incoming) {
    var out=[];
    ['SAMPLES','LIBRARIES'].forEach(function(kind){(incoming[kind]||[]).forEach(function(row){
      var old=(base[kind]||[]).filter(function(x){return x.id===row.id;})[0]||{};
      Object.keys(row.st||{}).forEach(function(stage){if(completed(row.st[stage]) && (!completed((old.st||{})[stage]) || row.st[stage].newAttempt)) {
        var sample=kind==='SAMPLES'?row:(incoming.SAMPLES||[]).filter(function(x){return x.id===row.sid;})[0];
        out.push({orderId:sample&&sample.oid,sampleId:sample&&sample.id,libraryId:kind==='LIBRARIES'?row.id:'',stage:stage});
      }});
    });});return out;
  }
  function reviewToken(state,scope) {
    var sample=(state.SAMPLES||[]).filter(function(x){return x.id===scope.sampleId&&x.oid===scope.orderId;})[0];
    var subject=scope.libraryId?(state.LIBRARIES||[]).filter(function(x){return x.id===scope.libraryId&&x.sid===scope.sampleId;})[0]:sample;
    if(!sample||!subject)return null;
    var meta=(subject.st||{})[scope.stage]||{};
    return {recordId:meta.recordId||null,version:meta.version||0,state:meta.state||null,attempt:meta.attempt||0,
      shared:scope.libraryId?null:clone(((state.ORD||{})[scope.orderId]||{})[scope.stage]||{}),
      libraries:(state.LIBRARIES||[]).filter(function(x){return x.sid===scope.sampleId;}).map(function(x){return x.id;}).sort()};
  }
  var api={plan:plan,equal:equal,clone:clone,completions:completions,reviewToken:reviewToken};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.OaCollaboration=api;
})(typeof globalThis!=='undefined'?globalThis:this);
