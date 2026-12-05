-- Record drink count and an optional override reason on drink-frequency safety alerts.
ALTER TABLE pos_alcohol_log ADD COLUMN drink_count INTEGER;
ALTER TABLE pos_alcohol_log ADD COLUMN override_reason TEXT;
