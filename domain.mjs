import { randomUUID } from 'node:crypto';

export const stores = ['Instamart', 'Blinkit'];
export const feeNames = ['Delivery', 'Handling', 'Small cart', 'Convenience', 'Platform', 'Packaging', 'Demand surge', 'Rain surge', 'Late night'];
export const paymentNames = ['Cash on delivery', 'Host pays online'];
export const demoCampuses = { 'ridgeway.example': 'Ridgeway University', 'lakeview.example': 'Lakeview Institute' };
export const demoPeople = [
  { email: 'kiran@ridgeway.example', name: 'Kiran' },
  { email: 'maya@ridgeway.example', name: 'Maya' },
  { email: 'dev@ridgeway.example', name: 'Dev' },
  { email: 'isha@lakeview.example', name: 'Isha' },
];

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function check(condition, status, message) {
  if (!condition) throw new Problem(status, message);
}

export function string(value, max, label, required = true) {
  check(typeof value === 'string' || (!required && value == null), 400, `Enter ${label}.`);
  const text = (value ?? '').trim();
  check(text.length <= max && (!required || text.length), 400, `Enter ${label} using up to ${max} characters.`);
  return text;
}

export function money(value, label) {
  check(Number.isInteger(value) && value >= 0 && value <= 10_000_000, 400, `Enter a valid amount for ${label}.`);
  return value;
}

export function itemFrom(body, store = body.store) {
  check(stores.includes(store), 400, 'Choose Instamart or Blinkit.');
  const link = string(body.link, 800, 'a product link');
  const url = URL.parse(link);
  const allowed = store === 'Blinkit' ? ['blinkit.com'] : ['instamart.in', 'swiggy.com'];
  check(url?.protocol === 'https:' && !url.username && !url.password && !url.port &&
    allowed.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)),
  400, `Use an HTTPS product link from ${store}.`);
  check(Number.isInteger(body.quantity) && body.quantity >= 1 && body.quantity <= 99, 400, 'Enter a quantity from 1 to 99.');
  check(money(body.estimate, 'the item estimate') > 0, 400, 'Enter an item estimate above zero.');
  return {
    name: string(body.name, 75, 'the item name'),
    notes: string(body.notes, 250, 'short notes', false),
    link: url.href, quantity: body.quantity, estimate: body.estimate,
  };
}

export const isMember = (batch, user) => batch.members.some(member => member.userId === user.id);
export const isOpen = (batch, maxSize) => batch.status === 'open' && batch.expiresAt > Date.now() && batch.members.length < maxSize;
export const currentQuote = batch => batch.quotes.find(quote => quote.version === batch.currentVersion);
export const allApproved = (batch, quote) => !!quote && !quote.changeRequests.length &&
  batch.members.every(member => quote.approvals.includes(member.userId));

export function note(batch, text, user = null) {
  batch.messages.push({ id: randomUUID(), name: user?.name ?? 'CartBatch', userId: user?.id ?? null, text, at: Date.now() });
  if (batch.messages.length > 500) batch.messages.shift();
}

export function memberFrom(user, body, store) {
  return { userId: user.id, name: user.name, willing: body.willing === true, item: itemFrom(body, store), handedOff: false, paid: false };
}

export function newBatch(user, body, minutes) {
  const member = memberFrom(user, body, body.store);
  const batch = {
    id: randomUUID(), domain: user.domain, store: body.store,
    hostId: member.willing ? user.id : null, status: 'open',
    createdAt: Date.now(), expiresAt: Date.now() + minutes * 60_000,
    members: [member], messages: [], quotes: [], reports: [], currentVersion: null, pickup: '',
  };
  note(batch, `${user.name} opened the batch.`);
  return batch;
}

export function summary(batch, user, maxSize) {
  const first = batch.members[0];
  return {
    id: batch.id, store: batch.store, expiresAt: batch.expiresAt, status: batch.status,
    title: first?.item.name ?? 'Closed request', estimate: first?.item.estimate ?? 0,
    cartEstimate: batch.members.reduce((sum, member) => sum + member.item.estimate, 0),
    quantity: first?.item.quantity ?? 0, notes: first?.item.notes ?? '', link: first?.item.link ?? '',
    count: batch.members.length, host: batch.members.find(member => member.userId === batch.hostId)?.name ?? '',
    mine: isMember(batch, user), openedBy: first?.name ?? '',
    joinable: isOpen(batch, maxSize), updatedAt: batch.messages.at(-1)?.at ?? batch.createdAt,
  };
}

export function view(batch, user, maxSize) {
  const quote = currentQuote(batch);
  return {
    ...summary(batch, user, maxSize), hostId: batch.hostId,
    members: batch.members, messages: batch.messages, pickup: batch.pickup, quote,
    approved: allApproved(batch, quote),
    pastQuotes: batch.quotes.filter(entry => entry.version !== batch.currentVersion &&
      entry.shares.some(share => share.userId === user.id)).map(entry => ({
      version: entry.version, total: entry.total, createdAt: entry.createdAt,
    })),
  };
}

export function makeQuote(batch, body, screenshot) {
  check(batch.members.length >= 2, 409, 'Add at least one other student before checkout.');
  check(batch.currentVersion === (body.baseVersion ?? null), 409, 'This checkout changed. Reopen the editor to use the latest version.');
  check(body.split === 'equal' || body.split === 'custom', 400, 'Choose a split method.');
  check(paymentNames.includes(body.payment), 400, 'Choose how the store will be paid.');
  check(Array.isArray(body.fees) && body.fees.length <= 20, 400, 'Enter up to 20 checkout charges.');
  const fees = body.fees.map(fee => ({
    label: string(fee?.label, 45, 'a fee label'), amount: money(fee?.amount, 'the fee'),
  })).filter(fee => fee.amount > 0);
  const discount = money(body.discount, 'discounts');
  const total = money(body.total, 'the checkout total');
  const members = batch.members.map(member => ({
    userId: member.userId, name: member.name,
    item: string(body.items?.[member.userId] ?? member.item.name, 75, `${member.name}’s checkout item`),
    subtotal: money(body.subtotals?.[member.userId], `${member.name}’s items`),
  }));
  const common = fees.reduce((sum, fee) => sum + fee.amount, 0) - discount;
  check(members.reduce((sum, member) => sum + member.subtotal, common) === total, 400,
    'Item subtotals plus fees minus discounts must match the store’s checkout total.');
  const portion = Math.floor(common / members.length);
  const remainder = common - portion * members.length;
  const shares = members.map((member, index) => {
    const share = body.split === 'custom' ? money(body.shares?.[member.userId], `${member.name}’s share`) :
      member.subtotal + portion + Number(index < remainder);
    check(share >= 0, 400, 'An equal split gives someone a negative share. Enter a custom split.');
    return { ...member, amount: share };
  });
  check(shares.reduce((sum, member) => sum + member.amount, 0) === total, 400,
    'Everyone’s shares must add up exactly to the checkout total.');
  return {
    version: (batch.quotes.at(-1)?.version ?? 0) + 1, total, fees, discount, shares,
    split: body.split, payment: body.payment, screenshot, createdAt: Date.now(), approvals: [], changeRequests: [],
  };
}
