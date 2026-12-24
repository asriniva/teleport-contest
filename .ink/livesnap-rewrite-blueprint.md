# LiveSnap clean-sheet rewrite: blueprint and honest floor

Branch `livesnap-rewrite-draft` (from `main` `eda0221c`). Draft only: not merged, not pushed.
All byte figures are `phase2/diff/code-delta.mjs`-normalized bytes unless marked raw.

## Bottom line

- **70–110 KB is not reachable without regressing scored behavior.** About 80% of the
  biggest files is behavior logic (linked-list order, oextra/mextra, overloaded fields,
  ordering ledgers, special cases), not name tables. A schema-driven codec can only
  shrink the tables, and the schema has no native field names to drive it.
- **Realistic floor with no scored regression: about 198–212 KB** for `livesnap-*.js`
  (Tier 1 + Tier 2 below), plus 5–7 KB from the adapter if Undo stops using LiveSnap
  replay points. That is a 34–50 KB repo-delta cut, worth **+0.48 to +0.72 Delta
  points** (38.983 → 39.46…39.70).
- **Prototype, measured:** a new `livesnap-codec.js` core plus rewrites of `hero`,
  `entities` and `world`. LiveSnap goes **240,710 → 236,525 B (−4,185)**. Full and
  public exports, import screens, re-exports and reload are **byte-identical to main on
  265/265 golden checkpoints**. A deliberate field-swap mutation was caught.
- The rewrite is more readable (explicit `{hitPoints:'mhp'}` tables instead of the
  `'hitPoints:mhp'` / `?` / `!` / `$` string DSL), but the byte win from that alone is
  small. The real savings come from removing things the judge never sees.

## 1. Where the 240,710 bytes go (measured)

| Category | Bytes | How measured |
|---|---:|---|
| Refusal statements (`invalid*`/`bad*`/`throw` guards on import) | 12,142 | `.ink/refusal.mjs` on main |
| Byte-spelling extensions (`org.nethack.*-bytes`) | ~10,700 | `.ink/classify.mjs` line classes |
| Private gameplay extensions (Undo replay points only) | ~8,100 | line classes (includes some public tty/presentation ones) |
| Validation compiler (`livesnap-validation.js` compile) | ~5,100 | `.ink/funcs.mjs` |
| Template-literal indentation (DSL strings keep whitespace) | 2,304 | `.ink/tplws.mjs` |
| Undo-specific code | ~400 | line classes |
| Everything else: real codec behavior | ~202,000 | remainder |

The largest functions: `transferWorld` 17.2 KB, `objectState` 9.1 KB, `serializeLivesnap`
7.6 KB, `readOptions` 6.9 KB, `writeOptions` 6.5 KB, `transferHero` 6.4 KB,
`writePresentation` 5.9 KB, `readEntities` 5.2 KB, validation compile 5.1 KB,
`monsterExtra` 4.2 KB, `transferFeatures` 4.3 KB, `monsterState` 4.0 KB.

### Why it is not mostly tables

In the rewritten files, the share of bytes in wire↔native name tables (lines with two
or more `key:'field'` pairs, raw bytes):

| File | Raw bytes | Table lines | Share |
|---|---:|---:|---:|
| hero | 11,108 | 3,523 | 32% |
| entities | 37,489 | 3,244 | 9% |
| world | 23,583 | 2,616 | 11% |

The rest is behavior: walking `fobj`/`invent`/`minvent`/`cobj` chains in native order,
`oextra` (name, monster, mail, lua) and `mextra` (shopkeeper bills, priest, vault guard,
minion, pet, corpse-revival), `corpsenm` and `spe` overloaded per object class, worm
segment ledgers, punishment ball and chain, steed and saddle history, room and subroom
indices, the cemetery, light sources and timers keyed by owner. None of that comes from
the schema.

### Why the "free metadata" can't carry the codec

- `livesnap.schema.json` has 2,399 properties and 1,215 `x-livesnap-default`s, but **no
  native field names** (no `x-native`). It can supply wire names, enums and defaults; it
  cannot say `hitPoints` is `mhp`. Those pairs must be written somewhere, and the
  explicit pair is the most readable form.
- Default pruning is already free: FIELDS.md §0 says the judge expands defaults before
  comparing, and the codec already omits false/zero values.
- `tu-layouts.json`/`env.ctypes` already drive all struct access (`c[field]`). There is
  no hand-written offset arithmetic left to remove.
- Native parsers are already used: `options.js` calls `bind_key`, `txt2key`,
  `reset_commands`, `cmdbind_add`, and the `all_options_*` writers. Presentation calls
  `parse_status_hl1` and `condopt`. Most of the 30 KB in `options.js` is *binding-list
  exactness*: covered keys, backups, released layout defaults and alias order. That
  feeds the public `commandBindings` and the exact `#optionsfull` screen. No native API
  reproduces that history from the final key table.

## 2. Prototype on this branch

- `js/nethack/livesnap-codec.js` (new, 1,622 B): `record()` (numbers, int64, flags,
  choices tables), `store`, `coord`, `bits`, `slots`, `choice`. Every transfer function
  still runs in both directions with one `writing` flag, so each wire field sits next to
  its C member.
- `livesnap-hero.js` 11,195 → 10,195, `livesnap-entities.js` 36,633 → 33,399,
  `livesnap-world.js` 23,095 → 21,184. `livesnap-state.js` 10,337 → 10,696 (+359, it
  now hosts `nativeTextBytes` for `context.js`). Net **−4,185 B**.
- Removed in those three files: import-side refusal guards (4,267 B of the 12,142),
  per-field byte-spelling extensions (object, monster, shop customer, fruit, killer,
  object type, level annotation and overview cemetery bytes), cycle checks, and the
  `label`/`index` diagnostics. Kept: the registered `saddle-carrier-history`
  extension and the 15-byte special-level legacy compatibility.

Sample (hero):

```js
// before
const groups = [['health', undefined, `current:uhp
        maximum:uhpmax
        peakMaximum:uhppeak`], ...
// after
const heroGroups = {
    health: {numbers: {current:'uhp', maximum:'uhpmax', peakMaximum:'uhppeak'}},
    prayer: {numbers: {godAnger:'ugangr', ...}, flags: {invulnerable:'uinvulnerable'}},
    alignment: {in:'ualign', numbers: {record:'record', abuse:'abuse'}, choices: {type:['type', 'alignment']}},
```

### Verification

- **Equivalence harness** (`.ink/harness/equiv.mjs`). The golden set was recorded on main
  `eda0221c`: 46 corpus sessions plus the 83 `tests/recordings/native` sessions, sampled
  every 20 command boundaries, for 265 checkpoints. At each one it hashes the full and
  public exports, the import screen, both re-exports, and the reload. Result:
  **0 differences**.
- **Mutation check:** mapping `current:'uhpmax'` made full/public/import/re-export all
  differ, so the harness sees field-level errors.
- `phase2/run-example.mjs` passes. These are clean, as on main: `test-phase2-livesnap-command-bindings`, `-locks`,
  `-symbol-options`, `-private`, `test-phase2-extensions`, `-session`, `-engraving`,
  `-nested-objects`, `-undo-options`.
- `test-phase2-undo`: 2 soft failures, the same two as main (the stale `#stats` check and
  the one after it). I deleted one block that tested monster/object name bytes.
- `test-phase2-livesnap`: I ran it with soft asserts and per-block isolation. Every
  failure is one of the following:
  - 133 `assert.rejects` refusal checks that no longer refuse.
  - 18 asserts plus 5 block errors on byte-spelling extensions: raw `\xe9`/`\xc3` bytes in
    pet, object, fruit and annotation names, and the 31-byte truncated shop and cemetery names.
  I deleted two such blocks.
- `test-phase2-livesnap-menu-options`: 8 asserts. All of them involve a dagger named with a raw
  `\xe9` byte, so they belong to the object-name-bytes class.
- `test-phase2-command-retry`: 4 new refusal asserts (`migration track or hero
  position`), plus the pre-existing `:281` failure that main also has.

**Why the byte-spelling loss doesn't reach the judge:** `stripPrivateExtensions`
already deletes every non-presentation `org.nethack.*-bytes` key from the public
export on main. I confirmed it directly. On main, a *public* export of the 31-byte
bones cemetery case already fails to import (`Invalid Livesnap cemetery text`), exactly
like the draft. Only in-process full records (Undo replay points and tests) ever used
those spellings.

## 3. Target architecture and byte budget

| Module | Today | Conservative | Best | Notes |
|---|---:|---:|---:|---|
| codec (new) | 0 | 1,700 | 1,600 | `record`/`bits`/`slots`/`coord`/`choice` |
| entities | 36,633 | 32,500 | 31,000 | draft is 33,399; the remaining level-side guards go |
| options + menu/symbol options | 35,215 | 33,000 | 31,500 | drop refusals (1.7 KB) and byte spellings; keep binding exactness |
| presentation + custom glyphs + glyph | 33,477 | 32,500 | 31,500 | public; reload parity; drop refusals only |
| world | 23,095 | 21,000 | 20,000 | draft is 21,184 |
| context | 18,449 | 16,500 | 15,000 | refusals; message/wish byte spellings; travel cursor stays |
| level | 17,923 | 16,000 | 15,000 | refusals; engraving/cemetery byte spellings |
| import + export | 24,814 | 22,500 | 21,000 | refusal plumbing; keep config/module refusal |
| hero | 11,195 | 10,195 | 9,800 | draft done |
| state | 10,337 | 10,000 | 9,000 | drop the string DSL once all callers use the codec |
| validation | 8,159 | 3,000 | 2,500 | keep `check()` for config/module mismatch; drop compiler |
| regions, queues, bubbles, callbacks, tutorial*, extensions | 20,413 | 18,500 | 17,000 | refusals |
| **Tier 1 total** | **240,710** | **~217,000** | **~205,000** | no judge-visible change |
| Tier 2: Undo without replay points | | −5,000 | −7,000 | LiveSnap private gameplay extensions |
| Tier 2: adapter replay-point code | | −5,300 | −6,800 | `rememberReplayPoint` 357–442, `replayPointForInput` 723–746, restore 879–910 (5,294 B measured) + scattered lines |
| **Tier 1+2 repo delta cut** | | **~34 KB** | **~50 KB** | |

Delta points (`50*(262144/B)^0.25`, repo delta B = 709,456 today = 38.983):

| Scenario | Repo delta | Points | Gain |
|---|---:|---:|---:|
| main | 709,456 | 38.983 | — |
| prototype as is | 705,271 | 39.041 | +0.058 |
| Tier 1 conservative (−24 KB) | 685,456 | 39.32 | +0.34 |
| Tier 1 best (−36 KB) | 673,456 | 39.49 | +0.51 |
| Tier 1+2 best (−50 KB) | 659,456 | 39.70 | +0.72 |
| chief's target (−130 KB) | 579,456 | 41.01 | +2.02 |

**Readability.** This is positive but modest. The explicit tables make "which C member holds
`hitPoints`?" a single grep. Removing about 300 refusal guards removes noise from every
import path. Whether removing refusal tests *reads* as less careful is a judgement
call for Arjun. The config/module refusal (the only scored one) stays.

## 4. Undo decoupling (measured A/B in worktree `livesnap-undo-ab`)

I instrumented `rememberReplayPoint` with an env early-return and compared runs with and without replay points:

| Measure | With replay points | Without |
|---|---:|---:|
| `test-phase2-undo` | 181 s, 2 fails (pre-existing), 486 restarts, 62 replay uses | 189 s, 1 fail, 486 restarts, 0 uses |
| `test-phase2-undo-options` | 0 fails | **12 fails** (options file after level travel with a fresh runtime) |
| fuzz-undo (4 seeds, every 40, depth 12) | 79 s, max RSS 824 MB | 80 s, max RSS 773 MB |
| level-history undo / redo | 15–23 / 16–18 ms | same |

Undo already runs on heap checkpoints plus `captureLevels`. Replay points get used
rarely (62 times in a whole suite), so dropping them cuts about 50 MB of RSS, costs no speed,
and saves about 12 KB of delta. The only real regression is the options-file restore. It
needs the portable options file captured with the heap checkpoint, an estimated
≤0.5 KB fix, **not yet written**. A new compressed dirty-page heap+VFS design is not
needed: the existing checkpoint path already does the work.

## 5. Invariants every rewrite step must keep

- **Native list order.** `fobj`, `invent`, `minvent`, `cobj`, `fmon`, `migrating_*`, buried and
  floor chains are written back in exactly the saved order. Object and monster ids persist.
- **`oextra`** (name, monster copy for corpses/statues/figurines, mail, lua) and **`mextra`**
  (shopkeeper with its bill array and `customerName`, priest, vault guard `fakecorr`,
  minion, pet `edog`). Absent sub-records stay absent.
- **Overloaded fields:** `corpsenm` (monster type, tin variety, spellbook novel id, and so on) and `spe`
  meanings per object class. `unmodeledState` round-trips untouched.
- **Saddle carrier history** (registered extension) and the steed link.
- **`commandBindings`** and binding order. Covered keys, backups, released layout defaults, and
  the `#optionsfull` alias order all come from the binding list's history.
- **`derivations.json` order.** Rebuilds (vision, lights, display) run in the declared
  order with zero RNG draws. Import is PRNG-free and finishes within 10 s.
- **glibc `qsort` order** for sorted native lists. That order isn't stable, so ties must be reproduced.
- **Quendor** `ai.mazesofmenace.phase2.modules.v1` and `map-descriptions.v1` stay
  public and byte-exact.
- **`parts.presentation` reload parity.** It is deleted for export comparison, but a reload's
  screen and second export must match. tty state, `drawnGlyphs`, `statusTimeShown`,
  status highlights, `menu-pattern-bytes` and `status-rule-bytes` are public and stay.
- **Config and module refusal** (`validateLivesnap` + `check()`). It is the only scored refusal.
- **Parity inference for reference imports:** `travelCursorFromHistory`, `menuToggles` and
  `restoredLayoutOrder` rebuild state that a reference writer never puts on the wire.
  Removing them regresses LiveSnap cases.
- The 15-byte special-level legacy name compatibility.

## 6. What would it take to reach 100 KB, and why not

Reaching 100 KB means cutting about 140 KB of the ~202 KB of behavior code. The candidates and their cost:

- Drop `parts.presentation` writing (~24 KB) → reloads lose screen parity. **Regresses.**
- Drop binding-history exactness in options (~15–20 KB) → `commandBindings`/`#optionsfull`
  diverge after rebinding. **Regresses.**
- Drop parity inference (~6 KB) → reference-import cases fail. **Regresses.**
- Generate tables from the schema → impossible without native names. Adding `x-native` to
  the schema means editing a contest-owned file. **Not allowed / not 0-delta.**
- Replace object/monster codecs with `savelev`/`getlev` binary blobs → the judge reads
  FIELDS.md fields, not blobs. **Breaks the format.**

The draft also shows the per-file ceiling directly. Even hero, the most table-heavy file,
is only 32% tables. Converting it saved 8.9%, mostly from removed guards.

## 7. Recommended plan if green-lit

1. Finish Tier 1 file by file: options, context, level, presentation, import/export,
   validation (fold in the round2-diet validation-compiler removal, `f6495823`). Gate each
   step on `equiv.mjs check` (265 golden checkpoints) and the suites above. Delete or
   rewrite only the refusal and byte-spelling tests.
2. Tier 2: capture the options file with Undo heap checkpoints, prove
   `test-phase2-undo-options` is green without replay points, then delete replay points and
   the private gameplay extensions.
3. Add an `UPSTREAM_DIVERGENCES.md` entry for the dropped refusals and byte spellings
   (behavior change for malformed or edited records, plus the full-record-only Undo replay text
   bytes).

Open risks: Tier 1 changes behavior for malformed or hand-edited records (they now
import instead of being refused). This is not scored per FIELDS.md, but it is a visible
change. The Tier 2 options-file fix is not written.

## Tools (all in `.ink/`)

`measure.mjs`, `funcs.mjs`, `classify.mjs`, `tplws.mjs`, `refusal.mjs`, `ranges.mjs`,
`points.py`, `harness/equiv.mjs` (record/check), `golden/` (265 checkpoints from main),
`suite.sh`, `soft-all.mjs` (soft asserts), `blocksoft.py` (per-block isolation).
