import { describe, expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { mutateProjectWithClone } from "./ProjectMutation.ts";

const projectId = ProjectId.make("project-1");
const deletedProject: Project = {
  id: projectId,
  title: "kh-frontend",
  workspaceRoot: "/workspace/kh-frontend",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  projectIcon: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: "2026-01-01T00:00:00.000Z",
};

describe("mutateProjectWithClone", () => {
  it.effect("hands an update's whole payload to the project service", () =>
    Effect.gen(function* () {
      const updates: Array<unknown> = [];
      const mutation = {
        type: "project.update",
        commandId: CommandId.make("update-switches"),
        projectId,
        autoPull: true,
        providerInstances: { [ProviderInstanceId.make("opencode")]: { enabled: false } },
      } as const;
      yield* mutateProjectWithClone(
        {
          create: () => Effect.die("unused"),
          update: (input) =>
            Effect.sync(() => void updates.push(input)).pipe(Effect.as(deletedProject)),
          delete: () => Effect.die("unused"),
        },
        { discard: () => Effect.die("unused") },
        mutation,
      );

      const { type: _type, ...payload } = mutation;
      expect(updates).toEqual([payload]);
    }),
  );
});
