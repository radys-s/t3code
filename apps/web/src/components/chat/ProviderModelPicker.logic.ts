import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelFavorite } from "@t3tools/contracts/settings";
import { AUTO_LEVEL_MODELS, isAutoModelSlug } from "@t3tools/shared/autoModel";

import type { ModelEsque } from "./providerIconUtils";

type Favorite = typeof ModelFavorite.Type;

/** Keeps a hidden model visible while its provider is locked or turned off. */
export function retainedModelWhileProviderLocked(
  entry: {
    readonly driverKind: ProviderDriverKind;
    readonly enabled: boolean;
    readonly isAvailable: boolean;
    readonly models: ReadonlyArray<Pick<ModelEsque, "slug" | "name" | "shortName" | "subProvider">>;
  } | null,
  model: string,
): ModelEsque | undefined {
  if (!entry || (entry.enabled && entry.isAvailable) || !model) return undefined;
  if (entry.driverKind === "opencode" || entry.driverKind === "antigravity") return undefined;
  return entry.models.find((candidate) => candidate.slug === model) ?? { slug: model, name: model };
}

/**
 * Auto rows lead Favorites on every machine, from the first offered provider instance that
 * lists them, until the user stars an Auto level on an instance the picker still offers.
 * Auto routes by level, not by instance, so a star left on a switched-off account falls back
 * to these rows, hosted on an instance of the same driver first.
 */
export function withPinnedAutoLevels<
  Entry extends {
    readonly instanceId: ProviderInstanceId;
    readonly driverKind: ProviderDriverKind;
  },
>(
  favorites: ReadonlyArray<Favorite>,
  entries: ReadonlyArray<Entry>,
  optionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>,
  offersModels: (entry: Entry) => boolean,
): ReadonlyArray<Favorite> {
  const offered = entries.filter(offersModels);
  const starred = favorites.filter((favorite) => isAutoModelSlug(favorite.model));
  if (starred.some((favorite) => offered.some((entry) => entry.instanceId === favorite.provider))) {
    return favorites;
  }
  const levels = AUTO_LEVEL_MODELS.map((model) => model.slug).reverse();
  const listsLevels = (entry: Entry) =>
    levels.every((slug) =>
      (optionsByInstance.get(entry.instanceId) ?? []).some((option) => option.slug === slug),
    );
  const lostDriver = entries.find((entry) => entry.instanceId === starred[0]?.provider)?.driverKind;
  const host =
    offered.find((entry) => entry.driverKind === lostDriver && listsLevels(entry)) ??
    offered.find(listsLevels);
  if (!host) return favorites;
  return [...levels.map((model) => ({ provider: host.instanceId, model })), ...favorites];
}

/** Keep the Auto rows together at the top of Favorites, with Local rows right after them. */
export function autoLevelsFirst<T extends { readonly slug: string }>(
  items: ReadonlyArray<T>,
  isLocal: (item: T) => boolean = () => false,
): T[] {
  const levels = AUTO_LEVEL_MODELS.map((model) => model.slug).reverse();
  const auto = levels.flatMap((slug) => items.filter((item) => item.slug === slug));
  const rest = items.filter((item) => !levels.includes(item.slug));
  return [...auto, ...rest.filter(isLocal), ...rest.filter((item) => !isLocal(item))];
}
