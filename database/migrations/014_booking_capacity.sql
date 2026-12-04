-- Admin-configurable number of bookings accepted in each 20-minute time slot.
INSERT IGNORE INTO system_settings (setting_key,setting_value) VALUES ('slot_capacity','10');
