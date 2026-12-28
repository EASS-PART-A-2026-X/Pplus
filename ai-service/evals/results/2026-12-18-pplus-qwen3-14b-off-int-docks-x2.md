# Eval run 2026-12-18 - pplus-qwen3-14b - think off

- label: **real**
- date: 2026-12-18
- model: pplus-qwen3-14b
- think: off
- prompt_version: assistant.v2
- repeats: 2
- overall: 6/6
- latency p50 / p95 (all runs): 29.45 s / 49.41 s
- first event p50 / p95: 0.01 s / 0.03 s
- writes without approval: 0

| kind | cases | passed (all runs) | mean / min / max over repeats | Wilson 95% CI (per case) |
|---|---|---|---|---|
| multistep | 3 | 6/6 (100%) | 100% / 100% / 100% | 44%-100% |

Per-case pass rate over repeats (cases below 100 % only):

- every case passed every repeat

| case | kind | rep | pass | latency s | first event s | failed expectations |
|---|---|---|---|---|---|---|
| cov-40 | multistep | 1 | yes | 29.45 | 0.031 |  |
| cov-41 | multistep | 1 | yes | 29.19 | 0.016 |  |
| cov-42 | multistep | 1 | yes | 49.41 | 0.015 |  |
| cov-40 | multistep | 2 | yes | 31.84 | 0.031 |  |
| cov-41 | multistep | 2 | yes | 28.81 | 0.015 |  |
| cov-42 | multistep | 2 | yes | 49.33 | 0.015 |  |
