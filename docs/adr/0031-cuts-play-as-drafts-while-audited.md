# Cuts play as drafts while their audit settles

ADR 0002 made a cut playable only after its cut audit and any fix or repair, so the first preview waited for writing, the audit and a fix. In recent videos every cut was fixed, so that wait was two to three minutes on top of writing. We decided that a written, narrated cut whose code passed its engine check plays live as a draft cut while its audit, fix or repair runs; a Manim draft also needs its rendered clip. The fixed version replaces the draft once the cut is ready, and the learner sees it from the next time that cut starts, never mid-cut. Saving still needs every cut ready, so the video library and exports keep only audited cuts.

## Considered Options

- Keep ADR 0002's rule. It shows only audited cuts, but the first preview waits for the slowest audit and fix of cuts 1 and 2.
- Play unaudited cuts and audit only the saved MP4, as ADR 0002 rejected. The library would keep what the learner never saw checked.
