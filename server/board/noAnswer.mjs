// No-answer turns of a tutor-guided board: system turns, never learner messages (docs/board-spec.md, Tutor-guided).
// After a `?> ` question the board waits this long for an answer, then sends the next no-answer turn.
export const WAIT_MS = 4000;
export const NO_ANSWER = [
    '(No answer yet: the learner stayed quiet after your question. Give one short hint toward the answer, without mentioning the silence, and no "?> " line.)',
    '(Still no answer. Give the answer and carry on teaching where you were, without mentioning the silence.)',
];

// The no-answer turn (1 or 2) that follows a finished turn, or 0: a question waits for its answer, the hint turn
// always waits once more, then the tutor carries on.
export const noAnswerTurn = (turn) =>
    turn.noAnswer === 1 ? 2 : turn.sentences.at(-1)?.question ? 1 : 0;
