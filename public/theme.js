// Applies the saved colour theme before the page paints, so dark mode never flashes white.
// "system" (or nothing saved) follows the device setting through CSS.
(() => {
  try {
    const theme = localStorage.getItem('cartbatch-theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  } catch {
    // Storage can be blocked (private mode); the device setting still applies.
  }
})();
