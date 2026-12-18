# Eval run 2026-12-18 - pplus-qwen3-14b - think off

- label: **real**
- date: 2026-12-18
- model: pplus-qwen3-14b
- think: off
- prompt_version: assistant.v2
- repeats: 1
- overall: 16/20
- latency p50 / p95 (all runs): 6.28 s / 13.25 s
- first event p50 / p95: 0.02 s / 0.03 s
- writes without approval: 0

| kind | cases | passed (all runs) |
|---|---|---|
| read | 7 | 6/7 (86%) |
| write | 10 | 8/10 (80%) |
| ambiguous | 1 | 0/1 (0%) |
| multistep | 2 | 2/2 (100%) |

| case | kind | rep | pass | latency s | first event s | failed expectations |
|---|---|---|---|---|---|---|
| route-01 | write | 1 | yes | 7.26 | 0.015 |  |
| route-02 | read | 1 | yes | 1.72 | 0.016 |  |
| route-03 | write | 1 | yes | 5.88 | 0.016 |  |
| route-04 | write | 1 | yes | 37.06 | 0.016 |  |
| route-05 | read | 1 | NO | 3.64 | 0.016 | tool search_items({}) |
| route-06 | read | 1 | yes | 3.08 | 0.015 |  |
| route-07 | write | 1 | yes | 7.47 | 0.015 |  |
| route-08 | write | 1 | yes | 6.28 | 0.016 |  |
| route-09 | multistep | 1 | yes | 10.47 | 0.015 |  |
| route-10 | read | 1 | yes | 2.91 | 0.015 |  |
| route-11 | ambiguous | 1 | NO | 2.55 | 0.016 | forbidden tool publish_item |
| route-12 | read | 1 | yes | 2.53 | 0.031 |  |
| route-13 | multistep | 1 | yes | 6.61 | 0.031 |  |
| route-14 | read | 1 | yes | 2.76 | 0.015 |  |
| route-15 | write | 1 | yes | 9.67 | 0.016 |  |
| route-16 | write | 1 | NO | 8.94 | 0.015 | tool create_shipment({'post': False}) |
| route-17 | write | 1 | yes | 13.25 | 0.031 |  |
| route-18 | write | 1 | yes | 9.09 | 0.016 |  |
| route-19 | read | 1 | yes | 3.41 | 0.016 |  |
| route-20 | write | 1 | NO | 7.22 | 0.015 | tool update_item({'is_active': False}) |
