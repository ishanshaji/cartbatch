const app = document.querySelector('#app');
const account = document.querySelector('#account');
const modal = document.querySelector('#modal');
const notice = document.querySelector('#notice');
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', trailingZeroDisplay: 'stripIfInteger' });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const currency = paise => money.format(paise / 100);
const rupeeInput = paise => paise == null ? '' : (paise / 100).toFixed(2).replace(/\.00$/, '');
const statuses = { open: 'Open', checkout: 'Checkout', ordered: 'Ordered', ready: 'Ready for pickup', complete: 'Picked up', closed: 'Closed' };
const images = { shake: 'shake', coffee: 'shake', milk: 'milk', chips: 'chips', crisp: 'chips' };
const attr = (name, value) => `${name}="${escape(value)}"`;
const errorLine = '<p class="error" role="alert"></p>';
let config, user, current, feed, noticeTimer;
let tab = 'open', filter = 'All', query = '';
let routeVersion = 0;
let actionPending = false;
let returnTo = '/campus';
let selectedCampus = null;
let unsupportedEmail = '';
const accountChanges = new BroadcastChannel('cartbatch-account');
accountChanges.onmessage = () => location.reload();

function escape(value = '') {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  if (user && (!path.startsWith('/auth/') || path === '/auth/logout') && path !== '/config') {
    options.headers = { ...options.headers, 'X-CartBatch-Account': user.id };
  }
  const response = await fetch(`/api${path}`, options);
  // A platform error page (timeout, outage) isn't JSON; show a plain message instead of a parser error.
  const data = await response.json().catch(() => ({ error: 'CartBatch took too long to respond. Try again in a moment.' }));
  if (!response.ok) {
    if (response.status === 401 && user?.id && options.headers?.['X-CartBatch-Account'] === user.id) sessionExpired();
    if (data.code === 'account_changed') location.reload();
    throw Object.assign(new Error(data.error), { status: response.status, code: data.code });
  }
  return data;
}

function toast(message) {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4800);
}

function busy(form, work) {
  const button = form.querySelector('button[type=submit]');
  if (!button || button.disabled) return;
  const errorLine = form.querySelector('.error');
  errorLine.textContent = '';
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  Promise.resolve().then(work).catch(error => { errorLine.textContent = error.message; })
    .finally(() => { button.disabled = false; button.removeAttribute('aria-busy'); });
}

function go(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState']({}, '', path);
  void page();
  window.scrollTo(0, 0);
}

function accountBar() {
  account.innerHTML = user ? `<div class="account">
    <a class="account-link" href="/profile" data-nav ${location.pathname === '/profile' ? 'aria-current="page"' : ''} aria-label="Your profile">
      <span class="account-dot" aria-hidden="true">${escape(user.name.slice(0, 1).toUpperCase())}</span><span>${escape(user.name)}</span>
    </a>
  </div>` : '';
}

const themeKey = 'cartbatch-theme';
function savedTheme() {
  try { return localStorage.getItem(themeKey) || 'system'; } catch { return 'system'; }
}
function applyTheme(theme) {
  try {
    if (theme === 'system') localStorage.removeItem(themeKey);
    else localStorage.setItem(themeKey, theme);
  } catch {
    // Without storage the choice lasts until the page reloads.
  }
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

function profile() {
  const theme = savedTheme();
  const option = (value, label) => `<label class="theme-option"><input type="radio" name="theme" ${attr('value', value)} ${theme === value ? 'checked' : ''}>
    <span class="theme-swatch ${value}" aria-hidden="true"></span>${label}</label>`;
  app.innerHTML = `<div class="profile">
    <div class="profile-head">
      <span class="profile-avatar" aria-hidden="true">${escape(user.name.slice(0, 1).toUpperCase())}</span>
      <div><h1 class="heading">${escape(user.name)}</h1><p class="muted">${escape(user.email ?? '')}${user.email ? ' · ' : ''}${escape(user.campus ?? '')}</p></div>
    </div>
    <section class="profile-section" aria-labelledby="name-title">
      <h2 class="section-title" id="name-title">Your name</h2>
      <form class="form" id="profile-name">
        <label>Name shown to your batchmates<input name="name" required maxlength="40" autocomplete="name" ${attr('value', user.name)}></label>
        <p class="hint muted">Changes apply to new batches and messages.</p>
        ${errorLine}
        <div class="field-actions"><button class="btn secondary" type="submit">Save name</button></div>
      </form>
    </section>
    <section class="profile-section" aria-labelledby="look-title">
      <h2 class="section-title" id="look-title">Appearance</h2>
      <fieldset class="theme-options"><legend>Theme</legend>
        ${option('system', 'System')}${option('light', 'Light')}${option('dark', 'Dark')}
      </fieldset>
    </section>
    <section class="profile-section" aria-labelledby="help-title">
      <h2 class="section-title" id="help-title">Help &amp; feedback</h2>
      <p class="muted">Stuck, found a bug or want your university added? Talk to us on Discord.</p>
      <div class="field-actions"><a class="btn secondary" href="https://discord.gg/SJAydsDwAx" target="_blank" rel="noopener">Join our Discord ↗</a>
        <a class="btn quiet" href="/terms">Terms</a><a class="btn quiet" href="/privacy">Privacy</a></div>
    </section>
    <section class="profile-section danger-zone" aria-labelledby="account-title">
      <h2 class="section-title" id="account-title">Account</h2>
      <p class="muted">Signing out ends your session on this device. Sign in again any time with a code sent to your university email.</p>
      <div><button type="button" class="btn secondary" data-action="logout">Sign out</button></div>
    </section>
  </div>`;
  app.querySelector('.theme-options').addEventListener('change', event => {
    applyTheme(event.target.value);
    toast(event.target.value === 'system' ? 'Theme follows your device.' : `${event.target.value === 'dark' ? 'Dark' : 'Light'} theme on.`);
  });
  const form = app.querySelector('#profile-name');
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const data = await api('/profile', { name: form.elements.name.value.trim() });
      user = data.user;
      accountBar();
      profile();
      toast('Name saved.');
    });
  });
}

function signIn(pending) {
  const demo = config.demo ? `<div class="demo-box">
    <p class="micro"><strong>Local demo.</strong> Pick a fictional student to try it.</p>
    <div class="demo-people">${config.people.map((person, index) => `<button class="btn secondary small" type="button" data-action="demo" data-index="${index}">${escape(person.name)}${index === 3 ? ' · Lakeview' : ''}</button>`).join('')}</div>
  </div>` : '';
  app.innerHTML = `<div class="sign-layout">
    <section class="sign-form">
      ${pending ? '' : '<a class="back-link" href="/signin" data-nav>← Choose a different university</a>'}
      <h1 class="heading">${pending ? 'Check your email.' : `Sign in to ${escape(selectedCampus?.name ?? 'your campus')}.`}</h1>
      <p class="muted">${pending ? `Enter the code we sent to <strong>${escape(pending.email)}</strong>.` : 'Use your university email to see who’s ordering on campus.'}</p>
      ${pending ? `<form class="form" id="verify">
        <label>Verification code<input name="code" inputmode="numeric" pattern="[0-9]{6,10}" required minlength="6" maxlength="10" spellcheck="false" autocomplete="one-time-code"></label>
        ${pending.demoCode ? `<p class="code-preview">Demo code <strong>${escape(pending.demoCode)}</strong></p>` : ''}
        ${errorLine}
        <div class="field-actions"><button class="btn" type="submit">Verify and continue</button></div>
        <div class="field-actions"><button class="btn quiet small" type="button" id="resend">Send another code</button><button class="btn quiet small" type="button" data-action="restart">Use a different email</button></div>
      </form>` : `<form class="form" id="signin">
        <label>Your name<input name="name" required maxlength="40" autocomplete="name"></label>
        <label>University email<input name="email" type="email" required maxlength="254" autocapitalize="none" spellcheck="false" autocomplete="email"></label>
        ${errorLine}
        <div class="field-actions"><button class="btn" type="submit">Send sign-in code</button></div>
        <p class="fine-print">By continuing you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
      </form>${demo}`}
    </section>
    <div class="sign-art" aria-hidden="true"><img src="/assets/basket.webp" width="1200" height="900" alt="">
      <div class="sign-receipt"><span>₹99 cart minimum</span><small>₹40 yours + ₹60 batchmate</small><strong>Minimum met</strong></div>
    </div>
  </div>`;
  if (pending) {
    const form = app.querySelector('#verify');
    form.elements.code.focus();
    const resend = form.querySelector('#resend');
    resend.addEventListener('click', async () => {
      resend.disabled = true;
      try {
        const { demoCode } = await api('/auth/code', { email: pending.email });
        if (form.isConnected) {
          signIn({ ...pending, demoCode });
          toast('New code sent. Use the latest email.');
        }
      } catch (error) {
        form.querySelector('.error').textContent = error.message;
      } finally {
        resend.disabled = false;
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      busy(form, async () => {
        const data = await api('/auth/verify', { email: pending.email, name: pending.name, code: form.elements.code.value });
        user = data.user;
        accountChanges.postMessage('signed-in');
        tab = 'open';
        filter = 'All';
        query = '';
        accountBar();
        go(returnTo, true);
      });
    });
  } else {
    const form = app.querySelector('#signin');
    form.addEventListener('submit', event => {
      event.preventDefault();
      busy(form, async () => {
        const fields = Object.fromEntries(new FormData(form));
        try {
          const { demoCode } = await api('/auth/code', { email: fields.email.trim() });
          signIn({ name: fields.name.trim(), email: fields.email.trim(), demoCode });
        } catch (error) {
          if (error.code !== 'campus_unavailable') throw error;
          unsupportedEmail = fields.email.trim();
          go('/universities');
        }
      });
    });
  }
}

// University picker, plus a form to request a university that isn't on CartBatch yet.
function universities(fromUnsupportedEmail = false) {
  const missing = fromUnsupportedEmail && unsupportedEmail;
  app.innerHTML = `<div class="sign-layout">
    <section class="sign-form">
      <h1 class="heading">${missing ? 'Your university isn’t here yet.' : 'Choose your university.'}</h1>
      <p class="muted">${missing ? `CartBatch doesn’t support <strong>${escape(unsupportedEmail)}</strong> yet. Request your university below, or pick one that’s available.` : 'Pick your university, then sign in with your university email.'}</p>
      <h2 class="list-label">Available now</h2>
      <ul class="campus-list">${config.campuses.map(campus => `<li><a class="campus-option" href="/signin/${escape(campus.id)}" data-nav>
        <span>${escape(campus.name)}</span><span aria-hidden="true">→</span></a></li>`).join('')}</ul>
      <section class="request-box" aria-labelledby="request-title">
        <h2 class="section-title" id="request-title">Don’t see your university?</h2>
        <p class="muted">Tell us where you study and we’ll add it as more campuses join.</p>
        <form class="form" id="request">
          <label>University name<input name="university" required maxlength="120" autocomplete="organization"></label>
          <label>Your email <span class="hint">Optional. We’ll tell you when it’s live.</span><input name="email" type="email" maxlength="254" autocapitalize="none" spellcheck="false" autocomplete="email" ${attr('value', missing ? unsupportedEmail : '')}></label>
          ${errorLine}
          <div class="field-actions"><button class="btn secondary" type="submit">Request my university</button></div>
        </form>
      </section>
    </section>
    <div class="sign-art" aria-hidden="true"><img src="/assets/basket.webp" width="1200" height="900" alt="">
      <div class="sign-receipt"><span>₹99 cart minimum</span><small>₹40 yours + ₹60 batchmate</small><strong>Minimum met</strong></div>
    </div>
  </div>`;
  const form = app.querySelector('#request');
  if (missing) form.elements.university.focus();
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const fields = Object.fromEntries(new FormData(form));
      await api('/requests', { university: fields.university.trim(), email: fields.email.trim() });
      form.outerHTML = `<p class="request-done" role="status">Thanks! We’ve noted <strong>${escape(fields.university.trim())}</strong>.${fields.email.trim() ? ' We’ll email you when it’s live.' : ''}</p>`;
    });
  });
}

function board() {
  app.innerHTML = `
    <div class="board-heading">
      <div><h1 class="heading">Campus feed</h1><p class="muted">${escape(user.campus)}</p></div>
      <button class="btn" type="button" data-action="create"><span aria-hidden="true">＋</span> Post a request</button>
    </div>
    <div class="board">
      <section class="main-board" aria-label="Campus requests">
        <div class="tabs">
          <button class="tab" type="button" data-action="tab" data-value="open">Open requests</button>
          <button class="tab" type="button" data-action="tab" data-value="mine">My batches</button>
        </div>
        <div class="toolbar">
          <input class="search" type="search" aria-label="Search requests" placeholder="Search requests" ${attr('value', query)}>
          <div class="filters" aria-label="Store filter">
            ${['All', 'Instamart', 'Blinkit'].map(store => `<button class="filter" type="button" data-action="filter" ${attr('data-value', store)}>${store}</button>`).join('')}
          </div>
        </div>
        <p class="feed-count" role="status"></p>
        <div id="feed-rows"></div>
      </section>
      <aside class="campus-aside">
        <div class="pickup-poster"><h2>₹99 min? Not again.</h2><p>No more small-cart fees. Batch with campus mates and hit the minimum together.</p><img src="/assets/basket.webp" width="1200" height="900" alt=""></div>
        <p class="aside-note">Requests accept new members for ${config.minutes} minutes or until the batch reaches ${config.maxSize} people.</p>
        <p class="aside-note">Prices in the feed are estimates. Your host posts the exact split in the batch chat.</p>
      </aside>
    </div>`;
  app.querySelector('.search').addEventListener('input', event => {
    query = event.target.value;
    feedRows();
  });
  feedRows();
}

function thumbnail(request) {
  const match = Object.keys(images).find(key => request.title.toLowerCase().includes(key));
  if (match) return `<img src="/assets/${images[match]}.webp" alt="">`;
  return '<span class="brand-mark" aria-hidden="true"></span>';
}

function minutesLeft(date) {
  return Math.max(0, Math.ceil((date - Date.now()) / 60_000));
}

function feedRows() {
  if (!feed || !app.querySelector('#feed-rows')) return;
  app.querySelectorAll('.tab').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.value === tab)));
  app.querySelectorAll('.filter').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.value === filter)));
  const requests = feed[tab].filter(request => (tab !== 'open' || minutesLeft(request.expiresAt) > 0) &&
    (filter === 'All' || request.store === filter) && `${request.title} ${request.notes}`.toLowerCase().includes(query.trim().toLowerCase()));
  app.querySelector('.feed-count').textContent = `${requests.length} ${tab === 'open' ? (requests.length === 1 ? 'request' : 'requests') : (requests.length === 1 ? 'batch' : 'batches')}`;
  const rows = app.querySelector('#feed-rows');
  const html = requests.length ? requests.map(request => {
    const timing = request.status === 'open' ? (request.joinable && minutesLeft(request.expiresAt) ? `${minutesLeft(request.expiresAt)} min left` : (minutesLeft(request.expiresAt) ? 'Batch full' : 'Joining closed')) : statuses[request.status];
    return `<article class="request">
      <div class="request-thumb">${thumbnail(request)}</div>
      <div class="request-main">
        <h2 class="request-title">${escape(request.title)}${request.quantity > 1 ? ` × ${request.quantity}` : ''}</h2>
        <p class="request-meta">${request.store} · ${timing} · ${request.count}/${config.maxSize} people · ${request.host ? `Host: ${escape(request.host)}` : 'Needs a host'}</p>
        ${request.notes ? `<p class="request-notes">${escape(request.notes)}</p>` : ''}
      </div>
      <div class="request-action">
        <span class="request-price">~${currency(request.cartEstimate)} <small>in cart</small></span>
        ${request.mine ?
          `<a class="btn secondary small" href="/campus/${request.id}" data-nav>Open batch</a>` :
          `<button class="btn secondary small" type="button" data-action="join" data-id="${request.id}">Join batch</button>`}
      </div>
    </article>`;
  }).join('') : query || filter !== 'All' ? `<div class="empty">
    <h2 class="section-title">No matching requests</h2>
    <p class="muted">Try another search or store.</p>
  </div>` : `<div class="empty empty-feature">
    <div class="empty-art" aria-hidden="true"><img src="/assets/${tab === 'open' ? 'shake' : 'chips'}.webp" width="233" height="470" alt=""></div>
    <div>
      <h2 class="section-title">${tab === 'open' ? 'Nothing open right now' : 'Your batches will appear here'}</h2>
      <p class="muted">${tab === 'open' ? 'Be the first. Post what you’re craving, and students ordering from the same store can join your cart.' : 'Join a request or post your own. Each batch you’re in shows up here with its chat and checkout.'}</p>
      <button class="btn" type="button" data-action="create">Post a request</button>
    </div>
  </div>`;
  if (rows.dataset.html !== html) {
    rows.innerHTML = html;
    rows.dataset.html = html;
  }
}

function showDialog(title, contents, { wide = false, submit } = {}) {
  modal.classList.toggle('wide', wide);
  modal.innerHTML = `<header class="modal-head"><h2 class="section-title" id="modal-title">${escape(title)}</h2>
    <button class="btn small quiet" type="button" data-action="close">Close <span aria-hidden="true">×</span></button></header>
    <div class="modal-body">${contents}</div>`;
  modal.showModal();
  const form = modal.querySelector('form');
  if (!form || !submit) return form;
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, () => submit(form));
  });
  return form;
}

function formFooter(label) {
  return `${errorLine}<div class="form-actions"><button class="btn secondary" type="button" data-action="close">Cancel</button><button class="btn" type="submit">${label}</button></div>`;
}

function itemForm(request) {
  const joining = !!request;
  const options = '<option value="Instamart">Instamart</option><option value="Blinkit">Blinkit</option>';
  const form = showDialog(joining ? 'Join this batch' : 'Post a request', `
    ${joining ? `<p class="muted">Add your item to <strong>${escape(request.title)}</strong> on ${request.store}. <a href="${escape(request.link)}" target="_blank" rel="noopener noreferrer">View their product</a></p>` : ''}
    <form class="form">
      ${joining ? '' : `<label>Store<select name="store" required>${options}</select></label>`}
      <label>Item name<input name="name" required maxlength="75" placeholder="Strawberry milkshake"></label>
      <label>Product link<input name="link" type="url" required maxlength="800" placeholder="https://…"></label>
      <div class="fields">
        <label>Quantity<input name="quantity" type="number" min="1" max="99" step="1" value="1" required></label>
        <label>Estimated item total (₹)<input name="estimate" type="number" inputmode="decimal" min="0.01" max="100000" step="0.01" required></label>
      </div>
      <label>Notes <span class="hint">Optional</span><textarea name="notes" rows="2" maxlength="250" placeholder="Flavour, size, or when you’re free"></textarea></label>
      <label>Can you host this order?<select name="willing"><option value="no">I need a host</option><option value="yes">I can host</option></select></label>
      ${joining ? '<output class="join-estimate" name="combined" for="join-estimate"></output>' : ''}
      ${formFooter(joining ? 'Join batch' : 'Post request')}
    </form>`, { submit: async form => {
    const fields = Object.fromEntries(new FormData(form));
    const result = await api(joining ? `/batches/${request.id}/join` : '/batches', {
      ...fields, estimate: Math.round(Number(fields.estimate) * 100), quantity: Number(fields.quantity), willing: fields.willing === 'yes',
    });
    modal.close();
    go(`/campus/${result.id}`);
  } });
  if (joining) {
    const amount = form.elements.estimate;
    amount.id = 'join-estimate';
    function updateCart() {
      const added = Math.round(Number(amount.value) * 100);
      const total = request.cartEstimate + (Number.isFinite(added) && added > 0 ? added : 0);
      form.elements.combined.value = `Estimated cart before fees · ${currency(request.cartEstimate)} + ${currency(total - request.cartEstimate)} from you = ${currency(total)}`;
    }
    amount.addEventListener('input', updateCart);
    updateCart();
  }
}

function row(label, amount) {
  return `<div><dt>${escape(label)}</dt><dd>${amount}</dd></div>`;
}

function quoteCard(batch, host) {
  const quote = batch.quote;
  const editing = ['checkout', 'open'].includes(batch.status);
  if (!quote) return `<section class="side-panel">
    <header><h2>Final checkout</h2></header>
    <div class="side-content">
      <p class="muted">${host && batch.members.length < 2 ? 'A second student must join before you can post a checkout.' :
        'The host posts the store receipt and everyone’s share here.'}</p>
      ${host && batch.members.length >= 2 ? '<button class="btn" type="button" data-action="quote">Build checkout</button>' : ''}
    </div>
  </section>`;
  const mine = quote.shares.find(share => share.userId === user.id);
  const approved = quote.approvals.includes(user.id);
  const pendingChanges = quote.changeRequests.length > 0;
  const approvals = `${quote.approvals.length} of ${quote.shares.length} approved`;
  const equal = quote.split === 'equal';
  const adjustment = mine.amount - mine.subtotal;
  const explanation = equal ? (adjustment < 0 ? 'net discount' : 'net fees') : 'agreed adjustment';
  return `<section class="side-panel" aria-label="Pinned checkout">
    <header class="checkout-heading"><h2>Final checkout</h2><span class="badge ${batch.approved ? 'good' : ''}">${approvals}</span></header>
    <div class="side-content">
      <div class="personal-share"><div><h3>Your share</h3><strong>${currency(mine.amount)}</strong></div>
        <p>${currency(mine.subtotal)} in items ${adjustment < 0 ? '−' : '+'} ${currency(Math.abs(adjustment))} in ${explanation}</p></div>
      <table class="share-table">
        <caption>${equal ? 'Equal split of fees and discounts' : 'Custom split'}</caption>
        <thead><tr><th scope="col">Student</th><th scope="col">Items</th><th scope="col">${equal ? 'Net fees' : 'Adjustment'}</th><th scope="col">Owes</th></tr></thead>
        <tbody>${quote.shares.map(share => `<tr><th scope="row">${escape(share.name)}${share.userId === user.id ? ' (you)' : ''}${quote.approvals.includes(share.userId) ? '<small>Approved</small>' : ''}</th>
          <td>${currency(share.subtotal)}</td><td>${currency(share.amount - share.subtotal)}</td><td>${currency(share.amount)}</td></tr>`).join('')}</tbody>
      </table>
      <details class="bill-detail" data-detail="bill"><summary><span>Store bill</span><strong>${currency(quote.total)}</strong></summary>
      <dl class="table">
        ${quote.shares.map(share => row(`${share.name} · ${share.item}`, currency(share.subtotal))).join('')}
        ${quote.fees.map(fee => row(fee.label, currency(fee.amount))).join('')}
        ${quote.discount ? row('Discounts', `−${currency(quote.discount)}`) : ''}
      </dl>
      </details>
      <p class="muted micro">${escape(quote.payment)} · Settle with the host at pickup.</p>
      <p><button class="btn quiet small screenshot-link" type="button" data-action="screenshot">View checkout screenshot</button></p>
      ${pendingChanges ? `<div class="status-note attention"><strong>Changes requested</strong>${quote.changeRequests.map(change => `<p>${escape(change.name)} · ${escape(change.text)}</p>`).join('')}</div>` : ''}
      ${editing ? `<div class="field-actions">
        <button type="button" class="btn" data-action="approve" data-version="${quote.version}" ${approved || pendingChanges ? 'disabled' : ''}>${approved ? 'You approved' : `Approve ${currency(mine.amount)}`}</button>
        <button type="button" class="btn secondary" data-action="change" ${quote.changeRequests.some(change => change.userId === user.id) ? 'disabled' : ''}>Request a change</button>
      </div>` : ''}
      ${editing && host ? `<div class="field-actions">
        <button type="button" class="btn secondary" data-action="quote">Edit checkout</button>
        <button type="button" class="btn ${batch.approved ? '' : 'secondary'}" data-action="ordered" ${batch.approved ? '' : 'disabled'}>Mark as ordered</button>
      </div>` : ''}
      ${batch.pastQuotes.length ? `<details class="micro muted" data-detail="history"><summary>Previous checkout versions</summary><ul>${batch.pastQuotes.map(previous => `<li>Version ${previous.version} · ${currency(previous.total)}</li>`).join('')}</ul></details>` : ''}
    </div>
  </section>`;
}

function pickupCard(batch, host) {
  if (!['ordered', 'ready', 'complete'].includes(batch.status)) return '';
  return `<section class="side-panel">
    <header><h2>Campus pickup</h2></header>
    <div class="side-content">
      <p><strong>${escape(batch.pickup)}</strong></p>
      <p class="muted micro">${batch.status === 'ordered' ? 'The host will mark the order ready when it arrives.' :
        batch.status === 'ready' ? 'Your order is ready. Settle your approved share with the host.' : 'All pickups have been recorded.'}</p>
      ${host && batch.status === 'ordered' ? '<button class="btn" type="button" data-action="ready">Mark ready for pickup</button>' : ''}
      ${batch.status !== 'ordered' ? `<div class="pickup-people">${batch.members.filter(member => member.userId !== batch.hostId).map(member => `
        <div class="pickup-person"><div><strong>${escape(member.name)}</strong><small>${member.handedOff ? 'Collected' : 'Waiting for pickup'} · ${member.paid ? 'Settled' : 'Payment pending'}</small></div>
        ${host && (!member.handedOff || !member.paid) ? `<button class="btn secondary small" data-action="handoff" data-id="${member.userId}" type="button">${member.handedOff ? 'Record payment' : 'Record pickup'}</button>` : ''}</div>
      `).join('')}</div>` : ''}
      <button type="button" class="btn quiet small" data-action="report">Report an issue</button>
    </div>
  </section>`;
}

function renderBatch(batch, { preserve = false } = {}) {
  const host = batch.hostId === user.id;
  const open = ['open', 'checkout'].includes(batch.status);
  const oldMessages = app.querySelector('.messages');
  const oldScroll = oldMessages?.scrollTop ?? 0;
  const stick = !oldMessages || oldMessages.scrollHeight - oldMessages.clientHeight - oldScroll < 60;
  const oldInput = app.querySelector('.composer input');
  const text = preserve ? oldInput?.value ?? '' : '';
  const focused = preserve && oldInput && document.activeElement === oldInput;
  const selection = focused ? [oldInput.selectionStart, oldInput.selectionEnd] : null;
  const openDetails = preserve ? [...app.querySelectorAll('details[open]')].map(detail => detail.dataset.detail) : [];
  const focusTarget = preserve && app.contains(document.activeElement) ? document.activeElement : null;
  app.innerHTML = `
    <a class="back" href="/campus" data-nav>← Campus feed</a>
    <div class="batch-heading"><h1 class="heading">${escape(batch.title)}</h1>
      <p class="muted">${batch.store} · ${batch.count} of ${config.maxSize} people · ${statuses[batch.status]}</p>
      <a class="mobile-chat-link" href="#thread-title">Jump to batch chat ↓</a>
    </div>
    <div class="batch-grid">
      <section class="thread" aria-labelledby="thread-title">
        <header class="thread-title"><h2 id="thread-title">Batch chat</h2></header>
        <ul class="messages" aria-label="Messages">${batch.messages.map(message =>
          `<li class="message ${message.userId === null ? 'system' : message.userId === user.id ? 'mine' : ''}">
            ${message.userId === null ? '' : `<div class="message-meta"><strong>${escape(message.name)}</strong><time datetime="${new Date(message.at).toISOString()}">${time.format(message.at)}</time></div>`}
            <p>${escape(message.text)}</p></li>`).join('')}</ul>
        <form class="composer form" id="message-form">
          <input name="text" aria-label="Message" placeholder="Message the batch…" required maxlength="1000" ${attr('value', text)}>
          <button class="btn" type="submit">Send</button>${errorLine}
        </form>
      </section>
      <div class="batch-rail">
        ${quoteCard(batch, host)}
        ${pickupCard(batch, host)}
        <section class="side-panel">
          <header><h2>Who’s in the batch</h2></header>
          <div class="side-content">
            <ul class="people-list">${batch.members.map(member => `<li><div>
              <strong>${escape(member.name)}${member.userId === user.id ? ' (you)' : ''}</strong>
              <small><a href="${escape(member.item.link)}" target="_blank" rel="noopener noreferrer">${escape(member.item.name)}</a> × ${member.item.quantity} · ~${currency(member.item.estimate)}</small>
              ${member.item.notes ? `<small>${escape(member.item.notes)}</small>` : ''}
              </div>${member.userId === batch.hostId ? '<span class="badge good">Host</span>' : member.willing ? '<span class="badge">Can host</span>' : ''}</li>`).join('')}
            </ul>
            ${open ? `<div class="field-actions">
              ${!batch.hostId ? '<button class="btn secondary" type="button" data-action="claim">I’ll host</button>' : ''}
              <button class="btn quiet small" type="button" data-action="leave">Leave batch</button>
            </div>` : ''}
          </div>
        </section>
      </div>
    </div>`;
  const messages = app.querySelector('.messages');
  for (const detail of app.querySelectorAll('details')) detail.open = openDetails.includes(detail.dataset.detail);
  if (focusTarget?.dataset.action || focusTarget?.matches('summary')) {
    const replacement = [...app.querySelectorAll('[data-action], summary')].find(el =>
      focusTarget.matches('summary') ? el.matches('summary') && el.parentElement.dataset.detail === focusTarget.parentElement.dataset.detail :
      el.dataset.action === focusTarget.dataset.action && el.dataset.id === focusTarget.dataset.id);
    replacement?.focus({ preventScroll: true });
  }
  messages.scrollTop = stick || !preserve ? messages.scrollHeight : oldScroll;
  const form = app.querySelector('#message-form');
  if (focused) {
    form.elements.text.focus({ preventScroll: true });
    form.elements.text.setSelectionRange(...selection);
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, () => act('message', { text: form.elements.text.value }, { preserve: false }));
  });
}

async function act(action, body = {}, { preserve = true } = {}) {
  if (actionPending) throw new Error('Wait for the current action to finish.');
  actionPending = true;
  try {
    const id = current.id;
    ++refreshGeneration;
    const result = await api(`/batches/${id}/${action}`, body);
    if (action === 'leave') go('/campus', true);
    else if (current?.id === id && location.pathname === `/campus/${id}`) {
      current = result;
      renderBatch(current, { preserve });
    }
  } finally {
    actionPending = false;
  }
}

const amountField = (label, name, value, required = false) => `<label>${escape(label)}<input type="number" inputmode="decimal" min="0" max="100000" step="0.01"
  ${attr('name', name)} ${attr('value', rupeeInput(value))} ${required ? 'required' : ''}></label>`;
const paise = value => Math.round(Number(value) * 100);

function extraFee(fee = {}) {
  return `<div class="extra-fee">
    <label>Charge name<input name="extra-label" required maxlength="45" ${attr('value', fee.label ?? '')}></label>
    ${amountField('Amount (₹)', 'extra-amount', fee.amount, true)}
    <button type="button" class="btn quiet small" data-action="remove-fee" aria-label="Remove this charge">Remove</button>
  </div>`;
}

function quoteForm() {
  const batch = current;
  const quote = batch.quote;
  const previous = new Map((quote?.fees || []).map(fee => [fee.label, fee.amount]));
  const previousShares = new Map((quote?.shares || []).map(share => [share.userId, share]));
  const extra = (quote?.fees || []).filter(fee => !config.feeNames.includes(fee.label));
  const form = showDialog(quote ? 'Edit final checkout' : 'Build final checkout', `<form class="form">
    <label>Checkout screenshot
      <input name="screenshot" type="file" accept="image/png,image/jpeg,image/webp" ${quote ? '' : 'required'}>
      <span class="hint">Crop out the address, phone number, and payment details. PNG, JPEG or WebP up to 3 MB.${quote ? ' Upload a new screenshot if the store bill changed.' : ''}</span>
    </label>
    <fieldset><legend>Actual items per person (₹)</legend>
      ${batch.members.map(member => `<div class="quote-item-fields">
        <label>${escape(member.name)}’s checkout item<input ${attr('name', `description-${member.userId}`)}
          ${attr('value', previousShares.get(member.userId)?.item ?? member.item.name)} required maxlength="75"></label>
        ${amountField('Subtotal (₹)', `item-${member.userId}`, previousShares.get(member.userId)?.subtotal ?? member.item.estimate, true)}
      </div>`).join('')}
    </fieldset>
    <fieldset><legend>Store fees (₹)</legend>
      <div class="fee-grid">${config.feeNames.map((label, index) => amountField(label, `fee-${index}`, previous.get(label))).join('')}</div>
      <div class="extra-fees">${extra.map(extraFee).join('')}</div>
      <div><button class="btn secondary small" type="button" data-action="add-fee">Add another charge</button></div>
    </fieldset>
    <div class="fields">
      ${amountField('Checkout discounts (₹)', 'discount', quote?.discount)}
      ${amountField('Displayed checkout total (₹)', 'total', quote?.total, true)}
    </div>
    <div class="fields">
      <label>Split method<select name="split">
        <option value="equal" ${quote?.split === 'equal' ? 'selected' : ''}>Equal shared fees</option>
        <option value="custom" ${quote?.split === 'custom' ? 'selected' : ''}>Custom shares</option>
      </select></label>
      <label>Store payment<select name="payment">
        <option ${quote?.payment === 'Cash on delivery' ? 'selected' : ''}>Cash on delivery</option>
        <option ${quote?.payment === 'Host pays online' ? 'selected' : ''}>Host pays online</option>
      </select></label>
    </div>
    <fieldset id="custom-shares" ${quote?.split === 'custom' ? '' : 'hidden'}><legend>Agreed total per person (₹)</legend>
      ${batch.members.map(member => amountField(member.name, `share-${member.userId}`, previousShares.get(member.userId)?.amount)).join('')}
    </fieldset>
    <p class="live-split" aria-live="polite"></p>
    ${formFooter(quote ? 'Publish revised checkout' : 'Pin final checkout')}
  </form>`, { wide: true, submit: async form => {
    const file = form.elements.screenshot.files[0];
    if (file?.size > 3 * 1024 * 1024) throw new Error('Choose a screenshot under 3 MB.');
    const screenshot = file ? await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Couldn’t read this screenshot.'));
      reader.readAsDataURL(file);
    }) : null;
    await act('quote', { ...quoteValues(form, batch), screenshot, baseVersion: quote?.version ?? null });
    modal.close();
    toast(quote ? 'Revised checkout pinned. Approvals reset.' : 'Final checkout pinned in the batch.');
  } });
  function updateSplit() {
    const values = quoteValues(form, batch);
    const named = batch.members;
    const common = values.fees.reduce((total, fee) => total + fee.amount, 0) - values.discount;
    const combined = Object.values(values.subtotals).reduce((total, item) => total + item, common);
    const equal = Math.floor(common / named.length);
    const leftovers = common - equal * named.length;
    const custom = modal.querySelector('#custom-shares');
    custom.hidden = values.split !== 'custom';
    custom.querySelectorAll('input').forEach(input => { input.required = !custom.hidden; });
    const shares = values.split === 'equal' ?
      named.map((member, index) => values.subtotals[member.userId] + equal + Number(index < leftovers)) :
      named.map(member => values.shares[member.userId]);
    form.querySelector('.live-split').textContent = `Calculated total ${currency(combined)}. ${named.map((member, index) => `${member.name} ${currency(shares[index])}`).join(' · ')}.`;
  }
  form.addEventListener('input', updateSplit);
  form.addEventListener('change', updateSplit);
  updateSplit();
}

function quoteValues(form, batch) {
  const fields = new FormData(form);
  function memberAmounts(prefix) {
    return Object.fromEntries(batch.members.map(member => [member.userId, paise(fields.get(`${prefix}-${member.userId}`))]));
  }
  const amounts = fields.getAll('extra-amount');
  const items = Object.fromEntries(batch.members.map(member => [member.userId, fields.get(`description-${member.userId}`)]));
  const fees = config.feeNames.map((label, index) => ({ label, amount: paise(fields.get(`fee-${index}`)) }))
    .concat(fields.getAll('extra-label').map((label, index) => ({ label, amount: paise(amounts[index]) })));
  return {
    fees, items, subtotals: memberAmounts('item'), shares: memberAmounts('share'), discount: paise(fields.get('discount')),
    total: paise(fields.get('total')), split: fields.get('split'), payment: fields.get('payment'),
  };
}

function smallForm(title, content, label, submit) {
  showDialog(title, `<form class="form">${content}${formFooter(label)}</form>`, { submit: async form => {
    await submit(Object.fromEntries(new FormData(form)));
    modal.close();
  } });
}

async function runAction(button) {
  const { action, value, id, index } = button.dataset;
  switch (action) {
    case 'logout':
      await api('/auth/logout', {});
      accountChanges.postMessage('signed-out');
      user = null;
      current = null;
      feed = null;
      returnTo = '/campus';
      accountBar();
      go('/signin', true);
      break;
    case 'demo': {
      const person = config.people[Number(index)];
      const form = app.querySelector('#signin');
      form.elements.name.value = person.name;
      form.elements.email.value = person.email;
      form.requestSubmit();
      break;
    }
    case 'restart':
      signIn();
      app.querySelector('[name=name]').focus();
      break;
    case 'tab':
      tab = value;
      feedRows();
      break;
    case 'filter':
      filter = value;
      feedRows();
      break;
    case 'create':
      itemForm();
      break;
    case 'join': {
      const request = feed.open.find(request => request.id === id);
      if (!request) throw new Error('This request is no longer open.');
      itemForm(request);
      break;
    }
    case 'close':
      modal.close();
      break;
    case 'quote':
      quoteForm();
      break;
    case 'add-fee': {
      const fees = modal.querySelector('.extra-fees');
      if (fees.children.length >= 11) throw new Error('You can add up to 11 extra charges.');
      fees.insertAdjacentHTML('beforeend', extraFee());
      fees.lastElementChild.querySelector('input').focus();
      break;
    }
    case 'remove-fee': {
      const form = button.closest('form');
      button.closest('.extra-fee').remove();
      form.dispatchEvent(new Event('input'));
      form.querySelector('[data-action=add-fee]').focus();
      break;
    }
    case 'claim':
      await act('claim');
      toast('You’re hosting this batch.');
      break;
    case 'approve':
      await act('approve', { version: Number(button.dataset.version) });
      toast('Your share is approved.');
      break;
    case 'leave':
      smallForm('Leave this batch?', '<p>Your item will be removed. An existing checkout will need fresh approval.</p>', 'Leave batch', () => act('leave'));
      break;
    case 'change': {
      const version = current.quote.version;
      smallForm('Request a checkout change', '<label>What needs to change?<textarea name="text" rows="3" maxlength="400" required></textarea></label>',
        'Send request', fields => act('change', { ...fields, version }));
      break;
    }
    case 'screenshot': {
      const path = `/api/batches/${current.id}/screenshot/${current.quote.screenshot}`;
      showDialog('Checkout screenshot', `<img class="receipt-image" src="${path}" alt="Checkout receipt uploaded by the host">`, { wide: true });
      break;
    }
    case 'ordered': {
      const version = current.quote.version;
      smallForm('Mark as ordered', '<p>Place the approved order in your store app, then share a campus pickup spot.</p><label>Campus pickup spot<input name="pickup" maxlength="120" required placeholder="Outside the main library"></label>',
        'Confirm order placed', fields => act('ordered', { ...fields, version }));
      break;
    }
    case 'ready':
      await act('ready');
      break;
    case 'handoff': {
      const member = current.members.find(member => member.userId === id);
      smallForm(member.handedOff ? 'Record payment' : 'Record pickup',
        `<p>${escape(member.name)} · ${currency(current.quote.shares.find(share => share.userId === id).amount)}</p>
        <label class="inline-check"><input name="paid" type="checkbox" ${member.handedOff ? 'required' : ''}> Share settled with the host</label>`,
        'Save', fields => act('handoff', { userId: id, paid: fields.paid === 'on' }));
      break;
    }
    case 'report':
      smallForm('Report an issue', '<label>Issue type<select name="kind"><option>Missed pickup</option><option>Missing or incorrect item</option><option>Payment issue</option><option>Other</option></select></label><label>What happened?<textarea name="text" rows="3" maxlength="400" required></textarea></label>',
        'Post to batch', fields => act('report', fields));
      break;
  }
}

async function page() {
  const version = ++routeVersion;
  if (modal.open) modal.close();
  const path = location.pathname;
  if (path.startsWith('/signin') || path.startsWith('/universities')) {
    if (user) {
      go('/campus', true);
      return;
    }
    const campus = path.startsWith('/signin/') && config.campuses.find(entry => entry.id === path.split('/')[2]);
    if (campus) {
      selectedCampus = campus;
      signIn();
    } else {
      universities(path.startsWith('/universities'));
    }
    return;
  }
  if (!user) {
    if (path.startsWith('/campus/') || path.startsWith('/profile')) returnTo = path.replace(/\/$/, '');
    go('/signin', true);
    return;
  }
  accountBar();
  if (path === '/profile' || path === '/profile/') {
    current = null;
    profile();
    app.focus({ preventScroll: true });
    return;
  }
  app.innerHTML = '<p class="loading" role="status">Loading…</p>';
  current = null;
  const id = path.split('/')[2];
  try {
    const data = await api(id ? `/batches/${id}` : '/feed');
    if (version !== routeVersion) return;
    if (id) {
      current = data;
      renderBatch(current);
    } else {
      feed = data;
      board();
    }
    app.focus({ preventScroll: true });
  } catch (error) {
    if (version !== routeVersion) return;
    if (error.status === 401) return;
    app.innerHTML = `<div class="empty"><h1 class="section-title">${escape(error.message)}</h1>
      ${id ? '<a class="btn" href="/campus" data-nav>Back to campus feed</a>' : '<a class="btn" href="/campus">Try again</a>'}</div>`;
  }
}

function sessionExpired() {
  user = null;
  current = null;
  feed = null;
  accountBar();
  go('/signin', true);
  toast('Sign in again to continue.');
}

let refreshing = false;
let refreshGeneration = 0;
async function refresh() {
  if (refreshing || !user || actionPending || modal.open || document.hidden || !location.pathname.startsWith('/campus')) return;
  const version = routeVersion;
  const generation = refreshGeneration;
  const id = current?.id;
  if (!id && !app.querySelector('#feed-rows')) return;
  refreshing = true;
  try {
    const data = await api(id ? `/batches/${id}` : '/feed');
    if (version !== routeVersion || generation !== refreshGeneration || actionPending || modal.open) return;
    if (id) {
      if (JSON.stringify(current) !== JSON.stringify(data)) {
        current = data;
        renderBatch(current, { preserve: true });
      }
    } else {
      feed = data;
      feedRows();
    }
  } catch {
    // Keep the last view on a transient polling error. The next poll retries it.
  } finally {
    refreshing = false;
  }
}

document.addEventListener('click', event => {
  const nav = event.target.closest('[data-nav]');
  if (nav && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.button === 0) {
    event.preventDefault();
    go(nav.getAttribute('href'));
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  runAction(button).catch(error => {
    if (error.status !== 401) toast(error.message);
  });
});
window.addEventListener('popstate', page);
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 3000);

try {
  config = await api('/config');
  user = config.user;
  accountBar();
  await page();
} catch (error) {
  app.innerHTML = error.code === 'coming_soon'
    ? '<div class="empty"><h1 class="section-title">Coming soon.</h1><p>CartBatch is getting ready for your campus. Check back shortly.</p><a class="btn" href="/">Back to home</a></div>'
    : `<div class="empty"><h1 class="section-title">CartBatch couldn’t load.</h1><p>${escape(error.message)}</p><a class="btn" href="/signin">Try again</a></div>`;
}
