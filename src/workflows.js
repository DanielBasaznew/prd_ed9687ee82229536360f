// Type-specific workflows (skip, pause, cancel, address, swap, missing, spoiled) register here.
// A handler receives the intake context and returns { outcome, summary, status? }.
// Until a workflow exists for a type, intake escalates that type to staff (FR-16, S-5).
export const handlers = {};
