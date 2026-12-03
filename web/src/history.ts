// The extension's history page, unchanged, with the API pointed at this server.
import './source.ts';
import './need-key.ts';
import './history-web.css';
import '../../extension/src/history/history.ts';

// Opened from the Compare tab: go back there.
if (new URLSearchParams(location.search).has('compare')) {
  const back = document.querySelector<HTMLAnchorElement>('.web-back a');
  if (back) { back.href = '/#/compare'; back.textContent = '← Compare'; }
}
