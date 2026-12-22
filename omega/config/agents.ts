export const WATCHER_ID = "qa-deployment-watcher";
export const INVESTIGATOR_ID = "workflow-regression-investigator";
export const HANDOFF_TOOL = "omega_handoff";
export const MAX_PATCH_FILES = 25;
export const MAX_PATCH_LENGTH = 4_000;
export const MAX_SONAR_ISSUES = 50;
export const DEFAULT_MODEL = "openai:gpt-4o-mini";
export const PATCH_LIMITS = Object.freeze({ files: MAX_PATCH_FILES, charsPerPatch: MAX_PATCH_LENGTH });
