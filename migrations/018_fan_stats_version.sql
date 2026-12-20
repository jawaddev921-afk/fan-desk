-- Which meaning a fan's spend was read with: 2 = tips, PPV and posts without the subscription fee (as SuperCreator shows it). Older reads are read again.
ALTER TABLE fans ADD COLUMN stats_v INTEGER;
