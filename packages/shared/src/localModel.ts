import type { ModelSelection } from "@t3tools/contracts";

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
    description: "Uncensored persona. Cannot delegate to other agents.",
    type: "boolean" as const,
  },
  {
    id: LOCAL_ONLINE_OPTION_ID,
    label: "Online",
    description: "Network access and T3 tools inside the sandbox.",
    type: "boolean" as const,
  },
];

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
