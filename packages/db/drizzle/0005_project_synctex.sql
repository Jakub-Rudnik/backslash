ALTER TABLE "projects" ADD COLUMN "synctex_hash" text;--> statement-breakpoint
CREATE INDEX "projects_synctex_hash_idx" ON "projects" USING btree ("synctex_hash");