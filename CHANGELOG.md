# Changelog

All notable changes to usagemeter are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `/usagemeter bench` measures cached and cold scans plus hub limit updates,
  tolerates accounts that error or come back empty, and saves timing metadata
  without account or quota data. Its `warmupMs` value records the first limits
  update outside the median and p90. `/usagemeter version` prints the loaded plugin version
  and Git SHA, or `unknown` when Git metadata is unavailable.
- The Limits tab restarts a stopped local CLIProxyAPI hub before reading: when
  the hub URL is loopback and the connection is refused, the helper starts
  `~/.local/bin/cli-proxy-api` (or `USAGEMETER_HUB_BIN`) with
  `~/.cli-proxy-api/config.yaml` and reads once it answers. Disable with
  `hubAutostart: false` in `/plugin configure usagemeter`.

### Fixed

- Avoid rereading unchanged OpenCode and Antigravity databases on every scan.
  OpenCode's cached rows preserve deduplication as the 90-day window moves;
  Antigravity caches each database before reconciling aliases across files.
- Show Claude's native session limits when hub accounts have no usable windows,
  while keeping hub errors visible.
- `/usagemeter bench` keeps measuring when some hub accounts error or come
  back empty: the limits phase now fails only when the hub does not answer or
  when no account returns windows. Every limits round records only the
  `ok`/`failed` account counts, and the report and summary warn when the
  counts change between rounds. A missing OpenCode Go key or plan no longer
  aborts the run, an OpenCode Go plan alone without hub accounts is measured,
  and short hub keys no longer corrupt the error text.

## [0.2.0] - 2026-10-05

First public release.

### Added

- Antigravity plan limits from a CLIProxyAPI hub: session (5-hour) and weekly
  windows for Gemini and for Claude + GPT models.
- `USAGEMETER_HOME` to read agent history from another home directory, such as a
  Windows profile seen from WSL.
- A clear message when Node.js is missing or older than 22.5.
- CI that type-checks, runs both test suites, validates the plugin and checks
  that the bundled helper matches its source.

### Changed

- The past-24-hours range totals exactly the last 24 hours, drawn in hourly
  buckets.
- The summary column aligns its values, and the chart beside it takes the
  same height.
- Plan limits are read again every time the pane opens.
- Narrow panes use shorter labels so rows fit.

### Removed

- The selectable day (`h`/`l`) in the Cost and Tokens tabs. Group the
  breakdown by day with `g` instead.

### Fixed

- Response bodies from the hub or a provider can no longer appear in an error
  message, the pane, or a saved snapshot.
- Merged chart columns (30 and 90 days on narrow panes) are scaled to their
  merged totals.
- Pressing `u` during a running scan schedules another scan instead of being
  ignored.

## 0.1.0 - 2026-10-05

### Added

- `/usagemeter` pane with Cost, Tokens and Limits tabs over 24 hours, 7, 30 and 90
  days, a stacked daily chart, totals, cost by type and speed, and a breakdown
  by model, provider or day.
- Local history for Claude Code, Codex, OpenCode and Antigravity, parsed and
  priced with code vendored from T3 Code.
- Plan limits for Codex and Claude accounts in a CLIProxyAPI hub, OpenCode Go,
  and the current Claude session.

[Unreleased]: https://github.com/Elesiann/usagemeter/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Elesiann/usagemeter/releases/tag/v0.2.0
