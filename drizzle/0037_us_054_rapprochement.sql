ALTER TABLE "properties" ADD COLUMN IF NOT EXISTS "booking_collection" text;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "platform_ref" text;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "city_tax_cents" integer;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "commission_estimated" boolean;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "payment_fee_estimated" boolean;