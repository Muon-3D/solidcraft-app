// Runs before first paint. src/theme.ts keeps the same key and rules.
(function () {
  var choice = 'dark'
  try { choice = localStorage.getItem('muon3d-cad:theme') || 'dark' } catch (e) {}
  var light = choice === 'light' || (choice === 'auto' && matchMedia('(prefers-color-scheme: light)').matches)
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark')
})()
