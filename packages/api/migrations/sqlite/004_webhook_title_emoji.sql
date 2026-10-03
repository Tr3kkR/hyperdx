-- NULL keeps the state emoji prefix; 0 drops it from notification titles.
ALTER TABLE webhooks ADD COLUMN titleEmoji INTEGER;
