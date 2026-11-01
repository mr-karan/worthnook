'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Bar, Collapse, Count, Fly, Roll, Stage, Swap, Window, type Act } from '../stageshow';
import { SceneHost, type Theme } from '../worthnook-stage/scene-host';
import './rollover-scene.css';

// A flow with one click. October ends with Groceries overspent in cash and
// money left in Eating Out. The person opens November: Eating Out's ₹1,500
// carries over, Groceries resets to zero, and its ₹2,000 of overspending
// comes out of Ready to Assign. Figures follow the example on the Plan docs
// page. Merchants and figures are invented.

type Month = 'oct' | 'nov';

type Scene = {
  // The month heading turns first; the figures follow it a beat later.
  month: Month;
  figures: Month;
  // The overspending's chip: at rest on Groceries, in flight, or landed on Ready to Assign.
  chip: 'off' | 'held' | 'go';
  rta: number;
  groceries: number;
  // The note under Ready to Assign: its room opens as the chip lifts, its words once it lands.
  note: 'off' | 'room' | 'in';
};

const RTA_OCT = 30000;
const OVERSPENT = 2000;
const EATING_OUT = 1500;

const START: Scene = { month: 'oct', figures: 'oct', chip: 'off', rta: RTA_OCT, groceries: -OVERSPENT, note: 'off' };
const POSTER: Scene = { month: 'nov', figures: 'nov', chip: 'off', rta: RTA_OCT - OVERSPENT, groceries: 0, note: 'in' };

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => `${n < 0 ? '−' : ''}₹${inr(Math.abs(n))}`;

const ROWS = [
  { name: 'Rent', oct: -100000 },
  { name: 'Groceries', oct: -22000 },
  { name: 'Eating Out', oct: -4500 },
] as const;

async function script(a: Act<Scene>) {
  await a.wait(1300);
  a.mark('next');
  await a.move('next-month');
  await a.click('next-month');
  await a.set({ month: 'nov' });
  void a.move(a.layout === 'wide' ? { x: 330, y: 150 } : { x: 250, y: 120 });
  await a.wait(250);
  await a.set({ figures: 'nov' });
  await a.wait(1300);
  a.mark('chip');
  await a.set({ note: 'room' });
  await a.wait(450);
  await a.set({ chip: 'held' });
  await a.wait(500);
  await a.set({ chip: 'go', groceries: 0 });
  await a.wait(800);
  await a.set({ chip: 'off', note: 'in', rta: RTA_OCT - OVERSPENT });
  await a.wait(2600);
  // The scene rests on November, as the poster shows it.
  a.mark('settled');
}

function Figure({ value }: { value: number }) {
  return (
    <div className="wr-figure">
      <Count value={value} format={(n) => `₹${inr(n).split('.')[0]}`} />
      <span className="wr-minor">.00</span>
    </div>
  );
}

function Note({ state }: { state: Scene['note'] }) {
  return (
    <Collapse open={state !== 'off'}>
      <div className="wr-note" data-in={state === 'in' || undefined}>
        <span className="wn-pill" data-tone="out" data-target="rta-note">
          {signed(-OVERSPENT)}
        </span>
        <span className="wn-muted">Groceries overspent in October</span>
      </div>
    </Collapse>
  );
}

function Available({ name, scene }: { name: string; scene: Scene }) {
  if (name === 'Eating Out') return <span className="wn-pill" data-tone="in">{signed(EATING_OUT)}</span>;
  if (name === 'Groceries') {
    return (
      <span className="wn-pill" data-tone={scene.groceries < 0 ? 'out' : 'empty'} data-target="groceries-pill">
        <Swap id={String(scene.groceries)}>{signed(scene.groceries)}</Swap>
      </span>
    );
  }
  return <span className="wn-pill" data-tone="empty">₹0.00</span>;
}

function PlanPage({ scene, compact }: { scene: Scene; compact?: boolean }) {
  const nov = scene.month === 'nov';
  const novFigures = scene.figures === 'nov';
  return (
    <div className="wr-main">
      <div className="wr-top">
        <div className="wn-title">Plan</div>
        <div className="wr-months">
          <span className="wr-chevron">
            <ChevronLeft size={16} strokeWidth={1.75} aria-hidden />
          </span>
          <span className="wr-month">
            <Roll>{nov ? 'November 2026' : 'October 2026'}</Roll>
          </span>
          <span className="wr-chevron" data-target="next-month" data-cursor="pointer">
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden />
          </span>
        </div>
      </div>
      <div className="wn-eyebrow wr-eyebrow">Ready to Assign</div>
      <Figure value={scene.rta} />
      <Note state={scene.note} />
      <div className="wr-table">
        <div className="wr-head">
          <span>Category</span>
          {compact ? null : <span>Activity</span>}
          <span>Available</span>
        </div>
        {ROWS.map((row) => (
          <div key={row.name} className="wr-row" data-selected={row.name === 'Eating Out' || undefined}>
            <span className="wr-name">{row.name}</span>
            {compact ? null : (
              <span className="wr-num">
                <Count value={novFigures ? 0 : row.oct} format={signed} />
              </span>
            )}
            <Available name={row.name} scene={scene} />
          </div>
        ))}
        {[64, 48].map((w, i) => (
          <div key={i} className="wr-row">
            <Bar w={w} h={6} tone={3} />
            {compact ? null : <Bar w={56} h={6} tone={2} style={{ justifySelf: 'end' }} />}
            <Bar w={64} h={18} r={9} tone={1} style={{ justifySelf: 'end' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The selected category's details, as Plan's inspector shows them. */
function Inspector({ scene }: { scene: Scene }) {
  const nov = scene.figures === 'nov';
  return (
    <aside className="wr-inspector">
      <div className="wr-inspector-name">Eating Out</div>
      <dl>
        <div data-focus>
          <dt>Carried over</dt>
          <dd>
            <Count value={nov ? EATING_OUT : 0} format={signed} />
          </dd>
        </div>
        <div>
          <dt>Assigned this month</dt>
          <dd>
            <Count value={nov ? 0 : 6000} format={signed} />
          </dd>
        </div>
        <div>
          <dt>Spent this month</dt>
          <dd>
            <Count value={nov ? 0 : -4500} format={signed} />
          </dd>
        </div>
        <div className="wr-total">
          <dt>Available</dt>
          <dd>{signed(EATING_OUT)}</dd>
        </div>
      </dl>
      <div className="wr-actions">
        <span className="wn-button" data-variant="outline">
          Move money
        </span>
      </div>
      <div className="wn-eyebrow wr-recent">Recent</div>
      {[
        [84, 52],
        [64, 44],
        [96, 56],
      ].map(([name, amount], i) => (
        <div key={i} className="wr-recent-row">
          <Bar w={name} h={6} tone={2} />
          <Bar w={amount} h={6} tone={2} />
        </div>
      ))}
    </aside>
  );
}

function RolloverStage({ theme }: { theme: Theme }) {
  return (
    <Stage
      width={720}
      height={420}
      initial={START}
      poster={POSTER}
      script={script}
      play="once"
      theme={theme}
      cursor={{ at: { wide: { x: 470, y: 150 }, compact: { x: 250, y: 150 } } }}
      compact={{ below: 560, width: 350, height: 470 }}
      className="wn wr"
    >
      {(scene, rect, layout) => (
        <>
          {layout === 'wide' ? (
            <Window url="budget.home.arpa/app/budget" urlShape="pill" className="wr-window">
              <div className="wn-app">
                <PlanPage scene={scene} />
                <Inspector scene={scene} />
              </div>
            </Window>
          ) : (
            <div className="wr-sheet">
              <PlanPage scene={scene} compact />
            </div>
          )}
          <Fly className="wr-chip" from={rect('groceries-pill')} to={rect('rta-note')} go={scene.chip === 'go'} held={scene.chip === 'held'}>
            <span className="wn-pill" data-tone="out">
              {signed(-OVERSPENT)}
            </span>
          </Fly>
        </>
      )}
    </Stage>
  );
}

/** Month end in Plan: a positive Available carries over, cash overspending resets and comes out of Ready to Assign. */
export function RolloverScene() {
  return (
    <SceneHost width={720} height={420} className="wr-host">
      {(theme) => <RolloverStage theme={theme} />}
    </SceneHost>
  );
}
