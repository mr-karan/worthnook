'use client';

import { useLayoutEffect, useState } from 'react';
import { CreditCard, Landmark, LayoutGrid, MessageCircle, RotateCcw, SlidersHorizontal, Wallet } from 'lucide-react';
import { Bar, Collapse, Count, Notification, Phone, Row, Stage, Window, type Act } from '../stageshow';
import './landing-hero.css';

// A system story, no cursor. A bank message lands on the phone, the payment
// books itself into Activity there, and the Plan's Eating Out row takes the
// spending: its bar grows and Available rolls down. Ready to Assign does not
// move, because the money already had a job. Wide, the Plan is the web app
// beside the phone; compact, it is a card over the phone's foot. Figures and
// merchants are invented.

type Scene = {
  banner: 'off' | 'in';
  // The new row's room opens first; its words follow once there is space for them.
  booked: 'off' | 'room' | 'in';
  spent: number;
};

type Theme = 'light' | 'dark';

const ASSIGNED = 6000;
const BEFORE = 1520;
const PAYMENT = 1240;

const START: Scene = { banner: 'off', booked: 'off', spent: BEFORE };
const POSTER: Scene = { banner: 'in', booked: 'in', spent: BEFORE + PAYMENT };

const NAV = [LayoutGrid, Landmark, Wallet, CreditCard, SlidersHorizontal];

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function script(a: Act<Scene>) {
  await a.wait(1200);
  a.mark('sms');
  await a.set({ banner: 'in' });
  await a.wait(1800);
  a.mark('booked');
  await a.set({ booked: 'room' });
  await a.wait(220);
  await a.set({ booked: 'in' });
  await a.wait(1100);
  a.mark('plan');
  await a.set({ spent: BEFORE + PAYMENT });
  await a.wait(2400);
  // The scene rests here: the message, the booked row and the Plan it moved, as the poster shows them.
  a.mark('settled');
}

/** The site's theme: next-themes sets `dark` on <html> before paint, so read it before this paints too. */
function useSiteTheme(): Theme {
  const [theme, setTheme] = useState<Theme>('light');
  useLayoutEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(root.classList.contains('dark') ? 'dark' : 'light');
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

function Ready() {
  return (
    <>
      <div className="wh-eyebrow">All money assigned</div>
      <div className="wh-figure">
        ₹0<span className="wh-minor">.00</span>
      </div>
      <div className="wh-hint">Every rupee has a job.</div>
    </>
  );
}

function EatingOut({ scene }: { scene: Scene }) {
  return (
    <div className="wh-row" data-target="eating-out" data-selected>
      <div className="wh-cat">
        <span className="wh-name">Eating Out</span>
        <span className="wh-track">
          <span className="wh-fill" style={{ width: `${(100 * scene.spent) / ASSIGNED}%` }} />
        </span>
      </div>
      <span className="wh-num">
        <Count value={scene.spent} format={(n) => `−₹${inr(n)}`} />
      </span>
      <span className="wh-pill">
        <Count value={ASSIGNED - scene.spent} format={(n) => `₹${inr(n)}`} />
      </span>
    </div>
  );
}

function PlanWindow({ scene }: { scene: Scene }) {
  return (
    <Window url="budget.home.arpa/app/budget" urlShape="pill" className="wh-window">
      <div className="wh-app">
        <aside className="wh-sidebar">
          <span className="wh-wordmark">Worthnook</span>
          {NAV.map((Glyph, i) => (
            <div key={i} className="wh-nav" data-active={i === 2 || undefined}>
              <Glyph size={15} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
              <Bar w={[44, 40, 30, 50, 34][i]} h={5} tone={i === 2 ? 3 : 2} />
            </div>
          ))}
        </aside>

        <div className="wh-main">
          <div className="wh-title">Plan</div>
          <div className="wh-month">November 2026</div>
          <Ready />

          <div className="wh-table">
            <div className="wh-head">
              <span>Category</span>
              <span>Activity</span>
              <span>Available</span>
            </div>
            <div className="wh-row">
              <div className="wh-cat">
                <span className="wh-name">Groceries</span>
                <span className="wh-track">
                  <span className="wh-fill" style={{ width: '61%' }} />
                </span>
              </div>
              <span className="wh-num">−₹7,340.00</span>
              <span className="wh-pill">₹4,660.00</span>
            </div>
            <EatingOut scene={scene} />
            {[
              [64, 38],
              [48, 72],
              [72, 18],
            ].map(([name, fill], i) => (
              <div key={i} className="wh-row">
                <div className="wh-cat">
                  <Bar w={name} h={6} tone={3} />
                  <span className="wh-track">
                    <span className="wh-fill wh-fill--quiet" style={{ width: `${fill}%` }} />
                  </span>
                </div>
                <Bar w={52} h={6} tone={2} style={{ justifySelf: 'end' }} />
                <Bar w={64} h={18} r={9} tone={1} style={{ justifySelf: 'end' }} />
              </div>
            ))}
          </div>
        </div>

        <aside className="wh-inspector" aria-hidden>
          <Bar w={72} h={5} tone={3} />
          <Bar w={120} h={8} tone={2} style={{ marginTop: 10 }} />
          {[96, 80, 104, 70].map((w, i) => (
            <div key={i} className="wh-inspector-row">
              <Bar w={w} h={6} tone={2} />
              <Bar w={48} h={6} tone={2} />
            </div>
          ))}
        </aside>
      </div>
    </Window>
  );
}

function PlanCard({ scene }: { scene: Scene }) {
  return (
    <div className="wh-card">
      <Ready />
      <div className="wh-table">
        <EatingOut scene={scene} />
      </div>
    </div>
  );
}

function ActivityPhone({ scene, width, dark, compact }: { scene: Scene; width: number; dark: boolean; compact?: boolean }) {
  return (
    <Phone width={width} frame="pro" dark={dark} className="wh-phone">
      <div className="wh-ios">
        <div className="wh-ios-title">Activity</div>
        <div className="wh-ios-search">
          <Bar w={150} h={7} tone={2} />
        </div>
        <div className="wh-ios-section">Today</div>
        <Collapse open={scene.booked !== 'off'}>
          <Row className="wh-ios-row wh-ios-new" data-in={scene.booked === 'in' || undefined} title="Swiggy" subtitle="Eating Out · HDFC card" meta={<span className="wh-ios-amount">−₹1,240.00</span>} />
        </Collapse>
        <Row className="wh-ios-row" title="Chai Point" subtitle="Eating Out · HDFC card" meta={<span className="wh-ios-amount">−₹180.00</span>} />
        {compact ? (
          <Row className="wh-ios-row" title={<Bar w={84} h={8} tone={3} />} subtitle={<Bar w={128} h={7} tone={2} />} meta={<Bar w={60} h={8} tone={2} />} />
        ) : (
          <Row className="wh-ios-row" title="BigBasket" subtitle="Groceries · HDFC card" meta={<span className="wh-ios-amount">−₹2,140.00</span>} />
        )}
        {compact ? null : <div className="wh-ios-section">Yesterday</div>}
        <Row className="wh-ios-row" title={<Bar w={96} h={8} tone={3} />} subtitle={<Bar w={140} h={7} tone={2} />} meta={<Bar w={64} h={8} tone={2} />} />
        <Row className="wh-ios-row" title={<Bar w={120} h={8} tone={3} />} subtitle={<Bar w={110} h={7} tone={2} />} meta={<Bar w={56} h={8} tone={2} />} />
      </div>
      {scene.banner !== 'off' && (
        <Notification
          banner
          className="wh-banner"
          icon={
            <span className="wh-messages" aria-hidden>
              <MessageCircle size={22} fill="#fff" strokeWidth={0} />
            </span>
          }
          title="HDFCBK"
          body="Spent INR 1,240 at Swiggy, HDFC card ••4904. Avl limit INR 84,310."
        />
      )}
    </Phone>
  );
}

function HeroStage({ theme }: { theme: Theme }) {
  const dark = theme === 'dark';
  return (
    <Stage
      width={984}
      height={540}
      initial={START}
      poster={POSTER}
      script={script}
      play="once"
      theme={theme}
      compact={{ below: 640, width: 350, height: 540 }}
      className="wh"
    >
      {(scene, _rect, layout) =>
        layout === 'wide' ? (
          <>
            <PlanWindow scene={scene} />
            <ActivityPhone scene={scene} width={318} dark={dark} />
          </>
        ) : (
          <>
            <ActivityPhone scene={scene} width={318} dark={dark} compact />
            <PlanCard scene={scene} />
          </>
        )
      }
    </Stage>
  );
}

/** The landing page's hero: a bank message books itself, the Plan moves, Ready to Assign stays at zero. */
export function LandingHero() {
  const theme = useSiteTheme();
  const [run, setRun] = useState(0);
  // The stage picks wide or compact from its measured width, so the static HTML holds only a box of the right height.
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => setMounted(true), []);
  return (
    <div className="wh-host">
      {mounted ? <HeroStage key={run} theme={theme} /> : <div className="wh-placeholder" />}
      <button type="button" className="wh-replay" onClick={() => setRun((n) => n + 1)}>
        <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
        Replay
      </button>
    </div>
  );
}
