// Data modes. "live" is production, "test" is the test suite, "demo" is the shared demo world,
// and "demo-<id>" is one visitor's private copy of it.
export const WORLD_PREFIX = "demo-";
export const isDemoWorld = (mode) => typeof mode === "string" && /^demo-[0-9a-f]{12}$/.test(mode);
export const isDemoMode = (mode) => mode === "demo" || isDemoWorld(mode);
