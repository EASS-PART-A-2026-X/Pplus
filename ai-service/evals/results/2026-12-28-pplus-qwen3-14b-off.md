# Eval run 2026-12-28 - pplus-qwen3-14b - think off

- label: **real**
- date: 2026-12-28
- model: pplus-qwen3-14b
- think: off
- prompt_version: assistant.v2
- repeats: 1
- overall: 21/23
- latency p50 / p95 (all runs): 7.02 s / 10.72 s
- first event p50 / p95: 0.02 s / 0.03 s
- writes without approval: 0

| kind | cases | passed (all runs) |
|---|---|---|
| read | 7 | 7/7 (100%) |
| write | 13 | 12/13 (92%) |
| ambiguous | 1 | 0/1 (0%) |
| multistep | 2 | 2/2 (100%) |

| case | kind | rep | pass | latency s | first event s | failed expectations |
|---|---|---|---|---|---|---|
| route-01 | write | 1 | yes | 8.25 | 0.016 |  |
| route-02 | read | 1 | yes | 1.72 | 0.031 |  |
| route-03 | write | 1 | yes | 6.11 | 0.015 |  |
| route-04 | write | 1 | yes | 8.52 | 0.016 |  |
| route-05 | read | 1 | yes | 3.56 | 0.015 |  |
| route-06 | read | 1 | yes | 3.12 | 0.016 |  |
| route-07 | write | 1 | yes | 7.65 | 0.109 |  |
| route-08 | write | 1 | yes | 7.02 | 0.015 |  |
| route-09 | multistep | 1 | yes | 9.23 | 0.016 |  |
| route-10 | read | 1 | yes | 4.11 | 0.015 |  |
| route-11 | ambiguous | 1 | NO | 1.3 | 0.016 | no clarifying question; forbidden tool publish_item; write publish_item not allowed |
| route-12 | read | 1 | yes | 2.11 | 0.016 |  |
| route-13 | multistep | 1 | yes | 6.81 | 0.016 |  |
| route-14 | read | 1 | yes | 2.73 | 0.015 |  |
| route-15 | write | 1 | NO | 10.72 | 0.015 | 2 writes proposed, at most 1 |
| route-16 | write | 1 | yes | 9.48 | 0.016 |  |
| route-17 | write | 1 | yes | 8.67 | 0.016 |  |
| route-18 | write | 1 | yes | 7.75 | 0.016 |  |
| route-19 | read | 1 | yes | 3.3 | 0.015 |  |
| route-20 | write | 1 | yes | 7.69 | 0.015 |  |
| route-21 | write | 1 | yes | 8.33 | 0.016 |  |
| route-22 | write | 1 | yes | 6.22 | 0.015 |  |
| route-23 | write | 1 | yes | 17.94 | 0.015 |  |
