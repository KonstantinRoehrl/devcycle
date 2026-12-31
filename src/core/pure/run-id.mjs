// The id of a devcycle run: 16 hex digits. RUN_ID_SOURCE is for a longer pattern that holds one.
export const RUN_ID_SOURCE = "[0-9a-f]{16}";
export const RUN_ID = new RegExp(`^${RUN_ID_SOURCE}$`);
