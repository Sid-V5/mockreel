import '@fontsource-variable/archivo/wdth.css';

if (new URLSearchParams(location.search).has('headless')) {
  import('./headless').then((m) => m.mountHeadless());
} else {
  import('./style.css');
  import('./studio').then((m) => m.mountStudio(document.getElementById('app')!));
}
