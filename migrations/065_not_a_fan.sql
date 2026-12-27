-- Who is on the other side of a chat when it is not a fan. is_creator: OnlyFans says the account is a creator's (verified). is_promo: most of what he writes promotes other pages.
-- bio_promo: his profile text promotes too. profile_at: when his profile was read. promo_at: the newest message the promo rule has seen.
ALTER TABLE fans
  ADD COLUMN IF NOT EXISTS is_creator BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_promo BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bio_promo BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS profile_at BIGINT,
  ADD COLUMN IF NOT EXISTS promo_at BIGINT;
