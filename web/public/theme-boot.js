/**
 * theme-boot.js — 在 React bundle 执行前把外观偏好贴上 <html>。
 *
 * 为什么需要它：index.html 里写死了 `class="dark"`，而 `restoreTheme()` 要等
 * main.tsx 的模块加载+求值才跑。选了浅色主题的人每次启动都会先看到一屏深色
 * 引导页再翻白——这是最高频的一次可见抖动（每开一次应用一次）。
 *
 * 约束：
 * - CSP 是 `script-src 'self'`，所以只能放在 public/ 下用外链，不能内联。
 * - 必须同步、极短、无依赖：它挡在首屏之前。
 * - 键名/取值与 web/src/lib/{theme,density,material}.ts 必须一致；
 *   web/tests/theme.test.ts 会拿这些常量对一遍，防止两边各写一套。
 */
(function () {
  var root = document.documentElement;
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  var FAMILIES = ['graphite', 'letterpress', 'catppuccin', 'rosepine', 'ayu', 'vitesse', 'flexoki', 'mono', 'everforest', 'kanagawa', 'camellia'];
  var LEGACY_FAMILIES = {
    primrose: 'camellia',
    sakura: 'camellia',
    sweetcool: 'camellia',
    deepsea: 'kanagawa',
    wisteria: 'kanagawa',
    azure: 'kanagawa',
    soda: 'catppuccin',
    sunset: 'ayu',
    peach: 'rosepine',
    tide: 'vitesse',
  };
  var storedTheme = read('maxma.theme');
  var family = '';
  var mode = '';
  // 与 lib/theme.ts 的 resolveStoredTheme 同规则。
  if (storedTheme === 'light') {
    family = 'graphite';
    mode = 'light';
  } else if (storedTheme === 'dark') {
    family = 'graphite';
    mode = 'dark';
  } else {
    var match = String(storedTheme).match(/^([a-z]+)-(light|dark)$/);
    if (match) {
      family = LEGACY_FAMILIES[match[1]] || match[1];
      mode = match[2];
    }
  }
  if (FAMILIES.indexOf(family) < 0 || !mode) {
    family = 'graphite';
    mode = 'dark';
  }
  var theme = family + '-' + mode;
  var light = mode === 'light';
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', !light);
  root.setAttribute('data-boot-tone', light ? 'light' : 'dark');

  var density = read('maxma.density');
  root.setAttribute('data-density', density === 'compact' ? 'compact' : 'comfortable');

  var material = read('maxma.material');
  if (material === 'liquid') root.setAttribute('data-material', 'liquid');

  var scales = ['compact', 'standard', 'large', 'xlarge'];
  var uiScale = read('maxma.ui_scale');
  var codeScale = read('maxma.code_scale');
  root.setAttribute('data-ui-scale', scales.indexOf(uiScale) >= 0 ? uiScale : 'standard');
  root.setAttribute('data-code-scale', scales.indexOf(codeScale) >= 0 ? codeScale : 'standard');

  // Kanna 壳层默认启用；经典用户读取本地缓存，后端偏好会在启动完成后覆盖。
  var frontend = read('maxma.frontend');
  root.setAttribute('data-frontend', frontend === 'classic' ? 'classic' : 'kanna');
})();
