// Loaded in <head> before the page draws, so a saved dark/light choice applies without a flash.
// Without a saved choice the device setting (prefers-color-scheme) decides, through the CSS.
(function () {
  try {
    var t = localStorage.getItem('hact_theme');
    if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the device setting */ }
})();
