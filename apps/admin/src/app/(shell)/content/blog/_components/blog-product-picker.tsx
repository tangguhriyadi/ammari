"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Button, Combobox, FieldError, Label } from "@ammari/ui";
import { BLOG_MAX_LINKED_PRODUCTS } from "@ammari/db/blog-rules";
import type { BlogLinkedProduct, BlogProductOption } from "@/lib/content/blog";

/** "Produk di artikel ini": 0-4 products, in order (docs/plans/blog.md §5.2). Offers only active,
 * storefront-published products; a linked product hidden since is kept and flagged, since the
 * storefront skips it on its own. */
export function BlogProductPicker({
  options,
  value,
  onChange,
  disabled,
  error,
}: {
  options: BlogProductOption[];
  value: BlogLinkedProduct[];
  onChange: (products: BlogLinkedProduct[]) => void;
  disabled?: boolean;
  error?: string;
}) {
  // Remounting the combobox after each pick clears its text.
  const [pickerKey, setPickerKey] = useState(0);
  const chosen = new Set(value.map((product) => product.id));
  const available = options.filter((option) => !chosen.has(option.id)).map((option) => ({ value: option.id, label: option.name }));
  const full = value.length >= BLOG_MAX_LINKED_PRODUCTS;

  function move(index: number, by: -1 | 1) {
    const next = [...value];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-3">
      {value.length > 0 && (
        <ol className="flex flex-col gap-2" data-testid="blog-linked-products">
          {value.map((product, index) => (
            <li key={product.id} className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-2" data-testid="blog-linked-product">
              <span className="w-5 text-sm tabular-nums text-neutral-600">{index + 1}.</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base text-neutral-900">{product.name}</span>
                {!product.isAvailable && <span className="text-sm text-warning-700">Produk ini tidak tampil di toko</span>}
              </span>
              <Button type="button" variant="ghost" className="px-2" aria-label={`Naikkan ${product.name}`} disabled={disabled || index === 0} onClick={() => move(index, -1)}>
                <ArrowUp className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="px-2"
                aria-label={`Turunkan ${product.name}`}
                disabled={disabled || index === value.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="px-2"
                aria-label={`Hapus ${product.name}`}
                disabled={disabled}
                onClick={() => onChange(value.filter((item) => item.id !== product.id))}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="blog-product-picker">Tambah produk</Label>
        <Combobox
          key={pickerKey}
          id="blog-product-picker"
          options={available}
          value=""
          emptyLabel="Pilih produk"
          placeholder={full ? `Maksimal ${BLOG_MAX_LINKED_PRODUCTS} produk` : "Cari nama produk"}
          noResultsLabel="Tidak ada produk tayang yang cocok"
          disabled={disabled || full}
          onValueChange={(productId) => {
            const option = options.find((candidate) => candidate.id === productId);
            if (!option) return;
            onChange([...value, { id: option.id, name: option.name, isAvailable: true }]);
            setPickerKey((key) => key + 1);
          }}
        />
        {options.length === 0 && <p className="text-sm text-neutral-600">Belum ada produk yang tayang di toko online.</p>}
        {error && <FieldError id="blog-product-picker-error">{error}</FieldError>}
      </div>
    </div>
  );
}
