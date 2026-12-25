(function (root) {
  "use strict";
  function object(x) { return x && typeof x === "object" && !Array.isArray(x); }
  // PostgreSQL JSONB can reorder object keys; that is not an unsaved edit.
  function serialize(value) {
    return JSON.stringify(value, function (key, v) {
      if (!object(v)) return v;
      var sorted = {};
      Object.keys(v).sort().forEach(function (k) { sorted[k] = v[k]; });
      return sorted;
    });
  }
  function equal(a, b) { return serialize(a) === serialize(b); }
  /* 这一格算不算「什么都没有」。
     只认真正的空：空串、空数组、空对象、undefined。
     0 和 false 是有效数据，不能当空处理。 */
  function emptyish(v) {
    if (v === undefined || v === null) return true;
    if (typeof v === "string") return v.trim() === "";
    if (Array.isArray(v)) return v.length === 0;
    if (object(v)) return Object.keys(v).length === 0;
    return false;
  }
  /* 以 remote 为底，把 local 里有、remote 里根本没有的格子补回去。
     只补「整格缺失」，不动两边都有值的格子 —— 那种才是别人真的改过。
     0 和 false 算有值，不能被当成空。 */
  function fillMissing(remote, local) {
    if (remote === undefined) return local;
    if (!object(remote) || !object(local)) return remote;
    var out = {};
    Object.keys(remote).forEach(function (k) { out[k] = remote[k]; });
    Object.keys(local).forEach(function (k) {
      out[k] = (k in out) ? fillMissing(out[k], local[k]) : local[k];
    });
    return out;
  }
  function reconcile(sent, local, remote) {
    if (equal(sent, local)) {
      /* 本地这一格没动过，原则上以服务器为准。
         但服务器整格缺失、本地却有内容时不能顺手丢掉 ——
         那正是「填好的东西自己消失」：合并把这一格删了，
         下一次保存再把空值推上去，人就只能重填一遍。 */
      return fillMissing(remote, local);
    }
    if ([sent, local, remote].every(Array.isArray)) {
      if (remote.every(function (x) { return x && x.id; })) {
        return remote.map(function (r) {
          return reconcile(sent.filter(function (x) { return x.id === r.id; })[0],
            local.filter(function (x) { return x.id === r.id; })[0], r);
        });
      }
      return local;
    }
    if ([sent, local, remote].every(function (x) { return x === undefined || object(x); })) {
      var result = {}, keys = {};
      [sent, local, remote].forEach(function (x) { Object.keys(x || {}).forEach(function (k) { keys[k] = true; }); });
      Object.keys(keys).forEach(function (k) {
        var v = /^(?:__api|version|recordId|__rev|history)$/.test(k) ? (remote || {})[k]
          : reconcile((sent || {})[k], (local || {})[k], (remote || {})[k]);
        if (v !== undefined) result[k] = v;
      });
      return result;
    }
    return local;
  }
  // Keep input handlers' references and the non-enumerable shared-field
  // accessors alive while installing acknowledged data.
  function assignInPlace(target, source) {
    Object.keys(target).forEach(function (k) { if (!(k in source)) delete target[k]; });
    Object.keys(source).forEach(function (k) {
      if (object(target[k]) && object(source[k])) assignInPlace(target[k], source[k]);
      else target[k] = source[k];
    });
  }
  root.OaSync = { reconcile: reconcile, assignInPlace: assignInPlace, serialize: serialize };
})(typeof window === "undefined" ? globalThis : window);
