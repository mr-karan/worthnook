'use client';

import { CircleCheck, CreditCard, FileText, Landmark, LayoutGrid, LoaderCircle, SlidersHorizontal, TriangleAlert, Wallet } from 'lucide-react';
import { Bar, Collapse, Connector, Count, Stage, Window, type Act, type Rect } from '../stageshow';
import { SceneHost, type Theme } from '../worthnook-stage/scene-host';
import './statement-scene.css';

// A system story, no cursor. A statement is read: each line of the file is
// checked against what the server extracted, one line's amount is not on the
// line, and the summary says what was added, what was already there and the
// one line it refused. The file itself sits beside the page as paper.
// Figures and merchants are invented.

type Scene = {
  // Reading steps done: 0 to 3; 3 swaps in the summary.
  step: number;
  // Statement lines checked so far, top to bottom.
  checked: number;
  added: number;
  already: number;
  refused: boolean;
  // The connector draws once the refused note has opened.
  tied: boolean;
};

const LINES = [
  { date: '01 Oct', text: 'NEFT SALARY', amount: '1,20,000.00' },
  { date: '02 Oct', text: 'UPI BIGBASKET', amount: '2,400.00' },
  { date: '04 Oct', text: 'UPI CAFE', amount: '640.00' },
  { date: '06 Oct', text: 'IMPS RENT', amount: '15,000.00' },
  { date: '09 Oct', text: 'POS FUEL', amount: '1,280.00', refused: true },
  { date: '11 Oct', text: 'UPI PHARMACY', amount: '3,150.00' },
  { date: '14 Oct', text: 'UPI METRO', amount: '920.00' },
  { date: '17 Oct', text: 'ACH POWER', amount: '2,310.00' },
  { date: '19 Oct', text: 'UPI BOOKSTORE', amount: '760.00' },
  { date: '22 Oct', text: 'ATM CASH', amount: '5,000.00' },
  { date: '24 Oct', text: 'UPI GROCER', amount: '1,140.00' },
];

const STEPS = ['Reading the file', 'Finding transactions', 'Matching against Worthnook'];

const START: Scene = { step: 0, checked: 0, added: 0, already: 0, refused: false, tied: false };
const POSTER: Scene = { step: 3, checked: LINES.length, added: 9, already: 4, refused: true, tied: true };

const NAV = [LayoutGrid, Landmark, Wallet, CreditCard, SlidersHorizontal];

async function script(a: Act<Scene>) {
  await a.wait(1000);
  a.mark('reading');
  await a.set({ step: 1 });
  await a.wait(700);
  a.mark('lines');
  for (let i = 1; i <= LINES.length; i++) {
    await a.set(i === 4 ? { checked: i, step: 2 } : { checked: i });
    await a.wait(200);
  }
  await a.wait(500);
  a.mark('summary');
  await a.set({ step: 3 });
  await a.wait(400);
  await a.set({ added: 9, already: 4 });
  await a.wait(1400);
  a.mark('refused');
  await a.set({ refused: true });
  await a.wait(500);
  await a.set({ tied: true });
  await a.wait(2400);
  // The scene rests here: the summary, the balance check and the refused line tied to the file.
  a.mark('settled');
}

function Paper({ scene, compact }: { scene: Scene; compact?: boolean }) {
  const lines = compact ? LINES.slice(0, 6) : LINES;
  return (
    <div className="ws-paper" aria-hidden>
      <div className="ws-paper-head">
        <span className="ws-paper-title">Statement of account</span>
        <Bar w={96} h={6} tone={2} />
      </div>
      {lines.map((line) => {
        const index = LINES.indexOf(line);
        const checked = index < scene.checked;
        return (
          <div
            key={line.date}
            className="ws-line"
            data-target={line.refused ? 'refused-line' : undefined}
            data-refused={line.refused || undefined}
            data-checked={checked || undefined}
          >
            <span className="ws-mark" data-on={checked || undefined}>
              {line.refused ? <TriangleAlert size={12} strokeWidth={2} aria-hidden /> : <CircleCheck size={12} strokeWidth={2} aria-hidden />}
            </span>
            <span className="ws-date">{line.date}</span>
            <span className="ws-text-line">{line.text}</span>
            <span className="ws-amount">{line.amount}</span>
          </div>
        );
      })}
    </div>
  );
}

function Reading({ step }: { step: number }) {
  return (
    <div className="ws-panel ws-reading" data-hidden={step >= 3 || undefined}>
      <div className="ws-panel-title">
        <FileText size={16} strokeWidth={1.75} aria-hidden />
        hdfc-savings-oct.pdf
      </div>
      <div className="ws-progress">
        <span style={{ width: `${((Math.min(step, 2) + 1) / 4) * 100}%` }} />
      </div>
      {STEPS.map((label, i) => (
        <div key={label} className="ws-step" data-state={i < step ? 'done' : i === step ? 'active' : 'todo'}>
          <span className="ws-step-mark">
            <LoaderCircle className="ws-spinner" size={16} strokeWidth={1.75} aria-hidden />
            <CircleCheck className="ws-done" size={16} strokeWidth={1.75} aria-hidden />
          </span>
          {label}
        </div>
      ))}
    </div>
  );
}

function Summary({ scene }: { scene: Scene }) {
  return (
    <div className="ws-panel ws-summary" data-hidden={scene.step < 3 || undefined}>
      <div className="ws-panel-title ws-counts">
        <span>Added</span>
        <Count value={scene.added} format={(n) => String(Math.round(n))} />
        <span>· already there</span>
        <Count value={scene.already} format={(n) => String(Math.round(n))} />
      </div>
      <div className="ws-text wn-muted">The transactions are in HDFC Savings.</div>
      <div className="ws-check wn-muted">
        <CircleCheck size={16} strokeWidth={1.75} aria-hidden />
        The transactions add up to the closing balance.
      </div>
      <Collapse open={scene.refused}>
        <div className="ws-refused" data-target="refused-note">
          <div className="ws-refused-title">
            <TriangleAlert size={16} strokeWidth={1.75} aria-hidden />1 line was not read
          </div>
          <div className="ws-text">
            <span className="wn-muted">Line 38: </span>The amount is not on this line.
          </div>
        </div>
      </Collapse>
      <div className="ws-actions">
        <span className="wn-button" data-variant="primary">Open Activity</span>
        <span className="wn-button" data-variant="outline">Upload another file</span>
      </div>
    </div>
  );
}

function UploadWindow({ scene, compact }: { scene: Scene; compact?: boolean }) {
  const page = (
    <div className="ws-main">
      <div className="wn-title">Upload a statement</div>
      <div className="ws-slot">
        <Reading step={scene.step} />
        <Summary scene={scene} />
      </div>
    </div>
  );
  if (compact) return <div className="ws-sheet">{page}</div>;
  return (
    <Window url="budget.home.arpa/app/import" urlShape="pill" className="ws-window">
      <div className="wn-app">
        <aside className="wn-sidebar">
          <span className="wn-wordmark">Worthnook</span>
          {NAV.map((Glyph, i) => (
            <div key={i} className="wn-nav" data-active={i === 1 || undefined}>
              <Glyph size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
              <Bar w={[44, 40, 30, 50, 34][i]} h={5} tone={i === 1 ? 3 : 2} />
            </div>
          ))}
        </aside>
        {page}
      </div>
    </Window>
  );
}

/** From the refused line's right edge, round to the note's left edge. */
function Tie({ show, line, note }: { show: boolean; line: Rect | undefined; note: Rect | undefined }) {
  if (!line || !note || !line.width || !note.width) return null;
  return (
    <Connector
      className="ws-tie"
      show={show}
      route="curve"
      from={{ x: line.x + line.width + 6, y: line.y + line.height / 2 }}
      to={{ x: note.x - 8, y: note.y + 10 }}
    />
  );
}

function StatementStage({ theme }: { theme: Theme }) {
  return (
    <Stage
      width={720}
      height={420}
      initial={START}
      poster={POSTER}
      script={script}
      play="once"
      theme={theme}
      compact={{ below: 560, width: 350, height: 540 }}
      className="wn ws"
    >
      {(scene, rect, layout) =>
        layout === 'wide' ? (
          <>
            <UploadWindow scene={scene} />
            <Paper scene={scene} />
            <Tie show={scene.tied} line={rect('refused-line')} note={rect('refused-note')} />
          </>
        ) : (
          <>
            <Paper scene={scene} compact />
            <UploadWindow scene={scene} compact />
          </>
        )
      }
    </Stage>
  );
}

/** A statement is checked against the file line by line, then booked, with the one refused line named. */
export function StatementScene() {
  return (
    <SceneHost width={720} height={420} className="ws-host">
      {(theme) => <StatementStage theme={theme} />}
    </SceneHost>
  );
}
