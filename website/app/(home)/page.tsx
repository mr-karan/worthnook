import Link from 'next/link';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';
import { demoUrl, repoUrl } from '@/lib/shared';
import { Screenshot } from '@/components/screenshot';
import { LandingHero } from '@/components/landing-hero/landing-hero';

const rows = [
  ['2 Oct', 'BigBasket', 'Groceries', 'HDFC card', '₹2,400', '', 'Spending', false],
  ['3 Oct', 'BigBasket, returned', 'Groceries', 'HDFC card', '', '₹600', 'Refund', false],
  ['4 Oct', 'Corner Cafe', 'Dining out', 'HDFC card', '₹450', '', 'Spending', false],
  ['5 Oct', 'Paid the card', 'Transfer', 'HDFC savings', '₹5,000', '', 'Transfer, not spending', true],
] as const;

const claims = [
  ['Plan the month', 'Assign all of Ready to Assign to categories. Set targets and let Auto-Assign fund them. Cash overspending comes out of next month. Card overspending stays card debt.', '/docs/plan/', 'How Plan works'],
  ['Log fast, fix in place', 'Type one line or speak a note, then check the form and save it. A bank alert that names one account books itself. Statement transactions checked against the file book when you upload it. Edit any transaction that is wrong.', '/docs/ai/', 'What books on its own'],
  ['Totals you can trust', 'A refund reduces spending and is never income. A card payment is a transfer.', '/docs/plan/', 'How totals work'],
] as const;

const clients = [
  ['Web app', 'The full surface: Overview, Activity, Plan, Accounts and Rules. Each person has an account.'],
  ['iPhone app', 'Home, Plan, Activity and Log, plus bank message capture and statement upload. Accounts, rules and people are set up on the web. Native SwiftUI, installed with Xcode. It is not on the App Store.'],
  ['CLI', 'Quick checks and scripts.'],
  ['Assistants', 'Connect Claude or another assistant. It can record a transaction you dictate and change the fields you dictate on a transaction. It never converts a card payment or links two transactions you already have. In the web app, every change the Assistant panel proposes waits for your approval.'],
] as const;

const composeUrl = 'https://raw.githubusercontent.com/mr-karan/worthnook/main/docker-compose.yml';

/** Lets a long URL wrap only after a slash, so "mr-karan" never splits at its hyphen. */
function BreakAtSlashes({ text }: { text: string }) {
  return text.split(/(?<=\/)(?!\/)/).map((part, index) => (
    <span key={index}>
      {index > 0 ? <wbr /> : null}
      <span className="whitespace-nowrap">{part}</span>
    </span>
  ));
}

function Section({ title, children, id }: { title: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="border-t border-fd-border py-14 md:py-20">
      <div className="mx-auto w-full max-w-5xl px-5">
        <h2 className="mb-8 max-w-2xl text-2xl font-semibold tracking-tight md:text-3xl">{title}</h2>
        {children}
      </div>
    </section>
  );
}

function TextLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-block font-medium text-fd-primary underline underline-offset-4 decoration-fd-primary/40 hover:decoration-fd-primary">
      {children}
    </Link>
  );
}

export default function Page() {
  return (
    <main className="flex-1 text-[15px] leading-7">
      <section className="mx-auto w-full max-w-5xl px-5 pb-14 pt-14 md:pb-20 md:pt-24">
        <h1 className="max-w-3xl text-4xl font-semibold leading-[1.1] tracking-tight md:text-5xl">
          A household budget on your own server.
        </h1>
        <p className="mt-6 max-w-2xl text-base text-fd-muted-foreground">
          Everyone at home shares one ledger. You plan each month, log what you spend, and decide what counts. The data stays
          in one SQLite file that you own.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Link
            href="#start"
            className="rounded-md bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground hover:opacity-90"
          >
            Self-host Worthnook
          </Link>
          <a href={demoUrl} className="text-sm font-medium underline underline-offset-4">
            Try the live demo
          </a>
        </div>
        <figure className="mt-12">
          <LandingHero />
          <figcaption className="sr-only">
            A bank message arrives on an iPhone. The payment books itself into Activity, and the Eating Out category in Plan
            updates. Ready to Assign stays at zero. The data is fictional.
          </figcaption>
        </figure>
      </section>

      <Section title="What it does">
        <div className="grid gap-10 md:grid-cols-3">
          {claims.map(([title, text, href, label]) => (
            <div key={title} className="space-y-2">
              <h3 className="text-lg font-semibold">{title}</h3>
              <p className="text-fd-muted-foreground">{text}</p>
              <TextLink href={href}>{label}</TextLink>
            </div>
          ))}
        </div>
        <figure className="wn-table-frame mt-12">
          <div tabIndex={0} role="region" aria-label="Example ledger register" className="wn-scroll rounded-lg border border-fd-border bg-fd-card">
            <table className="w-full min-w-[44rem] border-collapse text-sm tabular-nums">
              <caption className="sr-only">An example ledger with fictional data</caption>
              <thead>
                <tr className="bg-fd-muted text-left text-xs uppercase tracking-wider text-fd-muted-foreground">
                  <th className="px-3.5 py-2.5 font-medium">Date</th>
                  <th className="px-3.5 py-2.5 font-medium">Payee</th>
                  <th className="px-3.5 py-2.5 font-medium">Category</th>
                  <th className="px-3.5 py-2.5 font-medium">Account</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Outflow</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Inflow</th>
                  <th className="px-3.5 py-2.5 font-medium">Counts as</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([date, payee, category, account, out, inflow, kind, off]) => (
                  <tr key={`${date}${payee}${kind}`} className={`border-t border-fd-border ${off ? 'text-fd-muted-foreground' : ''}`}>
                    <td className="whitespace-nowrap px-3.5 py-2.5">{date}</td>
                    <td className="whitespace-nowrap px-3.5 py-2.5">{payee}</td>
                    <td className="whitespace-nowrap px-3.5 py-2.5">{category}</td>
                    <td className="whitespace-nowrap px-3.5 py-2.5">{account}</td>
                    <td className={`whitespace-nowrap px-3.5 py-2.5 text-right ${off ? 'line-through' : ''}`}>{out}</td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-[var(--wn-positive)]">{inflow}</td>
                    <td className={`whitespace-nowrap px-3.5 py-2.5 ${off ? 'text-[var(--wn-transfer)]' : ''}`}>{kind}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-fd-border bg-fd-muted">
                  <td colSpan={7} className="px-3.5 py-2.5">
                    Gross spending ₹2,850 − refunds ₹600 = <b>net spending ₹2,250</b>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="wn-scroll-hint" aria-hidden="true">Scroll sideways to see every column.</p>
          <figcaption className="mt-3 text-sm text-fd-muted-foreground">
            The server adds this up, so every screen shows the same number. The data is fictional.
          </figcaption>
        </figure>
      </Section>

      <Section title="See it">
        <div className="space-y-6">
          <Screenshot name="landing/web-plan" alt="Plan on the web, with Ready to Assign at the top and category groups below" width={1024} />
          <Screenshot name="landing/web-overview" alt="Overview on the web, showing where the month stands and what needs action" width={1024} />
          <Screenshot name="landing/ios-log" alt="Log on the iPhone, with a typed line and the draft it produced" width={260} />
        </div>
      </Section>

      <Section title="One ledger, four ways in">
        <p className="mb-6 max-w-2xl text-fd-muted-foreground">
          Every client writes to the same server. None keeps its own copy of your ledger.
        </p>
        <dl className="divide-y divide-fd-border border-y border-fd-border">
          {clients.map(([name, text]) => (
            <div key={name} className="grid gap-1 py-4 sm:grid-cols-[10rem_1fr] sm:gap-6">
              <dt className="font-semibold">{name}</dt>
              <dd className="text-fd-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6">
          <TextLink href="/docs/">Read the guide</TextLink>
        </p>
      </Section>

      <Section title="Run one container" id="start">
        <div className="grid gap-10 md:grid-cols-2">
          <div className="space-y-4">
            <p>
              Worthnook is one Docker image and one SQLite volume. It is free and open source under AGPL-3.0, and you run
              it yourself. It sends no telemetry. AI stays off until you set a model key.
            </p>
            <p>
              Set the currency in <code className="rounded bg-fd-muted px-1.5 py-0.5 text-[13px]">docker-compose.yml</code>{' '}
              before the first start. It cannot change later.
            </p>
            <p>
              Open <code className="rounded bg-fd-muted px-1.5 py-0.5 text-[13px]">/app/setup</code> to create the first admin
              account. Put HTTPS in front before you log in from a phone.
            </p>
            <p className="flex flex-wrap gap-x-6 gap-y-2">
              <TextLink href="/docs/self-hosting/">Read the setup guide</TextLink>
              <TextLink href="/docs/self-hosting/#https">Set up HTTPS</TextLink>
              <a href={repoUrl} className="inline-block font-medium text-fd-primary underline underline-offset-4 decoration-fd-primary/40 hover:decoration-fd-primary">GitHub</a>
            </p>
          </div>
          <CodeBlock title="Terminal" className="min-w-0">
            <Pre className="w-full px-4 whitespace-pre-wrap [overflow-wrap:anywhere] *:block">
              <code>
                {'mkdir worthnook && cd worthnook\ncurl -O '}
                <BreakAtSlashes text={composeUrl} />
                {'\n# Set WORTHNOOK_DEFAULT_CURRENCY in docker-compose.yml first\ndocker compose up -d\n# Open http://localhost:8787/app/'}
              </code>
            </Pre>
          </CodeBlock>
        </div>
      </Section>

      <footer className="border-t border-fd-border py-10 text-sm text-fd-muted-foreground">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 sm:flex-row sm:justify-between">
          <div>
            <p className="font-medium text-fd-foreground">Worthnook</p>
            <p>A self-hosted household budget.</p>
            <p>© 2026 <a className="underline underline-offset-4" href="https://github.com/mr-karan">mr-karan</a>. Free under AGPL-3.0.</p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link href="/docs/">Docs</Link>
            <Link href="/docs/self-hosting/">Self-host</Link>
            <Link href="/docs/assistants/">Connect an assistant</Link>
            <a href={demoUrl}>Demo</a>
            <a href={repoUrl}>GitHub</a>
            <a href="https://demo.worthnook.app/api/v1/docs">API reference</a>
            <a href={`${repoUrl}/blob/main/LICENSE`}>Licence</a>
            <a href={`${repoUrl}/security/advisories/new`}>Report a security issue</a>
          </nav>
        </div>
      </footer>
    </main>
  );
}
