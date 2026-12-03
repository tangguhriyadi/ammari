import { expect, type Locator } from "@playwright/test";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Chooses an account in the searchable account picker: focus, type the code, Enter. `scope` is a
 * page or a form/dialog locator; `label` is the field label. Replaces `selectOption` on the old
 * account `<select>`s. Found by role: the open list (role="listbox") carries the same label as the
 * field (aria-labelledby, the WAI-ARIA combobox pattern), so a plain getByLabel matches both. */
export async function pickAccount(scope: { getByRole: Locator["getByRole"] }, label: string, code: string): Promise<void> {
  const input = scope.getByRole("combobox", { name: new RegExp(`^${escapeRegExp(label)}( \\*)?$`) });
  await input.click();
  await input.fill(code);
  // Enter takes the first match; the assertion below fails loudly if a longer code matched first.
  await input.press("Enter");
  await expect(input).toHaveValue(new RegExp(`^${escapeRegExp(code)}\\s`));
}

/** Every option the account picker inside `scope` offers (opens it, reads them, closes it again). */
export async function listAccountOptions(scope: Locator): Promise<string[]> {
  const input = scope.getByRole("combobox");
  await input.click();
  await expect(scope.getByRole("listbox")).toBeVisible();
  const options = await scope.getByRole("option").allTextContents();
  // Never an empty list: a "not offered" check on nothing would pass vacuously.
  expect(options.length).toBeGreaterThan(0);
  await input.press("Escape");
  await expect(scope.getByRole("listbox")).toBeHidden();
  return options;
}
