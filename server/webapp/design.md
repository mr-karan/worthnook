# Design system

One system for the web client and the iPhone app. Tokens come from
`src/index.css`; the iPhone reads them from `Tokens.swift`, which
`just ios-tokens` generates. Neither client picks a colour by hand.

A calm, professional tool. Hierarchy comes from type size, weight, space and
rule lines. Colour shows status only.

## Type

| Role | Web | iPhone (`DesignTypography`) |
| --- | --- | --- |
| Summary figure | `figure` utility: light, -0.035em, tabular | `MoneyFigure`: light, -0.03em, tabular, 44 pt (34 pt in a pinned header) |
| Minor digits of a summary figure | half size, muted | half size, `mutedForeground` |
| Eyebrow label | `eyebrow`: xs, 600, 0.07em, uppercase, muted | `Eyebrow`: caption semibold, uppercase, muted |
| Section header | sm/base semibold | `sectionHeader`: subheadline semibold |
| Row title | sm medium | `rowTitle`: callout medium |
| Row subtitle | sm, muted | `rowSubtitle`: footnote, muted |
| Row figure | sm semibold, tabular | `rowAmount`: callout medium, tabular |
| Body | sm | `bodyCopy`: callout |

Every iPhone role is a system text style, so Dynamic Type scales it. A
summary figure uses `@ScaledMetric`. Big light figures belong on summary
screens only: Home, Plan's Ready to Assign, Spending. A single
transaction's header uses the smaller header size. A list never uses one.

## Space

- Grid: 4 pt (Tailwind's `spacing` unit is the same 4 px).
- Gutter: 20 pt from the screen edge on the iPhone. Rows, section headers and
  summary blocks all start on the gutter.
- Between blocks on a summary screen: 24 pt. Inside a block: 12 pt.
- A list row is at least 52 pt tall, with 4 pt above and below, with or
  without a subtitle. Data that arrives never changes a row's height.

## Row anatomy

One row has one primary figure.

- Leading: title (`rowTitle`, foreground). An optional subtitle under it
  (`rowSubtitle`, always muted). In a list the subtitle is one line; on a
  summary screen it may wrap, because it explains the figure.
- Trailing: the figure. A plain figure is foreground. A figure that states
  status is a `StatusPill` (web: `AvailablePill` badge).
- Subtitles never carry colour. The pill is the only coloured element in a row.

## Colour

Colour means status, and nothing else.

| Tone | Meaning | Fill (pill) | Ink (text or mark without a fill) |
| --- | --- | --- | --- |
| On track | target met, covered | `money-in-soft` | `positive` |
| Behind | needs money, card overspending, short | `warning-soft` | `warning` |
| Over | overspent, overdue, over-assigned | `money-out-soft` | `destructive` |
| Neutral | empty, not in plan | `muted` | `muted-foreground` |

- A pill keeps its text in `foreground`; the fill carries the status.
- A status word always goes with the colour, so colour is never the only signal.
- Income shows as `+` and `positive`. Spending and neutral figures stay
  `foreground`.
- Category hues (`cat-1` to `cat-8`) are for charts only.
- No gradients, glows, or tinted tiles.

## Meaning before figures

A figure with no words around it means nothing to a person. These rules
decide what a screen shows and in which order.

- A summary screen answers questions in the order a person asks them. Home:
  am I OK this month, what needs me, where did the money go, what did I
  spend, then the big picture. iPhone: `HomeScreen`; web: the Overview.
- Each block on a summary screen starts with an `Eyebrow` and one muted line
  that says why the block matters ("Fix these before they cost you.").
  iPhone: `SummarySection`.
- A term of art (runway, net position, age of money) never stands alone: its
  row carries a subtitle that says what it measures. Such figures go last,
  under "Big picture".
- A row that asks for no decision collapses. A category with nothing left
  joins one quiet line ("Nothing left: Rent and Home Loan EMI.") instead of a
  "0 left" pill. An empty attention list is one line: "Nothing needs you now."
- A column of unlabelled pills gets one caption above it ("Left to spend").
- A detail screen leads with what a person checks: who, how much, when, which
  account and category, each editable where it stands. Notes and tags
  follow. Where the row came from goes last, under "Source", in a sentence
  ("From your HDFC Card statement", "Added Sat 18 Oct"); raw references and
  the bank's text stay folded until asked for.
- A transfer leg names the other account ("Transfer to HDFC Savings"), never
  "Unknown payee".
- Dates read as people say them ("Today", "Wed 14 Oct", "Oct 1 – 23 so
  far"), never `2026-10-14`.
- Every scrolling screen ends with its last row clear of the floating Log
  bar.

## Section headers

- In a scrolling list a section header pins, and it is opaque: it paints
  `background` edge to edge and draws a hairline under it, so a row that
  scrolls under it never shows through. iPhone: `ListSectionHeader`.
- Title on the left in `sectionHeader`; an optional figure on the right in
  `secondaryFigure`, muted.
- On a summary screen a block starts with an `Eyebrow`, not a header.

## Chips and filters

- A chip is a capsule with `footnote` medium text.
- Unselected: `border` outline, muted text. Selected: `muted` fill, foreground
  text. Selection changes only the fill and the text colour, never the weight
  or the padding, so a chip never changes width.
- A count goes in the chip's words: "1 overspent", "0 need money", the same on
  both clients.
- Applying a filter replaces the list at once, from the top. It does not
  animate rows in or out.

## Motion

- Data that arrives never animates: no `withAnimation` around a load, no
  staggered fade-in, no bars that grow from zero. A reload must look like
  nothing happened when nothing changed.
- Placeholders keep the size of what replaces them, so content below never
  moves when a block finishes loading.
- Only a direct action may animate, and briefly: an explicit `withAnimation`
  of at most 0.2 s, a fade under Reduce Motion.
- Navigation uses the system push and sheet. No zoom transitions from list rows.
- Tabular digits everywhere a figure can change, so a new value keeps its width.
