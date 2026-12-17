CREATE TYPE "public"."project_type" AS ENUM('latex', 'markdown');--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "kind" "project_type" DEFAULT 'latex' NOT NULL;