/**
 * The models a list offers, and the one a new conversation, bot or schedule starts on. Every model the
 * accounts have stays in the store (`useStore().models`), since a conversation on an older one still needs
 * its name and context size; what is offered to choose from is narrower.
 */
import { currentModels, type ModelView, newestModel } from "@vidar/protocol";

const LATEST = / \(latest\)$/;

/**
 * The models to choose from, each once: the newest version of each line (`currentModels`), so a provider's
 * older versions are not listed. A provider's "(latest)" alias is listed under the plain name. `keep` (the
 * model chosen now) stays listed whatever it is; when it is the dated snapshot of an alias, the alias keeps
 * its "(latest)" to tell them apart.
 */
export function offeredModels(models: readonly ModelView[], keep?: string): ModelView[] {
  const key = (model: ModelView) => `${model.provider}/${model.name.replace(LATEST, "")}`;
  const offered = currentModels(models, keep);
  const kept = offered.find((m) => m.ref === keep && !LATEST.test(m.name));
  return offered.map((model) =>
    LATEST.test(model.name) && !(kept && key(kept) === key(model))
      ? { ...model, name: model.name.replace(LATEST, "") }
      : model,
  );
}

/**
 * The model something new starts on: the newest version of the line last chosen (`last`), else the first one
 * offered; undefined while the accounts offer none.
 */
export function startingModel(
  models: readonly ModelView[],
  last: string | null | undefined,
): string | undefined {
  return (last ? newestModel(models, last) : undefined) ?? offeredModels(models)[0]?.ref;
}
