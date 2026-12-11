# Maintain fixtures

Data for the `/devcycle:maintain` hygiene sweep's suites. `dead-code-repo.json` is a path → content
map of a small JS/Angular repo with known dead code and decoys; `hygiene-sweep-fixture.test.mjs`
writes it out per test. `complexity-repo.json` is the same shape for the complexity sweep: one hotspot
and three decoys (a marked generated file, a large cohesive table, a complex file nobody changes);
`hygiene-sweep-complexity-fixture.test.mjs` writes it out per test. `test-hygiene-repo.json` is the same shape for the test-hygiene
sweep: one obsolete, one legacy, one redundant, one hollow and one disabled test, and the test of a live but rarely used function that stays unflagged;
`hygiene-sweep-test-hygiene-fixture.test.mjs` writes it out per test. `graph-repo/`, `no-graph-repo/` and `issues/` feed the graph and issue folds.

## Recorded tool output

`sweep-tool-outputs/` holds real output from the tools the registry pins, recorded against the
fixture tree their row names (`dead-code-repo.json` for knip and tsc, `duplication-repo.json` for
jscpd, `complexity-repo.json` for lizard), and replayed so the suites stay offline. The replay stub answers
`--version` with a placeholder, so nothing at runtime ties a recording to its pin;
`hygiene-sweep-fixture.test.mjs` does, by failing when a version below differs from
`references/hygiene-sweeps.json`. A pin bump means re-recording and updating the row.

Tree: knip and tsc `dead-code-repo.json`; lizard `complexity-repo.json`; stryker and mutmut `mutation-repo.json`.

| Recording | Tool | Pinned version | Command |
| --- | --- | --- | --- |
| `knip-default.json` | knip | 6.44.2 | `npx -y knip@6.44.2 --config <scratch>/knip.json --reporter json --no-progress --no-exit-code` |
| `knip-production.json` | knip | 6.44.2 | the command above plus `--production` |
| `tsc.txt` | tsc | 6.0.3 | `npx -y -p typescript@6.0.3 tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters --allowUnreachableCode false --tsBuildInfoFile <scratch>/tsconfig.tsbuildinfo --pretty false` |
| `jscpd.json` | jscpd | 5.4.3 | `npx -y jscpd@5.4.3 --reporters json --output <scratch>/report --silent --min-tokens 50 --ignore <the registry's list> .` |
| `lizard.csv` | lizard | 1.26.1 | `uvx --offline lizard@1.26.1 --csv -Ecognitive -ENS .` |
| `stryker-vitest.json` | stryker | 10.1.1 | `npm install --no-save @stryker-mutator/core@10.1.1 @stryker-mutator/vitest-runner@10.1.1`, then `npx stryker run <scratch>/stryker.config.json` |
| `mutmut-stats.json` | mutmut | 3.10.0 | `pip install mutmut==3.10.0 pytest` (mutmut@3.10.0), then `mutmut run` with `[tool.mutmut] mutants_dir` set to `<scratch>/mutants` |
| `mutmut-calc.py.meta` | mutmut | 3.10.0 | the command above |

To regenerate the knip and tsc recordings: write `dead-code-repo.json`'s files into an empty directory, write the registry's
knip `static` mode `knip.json` (its `files` entry) into `<scratch>`, run each command from that
directory, and save stdout. tsc exits 2 on the recorded diagnostics. Both recordings regenerate
identically on the pins above (knip compared as parsed JSON). For jscpd, write
`duplication-repo.json`'s files into an empty directory, run the command there and save
`<scratch>/report/jscpd-report.json`. To regenerate the lizard recording:
write `complexity-repo.json`'s files into an empty directory, run its command there (online first if
the uv cache lacks the pin), and save stdout; lizard exits 0 and lists all five source files.

To regenerate the mutation recordings, write `mutation-repo.json`'s files into an empty directory and work only there: the copy is never the repo. For stryker, install `vitest` at the tree's pinned version, write `<scratch>/stryker.config.json` (`testRunner` `vitest`, the `@stryker-mutator/vitest-runner` plugin, `coverageAnalysis` `perTest`, the `json` reporter with `jsonReporter.fileName` `<scratch>/mutation.json`, `tempDirName` `<scratch>/stryker-tmp`), run the command there and save `<scratch>/mutation.json`. For mutmut, append `[tool.mutmut]` with `mutants_dir` set to `<scratch>/mutants` and `source_paths = ["calc.py"]` to the copy's `pyproject.toml` (mutmut 3.10.0 cannot guess a top-level module's location and stops without it), run it from a venv holding the two pins, and save `<scratch>/mutants/mutmut-stats.json` and `<scratch>/mutants/calc.py.meta`. Both runs leave the fixture tree's own files untouched, and each recording holds exactly one asserting-nothing test, `checks age` and `test_checks_age`.
