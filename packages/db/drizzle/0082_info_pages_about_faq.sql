-- 0082: allow the info-page slugs "about" and "faq". Expand-only: the CHECK only gets wider, so every
-- row the previous release reads or writes stays valid, and no row is added here. The two pages are
-- created by the first draft save in admin (nothing in the code needs a seeded row: the storefront
-- answers 404 until one is published). Note for rollback: once an about/faq row exists, the previous
-- admin's /content/pages overview does not know the slug and breaks until that row is removed.
ALTER TABLE "info_pages" DROP CONSTRAINT "info_pages_slug_check";--> statement-breakpoint
ALTER TABLE "info_pages" ADD CONSTRAINT "info_pages_slug_check" CHECK ("info_pages"."slug" in ('privacy-policy', 'terms-of-service', 'returns-exchange', 'how-to-order', 'shipping', 'about', 'faq'));