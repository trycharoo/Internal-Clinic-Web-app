-- Initial schema for the internal clinic application.
-- Docker runs this file only when it creates a new, empty PostgreSQL volume.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE user_role AS ENUM ('admin_doctor', 'attendant_secretary');
CREATE TYPE allergy_status AS ENUM ('unknown', 'none', 'known');

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role user_role NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE patients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_number TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    date_of_birth DATE NOT NULL,
    sex TEXT NOT NULL CHECK (sex IN ('Female', 'Male', 'Intersex', 'Other', 'Unknown', 'Prefer not to say')),
    contact_number TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    allergy_status allergy_status NOT NULL DEFAULT 'unknown',
    allergies TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT patients_allergy_status_matches_details CHECK (
        (allergy_status = 'known' AND cardinality(allergies) > 0)
        OR (allergy_status IN ('none', 'unknown') AND cardinality(allergies) = 0)
    )
);

CREATE TABLE appointments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    clinician_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'scheduled',
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Enables a visit to reference the appointment and its patient together.
    CONSTRAINT appointments_id_patient_unique UNIQUE (id, patient_id),
    CONSTRAINT appointments_valid_status CHECK (
        status IN ('scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show')
    ),
    CONSTRAINT appointments_positive_duration CHECK (end_time > start_time),
    CONSTRAINT appointments_no_clinician_overlap EXCLUDE USING gist (
        clinician_id WITH =,
        tstzrange(start_time, end_time, '[)') WITH &&
    ) WHERE (status IN ('scheduled', 'confirmed', 'checked_in'))
);

-- One visit represents the complete attendant-to-doctor encounter.
CREATE TABLE visits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    appointment_id UUID UNIQUE,
    attendant_id UUID REFERENCES users(id) ON DELETE SET NULL,
    doctor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'in_triage',

    -- Attendant / triage phase
    blood_pressure TEXT NOT NULL DEFAULT '',
    weight_kg NUMERIC(6, 2),
    temperature_c NUMERIC(4, 1),
    chief_complaint TEXT NOT NULL DEFAULT '',
    initial_notes TEXT NOT NULL DEFAULT '',

    -- Doctor / consultation phase
    diagnosis TEXT NOT NULL DEFAULT '',
    medical_notes TEXT NOT NULL DEFAULT '',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    queued_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT visits_valid_status CHECK (
        status IN ('in_triage', 'waiting', 'in_progress', 'completed', 'cancelled')
    ),
    CONSTRAINT visits_positive_weight CHECK (weight_kg IS NULL OR weight_kg > 0),
    CONSTRAINT visits_valid_temperature CHECK (temperature_c IS NULL OR temperature_c BETWEEN 25 AND 45),
    CONSTRAINT visits_queue_timestamp CHECK (status NOT IN ('waiting', 'in_progress', 'completed') OR queued_at IS NOT NULL),
    CONSTRAINT visits_start_timestamp CHECK (status NOT IN ('in_progress', 'completed') OR started_at IS NOT NULL),
    CONSTRAINT visits_completion_timestamp CHECK (status <> 'completed' OR completed_at IS NOT NULL),
    CONSTRAINT visits_timestamp_order CHECK (
        (started_at IS NULL OR (queued_at IS NOT NULL AND started_at >= queued_at))
        AND (completed_at IS NULL OR (started_at IS NOT NULL AND completed_at >= started_at))
    ),
    -- Deleting a booking preserves its patient's visit; changing the booking's
    -- patient is rejected once the encounter references it.
    CONSTRAINT visits_appointment_patient_fk FOREIGN KEY (appointment_id, patient_id)
        REFERENCES appointments (id, patient_id) ON DELETE SET NULL (appointment_id)
);

CREATE TABLE prescriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    visit_id UUID NOT NULL REFERENCES visits(id) ON DELETE RESTRICT,
    doctor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    medications JSONB NOT NULL DEFAULT '[]'::jsonb,
    notes TEXT NOT NULL DEFAULT '',
    prescribed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT prescriptions_medications_is_array CHECK (jsonb_typeof(medications) = 'array')
);

-- Doctor-facing timeline source: each completed visit and its prescriptions.
-- API authorization must restrict this view to admin_doctor users.
CREATE VIEW completed_visit_history AS
SELECT
    v.id AS visit_id,
    v.patient_id,
    v.completed_at AS visit_date,
    v.blood_pressure,
    v.weight_kg,
    v.temperature_c,
    v.chief_complaint,
    v.initial_notes,
    v.diagnosis,
    v.medical_notes,
    COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', p.id,
                'doctor_id', p.doctor_id,
                'medications', p.medications,
                'notes', p.notes,
                'prescribed_at', p.prescribed_at
            ) ORDER BY p.prescribed_at
        ) FILTER (WHERE p.id IS NOT NULL),
        '[]'::jsonb
    ) AS prescriptions
FROM visits AS v
LEFT JOIN prescriptions AS p ON p.visit_id = v.id
WHERE v.status = 'completed'
GROUP BY v.id;

CREATE INDEX patients_name_idx ON patients (lower(full_name));
CREATE INDEX visits_patient_timeline_idx ON visits (patient_id, created_at DESC);
CREATE INDEX visits_waiting_queue_idx ON visits (queued_at ASC) WHERE status = 'waiting';
CREATE INDEX visits_status_created_idx ON visits (status, created_at ASC);
CREATE INDEX prescriptions_visit_date_idx ON prescriptions (visit_id, prescribed_at DESC);
CREATE INDEX appointments_patient_start_idx ON appointments (patient_id, start_time);
CREATE INDEX appointments_clinician_start_idx ON appointments (clinician_id, start_time);

-- ---------------------------------------------------------------------------
-- Demo backend slice: shared bookings, today's intake session and queue.
-- Synthetic data only. The API has no authentication in this slice.
-- ---------------------------------------------------------------------------

-- Where a booking came from. Bookings made before this column existed were staff bookings.
ALTER TABLE appointments
    ADD COLUMN source TEXT NOT NULL DEFAULT 'staff',
    ADD CONSTRAINT appointments_valid_source CHECK (source IN ('staff', 'online'));

-- Placeholder demo accounts so appointments.clinician_id and created_by have values.
-- The hash is deliberately not a real hash: these rows cannot be used to sign in.
INSERT INTO users (id, username, full_name, password_hash, role) VALUES
    ('00000000-0000-4000-8000-0000000000d1', 'demo.doctor', 'Dr. Maya Reyes (sample clinician)', 'DEMO-PLACEHOLDER-NOT-A-REAL-HASH', 'admin_doctor'),
    ('00000000-0000-4000-8000-0000000000a1', 'demo.attendant', 'Demo Attendant (sample)', 'DEMO-PLACEHOLDER-NOT-A-REAL-HASH', 'attendant_secretary');

-- Patient numbers for patients created through check-in or booking (PT-10500, PT-10501, ...).
CREATE SEQUENCE patient_number_seq START WITH 10500;

-- Days the doctor has opened for online booking.
CREATE TABLE booking_days (
    day DATE PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One intake (QR check-in) session per clinic date. The token is the shared, unguessable QR credential.
-- status is the manual state; ended records that the doctor ended the day. Expiry is derived from closes_at.
CREATE TABLE intake_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_date DATE NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'open',
    closes_at TIME,
    ended BOOLEAN NOT NULL DEFAULT FALSE,
    rotated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT intake_sessions_valid_status CHECK (status IN ('open', 'paused', 'closed')),
    CONSTRAINT intake_sessions_token_length CHECK (char_length(token) >= 32),
    CONSTRAINT intake_sessions_ended_is_closed CHECK (NOT ended OR status = 'closed')
);

-- Per-date, per-lane counters. Ticket numbers are allocated by upserting the counter row inside the
-- check-in transaction, so the row lock serializes concurrent check-ins and numbers never collide.
CREATE TABLE queue_counters (
    clinic_date DATE NOT NULL,
    lane TEXT NOT NULL,
    last_number INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (clinic_date, lane),
    CONSTRAINT queue_counters_valid_lane CHECK (lane IN ('urgent', 'priority', 'regular')),
    CONSTRAINT queue_counters_non_negative CHECK (last_number >= 0)
);

-- Today's queue tickets. A dedicated table rather than visits: visits model the clinical encounter with
-- its own status/timestamp constraints (in_triage/waiting/in_progress/completed), while a ticket has a
-- separate waiting/called/completed status plus a stage, a lane and the patient's own check-in words.
-- Triage details, consultations and prescriptions stay in the browser for now.
CREATE TABLE queue_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_date DATE NOT NULL,
    lane TEXT NOT NULL,
    lane_seq INTEGER NOT NULL,
    number TEXT NOT NULL,
    seq BIGINT GENERATED ALWAYS AS IDENTITY,
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    birth_date DATE NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    stage TEXT NOT NULL DEFAULT 'ready',
    reported_allergy_status allergy_status NOT NULL DEFAULT 'unknown',
    reported_allergy TEXT NOT NULL DEFAULT '',
    reported_reason TEXT,
    reported_symptoms TEXT,
    added_by TEXT,
    encounter_id TEXT,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT queue_entries_number_unique_per_date UNIQUE (clinic_date, number),
    CONSTRAINT queue_entries_lane_seq_unique UNIQUE (clinic_date, lane, lane_seq),
    CONSTRAINT queue_entries_valid_lane CHECK (lane IN ('urgent', 'priority', 'regular')),
    CONSTRAINT queue_entries_positive_seq CHECK (lane_seq > 0),
    CONSTRAINT queue_entries_valid_status CHECK (status IN ('waiting', 'called', 'completed')),
    CONSTRAINT queue_entries_valid_stage CHECK (stage IN ('triage', 'ready', 'consulting', 'complete')),
    CONSTRAINT queue_entries_complete_matches_status CHECK ((status = 'completed') = (stage = 'complete')),
    CONSTRAINT queue_entries_valid_added_by CHECK (added_by IS NULL OR added_by IN ('Doctor', 'Attendant')),
    CONSTRAINT queue_entries_reason_length CHECK (reported_reason IS NULL OR char_length(reported_reason) <= 160),
    CONSTRAINT queue_entries_symptoms_length CHECK (reported_symptoms IS NULL OR char_length(reported_symptoms) <= 500),
    CONSTRAINT queue_entries_known_allergy_details CHECK (reported_allergy_status <> 'known' OR btrim(reported_allergy) <> '')
);

-- The clinic has one doctor: at most one ticket is being consulted and one is called per clinic date.
CREATE UNIQUE INDEX queue_entries_one_consulting_idx ON queue_entries (clinic_date) WHERE stage = 'consulting';
CREATE UNIQUE INDEX queue_entries_one_called_idx ON queue_entries (clinic_date) WHERE status = 'called';
CREATE INDEX queue_entries_date_order_idx ON queue_entries (clinic_date, seq);
CREATE INDEX queue_entries_patient_idx ON queue_entries (patient_id);
CREATE INDEX patients_date_of_birth_idx ON patients (date_of_birth);

-- ---------------------------------------------------------------------------
-- Offline chart sync (demo slice). Each device keeps its charts locally and uploads
-- whole-chart versions when it is online. Synthetic data only: there is no
-- authentication, and a device id is a random label, not an identity.
-- ---------------------------------------------------------------------------

-- Orders chart writes for GET /api/charts?since=. Writes are serialized by an advisory
-- lock in the API, so a reader that has seen sequence N never misses a later write below N.
CREATE SEQUENCE chart_seq;

-- The current version of each chart. id is the chart id the device created (for example p-1001).
CREATE TABLE charts (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    data JSONB NOT NULL,
    seq BIGINT NOT NULL UNIQUE DEFAULT nextval('chart_seq'),
    updated_by_device TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT charts_valid_id CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
    CONSTRAINT charts_positive_version CHECK (version >= 1),
    CONSTRAINT charts_data_is_object CHECK (jsonb_typeof(data) = 'object'),
    CONSTRAINT charts_data_matches_id CHECK (data->>'id' = id),
    CONSTRAINT charts_valid_device CHECK (updated_by_device ~ '^[A-Za-z0-9_-]{8,64}$')
);

-- Every upload, kept whole: the versions that were applied and the copies that were refused
-- as conflicts, so no device's version of a chart is ever lost. change_id makes retries idempotent.
CREATE TABLE chart_changes (
    change_id UUID PRIMARY KEY,
    chart_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    base_version INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    version INTEGER,
    data JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chart_changes_valid_chart_id CHECK (chart_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    CONSTRAINT chart_changes_valid_device CHECK (device_id ~ '^[A-Za-z0-9_-]{8,64}$'),
    CONSTRAINT chart_changes_non_negative_base CHECK (base_version >= 0),
    CONSTRAINT chart_changes_valid_outcome CHECK (outcome IN ('applied', 'conflict')),
    CONSTRAINT chart_changes_version_iff_applied CHECK ((outcome = 'applied') = (version IS NOT NULL)),
    CONSTRAINT chart_changes_positive_version CHECK (version IS NULL OR version >= 1),
    CONSTRAINT chart_changes_data_matches_chart CHECK (jsonb_typeof(data) = 'object' AND data->>'id' = chart_id),
    CONSTRAINT chart_changes_one_change_per_version UNIQUE (chart_id, version)
);

CREATE INDEX chart_changes_chart_idx ON chart_changes (chart_id, received_at);
