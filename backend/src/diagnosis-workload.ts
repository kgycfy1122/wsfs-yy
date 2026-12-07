let replayPending = false

export function setDiagnosisReplayPending(pending: boolean) { replayPending = pending }
export function isDiagnosisReplayPending() { return replayPending }
