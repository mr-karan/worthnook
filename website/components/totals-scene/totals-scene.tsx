'use client';

import { ArrowLeftRight, Coffee, CreditCard, Landmark, LayoutGrid, ShoppingBasket, SlidersHorizontal, TrainFront, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Bar, Collapse, Count, Stage, Window, type Act } from '../stageshow';
import { SceneHost, type Theme } from '../worthnook-stage/scene-host';
import './totals-scene.css';

// A system story, no cursor. Three transactions book into Activity, and the
// totals strip answers each one: a purchase raises Spending, a refund lowers
// Spending and raises Refunds while Income stays, and a card payment moves
// nothing because it is a transfer. Figures and merchants are invented.

type Arrival = 'off' | 'in';

type Scene = {
  buy: Arrival;
  refund: Arrival;
  card: Arrival;
  spending: number;
  refunds: number;
};

const INCOME = 120000;
const SPENT_BEFORE = 18450;
const PURCHASE = 2400;
const RETURNED = 600;
const REFUNDED_BEFORE = 350;

const START: Scene = { buy: 'off', refund: 'off', card: 'off', spending: SPENT_BEFORE, refunds: REFUNDED_BEFORE };
const POSTER: Scene = { buy: 'in', refund: 'in', card: 'in', spending: SPENT_BEFORE + PURCHASE - RETURNED, refunds: REFUNDED_BEFORE + RETURNED };

const NAV = [LayoutGrid, Landmark, Wallet, CreditCard, SlidersHorizontal];

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function script(a: Act<Scene>) {
  await a.wait(1200);
  a.mark('buy');
  await a.set({ buy: 'in' });
  await a.wait(500);
  await a.set({ spending: SPENT_BEFORE + PURCHASE });
  await a.wait(2000);
  a.mark('refund');
  await a.set({ refund: 'in' });
  await a.wait(500);
  await a.set({ spending: SPENT_BEFORE + PURCHASE - RETURNED, refunds: REFUNDED_BEFORE + RETURNED });
  await a.wait(2200);
  a.mark('card');
  await a.set({ card: 'in' });
  await a.wait(2400);
  // The scene rests here, as the poster shows it: Spending never took the card payment.
  a.mark('settled');
}

function Money({ value, sign = '' }: { value: number; sign?: string }) {
  const [whole, minor] = inr(value).split('.');
  return (
    <>
      {sign}₹{whole}
      <span className="wt-minor">.{minor}</span>
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'in' }) {
  return (
    <div className="wt-stat">
      <div className="wn-eyebrow">{label}</div>
      <div className="wt-figure" data-tone={tone}>
        <Count value={value} format={(n) => `₹${inr(n)}`} />
      </div>
    </div>
  );
}

function Txn({ icon, payee, account, category, amount, kind, arrival, compact }: {
  icon: ReactNode;
  payee: string;
  account: string;
  category: string;
  amount: ReactNode;
  kind?: 'refund' | 'transfer';
  arrival?: Arrival;
  compact?: boolean;
}) {
  const row = (
    <div className="wt-row" data-kind={kind} data-in={arrival === undefined || arrival === 'in' || undefined}>
      <span className="wt-lead">{icon}</span>
      <div className="wt-payee">
        <div className="wt-name">{payee}</div>
        <div className="wt-sub">{compact ? category : account}</div>
      </div>
      {compact ? null : <span className="wt-cat">{category}</span>}
      <span className="wt-amount">
        {amount}
        {kind === 'transfer' ? <span className="wt-note">Not spending</span> : null}
      </span>
    </div>
  );
  return arrival === undefined ? row : <Collapse open={arrival === 'in'}>{row}</Collapse>;
}

function Register({ scene, compact }: { scene: Scene; compact?: boolean }) {
  return (
    <div className="wt-register">
      {compact ? null : (
        <div className="wt-head">
          <span />
          <span>Payee</span>
          <span>Category</span>
          <span>Amount</span>
        </div>
      )}
      <div className="wt-day">
        <span>Today · Tue 4 Nov</span>
      </div>
      <Txn
        arrival={scene.card}
        compact={compact}
        kind="transfer"
        icon={<ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden />}
        payee="Paid the card"
        account="HDFC Savings · 19:05"
        category="Transfer to HDFC card"
        amount={<Money value={5000} sign="−" />}
      />
      <Txn
        arrival={scene.refund}
        compact={compact}
        kind="refund"
        icon={<ShoppingBasket size={16} strokeWidth={1.75} aria-hidden />}
        payee="BigBasket, returned"
        account="HDFC card · 18:40"
        category="Groceries"
        amount={<Money value={RETURNED} sign="+" />}
      />
      <Txn
        arrival={scene.buy}
        compact={compact}
        icon={<ShoppingBasket size={16} strokeWidth={1.75} aria-hidden />}
        payee="BigBasket"
        account="HDFC card · 11:12"
        category="Groceries"
        amount={<Money value={PURCHASE} sign="−" />}
      />
      <Txn
        compact={compact}
        icon={<Coffee size={16} strokeWidth={1.75} aria-hidden />}
        payee="Chai Point"
        account="HDFC card · 09:30"
        category="Eating Out"
        amount={<Money value={180} sign="−" />}
      />
      {compact ? (
        [
          [96, 70],
          [120, 84],
          [84, 104],
          [110, 76],
        ].map(([name, sub], i) => (
          <div key={i} className="wt-row" data-in>
            <span className="wt-lead">
              <Bar w={16} h={16} r={5} tone={1} />
            </span>
            <div className="wt-payee">
              <Bar w={name} h={8} tone={3} />
              <Bar w={sub} h={7} tone={2} style={{ marginTop: 9 }} />
            </div>
            <Bar w={64} h={8} tone={2} style={{ justifySelf: 'end' }} />
          </div>
        ))
      ) : (
        <>
      <div className="wt-day">
        <span>Yesterday · Mon 3 Nov</span>
      </div>
      <Txn
        compact={compact}
        icon={<Coffee size={16} strokeWidth={1.75} aria-hidden />}
        payee="Corner Cafe"
        account="HDFC card · 20:15"
        category="Eating Out"
        amount={<Money value={450} sign="−" />}
      />
      <Txn
        compact={compact}
        icon={<TrainFront size={16} strokeWidth={1.75} aria-hidden />}
        payee="Metro card"
        account="HDFC Savings · 08:40"
        category="Transport"
        amount={<Money value={500} sign="−" />}
      />
        </>
      )}
    </div>
  );
}

function ActivityPage({ scene, compact }: { scene: Scene; compact?: boolean }) {
  return (
    <div className="wt-main">
      <div className="wn-title">Activity</div>
      <div className="wt-stats">
        <Stat label="Income" value={INCOME} tone="in" />
        <Stat label="Spending" value={scene.spending} />
        <Stat label="Refunds" value={scene.refunds} />
      </div>
      <Register scene={scene} compact={compact} />
    </div>
  );
}

function ActivityWindow({ scene }: { scene: Scene }) {
  return (
    <Window url="budget.home.arpa/app/transactions" urlShape="pill" className="wt-window">
      <div className="wn-app">
        <aside className="wn-sidebar">
          <span className="wn-wordmark">Worthnook</span>
          {NAV.map((Glyph, i) => (
            <div key={i} className="wn-nav" data-active={i === 1 || undefined}>
              <Glyph size={15} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
              <Bar w={[44, 40, 30, 50, 34][i]} h={5} tone={i === 1 ? 3 : 2} />
            </div>
          ))}
        </aside>
        <ActivityPage scene={scene} />
      </div>
    </Window>
  );
}

function TotalsStage({ theme }: { theme: Theme }) {
  return (
    <Stage
      width={984}
      height={540}
      initial={START}
      poster={POSTER}
      script={script}
      play="once"
      theme={theme}
      compact={{ below: 640, width: 350, height: 520 }}
      className="wn wt"
    >
      {(scene, _rect, layout) =>
        layout === 'wide' ? (
          <ActivityWindow scene={scene} />
        ) : (
          <div className="wt-sheet">
            <ActivityPage scene={scene} compact />
          </div>
        )
      }
    </Stage>
  );
}

/** Spending, a refund and a card payment book, and the totals strip answers each one. */
export function TotalsScene() {
  return (
    <SceneHost width={984} height={540} className="wt-host">
      {(theme) => <TotalsStage theme={theme} />}
    </SceneHost>
  );
}
