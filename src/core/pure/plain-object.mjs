// Whether a value is an object with named fields: null and an array, which `typeof` calls objects too, are not.
export const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
