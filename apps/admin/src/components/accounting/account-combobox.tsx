"use client";

import { useMemo } from "react";
import { Combobox, type ComboboxProps } from "@ammari/ui";

export interface AccountChoice {
  code: string;
  name: string;
  isActive?: boolean;
}

export interface AccountComboboxProps extends Omit<ComboboxProps, "options" | "noResultsLabel"> {
  accounts: readonly AccountChoice[];
}

/** The one chart-of-accounts picker: search by code or name ("bank", "1-12", "beban riset"). It
 * only changes how the value is chosen: the same account code is controlled/submitted as with the
 * old `<select>`, so server-side validation is untouched. An inactive account gets "(nonaktif)". */
export function AccountCombobox({ accounts, ...props }: AccountComboboxProps) {
  const options = useMemo(
    () =>
      accounts.map((account) => ({
        value: account.code,
        label: `${account.code} ${account.name}${account.isActive === false ? " (nonaktif)" : ""}`,
        code: account.code,
        name: `${account.name}${account.isActive === false ? " (nonaktif)" : ""}`,
      })),
    [accounts],
  );
  return <Combobox {...props} options={options} noResultsLabel="Akun tidak ditemukan" />;
}
