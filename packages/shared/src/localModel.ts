import type { ModelSelection } from "@t3tools/contracts/modelSelection";

/**
 * "Local" is an OpenCode provider instance whose serve command is the `lm` launcher. Its two
 * switches pick how `lm` runs the agent: the Heretic persona instead of Safe, and network access.
 */
export const LOCAL_HERETIC_OPTION_ID = "localHeretic";
export const LOCAL_ONLINE_OPTION_ID = "localOnline";

export const localModelOptionDescriptors = [
  {
    id: LOCAL_HERETIC_OPTION_ID,
    label: "Heretic",
    description: "No refusals, can't delegate. Off = safe.",
    type: "boolean" as const,
  },
  {
    id: LOCAL_ONLINE_OPTION_ID,
    label: "Online",
    description: "Internet + Gemini bridge. Off = offline.",
    type: "boolean" as const,
  },
];

/**
 * A model belongs to a Local instance when it carries `lm`'s switches: the server adds them to
 * every model of an instance whose serve command is the launcher, so this reads a model's
 * descriptors wherever the picker or the options column already has them.
 */
export function hasLocalModelOptions(
  descriptors: ReadonlyArray<{ readonly id: string }> | null | undefined,
): boolean {
  return descriptors?.some((descriptor) => descriptor.id === LOCAL_HERETIC_OPTION_ID) ?? false;
}

function booleanOption(selection: ModelSelection | undefined, id: string): boolean {
  return selection?.options?.find((option) => option.id === id)?.value === true;
}

export interface LocalMode {
  readonly heretic: boolean;
  readonly online: boolean;
}

export function localMode(selection: ModelSelection | undefined): LocalMode {
  return {
    heretic: booleanOption(selection, LOCAL_HERETIC_OPTION_ID),
    online: booleanOption(selection, LOCAL_ONLINE_OPTION_ID),
  };
}

/** The `lm` flags for a mode, placed before `--serve PORT DIR`. */
export function localLauncherArgs(mode: LocalMode): ReadonlyArray<string> {
  return ["-m", mode.heretic ? "heretic" : "safe", ...(mode.online ? [] : ["--offline"])];
}
