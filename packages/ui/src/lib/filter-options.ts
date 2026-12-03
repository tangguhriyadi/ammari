export interface SearchableOption {
  value: string;
  /** The full text shown in the field once chosen, e.g. "1-1201 Bank BCA". */
  label: string;
  disabled?: boolean;
}

/** Case-insensitive "contains" match over the option label; every space-separated word of the
 * query must appear somewhere ("beban riset", "1-12", "bank"). An empty query keeps everything. */
export function filterOptions<T extends SearchableOption>(options: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...options];
  return options.filter((option) => {
    const haystack = option.label.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
