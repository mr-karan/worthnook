import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { createApp } from '../../../../src/app.ts';
import { loadConfig } from '../../../../src/config.ts';
import { memoryDatabase } from '../../../../src/db/test_database.ts';
import * as schema from '../../../../src/db/schema.ts';
import { createWebAuth } from '../../../../src/auth/sessions.ts';
import { createLogin } from '../../../../src/auth/users.ts';

const sqlite = memoryDatabase();
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: './drizzle' });
let app;
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app.fetch(request) });
const origin = `http://127.0.0.1:${server.port}`;
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ choices: [{ message: { content: JSON.stringify({ amount_minor: 42000, is_income: false, payee: "Draft Cafe", account_hint: "Test bank", category_hint: "Food", notes: "Parsed note", confidence: 0.9 }) } }] }) });
const config = { ...loadConfig(), rateLimit: { aiPerMinute: 0, aiConcurrent: 0 }, ai: { enabled: true }, modelBaseUrl: `http://127.0.0.1:${model.port}`, modelApiKey: undefined,
  webSession: { trustedOrigins: [origin], secureCookies: false } };
const web = createWebAuth({ db, policy: config.webSession, secret: 'review-test-secret-0123456789abcdef' });
const created = await createLogin(db, { username: 'reviewer', name: 'Review tester', password: 'devpassword' }, { role: 'admin', precondition: 'any_install' });
if (created.kind !== 'created') throw new Error(`fixture login refused: ${created.kind}`);
const user = created.user;
db.insert(schema.accounts).values([{ id: 'bank', name: 'Test bank' }, { id: 'savings', name: 'Savings' }, { id: 'card-a', name: 'First card', kind: 'credit_card' }, { id: 'card-b', name: 'Second card', kind: 'credit_card' }]).run();
db.insert(schema.categoryGroups).values({ id: 'expenses', name: 'Expenses' }).run();
db.insert(schema.categories).values({ id: 'food', name: 'Food', groupId: 'expenses' }).run();
// A bank message the server could not book: it keeps the draft so a person can add it.
if (process.argv.includes("--draft")) db.insert(schema.smsCaptures).values({ id: 'draft', sender: 'HDFCBK', body: 'Rs.350 debited at Draft Cafe Ref UICAPTURE', receivedAt: Date.now(), sourceRef: 'draft-fixture', status: 'unreadable',
  parseError: 'The message names no account.',
  draftJson: JSON.stringify({ amountCents: 35000, isIncome: false, date: '2026-10-02', accountId: 'bank', categoryId: 'food', payee: 'Draft Cafe', bankRef: "UICAPTURE" }) }).run();
app = createApp({ db, config, web });
setTimeout(() => { server.stop(true); model.stop(true); sqlite.close(); process.exit(2); }, 240_000).unref();
console.log(`READY ${JSON.stringify({ origin, userId: user.id })}`);
process.on('SIGTERM', () => { server.stop(true); model.stop(true); sqlite.close(); process.exit(0); });
