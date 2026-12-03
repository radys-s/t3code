import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { makeSkillRouteNoteLoader, matchSkillRoutes, type SkillRoutes } from "./SkillRoutes.ts";

const routes: SkillRoutes = {
  skillsDir: "/skills",
  routes: [
    { skill: "broken", match: ["("] },
    { skill: "brainstorm", match: ["\\bvymysl", "\\bnapad"], unless: ["\\bnevymysl"] },
    { skill: "pricing", match: ["\\bkolik si"], levels: ["medium", "high"] },
    { skill: "design", match: ["\\bhezc"] },
    { skill: "explain", match: ["\\bvysvetli"] },
  ],
};

it("matches Czech with and without diacritics and ignores invalid patterns", () => {
  assert.deepEqual(matchSkillRoutes(routes, "Udělej to hezčí", "low"), ["design"]);
  assert.deepEqual(matchSkillRoutes(routes, "udelej to hezci", "low"), ["design"]);
  assert.deepEqual(matchSkillRoutes(routes, "oprav překlep", "low"), []);
});

it("applies exclusions and levels, keeps route order and caps the result at two", () => {
  assert.deepEqual(matchSkillRoutes(routes, "nevymýšlej nápady", "high"), []);
  assert.deepEqual(matchSkillRoutes(routes, "kolik si mám účtovat?", "low"), []);
  assert.deepEqual(matchSkillRoutes(routes, "kolik si mám účtovat?", undefined), ["pricing"]);
  assert.deepEqual(matchSkillRoutes(routes, "vysvětli, vymysli a udělej hezčí", "high"), [
    "brainstorm",
    "design",
  ]);
});

it("does not match attachment names or link targets", () => {
  assert.deepEqual(matchSkillRoutes(routes, "viz ![napad.png](t3-context://napad)", "high"), []);
});

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-skill-routes-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(testLayer)("makeSkillRouteNoteLoader", (it) => {
  it.effect("adds nothing without a file, names a match, and ignores a malformed file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const loadSkillRouteNote = yield* makeSkillRouteNoteLoader;
      const file = path.join(stateDir, "skill-routes.json");
      assert.equal(yield* loadSkillRouteNote("vymysli jméno", "medium"), "");

      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(file, JSON.stringify(routes));
      assert.include(
        yield* loadSkillRouteNote("vymysli jméno", "medium"),
        "matches `brainstorm` (/skills/brainstorm/SKILL.md)",
      );
      assert.include(yield* loadSkillRouteNote("pokračuj", "medium"), "no keyword matched");

      yield* fileSystem.writeFileString(file, "{");
      assert.equal(yield* loadSkillRouteNote("vymysli jméno", "medium"), "");
    }),
  );
});
