CREATE TABLE "blog_image_deletions" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"delete_after" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "blog_image_deletions_delete_after_idx" ON "blog_image_deletions" USING btree ("delete_after");