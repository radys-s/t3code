import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const SkillRouteFile = Schema.fromJsonString(
  Schema.Struct({
    skillsDir: Schema.String,
    routes: Schema.Array(
      Schema.Struct({
        skill: Schema.String,
        match: Schema.Array(Schema.String),
        unless: Schema.optionalKey(Schema.Array(Schema.String)),
        /** Auto levels this skill runs at; every level when absent. */
        levels: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  }),
);
export type SkillRoutes = (typeof SkillRouteFile)["Type"];

const decodeSkillRoutes = Schema.decodeUnknownEffect(SkillRouteFile);

const MAX_SKILLS = 2;
/** Enough for any typed request; pasted logs past it would only add false matches. */
const MAX_MATCH_CHARS = 4_000;

/** People often type Czech without diacritics, so patterns are plain ASCII. */
function foldText(text: string): string {
  return text
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, " ")
    .slice(0, MAX_MATCH_CHARS)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

function matchesAny(patterns: ReadonlyArray<string> | undefined, text: string): boolean {
  return (patterns ?? []).some((pattern) => {
    try {
      return new RegExp(pattern).test(text);
    } catch {
      return false;
    }
  });
}

/** The skills a message asks for, in route order, so more specific routes come first. */
export function matchSkillRoutes(
  routes: SkillRoutes,
  text: string,
  level: string | undefined,
): ReadonlyArray<string> {
  const folded = foldText(text);
  return routes.routes
    .filter(
      (route) =>
        (level === undefined || route.levels === undefined || route.levels.includes(level)) &&
        matchesAny(route.match, folded) &&
        !matchesAny(route.unless, folded),
    )
    .map((route) => route.skill)
    .slice(0, MAX_SKILLS);
}

function skillRouteNote(skills: ReadonlyArray<string>, skillsDir: string): string {
  const rule =
    "Writing a skill's name does not load it. A `Skills:` line lists only skills loaded in this thread and never `auto`, `caveman` or `english-only`; leave the line out when there are none.";
  if (skills.length === 0) {
    return `Skill check: no keyword matched this message. If a skill fits its intent or the phase of the task you are continuing, load it before your first other tool call, unless its instructions are already in this thread. ${rule}`;
  }
  const list = skills.map((skill) => `\`${skill}\` (${skillsDir}/${skill}/SKILL.md)`).join(", ");
  return `Skill check: this message matches ${list}. Before any other tool call or answer, load each one with your skill tool, or read that file if you have none, and follow it. Skip one only if its instructions are already in this thread or the match is clearly wrong; say which in a few words. Also load any other skill whose description fits. ${rule}`;
}

/**
 * The skill note for a user's message. Empty without `skill-routes.json` in the state directory,
 * so only installs that configure routes get it.
 */
export const makeSkillRouteNoteLoader = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "skill-routes.json");
  return Effect.fn("SkillRoutes.loadSkillRouteNote")(
    function* (text: string, level: string | undefined) {
      if (!(yield* fileSystem.exists(file))) return "";
      const routes = yield* decodeSkillRoutes(yield* fileSystem.readFileString(file));
      return skillRouteNote(matchSkillRoutes(routes, text, level), routes.skillsDir);
    },
    Effect.catch((cause) =>
      Effect.logWarning("skill routes ignored", { cause }).pipe(Effect.as("")),
    ),
  );
});
