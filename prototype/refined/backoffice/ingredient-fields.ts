// The form fields for an ingredient's owner half, and how a posted form is read. A prefix on each
// field's name lets one form hold several ingredients.
import { html } from "hono/html";
import type { OwnerHalf } from "../../../server/recipe.ts";
import { largestDefault, type Shop } from "../../../server/store.ts";

const kindLabels = {
  staple: "Staple: stays until flagged out",
  fresh: "Fresh: leaves after its shelf life",
};

export const isDayCount = (days: number) =>
  Number.isSafeInteger(days) && days >= 1 && days <= largestDefault;

export const textIn = (fields: Record<string, unknown>, name: string) =>
  String(fields[name] ?? "").trim();

export const option = (value: string, label: string, selected = false) =>
  html`<option value="${value}"${selected && " selected"}>${label}</option>`;

export function kindField(owner: OwnerHalf | undefined, prefix = "") {
  const kind = owner?.staple ? "staple" : "fresh";
  return html`<label>Kind <select name="${prefix}kind">${Object.entries(kindLabels).map(([value, label]) => option(value, label, value === kind))}</select></label>`;
}

export function shopField(owner: OwnerHalf | undefined, shops: Shop[], prefix = "") {
  return html`<label>Shop <select name="${prefix}shop">${option("", "No shop: never bought, always on hand", !owner?.shop)}${shops.map(({ id, name }) => option(id, name, id === owner?.shop))}</select></label>`;
}

export const shelfNameField = (owner: OwnerHalf | undefined, prefix = "") =>
  html`<label>Shelf name <input type="text" name="${prefix}shelfName" value="${owner?.shelfName}"></label>`;

// Undefined when a field holds something its form doesn't offer.
export function ownerHalfFrom(
  fields: Record<string, unknown>,
  shops: Shop[],
  prefix = "",
): OwnerHalf | undefined {
  const kind = textIn(fields, `${prefix}kind`);
  const shelfLifeText = textIn(fields, `${prefix}shelfLifeDays`);
  const shop = textIn(fields, `${prefix}shop`);
  const shelfName = textIn(fields, `${prefix}shelfName`);
  const shelfLifeDays = Number(shelfLifeText);
  if (!Object.hasOwn(kindLabels, kind)) return undefined;
  if (shelfLifeText !== "" && !isDayCount(shelfLifeDays)) return undefined;
  if (shop !== "" && !shops.some(({ id }) => id === shop)) return undefined;
  return {
    staple: kind === "staple",
    ...(shelfLifeText !== "" && { shelfLifeDays }),
    ...(shop !== "" && { shop }),
    ...(shelfName !== "" && { shelfName }),
  };
}
