-- Verified short forms seen in R-1 text (Phase 1, analysis/metrics.json routing section).
-- Each alias was checked against the CCMS cell's manual routing of the same cases.
-- Case, '&' vs 'and', hyphens, '(sub-section)' and 'Dept.' are handled by normalisation in
-- services/routingService.js, and small typos by the fuzzy matcher, so they are NOT listed here.
-- alias_normalized = routingService.normalizeName(alias).
INSERT INTO department_aliases (department_id, alias, alias_normalized, source)
SELECT d.id, v.alias, v.norm, 'PHASE1_OBSERVED'
FROM (VALUES
  ('Home',                       'home',                       'Home, Prohibition and Excise'),
  ('Municipal Administration',   'municipal administration',   'Municipal Administration and Water Supply'),
  ('Co-operation',               'cooperation',                'Co-operation, Food and Consumer Protection'),
  ('Animal Husbandry',           'animal husbandry',           'Animal Husbandry, Dairying and Fisheries'),
  ('Rural Development',          'rural development',          'Rural Development and Panchayat Raj'),
  ('Highways',                   'highways',                   'Highways and Minor Ports'),
  ('Tourism',                    'tourism',                    'Tourism, Culture and Religious Endowments'),
  ('Environment',                'environment',                'Environment, Climate Change and Forests'),
  ('Agriculture',                'agriculture',                'Agriculture and Farmers Welfare'),
  ('Backward Classes',           'backward classes',           'Backward Classes and Minorities Welfare'),
  ('Health',                     'health',                     'Health and Family Welfare'),
  ('Housing',                    'housing',                    'Housing and Urban Development'),
  ('Social Welfare',             'social welfare',             'Social Welfare and Women Empowerment'),
  ('Commercial Taxes',           'commercial taxes',           'Commercial Taxes and Registration'),
  ('Industries',                 'industries',                 'Industries, Investment Promotion and Commerce'),
  ('Adi Dravidar',               'adi dravidar',               'Adi Dravidar and Tribal Welfare'),
  ('Labour Welfare',             'labour welfare',             'Labour Welfare and Skill Development'),
  ('Revenue',                    'revenue',                    'Revenue and Disaster Management'),
  ('Human Resources Management', 'human resources management', 'Human Resource Management')
) AS v(alias, norm, dept)
JOIN departments d ON d.name = v.dept
ON CONFLICT (alias_normalized) DO NOTHING;
