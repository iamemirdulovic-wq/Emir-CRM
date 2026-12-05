-- Repair Dec 5, 2026 CRM audit findings (reversible, recorded in incoming_meta_audit_repair):
-- 1. Deactivate the dummy "Test Agents" account (dev@homes.me) so "Share equally" and
--    floor headcounts no longer deal real leads to a test account.
-- 2. Reclassify Meta Instant Form leads forwarded by homes.me from source='website' to
--    source='meta_lead_ads' and clean pipe-suffixed form names in project_name.
-- 3. Restore unassigned Incoming leads that Workflow B prematurely moved to
--    attempted_contact or auto-closed as unresponsive while owner_user_id IS NULL.

CREATE TABLE IF NOT EXISTS incoming_meta_audit_repair (
  id              CHAR(36)     NOT NULL PRIMARY KEY,
  kind            VARCHAR(32)  NOT NULL,
  old_source      VARCHAR(48)  NULL,
  old_project     VARCHAR(160) NULL,
  old_status      VARCHAR(16)  NULL,
  old_stage_key   VARCHAR(48)  NULL,
  old_sub_status  VARCHAR(48)  NULL,
  old_lost_reason VARCHAR(32)  NULL,
  old_closed_at   DATETIME(3)  NULL,
  repaired_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 1. Deactivate Test Agents (dev@homes.me) and expire its sessions.
INSERT IGNORE INTO incoming_meta_audit_repair (id, kind, old_status)
SELECT id, 'test_agent_user', 'active'
  FROM users
 WHERE email = 'dev@homes.me' AND role = 'agent' AND is_active = 1;

UPDATE sessions
   SET expires_at = NOW(3)
 WHERE user_id IN (SELECT id FROM users WHERE email = 'dev@homes.me' AND role = 'agent' AND is_active = 1)
   AND expires_at > NOW(3);

UPDATE opportunities
   SET owner_user_id = NULL, assigned_at = NULL, accepted_at = NULL
 WHERE owner_user_id IN (SELECT id FROM users WHERE email = 'dev@homes.me' AND role = 'agent' AND is_active = 1)
   AND status = 'open' AND deleted_at IS NULL;

UPDATE users
   SET is_active = 0, deactivated_at = COALESCE(deactivated_at, NOW(3))
 WHERE email = 'dev@homes.me' AND role = 'agent' AND is_active = 1;

-- 2. Record and repair forwarded Meta Instant Form opportunities and project names.
INSERT IGNORE INTO incoming_meta_audit_repair
  (id, kind, old_source, old_project, old_status, old_stage_key, old_sub_status, old_lost_reason, old_closed_at)
SELECT id, 'opportunity', source, project_name, status, stage_key, sub_status, lost_reason, closed_at
  FROM opportunities
 WHERE (source = 'website' AND utm_source = 'facebook' AND utm_medium IN ('lead_ad', 'lead_form_organic'))
    OR project_name LIKE '% | %'
    OR (owner_user_id IS NULL AND deleted_at IS NULL AND last_contact_at IS NULL
        AND (stage_key = 'attempted_contact' OR (status = 'lost' AND lost_reason = 'unresponsive')));

UPDATE opportunities
   SET source = 'meta_lead_ads',
       ad_id = COALESCE(ad_id, utm_term)
 WHERE source = 'website'
   AND utm_source = 'facebook'
   AND utm_medium IN ('lead_ad', 'lead_form_organic');

UPDATE inbound_events e
  JOIN opportunities o ON o.id = e.opportunity_id
   SET e.source = 'meta_lead_ads'
 WHERE e.source = 'website'
   AND o.source = 'meta_lead_ads';

UPDATE opportunities
   SET project_name = CASE
     WHEN project_name LIKE 'Palm Central | %' OR project_name LIKE 'HM | Palm Central | %' THEN 'Palm Central'
     WHEN project_name LIKE 'The Grounds | %' OR project_name LIKE 'HM | The Grounds | %' THEN 'The Grounds'
     WHEN project_name LIKE 'Yas Riva Reserve | %' OR project_name LIKE 'HM | Yas Riva Reserve | %' THEN 'Yas Riva Reserve'
     WHEN project_name LIKE 'HM | Manchester City Yas | %' THEN 'Manchester City Yas Residences'
     WHEN project_name LIKE 'HM | Talay Beach | %' OR project_name LIKE 'Talay | %' THEN 'Talay'
     ELSE TRIM(SUBSTRING_INDEX(project_name, ' | ', 1))
   END
 WHERE project_name LIKE '% | %';

-- 3. Reopen and reset unassigned Incoming leads that Workflow B touched before assignment.
UPDATE opportunities o
  JOIN pipeline_stages s ON s.pipeline_id = o.pipeline_id AND s.`key` = 'new_lead'
   SET o.status = 'open',
       o.closed_at = NULL,
       o.lost_reason = NULL,
       o.lost_note = NULL,
       o.stage_id = s.id,
       o.stage_key = 'new_lead',
       o.sub_status = 'raw'
 WHERE o.owner_user_id IS NULL
   AND o.deleted_at IS NULL
   AND o.last_contact_at IS NULL
   AND (o.stage_key = 'attempted_contact' OR (o.status = 'lost' AND o.lost_reason = 'unresponsive'));
