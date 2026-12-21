-- A message's price and whether the fan opened (bought) it: OFMAPI sends `price` and `isOpened`. This is what Purchase History is built from.
ALTER TABLE messages ADD COLUMN price NUMERIC;
ALTER TABLE messages ADD COLUMN opened BOOLEAN NOT NULL DEFAULT false;
