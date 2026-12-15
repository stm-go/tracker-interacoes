BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.weekly_closures (
    week_start date PRIMARY KEY,
    closed_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT weekly_closures_monday CHECK ((EXTRACT(ISODOW FROM week_start) = 1) IS TRUE)
);

CREATE TABLE public.project_week_history (
    project_id text NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    week_start date NOT NULL REFERENCES public.weekly_closures(week_start) ON DELETE RESTRICT,
    weekday_logs jsonb NOT NULL,
    interactions smallint NOT NULL,
    responses smallint NOT NULL,
    legacy_previous_count text,
    PRIMARY KEY (project_id, week_start),
    CONSTRAINT weekly_history_shape CHECK (CASE
      WHEN jsonb_typeof(weekday_logs) = 'array' THEN jsonb_array_length(weekday_logs) = 5
      ELSE false END),
    CONSTRAINT weekly_history_days CHECK ((
      jsonb_typeof((weekday_logs->0)) = 'object' AND
      (weekday_logs->0)->>'day' = 'SEG' AND
      jsonb_typeof((weekday_logs->0)->'done') = 'boolean' AND
      jsonb_typeof((weekday_logs->0)->'confirmed') = 'boolean' AND
      ((weekday_logs->0)->'confirmed' = 'false'::jsonb OR (weekday_logs->0)->'done' = 'true'::jsonb) AND
      jsonb_typeof((weekday_logs->1)) = 'object' AND
      (weekday_logs->1)->>'day' = 'TER' AND
      jsonb_typeof((weekday_logs->1)->'done') = 'boolean' AND
      jsonb_typeof((weekday_logs->1)->'confirmed') = 'boolean' AND
      ((weekday_logs->1)->'confirmed' = 'false'::jsonb OR (weekday_logs->1)->'done' = 'true'::jsonb) AND
      jsonb_typeof((weekday_logs->2)) = 'object' AND
      (weekday_logs->2)->>'day' = 'QUA' AND
      jsonb_typeof((weekday_logs->2)->'done') = 'boolean' AND
      jsonb_typeof((weekday_logs->2)->'confirmed') = 'boolean' AND
      ((weekday_logs->2)->'confirmed' = 'false'::jsonb OR (weekday_logs->2)->'done' = 'true'::jsonb) AND
      jsonb_typeof((weekday_logs->3)) = 'object' AND
      (weekday_logs->3)->>'day' = 'QUI' AND
      jsonb_typeof((weekday_logs->3)->'done') = 'boolean' AND
      jsonb_typeof((weekday_logs->3)->'confirmed') = 'boolean' AND
      ((weekday_logs->3)->'confirmed' = 'false'::jsonb OR (weekday_logs->3)->'done' = 'true'::jsonb) AND
      jsonb_typeof((weekday_logs->4)) = 'object' AND
      (weekday_logs->4)->>'day' = 'SEX' AND
      jsonb_typeof((weekday_logs->4)->'done') = 'boolean' AND
      jsonb_typeof((weekday_logs->4)->'confirmed') = 'boolean' AND
      ((weekday_logs->4)->'confirmed' = 'false'::jsonb OR (weekday_logs->4)->'done' = 'true'::jsonb)
    ) IS TRUE),
    CONSTRAINT weekly_history_totals CHECK (
      interactions BETWEEN 0 AND 5 AND responses BETWEEN 0 AND interactions
      AND interactions = (
      CASE WHEN weekday_logs->0->'done' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->1->'done' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->2->'done' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->3->'done' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->4->'done' = 'true'::jsonb THEN 1 ELSE 0 END
      ) AND responses = (
      CASE WHEN weekday_logs->0->'confirmed' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->1->'confirmed' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->2->'confirmed' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->3->'confirmed' = 'true'::jsonb THEN 1 ELSE 0 END +
      CASE WHEN weekday_logs->4->'confirmed' = 'true'::jsonb THEN 1 ELSE 0 END
      )
    )
);

REVOKE ALL ON TABLE public.weekly_closures, public.project_week_history FROM PUBLIC, tracker_app;
GRANT SELECT, INSERT ON TABLE public.weekly_closures, public.project_week_history TO tracker_app;

DO $acl$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.weekly_closures','public.project_week_history'] LOOP
    IF NOT has_table_privilege('tracker_app',t,'SELECT') OR
       NOT has_table_privilege('tracker_app',t,'INSERT') OR
       has_table_privilege('tracker_app',t,'UPDATE') OR
       has_table_privilege('tracker_app',t,'DELETE') OR
       has_table_privilege('tracker_app',t,'TRUNCATE') OR
       has_table_privilege('tracker_app',t,'TRIGGER') OR
       has_table_privilege('tracker_app',t,'REFERENCES') THEN
      RAISE EXCEPTION 'Unexpected permissions on %',t;
    END IF;
  END LOOP;
END
$acl$;
COMMIT;
