\set ON_ERROR_STOP on
BEGIN;
DO $check$
BEGIN
  IF to_regclass('public.weekly_closures') IS NULL OR
     to_regclass('public.project_week_history') IS NULL THEN
    RAISE EXCEPTION 'M04_SCHEMA_MISSING';
  END IF;
  IF EXISTS (SELECT 1 FROM public.weekly_closures) OR
     EXISTS (SELECT 1 FROM public.project_week_history) THEN
    RAISE EXCEPTION 'M04: expected empty new tables';
  END IF;
END
$check$;
SET LOCAL ROLE tracker_app;
DO $test$
DECLARE
  fixture_id text := '__m04_schema_test__';
  logs jsonb := '[{"day":"SEG","done":true,"confirmed":true},{"day":"TER","done":false,"confirmed":false},{"day":"QUA","done":true,"confirmed":false},{"day":"QUI","done":false,"confirmed":false},{"day":"SEX","done":false,"confirmed":false}]'::jsonb;
BEGIN
  INSERT INTO public.projects(id,metadata)
    VALUES(fixture_id,jsonb_build_object('id',fixture_id,'isArchived',false));
  INSERT INTO public.weekly_closures(week_start)
    VALUES (DATE '2026-12-07'),(DATE '2026-12-14');
  INSERT INTO public.project_week_history
    (project_id,week_start,weekday_logs,interactions,responses,legacy_previous_count)
    VALUES(fixture_id,DATE '2026-12-07',logs,2,1,'3/5');
  INSERT INTO public.project_week_history
    (project_id,week_start,weekday_logs,interactions,responses,legacy_previous_count)
    VALUES(fixture_id,DATE '2026-12-14',logs,2,1,NULL);
  IF (SELECT count(*) FROM public.project_week_history WHERE project_id=fixture_id) <> 2 OR
     NOT EXISTS (SELECT 1 FROM public.project_week_history WHERE project_id=fixture_id
       AND week_start=DATE '2026-12-07' AND weekday_logs=logs AND interactions=2
       AND responses=1 AND legacy_previous_count='3/5') THEN
    RAISE EXCEPTION 'M04: snapshots not preserved';
  END IF;
  RAISE NOTICE 'OK: two periods and original snapshot';

  BEGIN
    INSERT INTO public.weekly_closures(week_start) VALUES(DATE '2026-12-07');
    RAISE EXCEPTION 'M04: duplicate closure accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-12-07',logs,2,1);
    RAISE EXCEPTION 'M04: duplicate snapshot accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'OK: duplicate closure and snapshot rejected';

  BEGIN
    INSERT INTO public.weekly_closures(week_start) VALUES(DATE '2026-12-08');
    RAISE EXCEPTION 'M04: Tuesday accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES('__m04_nonexistent_project__',DATE '2026-12-07',logs,2,1);
    RAISE EXCEPTION 'M04: nonexistent project accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30',logs,2,1);
    RAISE EXCEPTION 'M04: nonexistent closure accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'OK: calendar and foreign keys';

  INSERT INTO public.weekly_closures(week_start) VALUES(DATE '2026-11-30');
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30','[]',0,0);
    RAISE EXCEPTION 'M04: incomplete logs accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30',jsonb_set(logs,'{0,day}','"TER"'),2,1);
    RAISE EXCEPTION 'M04: wrong weekday accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30',jsonb_set(logs,'{0,done}','"true"'),2,1);
    RAISE EXCEPTION 'M04: non-boolean flag accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30',jsonb_set(logs,'{1,confirmed}','true'),2,2);
    RAISE EXCEPTION 'M04: reply without interaction accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses)
      VALUES(fixture_id,DATE '2026-11-30',logs,3,1);
    RAISE EXCEPTION 'M04: wrong totals accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'OK: invalid logs and totals rejected';

  BEGIN
    UPDATE public.project_week_history SET responses=0 WHERE project_id=fixture_id;
    RAISE EXCEPTION 'M04: history update permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.project_week_history WHERE project_id=fixture_id;
    RAISE EXCEPTION 'M04: direct history delete permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.weekly_closures SET closed_at=now() WHERE week_start=DATE '2026-12-07';
    RAISE EXCEPTION 'M04: closure update permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.weekly_closures WHERE week_start=DATE '2026-12-07';
    RAISE EXCEPTION 'M04: closure delete permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'OK: direct modifications of history forbidden';

  UPDATE public.projects SET metadata=jsonb_set(metadata,'{isArchived}','true') WHERE id=fixture_id;
  IF (SELECT count(*) FROM public.project_week_history WHERE project_id=fixture_id) <> 2 THEN
    RAISE EXCEPTION 'M04: archive lost history';
  END IF;
  UPDATE public.projects SET metadata=jsonb_set(metadata,'{isArchived}','false') WHERE id=fixture_id;
  IF (SELECT count(*) FROM public.project_week_history WHERE project_id=fixture_id) <> 2 THEN
    RAISE EXCEPTION 'M04: restore lost history';
  END IF;
  DELETE FROM public.projects WHERE id=fixture_id;
  IF EXISTS (SELECT 1 FROM public.project_week_history WHERE project_id=fixture_id) OR
     (SELECT count(*) FROM public.weekly_closures) <> 3 THEN
    RAISE EXCEPTION 'M04: wrong deletion cascade';
  END IF;
  RAISE NOTICE 'OK: archive, restore, and fixture-only cascade';
END
$test$;
ROLLBACK;
