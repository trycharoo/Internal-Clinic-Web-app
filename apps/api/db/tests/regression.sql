-- Run against an isolated PostgreSQL 16 database initialized with apps/api/db/init.sql:
-- psql -v ON_ERROR_STOP=1 -f apps/api/db/tests/regression.sql
-- Fixtures and helper functions are rolled back, including on a failed assertion.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TIME ZONE 'UTC';

CREATE TEMP TABLE regression_results (name TEXT PRIMARY KEY);

CREATE FUNCTION pg_temp.assert_true(actual BOOLEAN, test_name TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    IF actual IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'FAIL: %', test_name;
    END IF;
    INSERT INTO regression_results VALUES (test_name);
END;
$$;

CREATE FUNCTION pg_temp.expect_error(statement TEXT, expected_state TEXT, test_name TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
    actual_state TEXT;
BEGIN
    BEGIN
        EXECUTE statement;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS actual_state = RETURNED_SQLSTATE;
    END;
    IF actual_state IS DISTINCT FROM expected_state THEN
        RAISE EXCEPTION 'FAIL: % (expected SQLSTATE %, received %)',
            test_name, expected_state, COALESCE(actual_state, 'no error');
    END IF;
    INSERT INTO regression_results VALUES (test_name);
END;
$$;

INSERT INTO users (id, username, full_name, password_hash, role) VALUES
    ('10000000-0000-0000-0000-000000000001', '__regression_doctor__', 'Example Doctor', 'synthetic-not-a-password', 'admin_doctor'),
    ('10000000-0000-0000-0000-000000000002', '__regression_other_doctor__', 'Other Doctor', 'synthetic-not-a-password', 'admin_doctor'),
    ('10000000-0000-0000-0000-000000000003', '__regression_attendant__', 'Example Attendant', 'synthetic-not-a-password', 'attendant_secretary');

INSERT INTO patients (id, patient_number, full_name, date_of_birth, sex) VALUES
    ('20000000-0000-0000-0000-000000000001', '__REGRESSION_PT_1__', 'Example Patient', '1990-01-01', 'Female'),
    ('20000000-0000-0000-0000-000000000002', '__REGRESSION_PT_2__', 'Other Patient', '1985-06-15', 'Male');

SELECT pg_temp.assert_true(
    (SELECT is_active AND created_at IS NOT NULL AND updated_at IS NOT NULL
     FROM users WHERE username = '__regression_doctor__'),
    'user defaults include active status and timestamps');
SELECT pg_temp.expect_error($sql$
    INSERT INTO users (username, full_name, password_hash, role)
    VALUES ('__regression_doctor__', 'Duplicate', 'synthetic', 'admin_doctor')
$sql$, '23505', 'usernames are unique');
SELECT pg_temp.expect_error($sql$
    INSERT INTO users (username, full_name, password_hash, role)
    VALUES ('__regression_invalid_role__', 'Invalid', 'synthetic', 'patient')
$sql$, '22P02', 'unsupported user roles are rejected');

SELECT pg_temp.assert_true(
    (SELECT allergy_status = 'unknown' AND allergies = ARRAY[]::TEXT[]
     FROM patients WHERE patient_number = '__REGRESSION_PT_1__'),
    'unassessed allergies default to unknown rather than none');
SELECT pg_temp.expect_error($sql$
    INSERT INTO patients (patient_number, full_name, date_of_birth, sex)
    VALUES ('__REGRESSION_PT_1__', 'Duplicate', '1990-01-01', 'Female')
$sql$, '23505', 'patient numbers are unique');
SELECT pg_temp.expect_error($sql$
    UPDATE patients SET sex = 'invalid'
    WHERE patient_number = '__REGRESSION_PT_1__'
$sql$, '23514', 'unsupported sex values are rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE patients SET allergy_status = 'known', allergies = ARRAY[]::TEXT[]
    WHERE patient_number = '__REGRESSION_PT_1__'
$sql$, '23514', 'known allergies require details');
SELECT pg_temp.expect_error($sql$
    UPDATE patients SET allergy_status = 'none', allergies = ARRAY['Example allergen']
    WHERE patient_number = '__REGRESSION_PT_1__'
$sql$, '23514', 'no-known-allergies cannot include allergen details');
SELECT pg_temp.expect_error($sql$
    UPDATE patients SET allergy_status = 'unknown', allergies = ARRAY['Example allergen']
    WHERE patient_number = '__REGRESSION_PT_1__'
$sql$, '23514', 'unknown allergies cannot include allergen details');
UPDATE patients SET allergy_status = 'known', allergies = ARRAY['Example allergen']
WHERE patient_number = '__REGRESSION_PT_1__';
SELECT pg_temp.assert_true(
    (SELECT allergies = ARRAY['Example allergen'] FROM patients WHERE patient_number = '__REGRESSION_PT_1__'),
    'known allergy details are retained');

INSERT INTO appointments (id, patient_id, clinician_id, start_time, end_time, created_by) VALUES
    ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:00Z', '2026-01-01 09:30Z', '10000000-0000-0000-0000-000000000003');
SELECT pg_temp.assert_true(
    (SELECT status = 'scheduled' FROM appointments WHERE id = '30000000-0000-0000-0000-000000000001'),
    'appointments default to scheduled');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:15Z', '2026-01-01 09:45Z')
$sql$, '23P01', 'overlapping appointments for one clinician are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 08:00Z', '2026-01-01 10:00Z')
$sql$, '23P01', 'appointments enclosing another booking are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 08:00Z', '2026-01-01 08:00Z')
$sql$, '23514', 'zero-duration appointments are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 08:00Z', '2026-01-01 07:59Z')
$sql$, '23514', 'negative-duration appointments are rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE appointments SET status = 'invalid' WHERE id = '30000000-0000-0000-0000-000000000001'
$sql$, '23514', 'unsupported appointment statuses are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000099', '10000000-0000-0000-0000-000000000001', '2026-01-01 07:00Z', '2026-01-01 07:30Z')
$sql$, '23503', 'appointments require an existing patient');
SELECT pg_temp.expect_error($sql$
    INSERT INTO appointments (patient_id, clinician_id, start_time, end_time)
    VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000099', '2026-01-01 07:00Z', '2026-01-01 07:30Z')
$sql$, '23503', 'appointments require an existing clinician');

-- Half-open intervals allow an appointment to begin when the previous one ends.
INSERT INTO appointments (id, patient_id, clinician_id, start_time, end_time, status) VALUES
    ('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:30Z', '2026-01-01 10:00Z', 'confirmed'),
    ('30000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '2026-01-01 09:00Z', '2026-01-01 09:30Z', 'checked_in'),
    ('30000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:00Z', '2026-01-01 09:30Z', 'cancelled'),
    ('30000000-0000-0000-0000-000000000005', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:00Z', '2026-01-01 09:30Z', 'completed'),
    ('30000000-0000-0000-0000-000000000006', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '2026-01-01 09:00Z', '2026-01-01 09:30Z', 'no_show');
SELECT pg_temp.assert_true(
    (SELECT count(*) = 6 FROM appointments WHERE id::TEXT LIKE '30000000-0000-0000-0000-%'),
    'adjacent slots, different clinicians, and inactive appointments may overlap');
SELECT pg_temp.expect_error($sql$
    UPDATE appointments SET status = 'scheduled' WHERE id = '30000000-0000-0000-0000-000000000004'
$sql$, '23P01', 'reactivating a conflicting cancelled appointment is rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE appointments SET start_time = '2026-01-01 09:29Z' WHERE id = '30000000-0000-0000-0000-000000000002'
$sql$, '23P01', 'moving a booking into an occupied slot is rejected');

INSERT INTO visits (id, patient_id, appointment_id, attendant_id, doctor_id) VALUES
    ('40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001'),
    ('40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', NULL, '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001');
SELECT pg_temp.assert_true(
    (SELECT status = 'in_triage' AND appointment_id IS NULL FROM visits WHERE id = '40000000-0000-0000-0000-000000000002'),
    'walk-ins can enter triage without an appointment');
SELECT pg_temp.expect_error($sql$
    INSERT INTO visits (patient_id, appointment_id)
    VALUES ('20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001')
$sql$, '23505', 'one appointment cannot create multiple visits');
SELECT pg_temp.expect_error($sql$
    INSERT INTO visits (patient_id, appointment_id)
    VALUES ('20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002')
$sql$, '23503', 'visits cannot use another patient appointment');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'invalid' WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'unsupported visit statuses are rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET weight_kg = 0 WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'zero body weight is rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET weight_kg = -1 WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'negative body weight is rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET temperature_c = 24.9 WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'temperature below supported range is rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET temperature_c = 45.1 WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'temperature above supported range is rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'waiting' WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'waiting visits require a queue timestamp');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'in_progress', queued_at = '2026-01-01 09:00Z'
    WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'consultations require a start timestamp');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'completed', queued_at = '2026-01-01 09:00Z', started_at = '2026-01-01 09:05Z'
    WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'completed visits require a completion timestamp');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'in_progress', queued_at = '2026-01-01 09:00Z', started_at = '2026-01-01 08:59Z'
    WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'consultation cannot start before queueing');
SELECT pg_temp.expect_error($sql$
    UPDATE visits SET status = 'completed', queued_at = '2026-01-01 09:00Z', started_at = '2026-01-01 09:05Z', completed_at = '2026-01-01 09:04Z'
    WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23514', 'completion cannot precede consultation start');

UPDATE visits SET status = 'waiting', queued_at = '2026-01-01 09:00Z', weight_kg = 60, temperature_c = 37,
    chief_complaint = 'Synthetic example complaint', initial_notes = 'Synthetic triage note'
WHERE id = '40000000-0000-0000-0000-000000000001';
SELECT pg_temp.assert_true(
    NOT EXISTS (SELECT 1 FROM completed_visit_history WHERE visit_id = '40000000-0000-0000-0000-000000000001'),
    'active visits are excluded from completed history');
UPDATE visits SET status = 'in_progress', started_at = '2026-01-01 09:05Z'
WHERE id = '40000000-0000-0000-0000-000000000001';

SELECT pg_temp.expect_error($sql$
    INSERT INTO prescriptions (visit_id, doctor_id, medications)
    VALUES ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '{"name":"Example"}')
$sql$, '23514', 'prescription medications must be an array');
SELECT pg_temp.expect_error($sql$
    INSERT INTO prescriptions (visit_id, doctor_id, medications)
    VALUES ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'null')
$sql$, '23514', 'JSON null is not a medication array');
SELECT pg_temp.expect_error($sql$
    INSERT INTO prescriptions (visit_id, doctor_id)
    VALUES ('40000000-0000-0000-0000-000000000099', '10000000-0000-0000-0000-000000000001')
$sql$, '23503', 'prescriptions require an existing visit');
INSERT INTO prescriptions (id, visit_id, doctor_id, medications, notes, prescribed_at) VALUES
    ('50000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '[{"medication":"Example B","instructions":"Synthetic directions"}]', 'Second note', '2026-01-01 09:15Z'),
    ('50000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '[{"medication":"Example A","instructions":"Synthetic directions"}]', 'First note', '2026-01-01 09:10Z');

UPDATE visits SET status = 'completed', completed_at = '2026-01-01 09:20Z', diagnosis = 'Synthetic diagnosis', medical_notes = 'Synthetic consultation note'
WHERE id = '40000000-0000-0000-0000-000000000001';
UPDATE visits SET status = 'completed', queued_at = '2026-01-01 10:00Z', started_at = '2026-01-01 10:05Z', completed_at = '2026-01-01 10:20Z'
WHERE id = '40000000-0000-0000-0000-000000000002';
SELECT pg_temp.assert_true(
    (SELECT visit_date = '2026-01-01 09:20Z'::TIMESTAMPTZ
        AND chief_complaint = 'Synthetic example complaint'
        AND initial_notes = 'Synthetic triage note'
        AND diagnosis = 'Synthetic diagnosis'
        AND medical_notes = 'Synthetic consultation note'
        AND weight_kg = 60 AND temperature_c = 37
     FROM completed_visit_history WHERE visit_id = '40000000-0000-0000-0000-000000000001'),
    'completed history retains triage, consultation and completion time');
SELECT pg_temp.assert_true(
    (SELECT jsonb_array_length(prescriptions) = 2
        AND prescriptions->0->>'id' = '50000000-0000-0000-0000-000000000001'
        AND prescriptions->1->>'id' = '50000000-0000-0000-0000-000000000002'
        AND prescriptions->0->>'notes' = 'First note'
        AND prescriptions->0->'medications'->0->>'medication' = 'Example A'
     FROM completed_visit_history WHERE visit_id = '40000000-0000-0000-0000-000000000001'),
    'history aggregates prescriptions once in prescribed order with their contents');
SELECT pg_temp.assert_true(
    (SELECT prescriptions = '[]'::JSONB FROM completed_visit_history WHERE visit_id = '40000000-0000-0000-0000-000000000002'),
    'completed visits without prescriptions return an empty array');
SELECT pg_temp.expect_error($sql$
    DELETE FROM patients WHERE id = '20000000-0000-0000-0000-000000000001'
$sql$, '23503', 'patients with clinical records cannot be deleted');
SELECT pg_temp.expect_error($sql$
    DELETE FROM visits WHERE id = '40000000-0000-0000-0000-000000000001'
$sql$, '23503', 'visits with prescriptions cannot be deleted');
SELECT pg_temp.expect_error($sql$
    UPDATE appointments SET patient_id = '20000000-0000-0000-0000-000000000002'
    WHERE id = '30000000-0000-0000-0000-000000000001'
$sql$, '23503', 'bookings with a visit cannot be reassigned to another patient');
DELETE FROM appointments WHERE id = '30000000-0000-0000-0000-000000000001';
SELECT pg_temp.assert_true(
    (SELECT appointment_id IS NULL AND patient_id = '20000000-0000-0000-0000-000000000001'
     FROM visits WHERE id = '40000000-0000-0000-0000-000000000001'),
    'removing an appointment retains the visit and its patient');


-- Demo backend slice: seeded users, appointment source, booking days, intake sessions and queue tickets.
SELECT pg_temp.assert_true(
    (SELECT count(*) = 2 AND bool_or(role = 'admin_doctor') AND bool_or(role = 'attendant_secretary')
        AND bool_and(password_hash LIKE 'DEMO-PLACEHOLDER%')
     FROM users WHERE username IN ('demo.doctor', 'demo.attendant')),
    'demo doctor and attendant are seeded with placeholder, non-usable password hashes');

SELECT pg_temp.assert_true(
    (SELECT source = 'staff' FROM appointments WHERE id = '30000000-0000-0000-0000-000000000002'),
    'appointments default to a staff source');
SELECT pg_temp.expect_error($sql$
    UPDATE appointments SET source = 'kiosk' WHERE id = '30000000-0000-0000-0000-000000000002'
$sql$, '23514', 'unsupported appointment sources are rejected');
UPDATE appointments SET source = 'online' WHERE id = '30000000-0000-0000-0000-000000000002';
SELECT pg_temp.assert_true(
    (SELECT source = 'online' FROM appointments WHERE id = '30000000-0000-0000-0000-000000000002'),
    'online appointments keep their source');

INSERT INTO booking_days (day) VALUES ('2026-02-01'), ('2026-02-02');
SELECT pg_temp.assert_true((SELECT count(*) = 2 FROM booking_days WHERE day IN ('2026-02-01', '2026-02-02')), 'booking days store opened dates');
SELECT pg_temp.expect_error($sql$INSERT INTO booking_days (day) VALUES ('2026-02-01')$sql$, '23505', 'a booking day can be opened only once');
SELECT pg_temp.expect_error($sql$INSERT INTO booking_days (day) VALUES (NULL)$sql$, '23502', 'booking days require a date');

INSERT INTO intake_sessions (id, clinic_date, token) VALUES
    ('60000000-0000-0000-0000-000000000001', '2026-02-01', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
SELECT pg_temp.assert_true(
    (SELECT status = 'open' AND NOT ended AND closes_at IS NULL AND rotated_at IS NULL
     FROM intake_sessions WHERE id = '60000000-0000-0000-0000-000000000001'),
    'intake sessions start open, not ended, with no closing time and never rotated');
SELECT pg_temp.expect_error($sql$
    INSERT INTO intake_sessions (clinic_date, token) VALUES ('2026-02-01', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
$sql$, '23505', 'there is one intake session per clinic date');
SELECT pg_temp.expect_error($sql$
    INSERT INTO intake_sessions (clinic_date, token) VALUES ('2026-02-02', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
$sql$, '23505', 'intake tokens are unique');
SELECT pg_temp.expect_error($sql$
    INSERT INTO intake_sessions (clinic_date, token) VALUES ('2026-02-02', 'short')
$sql$, '23514', 'guessably short intake tokens are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO intake_sessions (clinic_date, token, status) VALUES ('2026-02-02', 'cccccccccccccccccccccccccccccccc', 'expired')
$sql$, '23514', 'unsupported intake statuses are rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE intake_sessions SET ended = TRUE WHERE id = '60000000-0000-0000-0000-000000000001'
$sql$, '23514', 'an ended intake session must be closed');
UPDATE intake_sessions SET status = 'closed', ended = TRUE, closes_at = '17:30', rotated_at = CURRENT_TIMESTAMP
WHERE id = '60000000-0000-0000-0000-000000000001';
SELECT pg_temp.assert_true(
    (SELECT ended AND closes_at = TIME '17:30' AND rotated_at IS NOT NULL FROM intake_sessions WHERE id = '60000000-0000-0000-0000-000000000001'),
    'intake sessions record ending, a closing time and rotation');

-- Ticket counters allocate per date and lane; the row lock makes concurrent check-ins take turns.
INSERT INTO queue_counters (clinic_date, lane, last_number) VALUES ('2026-02-01', 'regular', 1)
ON CONFLICT (clinic_date, lane) DO UPDATE SET last_number = queue_counters.last_number + 1;
INSERT INTO queue_counters (clinic_date, lane, last_number) VALUES ('2026-02-01', 'regular', 1)
ON CONFLICT (clinic_date, lane) DO UPDATE SET last_number = queue_counters.last_number + 1;
INSERT INTO queue_counters (clinic_date, lane, last_number) VALUES ('2026-02-02', 'regular', 1)
ON CONFLICT (clinic_date, lane) DO UPDATE SET last_number = queue_counters.last_number + 1;
SELECT pg_temp.assert_true(
    (SELECT (SELECT last_number FROM queue_counters WHERE clinic_date = '2026-02-01' AND lane = 'regular') = 2
        AND (SELECT last_number FROM queue_counters WHERE clinic_date = '2026-02-02' AND lane = 'regular') = 1),
    'queue counters increment per date and restart on a new date');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_counters (clinic_date, lane, last_number) VALUES ('2026-02-01', 'vip', 1)
$sql$, '23514', 'queue counters accept only known lanes');

INSERT INTO queue_entries (id, clinic_date, lane, lane_seq, number, patient_id, name, birth_date) VALUES
    ('70000000-0000-0000-0000-000000000001', '2026-02-01', 'regular', 1, 'R-001', '20000000-0000-0000-0000-000000000001', 'Example Patient', '1990-01-01'),
    ('70000000-0000-0000-0000-000000000002', '2026-02-01', 'priority', 1, 'P-001', '20000000-0000-0000-0000-000000000002', 'Other Patient', '1985-06-15');
SELECT pg_temp.assert_true(
    (SELECT status = 'waiting' AND stage = 'ready' AND reported_allergy_status = 'unknown' AND joined_at IS NOT NULL AND seq IS NOT NULL
        AND added_by IS NULL
     FROM queue_entries WHERE id = '70000000-0000-0000-0000-000000000001'),
    'new tickets are waiting and ready with unknown allergies and no staff author');
SELECT pg_temp.assert_true(
    (SELECT (SELECT seq FROM queue_entries WHERE id = '70000000-0000-0000-0000-000000000002')
          > (SELECT seq FROM queue_entries WHERE id = '70000000-0000-0000-0000-000000000001')),
    'tickets get an increasing arrival sequence');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
    VALUES ('2026-02-01', 'priority', 2, 'R-001', '20000000-0000-0000-0000-000000000002', 'Dup', '1985-06-15')
$sql$, '23505', 'ticket numbers are unique per clinic date');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
    VALUES ('2026-02-01', 'regular', 1, 'R-002', '20000000-0000-0000-0000-000000000002', 'Dup', '1985-06-15')
$sql$, '23505', 'a lane sequence is used once per clinic date');
INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
VALUES ('2026-02-02', 'regular', 1, 'R-001', '20000000-0000-0000-0000-000000000001', 'Example Patient', '1990-01-01');
SELECT pg_temp.assert_true(
    (SELECT count(*) = 2 FROM queue_entries WHERE number = 'R-001' AND clinic_date IN ('2026-02-01', '2026-02-02')),
    'the same ticket number may be issued again on another clinic date');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
    VALUES ('2026-02-03', 'vip', 1, 'V-001', '20000000-0000-0000-0000-000000000001', 'X', '1990-01-01')
$sql$, '23514', 'unsupported queue lanes are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
    VALUES ('2026-02-03', 'regular', 0, 'R-000', '20000000-0000-0000-0000-000000000001', 'X', '1990-01-01')
$sql$, '23514', 'ticket sequences start at one');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date, status)
    VALUES ('2026-02-03', 'regular', 1, 'R-001', '20000000-0000-0000-0000-000000000001', 'X', '1990-01-01', 'seen')
$sql$, '23514', 'unsupported ticket statuses are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date, stage)
    VALUES ('2026-02-03', 'regular', 1, 'R-001', '20000000-0000-0000-0000-000000000001', 'X', '1990-01-01', 'lunch')
$sql$, '23514', 'unsupported ticket stages are rejected');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET status = 'completed' WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'a completed ticket must have the complete stage');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET stage = 'complete' WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'the complete stage requires a completed ticket');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET added_by = 'Patient' WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'only the doctor or attendant can be recorded as adding a ticket');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET reported_reason = repeat('a', 161) WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'reported reasons are limited to 160 characters');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET reported_symptoms = repeat('a', 501) WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'reported symptoms are limited to 500 characters');
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET reported_allergy_status = 'known', reported_allergy = '  ' WHERE id = '70000000-0000-0000-0000-000000000001'
$sql$, '23514', 'a reported known allergy requires details');
SELECT pg_temp.expect_error($sql$
    INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, birth_date)
    VALUES ('2026-02-03', 'regular', 1, 'R-001', '20000000-0000-0000-0000-000000000099', 'X', '1990-01-01')
$sql$, '23503', 'tickets require an existing patient');
SELECT pg_temp.expect_error($sql$
    DELETE FROM patients WHERE id = '20000000-0000-0000-0000-000000000002'
$sql$, '23503', 'patients with queue tickets cannot be deleted');

UPDATE queue_entries SET stage = 'consulting' WHERE id = '70000000-0000-0000-0000-000000000001';
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET stage = 'consulting' WHERE id = '70000000-0000-0000-0000-000000000002'
$sql$, '23505', 'only one ticket per clinic date can be in consultation');
UPDATE queue_entries SET status = 'called' WHERE id = '70000000-0000-0000-0000-000000000001';
SELECT pg_temp.expect_error($sql$
    UPDATE queue_entries SET status = 'called' WHERE id = '70000000-0000-0000-0000-000000000002'
$sql$, '23505', 'only one ticket per clinic date can be called');
UPDATE queue_entries SET status = 'completed', stage = 'complete' WHERE id = '70000000-0000-0000-0000-000000000001';
UPDATE queue_entries SET stage = 'consulting', status = 'called' WHERE id = '70000000-0000-0000-0000-000000000002';
SELECT pg_temp.assert_true(
    (SELECT stage = 'consulting' FROM queue_entries WHERE id = '70000000-0000-0000-0000-000000000002'),
    'the next ticket can be consulted after the previous one is completed');

SELECT pg_temp.assert_true(
    (SELECT a < b AND 'PT-' || lpad(a::TEXT, 5, '0') ~ '^PT-\d{5}$' FROM (SELECT nextval('patient_number_seq') AS a, nextval('patient_number_seq') AS b) AS numbers),
    'patient numbers come from an increasing five-digit sequence');

-- Offline chart sync
INSERT INTO charts (id, version, data, updated_by_device)
VALUES ('reg-chart-1', 1, '{"id": "reg-chart-1", "name": "Example Chart"}', 'device-regression-a');
SELECT pg_temp.assert_true(
    (SELECT seq > 0 AND created_at IS NOT NULL FROM charts WHERE id = 'reg-chart-1'),
    'a chart gets a write sequence when stored');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('reg-chart-1', 1, '{"id": "reg-chart-1"}', 'device-regression-a')
$sql$, '23505', 'a chart id is stored once');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('bad id!', 1, '{"id": "bad id!"}', 'device-regression-a')
$sql$, '23514', 'chart ids are limited to letters, digits, dashes and underscores');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('reg-chart-2', 0, '{"id": "reg-chart-2"}', 'device-regression-a')
$sql$, '23514', 'chart versions start at one');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('reg-chart-2', 1, '[]', 'device-regression-a')
$sql$, '23514', 'chart data must be a JSON object');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('reg-chart-2', 1, '{"id": "reg-chart-3"}', 'device-regression-a')
$sql$, '23514', 'chart data must carry the chart id');
SELECT pg_temp.expect_error($sql$
    INSERT INTO charts (id, version, data, updated_by_device) VALUES ('reg-chart-2', 1, '{"id": "reg-chart-2"}', 'short')
$sql$, '23514', 'chart device labels must be at least eight safe characters');
UPDATE charts SET version = 2, data = '{"id": "reg-chart-1", "name": "Edited"}', seq = nextval('chart_seq') WHERE id = 'reg-chart-1';
INSERT INTO charts (id, version, data, updated_by_device)
VALUES ('reg-chart-2', 1, '{"id": "reg-chart-2", "name": "Second"}', 'device-regression-b');
SELECT pg_temp.assert_true(
    (SELECT (SELECT seq FROM charts WHERE id = 'reg-chart-2') > (SELECT seq FROM charts WHERE id = 'reg-chart-1')),
    'a later chart write gets a later sequence');

INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data) VALUES
    ('80000000-0000-0000-0000-000000000001', 'reg-chart-1', 'device-regression-a', 0, 'applied', 1, '{"id": "reg-chart-1", "name": "Example Chart"}'),
    ('80000000-0000-0000-0000-000000000002', 'reg-chart-1', 'device-regression-b', 0, 'conflict', NULL, '{"id": "reg-chart-1", "name": "Other device"}'),
    ('80000000-0000-0000-0000-000000000003', 'reg-chart-1', 'device-regression-b', 0, 'conflict', NULL, '{"id": "reg-chart-1", "name": "Other device again"}');
SELECT pg_temp.assert_true(
    (SELECT count(*) = 2 FROM chart_changes WHERE chart_id = 'reg-chart-1' AND outcome = 'conflict'),
    'refused conflict copies are all kept');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000001', 'reg-chart-1', 'device-regression-a', 1, 'applied', 2, '{"id": "reg-chart-1"}')
$sql$, '23505', 'a change id is recorded once');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000004', 'reg-chart-1', 'device-regression-b', 0, 'applied', 1, '{"id": "reg-chart-1"}')
$sql$, '23505', 'two applied changes cannot both create the same chart version');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000005', 'reg-chart-1', 'device-regression-a', 1, 'applied', NULL, '{"id": "reg-chart-1"}')
$sql$, '23514', 'an applied change records the version it created');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000006', 'reg-chart-1', 'device-regression-a', 1, 'conflict', 2, '{"id": "reg-chart-1"}')
$sql$, '23514', 'a conflict copy does not claim a chart version');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000007', 'reg-chart-1', 'device-regression-a', 1, 'merged', NULL, '{"id": "reg-chart-1"}')
$sql$, '23514', 'unsupported change outcomes are rejected');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000008', 'reg-chart-1', 'device-regression-a', -1, 'conflict', NULL, '{"id": "reg-chart-1"}')
$sql$, '23514', 'a change cannot be based on a negative version');
SELECT pg_temp.expect_error($sql$
    INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
    VALUES ('80000000-0000-0000-0000-000000000009', 'reg-chart-1', 'device-regression-a', 1, 'conflict', NULL, '{"id": "reg-chart-2"}')
$sql$, '23514', 'a change must carry the chart it belongs to');

SELECT name AS passed FROM regression_results ORDER BY name;
SELECT count(*) AS passed_database_checks FROM regression_results;
ROLLBACK;
