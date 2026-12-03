import { expect, type Locator } from "@playwright/test";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Chooses an account in the searchable account picker: focus, type the code, Enter. `scope` is a
 * page or a form/dialog locator; `label` is the field label. Replaces `selectOption` on the old
 * account `<select>`s. */
export async function pickAccount(scope: { getByLabel: Locator["getByLabel"] }, label: string, code: string): Promise<void> {
  const input = scope.getByLabel(new RegExp(`^${escapeRegExp(label)}( \\*)?$`));
  await input.click();
  await input.fill(code);
  // Enter takes the first match; the assertion below fails loudly if a longer code matched first.
  await input.press("Enter");
  await expect(input).toHaveValue(new RegExp(`^${escapeRegExp(code)}\\s`));
}
