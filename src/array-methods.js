/*
 * 由入口模块打包，必须在章节编辑器加载前执行。
 * 部分老内核（微信/QQ 内置浏览器、老安卓 WebView、Safari < 15.4）缺少 ES2023 数组方法，
 * 而 TipTap/ProseMirror 等依赖会调用 Array.prototype.findLast / findLastIndex，
 * 导致用户「点章节就报错：transactions.findLast is not a function」。
 * 全部特性检测，只在缺失时补，绝不覆盖原生实现。
 */
(function () {
  function def(name, fn) {
    if (typeof Array.prototype[name] !== 'function') {
      Object.defineProperty(Array.prototype, name, { value: fn, writable: true, configurable: true });
    }
  }
  def('findLast', function (cb, thisArg) {
    for (var i = this.length - 1; i >= 0; i--) {
      if (cb.call(thisArg, this[i], i, this)) return this[i];
    }
    return undefined;
  });
  def('findLastIndex', function (cb, thisArg) {
    for (var i = this.length - 1; i >= 0; i--) {
      if (cb.call(thisArg, this[i], i, this)) return i;
    }
    return -1;
  });
  def('at', function (n) {
    n = Math.trunc(n) || 0;
    if (n < 0) n += this.length;
    return (n < 0 || n >= this.length) ? undefined : this[n];
  });
})();
