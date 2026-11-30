-- The slicer a person's "Open in …" control names, chosen on /me (#102).
--
-- Additive: one nullable column and nothing else, so the previous image is
-- untouched by it — its client never names the column. Null is "no choice",
-- which is what every existing account has, and means the instance's default
-- (PrusaSlicer unless the owner set another): nothing looks different until
-- somebody chooses.
ALTER TABLE "user" ADD COLUMN "preferredSlicer" TEXT;
