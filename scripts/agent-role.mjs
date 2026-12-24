// Which task-dispatch role an agent type carries. Imports nothing: hooks/dispatch-guard.mjs reads it
// before it has decided a call is in scope.
const ROLE_OF = new Map([["implementer", "implementer"], ["task-reviewer", "reviewer"]]);

// null for a type that carries neither, bare or with the plugin's prefix.
export const roleOfAgentType = (type) => ROLE_OF.get(String(type ?? "").replace(/^devcycle:/, "")) ?? null;

export const agentTypeOfRole = (role) => `devcycle:${[...ROLE_OF].find(([, r]) => r === role)[0]}`;
