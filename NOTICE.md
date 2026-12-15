NOTICE

The following skills in skills/ are derived from mattpocock/skills
(https://github.com/mattpocock/skills), Copyright (c) Matt Pocock,
licensed under the MIT License:

  - grilling
  - domain-modeling
  - tdd
  - diagnosing-bugs
  - code-review
  - teach

The personal Pi UI includes modified MIT-licensed source from:

  - Pi Atelier 0.22.0 (https://github.com/michaelmjhhhh/pi-atelier)
    Source: pi/extensions/ui/atelier/; license: pi/extensions/ui/atelier/LICENSE
  - Pi Zentui 0.32.0 (https://github.com/lmilojevicc/pi-zentui)
    Selected editor/message renderer source: pi/extensions/ui/editor/
    License: pi/extensions/ui/editor/LICENSE
  - pi-pretty-tui 0.3.7 (https://github.com/ykn0309/pi-pretty-tui), Copyright (c) 2026 Kainan Yang
    Adapted transcript folding/diff/nested-tools source: pi/extensions/ui/transcript/ and pi/extensions/ui/transcript.ts
    License: pi/extensions/ui/transcript/LICENSE

Original copyright notices are retained in those license files.

`context-mode/` builds a **fork of context-mode** (https://github.com/mksglu/context-mode),
licence text at `context-mode/LICENSE-context-mode` (Elastic License 2.0). The built
artifact (which keeps the upstream licence inside it) is **not** committed: it is
published as a GitHub release asset and installed from there, because it is compiled
output rather than reviewable source:

```bash
curl -fsSL https://github.com/brilliantrough/agent-skills/releases/latest/download/pi-context-mode-vendor.tar.gz \
  | tar -xz -C ~/.pi/agent/vendor/context-mode && pi install ~/.pi/agent/vendor/context-mode
```

The fork renames the eleven upstream tools to `ctxm_*`; the upstream names would
collide with `pi-magic-context`'s `ctx_search`, which makes Pi exit on startup.
Reproduce or update the artifacts with `bash context-mode/setup.sh --publish`.

The OpenCode configuration migration bundle uses the official normalizer from
`@opencode/core` 2.2.3 and its dependencies, plus `jsonc-parser` 3.3.1.
Source: https://github.com/anomalyco/opencode. The release includes dependency
license texts under `config-licenses/`.
`skills/ppt/nju-ppt/assets/nju-academic-ginkgo/` contains user-supplied Nanjing
University artwork and derived layouts; its provider confirmed public distribution
on 2026-10-29. The blue template derives from a separate presentation whose
provider requested publication here through a pull request. The repository MIT license grants no rights to the
marks or source images and this project is not university-endorsed. See
`skills/ppt/nju-ppt/ASSETS-NOTICE.md` for sources and boundaries.
The external `hugohe3/ppt-master` engine is installed separately, not vendored here;
its license and attribution requirements remain applicable.

The external `chuspeeism/dashi-ppt-skill` HTML presentation engine is also installed
separately, pinned to commit `21dc7e5fc8c3a0d7f6a94948153dd1ee954f4e64`
(Dashi 0.4.14). Its root LICENSE is GNU AGPL v3. Dashi source is not vendored in
this repository; its license obligations still apply to the locally adapted runtime
and any generated artifacts containing its code. The repository MIT license does
not relicense those components.

Research evidence guidance in `skills/research/exp-*` and the version-aware
research memory rule in `skills/base/save-mem` were informed by Light-Science
(https://github.com/Light0305/Light-Science, commit
`6597430ad09d8f7c3518ec4cb08829be2b417e18`) and rewritten for this suite.
No upstream scripts, templates or galleries are vendored here.
The optional `literature-search` and `light-chart` skills are installed separately
from that source. Light-Science is not uniformly MIT: Chart includes
figures4papers material under CC BY-NC 4.0 and other separately licensed resources.
Consult the installed third-party notices and licenses before commercial use or
redistribution; this repository does not relicense those components.

All other files are original works of brilliantrough.
