# Parser evaluation: decisions

Decision models on OpenRouter's `/api/alpha/decisions`, raw probabilities before review thresholds, code hash `c59431be968060b6`. The default model's thresholds (p >= 0.4, margin >= 0.1) come from this run: the highest floor that cost no accuracy for `perplexity/pplx-decider-v1.1-27b-20261006`. Synthetic corpus only. Regenerate with `bun run eval -- --report decisions` and `EVAL_MODELS=decisions:<model>,...`. Measured while the demo seed still had a "Refund" category in the Income group; it has since been removed. A re-check of `anthropic/claude-haiku-5.5` without it scored the same (payee 60/60, statement rows 42/42, no confident wrong answers).

## Statement row categorisation (42 cases)

| Metric | `decisions:openai/gpt-6-luna-decisions-20261006` | `decisions:typesafe/jev-1.14-20261014` | `decisions:microsoft/microsoft-decision-1-20261009` | `decisions:liquid/d1-ultra-20261015` | `decisions:upstage/solar-decide-flash-20261008` | `decisions:perplexity/pplx-decider-v1.1-27b-20261006` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| category | 95.2% (40/42) | 90.5% (38/42) | 71.4% (30/42) | 40.5% (17/42) | 31.0% (13/42) | 92.9% (39/42) |
| all fields right | 95.2% (40/42) | 90.5% (38/42) | 71.4% (30/42) | 40.5% (17/42) | 31.0% (13/42) | 92.9% (39/42) |
| wrong at confidence >= 0.9 | 0.0% (0/42; 21 confident) | 0.0% (0/42; 18 confident) | 11.9% (5/42; 27 confident) | 0.0% (0/42; 2 confident) | 23.8% (10/42; 17 confident) | 0.0% (0/42; 30 confident) |
| decode failures / timeouts | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| latency p50 / p95 | 327 / 575 ms | 449 / 521 ms | 545 / 607 ms | 599 / 714 ms | 1050 / 1235 ms | 595 / 798 ms |
| Decisions calls / chat calls | 42 / 0 | 42 / 0 | 42 / 0 | 42 / 0 | 42 / 0 | 42 / 0 |
| cost per 1,000 cases | $0.105 | $0.061 | $0.041 | $0.040 | $0.065 | $0.022 |
| tokens per case (in / out) | 1046 / 0 | 1452 / 201 | 973 / 1 | 962 / 0 | 1292 / 5 | 1082 / 1 |
| calibration [0, 0.5) | 33.3% (1/3) | 0.0% (0/2) | n/a (0/0) | 28.1% (9/32) | 100.0% (1/1) | 50.0% (1/2) |
| calibration [0.5, 0.7) | 100.0% (8/8) | 87.5% (7/8) | 33.3% (1/3) | 33.3% (1/3) | 44.4% (4/9) | 66.7% (2/3) |
| calibration [0.7, 0.9) | 100.0% (10/10) | 92.9% (13/14) | 58.3% (7/12) | 100.0% (5/5) | 6.7% (1/15) | 85.7% (6/7) |
| calibration [0.9, 1] | 100.0% (21/21) | 100.0% (18/18) | 81.5% (22/27) | 100.0% (2/2) | 41.2% (7/17) | 100.0% (30/30) |

<details><summary>decisions:openai/gpt-6-luna-decisions-20261006: 2 cases with a miss</summary>

- `stmt-hdfc-ach-icici-pru`: category
- `stmt-axis-cc-igst`: category

</details>

<details><summary>decisions:typesafe/jev-1.14-20261014: 4 cases with a miss</summary>

- `stmt-hdfc-ach-icici-pru`: category
- `stmt-hdfc-interest`: category
- `stmt-sbi-upi-metro`: category
- `stmt-axis-cc-igst`: category

</details>

<details><summary>decisions:microsoft/microsoft-decision-1-20261009: 12 cases with a miss</summary>

- `stmt-hdfc-upi-swiggy`: category
- `stmt-hdfc-ach-icici-pru`: category
- `stmt-hdfc-interest`: category
- `stmt-icici-upi-zomato`: category
- `stmt-sbi-upi-iocl`: category
- `stmt-sbi-upi-metro`: category
- `stmt-sbi-upi-cult`: category
- `stmt-axis-cc-payu-swiggy`: category
- `stmt-axis-cc-raz-zomato`: category
- `stmt-axis-cc-paytm-irctc`: category
- `stmt-axis-cc-fuel-waiver`: category
- `stmt-axis-cc-igst`: category

</details>

<details><summary>decisions:liquid/d1-ultra-20261015: 25 cases with a miss</summary>

- `stmt-hdfc-upi-instamart`: category
- `stmt-hdfc-ach-icici-pru`: category
- `stmt-hdfc-upi-zepto`: category
- `stmt-hdfc-billdesk-bescom`: category
- `stmt-hdfc-interest`: category
- `stmt-icici-upi-rapido`: category
- `stmt-icici-bpay-airtel`: category
- `stmt-icici-imps-mmt-refund`: category
- `stmt-icici-ach-ergo`: category
- `stmt-icici-card-fee`: category
- `stmt-sbi-upi-apollo`: category
- `stmt-sbi-upi-iocl`: category
- `stmt-sbi-upi-metro`: category
- `stmt-sbi-atm-amc`: category
- `stmt-sbi-upi-cult`: category
- `stmt-axis-cc-netflix`: category
- `stmt-axis-cc-spotify`: category
- `stmt-axis-cc-paytm-irctc`: category
- `stmt-axis-cc-hpcl`: category
- `stmt-axis-cc-fuel-waiver`: category
- `stmt-axis-cc-myntra-refund`: category
- `stmt-axis-cc-manipal`: category
- `stmt-axis-cc-igst`: category
- `stmt-axis-cc-mmt`: category
- `stmt-axis-cc-ppsl-bms`: category

</details>

<details><summary>decisions:upstage/solar-decide-flash-20261008: 29 cases with a miss</summary>

- `stmt-hdfc-upi-swiggy`: category
- `stmt-hdfc-neft-salary`: category
- `stmt-hdfc-ach-icici-pru`: category
- `stmt-hdfc-upi-zepto`: category
- `stmt-hdfc-billdesk-bescom`: category
- `stmt-hdfc-interest`: category
- `stmt-icici-upi-zomato`: category
- `stmt-icici-upi-rapido`: category
- `stmt-icici-upi-rent`: category
- `stmt-icici-bpay-airtel`: category
- `stmt-icici-imps-mmt-refund`: category
- `stmt-icici-ach-ergo`: category
- `stmt-icici-upi-groww`: category
- `stmt-sbi-upi-apollo`: category
- `stmt-sbi-upi-iocl`: category
- `stmt-sbi-upi-metro`: category
- `stmt-sbi-atm-amc`: category
- `stmt-sbi-upi-cult`: category
- `stmt-axis-cc-spotify`: category
- `stmt-axis-cc-payu-swiggy`: category
- `stmt-axis-cc-raz-zomato`: category
- `stmt-axis-cc-paytm-irctc`: category
- `stmt-axis-cc-hpcl`: category
- `stmt-axis-cc-fuel-waiver`: category
- `stmt-axis-cc-myntra-refund`: category
- `stmt-axis-cc-manipal`: category
- `stmt-axis-cc-igst`: category
- `stmt-axis-cc-mmt`: category
- `stmt-axis-cc-ppsl-bms`: category

</details>

<details><summary>decisions:perplexity/pplx-decider-v1.1-27b-20261006: 3 cases with a miss</summary>

- `stmt-hdfc-interest`: category
- `stmt-sbi-atm-amc`: category
- `stmt-axis-cc-igst`: category

</details>

## Payee categorisation (60 cases)

| Metric | `decisions:openai/gpt-6-luna-decisions-20261006` | `decisions:typesafe/jev-1.14-20261014` | `decisions:microsoft/microsoft-decision-1-20261009` | `decisions:liquid/d1-ultra-20261015` | `decisions:upstage/solar-decide-flash-20261008` | `decisions:perplexity/pplx-decider-v1.1-27b-20261006` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| category | 96.7% (58/60) | 98.3% (59/60) | 95.0% (57/60) | 30.0% (18/60) | 40.0% (24/60) | 98.3% (59/60) |
| all fields right | 96.7% (58/60) | 98.3% (59/60) | 95.0% (57/60) | 30.0% (18/60) | 40.0% (24/60) | 98.3% (59/60) |
| wrong at confidence >= 0.9 | 1.7% (1/60; 42 confident) | 0.0% (0/60; 20 confident) | 1.7% (1/60; 46 confident) | 0.0% (0/60; 4 confident) | 8.3% (5/60; 14 confident) | 0.0% (0/60; 55 confident) |
| decode failures / timeouts | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| latency p50 / p95 | 322 / 603 ms | 454 / 522 ms | 555 / 1572 ms | 604 / 684 ms | 1059 / 1806 ms | 589 / 850 ms |
| Decisions calls / chat calls | 60 / 0 | 60 / 0 | 60 / 0 | 60 / 0 | 60 / 0 | 60 / 0 |
| cost per 1,000 cases | $0.103 | $0.060 | $0.040 | $0.040 | $0.064 | $0.021 |
| tokens per case (in / out) | 1032 / 0 | 1430 / 201 | 952 / 1 | 945 / 0 | 1271 / 5 | 1061 / 1 |
| calibration [0, 0.5) | 100.0% (2/2) | 100.0% (2/2) | 100.0% (1/1) | 18.8% (9/48) | 71.4% (5/7) | n/a (0/0) |
| calibration [0.5, 0.7) | 100.0% (5/5) | 83.3% (5/6) | 83.3% (5/6) | 50.0% (3/6) | 33.3% (5/15) | 50.0% (1/2) |
| calibration [0.7, 0.9) | 90.9% (10/11) | 100.0% (32/32) | 85.7% (6/7) | 100.0% (2/2) | 20.8% (5/24) | 100.0% (3/3) |
| calibration [0.9, 1] | 97.6% (41/42) | 100.0% (20/20) | 97.8% (45/46) | 100.0% (4/4) | 64.3% (9/14) | 100.0% (55/55) |

<details><summary>decisions:openai/gpt-6-luna-decisions-20261006: 2 cases with a miss</summary>

- `cat-ola`: category
- `cat-fnp`: category

</details>

<details><summary>decisions:typesafe/jev-1.14-20261014: 1 cases with a miss</summary>

- `cat-ola`: category

</details>

<details><summary>decisions:microsoft/microsoft-decision-1-20261009: 3 cases with a miss</summary>

- `cat-payu-swiggy`: category
- `cat-sbi-interest`: category
- `cat-swiggy-refund`: category

</details>

<details><summary>decisions:liquid/d1-ultra-20261015: 42 cases with a miss</summary>

- `cat-kirana`: category
- `cat-metro`: category
- `cat-apollo`: category
- `cat-croma`: category
- `cat-bescom`: category
- `cat-blinkit`: category
- `cat-zepto`: category
- `cat-dmart`: category
- `cat-amazon`: category
- `cat-amazon-pay-airtel`: category
- `cat-medplus`: category
- `cat-manipal`: category
- `cat-practo`: category
- `cat-indian-oil`: category
- `cat-hp-pump`: category
- `cat-shell`: category
- `cat-ola`: category
- `cat-rapido`: category
- `cat-namma-metro`: category
- `cat-fastag`: category
- `cat-irctc`: category
- `cat-makemytrip`: category
- `cat-indigo`: category
- `cat-ppsl-bookmyshow`: category
- `cat-billdesk-bescom`: category
- `cat-razorpay-cult`: category
- `cat-netflix`: category
- `cat-youtube-premium`: category
- `cat-pvr`: category
- `cat-airtel`: category
- `cat-jio`: category
- `cat-tata-power`: category
- `cat-mahanagar-gas`: category
- `cat-chai-point`: category
- `cat-cult`: category
- `cat-lic`: category
- `cat-maid`: category
- `cat-card-fee`: category
- `cat-sbi-interest`: category
- `cat-myntra-refund`: category
- `cat-indigo-refund`: category
- `cat-fnp`: category

</details>

<details><summary>decisions:upstage/solar-decide-flash-20261008: 36 cases with a miss</summary>

- `cat-croma`: category
- `cat-swiggy`: category
- `cat-zomato`: category
- `cat-zepto`: category
- `cat-amazon-pay-airtel`: category
- `cat-medplus`: category
- `cat-indian-oil`: category
- `cat-hp-pump`: category
- `cat-shell`: category
- `cat-ola`: category
- `cat-rapido`: category
- `cat-namma-metro`: category
- `cat-fastag`: category
- `cat-irctc`: category
- `cat-makemytrip`: category
- `cat-indigo`: category
- `cat-ppsl-bookmyshow`: category
- `cat-billdesk-bescom`: category
- `cat-razorpay-cult`: category
- `cat-payu-swiggy`: category
- `cat-netflix`: category
- `cat-pvr`: category
- `cat-airtel`: category
- `cat-jio`: category
- `cat-tata-power`: category
- `cat-mahanagar-gas`: category
- `cat-third-wave`: category
- `cat-chai-point`: category
- `cat-cult`: category
- `cat-lic`: category
- `cat-groww-sip`: category
- `cat-sbi-interest`: category
- `cat-swiggy-refund`: category
- `cat-myntra-refund`: category
- `cat-indigo-refund`: category
- `cat-fnp`: category

</details>

<details><summary>decisions:perplexity/pplx-decider-v1.1-27b-20261006: 1 cases with a miss</summary>

- `cat-sbi-interest`: category

</details>

## Review thresholds (payee and statement-row categorisation)

A suggestion is shown only when its probability (decision models) or self-reported confidence (chat models) reaches the minimum and, for decision models, it leads the runner-up by the margin. Each cell: the most accurate thresholds whose wrong suggestions stay within the budget. Accuracy counts a blank as right where no category was expected.

| Model | Budget | Min p | Min margin | Accuracy | Wrong shown | Coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `decisions:openai/gpt-6-luna-decisions-20261006` | 2.0% | 0.00 | 0.00 | 96.1% | 1.0% | 95.3% |
| `decisions:openai/gpt-6-luna-decisions-20261006` | 5.0% | 0.00 | 0.00 | 96.1% | 1.0% | 95.3% |
| `decisions:typesafe/jev-1.14-20261014` | 2.0% | 0.00 | 0.00 | 95.1% | 0.0% | 94.2% |
| `decisions:typesafe/jev-1.14-20261014` | 5.0% | 0.00 | 0.00 | 95.1% | 0.0% | 94.2% |
| `decisions:microsoft/microsoft-decision-1-20261009` | 2.0% | 0.00 | 0.00 | 85.3% | 1.0% | 82.6% |
| `decisions:microsoft/microsoft-decision-1-20261009` | 5.0% | 0.00 | 0.00 | 85.3% | 1.0% | 82.6% |
| `decisions:liquid/d1-ultra-20261015` | 2.0% | 0.00 | 0.40 | 19.6% | 1.0% | 4.7% |
| `decisions:liquid/d1-ultra-20261015` | 5.0% | 0.00 | 0.15 | 20.6% | 4.9% | 5.8% |
| `decisions:upstage/solar-decide-flash-20261008` | 2.0% | 0.00 | 0.00 | 36.3% | 2.0% | 24.4% |
| `decisions:upstage/solar-decide-flash-20261008` | 5.0% | 0.00 | 0.00 | 36.3% | 2.0% | 24.4% |
| `decisions:perplexity/pplx-decider-v1.1-27b-20261006` | 2.0% | 0.00 | 0.00 | 96.1% | 1.0% | 95.3% |
| `decisions:perplexity/pplx-decider-v1.1-27b-20261006` | 5.0% | 0.00 | 0.00 | 96.1% | 1.0% | 95.3% |
