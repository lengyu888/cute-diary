// 以 24 篇为一段，未显示的段仅保留高度。远距离跳转只挂载目标附近的节点。
const SIZE = 24;
export function mountTimeline(list, items, index, fill, release) {
  const chunks = [], mounted = new Set();
  let stopped = false;
  const viewport = matchMedia('(min-width:1024px)').matches ? list.closest('#timelinePage') : null;
  const top = () => viewport?.getBoundingClientRect().top ?? 0;
  const observer = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    if (stopped || !list.isConnected) return;
    for (const entry of entries) if (entry.isIntersecting) mount(entry.target);
  }, { root: viewport, rootMargin: '220px' }) : null;

  function mount(node) {
    if (!node || stopped || mounted.has(node)) return;
    const first = Number(node.dataset.start);
    const before = node.getBoundingClientRect();
    const batch = items.slice(first, first + SIZE);
    node.style.height = '';
    node.replaceChildren();
    fill(node, batch);
    mounted.add(node);
    if (before.top < top() && before.bottom > top() && first > 0) {
      const delta = (node.offsetHeight - before.height) * (top() - before.top) / before.height;
      if (viewport) viewport.scrollTop += delta;
      else window.scrollBy({ top: delta, behavior: 'instant' });
    }
    for (const old of mounted) {
      if (Math.abs(first - Number(old.dataset.start)) <= SIZE) continue;
      if (old.contains(document.activeElement)) continue;
      release(old);
      old.style.height = old.offsetHeight + 'px';
      old.replaceChildren();
      mounted.delete(old);
      if (!observer) fallback(old);
    }
  }

  function fallback(node) {
    node.style.height = '';
    const button = document.createElement('button');
    button.className = 'btn btn-paper btn-sm';
    button.textContent = '加载第 ' + (Number(node.dataset.start) + 1) + ' 篇起的日记';
    button.onclick = () => mount(node);
    node.append(button);
  }
  list.replaceChildren();
  for (let i = 0; i < items.length; i += SIZE) {
    const chunk = document.createElement('div');
    chunk.className = 'timeline-chunk';
    chunk.dataset.start = i;
    chunk.style.height = 170 * Math.min(SIZE, items.length - i) + 'px';
    list.append(chunk);
    chunks.push(chunk);
    if (observer) observer.observe(chunk);
    else fallback(chunk);
  }
  const show = i => mount(chunks[Math.floor(i / SIZE)]);
  show(Math.max(index, 0));
  return { show, close: () => { stopped = true; observer?.disconnect(); } };
}
