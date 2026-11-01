'use client';

import { ArrowUp, SquarePen, Wrench, X } from 'lucide-react';
import { Bar, Collapse, Count, Roll, Stage, Window, type Act } from '../stageshow';
import { SceneHost, type Theme } from '../worthnook-stage/scene-host';
import './assistant-scene.css';

// A flow with a cursor. A person types a request into the Assistant panel
// and sends it. The panel proposes the change and waits; nothing moves until
// the person clicks Approve. Then the two categories roll. Figures are
// invented; the panel's words are the web app's own.

type Scene = {
  draft: string;
  asked: boolean;
  proposal: 'off' | 'waiting' | 'approved';
  moved: boolean;
};

const ASK = 'Move 2,000 from Shopping to Groceries';
const MOVE = 2000;
const GROCERIES = 1800;
const SHOPPING = 5000;

const START: Scene = { draft: '', asked: false, proposal: 'off', moved: false };
const POSTER: Scene = { draft: '', asked: true, proposal: 'approved', moved: true };

const SUGGESTIONS = ['Where do I stand this month?', 'What did I spend on dining out?', 'Which card bill is due?'];

const TITLE = 'Move ₹2,000.00 from Shopping to Groceries in 2026-11';

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function script(a: Act<Scene>) {
  await a.wait(1000);
  a.mark('type');
  await a.move('composer');
  await a.click('composer');
  await a.type('draft', ASK, { interval: 32 });
  await a.wait(250);
  await a.move('send');
  await a.click('send');
  a.mark('ask');
  await a.set({ draft: '', asked: true });
  await a.wait(800);
  a.mark('proposal');
  await a.set({ proposal: 'waiting' });
  await a.wait(1500);
  a.mark('approve');
  await a.move('approve');
  await a.click('approve');
  await a.set({ proposal: 'approved' });
  void a.move(a.layout === 'wide' ? { x: 250, y: 290 } : { x: 230, y: 150 });
  await a.wait(500);
  await a.set({ moved: true });
  await a.wait(2600);
  // The scene rests on the approved change and the Plan it moved.
  a.mark('settled');
}

const ROWS = [
  { name: 'Groceries', value: (s: Scene) => GROCERIES + (s.moved ? MOVE : 0) },
  { name: 'Shopping', value: (s: Scene) => SHOPPING - (s.moved ? MOVE : 0) },
  { name: 'Eating Out', value: () => 2100 },
  { name: 'Transport', value: () => 1200 },
];

function PlanPage({ scene, compact }: { scene: Scene; compact?: boolean }) {
  return (
    <div className="wa-main">
      <div className="wn-title">Plan</div>
      <div className="wa-month wn-muted">November 2026</div>
      <div className="wa-table">
        <div className="wa-head">
          <span>Category</span>
          <span>Available</span>
        </div>
        {(compact ? ROWS.slice(0, 2) : ROWS).map((row) => (
          <div key={row.name} className="wa-row">
            <span className="wa-name">{row.name}</span>
            <span className="wn-pill" data-tone="in">
              <Count value={row.value(scene)} format={(n) => `₹${inr(n)}`} />
            </span>
          </div>
        ))}
        {compact
          ? null
          : [64, 48, 72].map((w) => (
              <div key={w} className="wa-row">
                <Bar w={w} h={6} tone={3} />
                <Bar w={64} h={18} r={9} tone={1} style={{ justifySelf: 'end' }} />
              </div>
            ))}
      </div>
    </div>
  );
}

function Composer({ draft }: { draft: string }) {
  return (
    <div className="wa-composer" data-target="composer" data-cursor="ibeam" data-typing={draft !== '' || undefined}>
      <div className="wa-composer-text">
        <span className="wa-placeholder">Ask, or tell it what to log</span>
        <span className="wa-draft">
          {draft}
          {draft === '' ? null : <span className="wa-caret" aria-hidden />}
        </span>
      </div>
      <div className="wa-composer-foot">
        <span className="wa-hint">⌘J to close</span>
        <span className="wa-send" data-target="send" data-cursor="pointer" data-ready={draft !== '' || undefined}>
          <ArrowUp size={14} strokeWidth={2} aria-hidden />
        </span>
      </div>
    </div>
  );
}

function Panel({ scene }: { scene: Scene }) {
  const approved = scene.proposal === 'approved';
  return (
    <aside className="wa-panel">
      <div className="wa-panel-head">
        <span className="wa-panel-title">Assistant</span>
        <span className="wa-panel-icons">
          <SquarePen size={16} strokeWidth={1.75} aria-hidden />
          <X size={16} strokeWidth={1.75} aria-hidden />
        </span>
      </div>
      <div className="wa-thread">
        <Collapse open={!scene.asked} className="wa-empty-slot">
          <div className="wa-empty">
            <div className="wa-empty-title">Ask about your money</div>
            <div className="wn-muted">Answers come from your ledger. Nothing is saved until you approve it.</div>
            <div className="wa-suggestions">
              {SUGGESTIONS.map((text) => (
                <span key={text} className="wa-suggestion">
                  {text}
                </span>
              ))}
            </div>
          </div>
        </Collapse>
        <Collapse open={scene.asked} reveal="drop" from="below">
          <div className="wa-ask">{ASK}</div>
        </Collapse>
        <Collapse open={scene.proposal !== 'off'} reveal="drop" from="below">
          <div className="wa-tool">
            <Wrench size={14} strokeWidth={1.75} aria-hidden />
            <span className="wa-tool-title">{TITLE}</span>
            <span className="wa-badge" data-state={approved ? 'done' : 'waiting'}>
              <Roll variant="fade">{approved ? 'Done' : 'Needs approval'}</Roll>
            </span>
          </div>
          <div className="wa-confirm" data-state={approved ? 'approved' : 'waiting'}>
            <div className="wa-confirm-text">
              <span data-show={!approved || undefined}>Approve this change? {TITLE}.</span>
              <span data-show={approved || undefined}>You approved: {TITLE}.</span>
            </div>
            <Collapse open={!approved}>
              <div className="wa-actions">
                <span className="wn-button" data-variant="outline">
                  Decline
                </span>
                <span className="wn-button" data-variant="primary" data-target="approve" data-cursor="pointer">
                  Approve
                </span>
              </div>
            </Collapse>
          </div>
        </Collapse>
      </div>
      <Composer draft={scene.draft} />
    </aside>
  );
}

function AssistantStage({ theme }: { theme: Theme }) {
  return (
    <Stage
      width={720}
      height={480}
      initial={START}
      poster={POSTER}
      script={script}
      play="once"
      theme={theme}
      cursor={{ at: { wide: { x: 250, y: 330 }, compact: { x: 230, y: 160 } } }}
      compact={{ below: 560, width: 350, height: 600 }}
      className="wn wa"
    >
      {(scene, _rect, layout) =>
        layout === 'wide' ? (
          <>
            <Window url="budget.home.arpa/app/budget" urlShape="pill" className="wa-window">
              <div className="wn-app">
                <PlanPage scene={scene} />
                <aside className="wa-inspector" aria-hidden>
                  <Bar w={72} h={5} tone={3} />
                  <Bar w={120} h={8} tone={2} style={{ marginTop: 10 }} />
                  {[96, 80, 104, 70].map((w, k) => (
                    <div key={k} className="wa-inspector-row">
                      <Bar w={w} h={6} tone={2} />
                    </div>
                  ))}
                </aside>
              </div>
            </Window>
            <div className="wa-panel-card">
              <Panel scene={scene} />
            </div>
          </>
        ) : (
          <>
            <div className="wa-sheet">
              <PlanPage scene={scene} compact />
            </div>
            <div className="wa-sheet wa-sheet--panel">
              <Panel scene={scene} />
            </div>
          </>
        )
      }
    </Stage>
  );
}

/** The Assistant panel proposes a change in Plan, and it waits for the person's approval. */
export function AssistantScene() {
  return (
    <SceneHost width={720} height={480} className="wa-host">
      {(theme) => <AssistantStage theme={theme} />}
    </SceneHost>
  );
}
