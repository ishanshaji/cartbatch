const sections = [...document.querySelectorAll('.step')];
for (const step of sections) {
  step.querySelector('button').addEventListener('click', () => {
    for (const entry of sections) {
      const open = entry === step;
      entry.classList.toggle('is-open', open);
      entry.querySelector('button').setAttribute('aria-expanded', String(open));
      entry.querySelector('.step-panel').hidden = !open;
    }
  });
}

const demo = document.querySelector('.cart-demo');
const { minimum, ownItems, batchmateItems } = demo.dataset;
const buttons = [...demo.querySelectorAll('[data-cart]')];
const batchmateRow = demo.querySelector('#batchmate-items');
const cartSubtotal = demo.querySelector('#cart-subtotal');
const face = demo.querySelector('.cart-face');
const verdict = demo.querySelector('.cart-verdict');
const detail = demo.querySelector('.cart-detail');
const meterFill = demo.querySelector('#cart-meter-fill');
const confetti = demo.querySelector('.confetti');
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let shownTotal = Number(ownItems);
let countFrame;
meterFill.style.setProperty('--fill', `${(Number(ownItems) / Number(minimum)) * 100}%`);

function countTo(target) {
  cancelAnimationFrame(countFrame);
  const from = shownTotal;
  if (calm.matches || from === target) {
    shownTotal = target;
    cartSubtotal.textContent = rupees.format(target);
    return;
  }
  const start = performance.now();
  const step = now => {
    const t = Math.min(1, (now - start) / 450);
    shownTotal = Math.round(from + (target - from) * (1 - (1 - t) ** 3));
    cartSubtotal.textContent = rupees.format(shownTotal);
    if (t < 1) countFrame = requestAnimationFrame(step);
  };
  countFrame = requestAnimationFrame(step);
}

function replay(className) {
  demo.classList.remove('shake', 'pop');
  void demo.offsetWidth; // restart the CSS animation
  demo.classList.add(className);
}

function burst() {
  if (calm.matches) return;
  const colours = ['#203ab6', '#f578a0', '#f9ec92', '#1b7a52', '#f3a2bc', '#171c33'];
  const origin = demo.querySelector('.cart-face');
  const box = demo.getBoundingClientRect();
  const spot = origin.getBoundingClientRect();
  const x0 = spot.left - box.left + spot.width / 2;
  const y0 = spot.top - box.top + spot.height / 2;
  confetti.replaceChildren(...Array.from({ length: 28 }, (_, i) => {
    const piece = document.createElement('span');
    const angle = (Math.PI * 2 * i) / 28 + Math.random() * .4;
    const reach = 90 + Math.random() * 120;
    piece.style.cssText = `--x0:${x0}px;--y0:${y0}px;--c:${colours[i % colours.length]};` +
      `--dx:${Math.cos(angle) * reach}px;--dy:${Math.sin(angle) * reach - 60}px;` +
      `--r:${Math.round(Math.random() * 720 - 360)}deg;--d:${Math.random() * 120}ms`;
    return piece;
  }));
}

for (const button of buttons) {
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    const batched = button.dataset.cart === 'batch';
    const subtotal = Number(ownItems) + (batched ? Number(batchmateItems) : 0);
    const remaining = Number(minimum) - subtotal;
    const met = remaining <= 0;

    for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
    batchmateRow.textContent = batched ? rupees.format(Number(batchmateItems)) : '—';
    countTo(subtotal);
    meterFill.style.setProperty('--fill', `${(subtotal / Number(minimum)) * 100}%`);
    demo.classList.toggle('is-short', !met);
    demo.classList.toggle('is-met', met);
    face.textContent = met ? '🥳' : '😢';
    verdict.textContent = met ? 'Minimum met. Yay!' : 'Minimum cart not met';
    detail.textContent = met
      ? `Your milkshake still costs just ${rupees.format(Number(ownItems))}. No filler items.`
      : `${rupees.format(remaining)} short. The store won’t take this order.`;
    face.style.animation = 'none';
    void face.offsetWidth;
    face.style.animation = '';
    replay(met ? 'pop' : 'shake');
    if (met) burst();
  });
}

const entrances = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.remove('waiting');
    entrances.unobserve(entry.target);
  }
}, { threshold: .12 });
// Only hide elements that start below the fold, so nothing already on screen flickers.
document.querySelectorAll('[data-enter]').forEach(target => {
  if (target.getBoundingClientRect().top < innerHeight) return;
  target.classList.add('waiting');
  entrances.observe(target);
});
