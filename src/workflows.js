// Type-specific workflows. A handler receives the intake context and returns { outcome, summary, status?, waiting? }.
import { skip, pause, cancel, address, swap } from "./changes.js";
import { missing, spoiled } from "./complaints.js";

export const handlers = { skip, pause, cancel, address, swap, missing, spoiled };
