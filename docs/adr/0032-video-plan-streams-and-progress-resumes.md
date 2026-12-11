# The video plan streams into cuts, and an attempt's progress resumes

A video job waited for the whole plan before it drew set pieces or wrote any cut, and a job that failed while planning, for example when the provider ran out of credit, kept nothing. We decided that the plan's accepted calls are saved as they arrive. Set pieces start once the style brief is complete, at the first cut, and each cut starts once the next cut or the plan's finish arrives, since its exhibits and its exit transition come from those. A Retry of a failed or interrupted attempt continues from what it saved: a plan that was still being built is finished from its accepted calls, and the plan, set pieces and good cuts are kept as before. A canceled attempt still starts again from scratch, because the learner chose to stop it. The failed card tells the learner what was saved and that Retry continues from there.

## Considered Options

- Save the plan only once it is finished. Simpler, but a failure while planning loses minutes of model work and credit.
- Let the planner tag a cut as final. The tool calls already arrive in playback order, so the next call is the tag.
