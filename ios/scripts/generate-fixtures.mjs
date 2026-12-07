// Seeds an isolated server through its own API and saves real responses as WorthnookKit test fixtures.
// The budget-plan, budget-move and auto-assign-preview fixtures predate this script and are left as they are.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';

const root = resolve(import.meta.dirname, '../..');
const serverDir = join(root, 'server');
const fixtureDir = join(root, 'ios/WorthnookKit/Tests/WorthnookKitTests/Fixtures');
const temp = mkdtempSync(join(tmpdir(), 'worthnook-ios-fixtures-'));
const port = await new Promise((done, fail) => {
  const socket = net.createServer();
  socket.once('error', fail);
  socket.listen(0, '127.0.0.1', () => { const value = socket.address().port; socket.close(() => done(value)); });
});
const child = spawn('bun', ['src/index.ts'], {
  cwd: serverDir,
  env: {
    ...process.env,
    WORTHNOOK_DB_PATH: join(temp, 'ledger.sqlite'),
    WORTHNOOK_DATA_DIR: temp,
    WORTHNOOK_PORT: String(port),
    WORTHNOOK_REQUIRE_AUTH: 'true',
    WORTHNOOK_BACKUP_INTERVAL_HOURS: '0',
    WORTHNOOK_DEFAULT_CURRENCY: 'INR',
    WORTHNOOK_TIMEZONE: 'Asia/Kolkata',
    WORTHNOOK_MODEL_BASE_URL: '',
    WORTHNOOK_MODEL_API_KEY: '',
  },
  stdio: 'pipe',
});
let serverLog = '';
child.stderr.on('data', (chunk) => { serverLog += chunk.toString(); });
child.stdout.on('data', (chunk) => { serverLog += chunk.toString(); });
const base = `http://127.0.0.1:${port}/api/v1`;
let token = null;

function save(name, json) {
  writeFileSync(join(fixtureDir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
}

async function call(path, { method = 'GET', body, expect = [200, 201], name, auth = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth && token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${base}/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await response.json();
  if (!expect.includes(response.status)) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(json)}`);
  if (name) save(name, json);
  return json;
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100 && !ready; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited before startup:\n${serverLog}`);
    try { ready = (await fetch(`${base}/health`)).ok; } catch { await new Promise((done) => setTimeout(done, 100)); }
  }
  if (!ready) throw new Error(`Server did not start:\n${serverLog}`);
  mkdirSync(fixtureDir, { recursive: true });

  await call('auth/status', { name: 'auth-status-setup', auth: false });
  const setup = await call('auth/setup', { method: 'POST', body: { username: 'asha', name: 'Asha', password: 'correct horse' }, auth: false });
  token = setup.token;
  save('auth-setup', { ...setup, token: 'fixture-token' });
  await call('auth/status', { name: 'auth-status' });
  await call('auth/login', { method: 'POST', body: { username: 'asha', password: 'wrong password' }, expect: [401], name: 'error-invalid-credentials', auth: false });

  const savings = (await call('accounts', { method: 'POST', body: { name: 'HDFC Savings', kind: 'savings', last4: '4821', openingBalanceCents: 85_000_00 }, name: 'account' })).account;
  const card = (await call('accounts', { method: 'POST', body: { name: 'HDFC Millennia', kind: 'credit_card', last4: '7730', statementDay: 5, paymentDueDay: 23 } })).account;
  await call('accounts', { method: 'POST', body: { name: 'Wallet', kind: 'cash', openingBalanceCents: 2_000_00 } });

  const essentials = (await call('category-groups', { method: 'POST', body: { name: 'Essentials' } })).group;
  const lifestyle = (await call('category-groups', { method: 'POST', body: { name: 'Lifestyle' } })).group;
  const income = (await call('category-groups', { method: 'POST', body: { name: 'Income', isIncome: true } })).group;
  const category = async (name, groupId) => (await call('categories', { method: 'POST', body: { name, groupId } })).category;
  const rent = await category('Rent', essentials.id);
  const groceries = await category('Groceries', essentials.id);
  const subscriptions = await category('Subscriptions', lifestyle.id);
  const dining = await category('Dining out', lifestyle.id);
  const salary = await category('Salary', income.id);

  const status = await call('auth/status');
  const month = status.timezone && (await call('bootstrap')).month;
  for (const [row, cents] of [[rent, 25_000_00], [groceries, 8_000_00], [subscriptions, 1_000_00], [dining, 2_000_00]]) {
    await call('budget/assign', { method: 'POST', body: { categoryId: row.id, month, assignedCents: cents } });
  }
  await call('budget/targets/' + groceries.id, { method: 'PUT', body: { month, target: { kind: 'monthly', behavior: 'refill', amountCents: 10_000_00, dueDay: null } } });

  const today = (await call('bootstrap')).today;
  const day = (offset) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
  await call('transactions', { method: 'POST', body: { accountId: savings.id, categoryId: salary.id, payeeName: 'Acme Corp', amountCents: 120_000_00, date: day(-5) } });
  await call('transactions', { method: 'POST', body: { accountId: card.id, categoryId: dining.id, payeeName: 'Swiggy', amountCents: -2_450_00, date: day(-1), notes: 'Dinner' }, name: 'create-transaction' });
  await call('transactions', { method: 'POST', body: { accountId: savings.id, payeeName: 'Unknown shop', amountCents: -310_00, date: day(0) } });
  await call('transactions', { method: 'POST', body: { accountId: savings.id, transferAccountId: card.id, amountCents: -5_000_00, date: day(-2) } });

  const netflix = (await call('bills', { method: 'POST', body: { name: 'Netflix', accountId: card.id, categoryId: subscriptions.id, amountCents: -649_00, cadence: 'monthly', nextDueDate: day(3) }, name: 'bill' })).bill;
  await call('bills', { method: 'POST', body: { name: 'Rent', payeeName: 'Landlord', accountId: savings.id, categoryId: rent.id, amountCents: -25_000_00, cadence: 'monthly', nextDueDate: day(20), remindDaysBefore: 3 } });
  const gym = (await call('bills', { method: 'POST', body: { name: 'Gym', accountId: savings.id, amountCents: -1_500_00, cadence: 'monthly', nextDueDate: day(-1) } })).bill;
  await call(`bills/${gym.id}/mark-paid`, { method: 'POST', body: { id: '7c1f0a52-3f43-4f53-9d36-1b0b2f5f6a10' }, name: 'mark-paid' });

  await call('bootstrap', { name: 'bootstrap' });
  await call('bills/summary', { name: 'bills-summary' });
  await call('transactions/search?limit=20', { name: 'search' });
  await call('settings', { method: 'PATCH', body: { salaryDay: 1 }, name: 'settings' });
  await call('transactions', { method: 'POST', body: { accountId: savings.id, amountCents: 1.5, date: today }, expect: [400], name: 'error-validation' });
  await call('category-groups/' + essentials.id, { method: 'DELETE', expect: [409], name: 'error-conflict' });
  await call('ai/parse', { method: 'POST', body: { text: '450 swiggy' }, expect: [503], name: 'error-ai-unavailable' });
  token = 'revoked';
  await call('bootstrap', { expect: [401], name: 'error-unauthorized' });
  console.log(`Fixtures written to ${fixtureDir} (bill ${netflix.id})`);
} finally {
  child.kill();
  rmSync(temp, { recursive: true, force: true });
}
