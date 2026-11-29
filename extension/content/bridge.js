// Isolated world: page-এর engine (MAIN world) আর extension (background/popup)-এর মাঝে relay।
// MAIN world থেকে chrome.runtime পাওয়া যায় না, আর isolated world থেকে React-এর expando দেখা যায় না,
// তাই দুই ভাগ।
(() => {
  // popup নিজে inject করলে দুবার যেন না বসে
  if (window.__FBX_BRIDGE__ && window.__FBX_BRIDGE__ === chrome.runtime.id) return;
  window.__FBX_BRIDGE__ = chrome.runtime.id;
  const TAG = 'FBX_EXT_v1';

  // engine → background
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.tag !== TAG || d.dir !== 'up' || typeof d.type !== 'string') return;
    if (d.type === 'batch' && !Array.isArray(d.payload && d.payload.messages)) return;
    try {
      chrome.runtime.sendMessage({ from: 'engine', type: d.type, payload: d.payload }).catch(() => {});
    } catch {
      // extension reload হলে পুরোনো content script-এর context চলে যায়
    }
  });

  // popup/background → engine
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.to !== 'engine') return;
    window.postMessage({ tag: TAG, dir: 'down', cmd: msg.cmd, args: msg.args || {} }, '*');
    sendResponse({ ok: true });
  });
})();
