export const SDK_SOURCE = String.raw`
/* __appdb_sdk__ */
(function () {
  if (window.appdb) return;
  var seq = 0;
  var pending = {};
  window.addEventListener('message', function (e) {
    var m = e && e.data;
    if (!m || m.__appdb !== 'res') return;
    var p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
  });
  function call(method, collection, args) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        parent.postMessage({ __appdb: 'req', id: id, method: method, collection: collection, args: args || [] }, '*');
      } catch (err) { delete pending[id]; reject(err); }
      setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error('appdb timeout')); }
      }, 15000);
    });
  }
  window.appdb = {
    // list 返回扁平的文档数组：[{id, ...data, createdAt, updatedAt}]
    list: function (c, q) { return call('list', c, [q]); },
    get:    function (c, id)   { return call('get', c, [id]); },
    create: function (c, d)    { return call('create', c, [d]); },
    update: function (c, id, d){ return call('update', c, [id, d]); },
    remove: function (c, id)   { return call('remove', c, [id]); }
  };
})();
`;
