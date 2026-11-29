-- Demo account that does NOT exist in the historical data (ccms_users.csv has no Deputy Secretary).
-- Flagged is_demo = true so it is never confused with a historical officer.
INSERT INTO users (user_id, role, department_id, designation, mobile_whatsapp, is_demo)
VALUES ('DEMO_DS', 'DEPUTY_SECRETARY', NULL, 'Deputy Secretary (demo account - not in historical data)', NULL, true)
ON CONFLICT (user_id) DO NOTHING;
