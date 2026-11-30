ALTER TABLE "projects" ADD COLUMN "pdf_hash" text;--> statement-breakpoint
CREATE INDEX "projects_pdf_hash_idx" ON "projects" USING btree ("pdf_hash");