import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';

const root = resolve(import.meta.dirname, '../..');
const serverDir = join(root, 'server');
const fixtureDir = join(root, 'ios/WorthnookKit/Tests/WorthnookKitTests/Fixtures');
const temp = mkdtempSync(join(tmpdir(), 'worthnook-ios-fixtures-'));
const database = join(temp, 'ledger.sqlite');
const port = await new Promise((resolve, reject) => { const socket = net.createServer(); socket.once('error', reject); socket.listen(0, '127.0.0.1', () => { const value = socket.address().port; socket.close(() => resolve(value)); }); });
const environment = { ...process.env, WORTHNOOK_DB_PATH: database, WORTHNOOK_PORT: String(port), WORTHNOOK_AI_ENABLED: 'false', WORTHNOOK_REQUIRE_AUTH: 'true' };
const seed = spawnSync('bun', ['run', 'db:seed'], { cwd: serverDir, env: environment, stdio: 'inherit' });
if (seed.status !== 0) throw new Error('Seed failed');
const minted = spawnSync('bun', ['scripts/users.ts', 'key', '--username', 'dev', '--name', 'ios-fixtures', '--scopes', 'read,write'], { cwd: serverDir, env: environment, encoding: 'utf8' });
if (minted.status !== 0) throw new Error(`Key mint failed: ${minted.stderr}`);
const apiKey = minted.stdout.trim();
const child = spawn('bun', ['src/index.ts'], { cwd: serverDir, env: environment, stdio: 'pipe' });
let startupError = '';
child.stderr.on('data', chunk => { startupError += chunk.toString(); });
const base = `http://127.0.0.1:${port}/api/v1`;
mkdirSync(fixtureDir, { recursive: true });
async function request(name, path, method = 'GET', body) {
  const response = await fetch(`${base}/${path}`, { method, headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(json)}`);
  if (name) writeFileSync(join(fixtureDir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
  return json;
}
async function errorFixture(name, path, expectedStatus, options = {}) {
  const response = await fetch(`${base}/${path}`, {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', 'x-api-key': options.key ?? apiKey },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (response.status !== expectedStatus) throw new Error(`${name}: expected ${expectedStatus}, got ${response.status}`);
  const json = await response.json();
  if (expectedStatus === 429) json.retryAfter = response.headers.get('Retry-After');
  writeFileSync(join(fixtureDir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
}
// A second server on the same ledger reads bank messages with the stub model, whose
// answer is not an SMS parse, so the message lands unreadable for the could-not-read list.
async function ingestUnreadable() {
  const free = () => new Promise((resolve, reject) => { const socket = net.createServer(); socket.once('error', reject); socket.listen(0, '127.0.0.1', () => { const value = socket.address().port; socket.close(() => resolve(value)); }); });
  const [modelPort, aiPort] = [await free(), await free()];
  const model = spawn('bun', [join(root, 'ios/scripts/statement-model-stub.ts'), '--port', String(modelPort)], { stdio: 'pipe' });
  const ai = spawn('bun', ['src/index.ts'], {
    cwd: serverDir,
    env: { ...environment, WORTHNOOK_PORT: String(aiPort), WORTHNOOK_AI_ENABLED: 'true', WORTHNOOK_MODEL_BASE_URL: `http://127.0.0.1:${modelPort}/v1`, WORTHNOOK_MODEL_API_KEY: 'stub', WORTHNOOK_MODEL_ID: 'stub' },
    stdio: 'pipe',
  });
  try {
    const aiBase = `http://127.0.0.1:${aiPort}/api/v1`;
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      if (ai.exitCode !== null) throw new Error('Model-backed fixture server exited before startup');
      try { await fetch(`${aiBase}/health`); ready = true; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    if (!ready) throw new Error('Model-backed fixture server did not start');
    const response = await fetch(`${aiBase}/sms/ingest`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ sender: 'ICICIB', body: 'Rs 640.00 spent on your card at Fixture Kiosk. Ref 551200981', receivedAt: 1770000000002 }),
    });
    const json = await response.json();
    if (json.capture?.status !== 'unreadable') throw new Error(`Expected an unreadable capture: ${response.status} ${JSON.stringify(json)}`);
  } finally { ai.kill('SIGTERM'); model.kill('SIGTERM'); }
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited while starting: ${startupError}`);
    try { await fetch(`${base}/health`); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  if (!ready) throw new Error('Seeded server did not start');
  const schema = await request(null, 'openapi.json');
  for (const path of ['/api/v1/users', '/api/v1/transactions/search', '/api/v1/captures', '/api/v1/reports/period']) {
    if (!schema.paths[path]) throw new Error(`Missing published OpenAPI path ${path}`);
  }
  await request('health', 'health');
  const users = await request('users', 'users');
  const me = (await request(null, 'users/me')).user.id;
  const { accounts } = await request('accounts', 'accounts');
  await request('categories', 'categories');
  await request('category-groups', 'category-groups');
  await request('payees', 'payees');
  const { tags } = await request('tags', 'tags');
  const unavailable = await fetch(`${base}/ai/quick-entry/parse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: JSON.stringify({ text: '450 coffee', today: '2026-02-01', minorDigits: users.minorDigits, accounts: [], categories: [], payees: [] }) });
  if (unavailable.status !== 503) throw new Error(`Expected unavailable AI parser, got ${unavailable.status}`);
  writeFileSync(join(fixtureDir, 'quick-entry-unavailable.json'), `${JSON.stringify(await unavailable.json(), null, 2)}\n`);
  for (let index = 1; index < 30; index++) {
    const response = await fetch(`${base}/ai/quick-entry/parse`, { method: 'POST', headers: { 'x-api-key': apiKey } });
    if (response.status !== 503) throw new Error(`Expected AI 503 before rate limit, got ${response.status}`);
  }
  await errorFixture('error-rate-limited', 'ai/quick-entry/parse', 429, { method: 'POST' });
  await errorFixture('error-validation', 'transactions', 400, { method: 'POST', body: {} });
  await errorFixture('error-not-found', 'transactions/no-such-row', 404);
  await errorFixture('error-unauthorized', 'users', 401, { key: 'wrong-key' });
  await errorFixture('error-projection-invalid', 'transactions', 422, { method: 'POST', body: { accountId: accounts[0].id, categoryId: 'no-such-category', amountCents: -100, date: '2026-02-01' } });
  await request('search', 'transactions/search?startDate=2026-01-01&endDate=2026-12-31&totals=register&limit=2');
  const selected = (await request(null, 'transactions/search?startDate=2026-01-01&endDate=2026-12-31&limit=1')).transactions[0];
  await request('transaction', `transactions/${selected.id}`);
  await request('patch-transaction', `transactions/${selected.id}`, 'PATCH', { notes: 'iPhone fixture edit' });
  await request('put-tags', `transactions/${selected.id}/tags`, 'PUT', { tagIds: tags.length ? [tags[0].id] : [] });
  await request('create-transaction', 'transactions', 'POST', { accountId: accounts[0].id, amountCents: -1234, date: '2026-02-01', payeeName: 'Fixture Coffee', origin: 'manual' });
  await request(null, 'transactions', 'POST', { accountId: accounts[0].id, amountCents: -5, date: '2026-02-01', origin: 'manual', originRef: 'ios-fixture-duplicate-ref' });
  await errorFixture('error-source-identity-conflict', 'transactions', 409, { method: 'POST', body: { accountId: accounts[0].id, amountCents: -5, date: '2026-02-01', origin: 'manual', originRef: 'ios-fixture-duplicate-ref' } });
  // Card product wording is a weak signal: the row gets a hint and is not converted on its own.
  const card = await request(null, 'transactions', 'POST', { accountId: accounts[0].id, amountCents: -454321, date: '2026-02-03', payeeName: 'Fixture Regalia', origin: 'manual' });
  const cardAccount = accounts.find(account => account.kind === 'credit_card').id;
  const counterpart = await request(null, 'transactions', 'POST', { accountId: cardAccount, amountCents: 454321, date: '2026-02-03', payeeName: 'Fixture Ledger Entry One' });
  await request(null, 'transactions', 'POST', { accountId: cardAccount, amountCents: 454321, date: '2026-02-04', payeeName: 'Fixture Ledger Entry Two' });
  const hinted = await request('transaction-card-payment', `transactions/${card.transaction.id}`);
  if (!hinted.cardPayment) throw new Error('Card payment fixture has no cardPayment hint');
  await errorFixture('error-card-counterpart-candidates', `transactions/${card.transaction.id}/convert-to-transfer`, 409, { method: 'POST', body: { counterpartAccountId: cardAccount } });
  await request('convert-to-transfer', `transactions/${card.transaction.id}/convert-to-transfer`, 'POST', { counterpartAccountId: cardAccount, counterpartTransactionId: counterpart.transaction.id });
  await request('overview', 'overview?period=month&asOf=2026-02-15');
  await request('period-report', 'reports/period?startDate=2026-02-01&endDate=2026-02-28');
  await request('history', 'reports/history?months=2&endMonth=2026-02');
  const sms = await request('ingest-sms', 'sms/ingest', 'POST', { sender: 'HDFCBK', body: 'Rs 123.45 debited from your account at Fixture Market. Ref 773635315', receivedAt: 1770000000000, capturedBy: me });
  if (!sms.capture) throw new Error('SMS fixture did not create a capture');
  await ingestUnreadable();
  const couldNotRead = await request('captures', 'captures');
  if (!couldNotRead.captures.some(capture => capture.status === 'unreadable') || !couldNotRead.captures.some(capture => capture.status === 'pending')) {
    throw new Error('Captures fixture needs one pending and one unreadable message');
  }
  await request('capture', `captures/${sms.capture.id}`);
  await request('reparse-capture', `captures/${sms.capture.id}/reparse`, 'POST', { parseHint: 'market expense' });
  await request('confirm-capture', `captures/${sms.capture.id}/confirm`, 'POST', { accountId: accounts[0].id, amountCents: -12345, date: '2026-02-02', payeeName: 'Fixture Market' });
  const next = await request(null, 'sms/ingest', 'POST', { sender: 'HDFCBK', body: 'Rs 12.34 debited from your account at Fixture Bakery. Ref 992395445', receivedAt: 1770000000001, capturedBy: me });
  await request('dismiss-capture', `captures/${next.capture.id}/dismiss`, 'POST', {});
  const removable = await request(null, 'transactions', 'POST', { accountId: accounts[0].id, amountCents: -9, date: '2026-02-01', payeeName: 'Removable fixture' });
  await request('delete-transaction', `transactions/${removable.transaction.id}`, 'DELETE');
  const month = '2026-02';
  const before = await request(null, `budget/plan?month=${month}`);
  const rows = before.groups.flatMap(group => group.categories);
  const named = name => {
    const row = rows.find(candidate => candidate.categoryName === name);
    if (!row) throw new Error(`Seed is missing the ${name} category`);
    return row;
  };
  const overspent = named('Groceries');
  await request(null, 'budget/assign', 'POST', { categoryId: overspent.categoryId, month, assignedCents: overspent.assignedCents - overspent.availableCents - 100000 });
  const [monthly, refill, weekly, byDate, expired] = ['Healthcare', 'Travel', 'Entertainment', 'Gifts & Festivals', 'Bank Fees'].map(named);
  await request(null, `budget/targets/${monthly.categoryId}`, 'PUT', { month, target: { kind: 'monthly', behavior: 'set_aside', amountCents: 500000, dueDay: 15 } });
  await request(null, `budget/targets/${refill.categoryId}`, 'PUT', { month, target: { kind: 'monthly', behavior: 'refill', amountCents: 300000, dueDay: null } });
  await request(null, `budget/targets/${weekly.categoryId}`, 'PUT', { month, target: { kind: 'weekly', behavior: 'refill', amountCents: 50000, weekday: 1 } });
  await request(null, `budget/targets/${byDate.categoryId}`, 'PUT', { month, target: { kind: 'by_date', amountCents: 1200000, dueDate: '2026-12-31', repeatMonths: 12 } });
  await request(null, `budget/targets/${expired.categoryId}`, 'PUT', { month, target: { kind: 'by_date', amountCents: 100000, dueDate: '2026-01-15', repeatMonths: null } });
  const plan = await request('budget-plan', `budget/plan?month=${month}`);
  const planned = plan.groups.flatMap(group => group.categories);
  for (const status of ['overspent', 'underfunded', 'funded', 'empty']) {
    if (!planned.some(row => row.status === status)) throw new Error(`Plan fixture has no ${status} row`);
  }
  if (!planned.some(row => row.targetProgress?.expired)) throw new Error('Plan fixture has no expired target');
  await request('auto-assign-preview', `budget/auto-assign?month=${month}`);
  await request('budget-move', 'budget/move', 'POST', { month, fromCategoryId: null, toCategoryId: weekly.categoryId, amountCents: 1000 });
  console.log(`Generated fixtures in ${fixtureDir}`);
} finally {
  child.kill('SIGTERM');
  rmSync(temp, { recursive: true, force: true });
}
