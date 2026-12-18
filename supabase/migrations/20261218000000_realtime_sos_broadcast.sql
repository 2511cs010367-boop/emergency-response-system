-- Live SOS over Realtime Broadcast (private channels).
--
-- Clients join with `{ config: { private: true } }`, so Realtime checks these
-- policies on realtime.messages before anyone may receive (SELECT) or send
-- (INSERT) on a topic.
--
--   sos:<alert id>  location from the owner's phone; status from the database.
--                   Owner and admins may listen. Only the owner may send.
--   admin:sos       raised / status pings from the database. Admins may listen.
--                   No browser may send, so these can't be spoofed.
--
-- Status and "raised" events are published by a trigger on sos_alerts, so they
-- come from the database itself rather than from whoever clicked a button.

-- The SOS id in a `sos:<uuid>` topic, or NULL for anything else. The regex
-- guard keeps a malformed topic from raising a cast error.
CREATE OR REPLACE FUNCTION public.sos_topic_id(_topic TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN _topic ~* '^sos:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN substr(_topic, 5)::uuid
  END;
$$;

-- True when the caller owns the SOS behind `sos:<id>` (or, with
-- _allow_admin, is an admin).
CREATE OR REPLACE FUNCTION public.can_access_sos_topic(_topic TEXT, _allow_admin BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sos_alerts a
    WHERE a.id = public.sos_topic_id(_topic)
      AND (
        a.user_id = auth.uid()
        OR (_allow_admin AND public.has_role(auth.uid(), 'admin'::public.app_role))
      )
  );
$$;

REVOKE EXECUTE ON FUNCTION public.sos_topic_id(TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_access_sos_topic(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sos_topic_id(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_sos_topic(TEXT, BOOLEAN) TO authenticated;

DROP POLICY IF EXISTS "sos broadcast receive" ON realtime.messages;
CREATE POLICY "sos broadcast receive" ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    realtime.messages.extension = 'broadcast'
    AND (
      public.can_access_sos_topic(realtime.topic(), true)
      OR (
        realtime.topic() = 'admin:sos'
        AND public.has_role(auth.uid(), 'admin'::public.app_role)
      )
    )
  );

-- Browsers only ever send their own location on their own SOS.
DROP POLICY IF EXISTS "sos broadcast send" ON realtime.messages;
CREATE POLICY "sos broadcast send" ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    realtime.messages.extension = 'broadcast'
    AND public.can_access_sos_topic(realtime.topic(), false)
  );

-- Publish raised / status-change events. A failed broadcast must never block
-- saving an SOS, so errors are downgraded to warnings.
CREATE OR REPLACE FUNCTION public.broadcast_sos_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _at TEXT := to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  _admin JSONB := jsonb_build_object(
    'id', NEW.id,
    'status', NEW.status,
    'emergency_type', NEW.emergency_type,
    'at', _at
  );
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      PERFORM realtime.send(_admin, 'raised', 'admin:sos', true);
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM realtime.send(_admin, 'status', 'admin:sos', true);
      PERFORM realtime.send(
        jsonb_build_object('status', NEW.status, 'at', _at),
        'status',
        'sos:' || NEW.id::text,
        true
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'broadcast_sos_change failed for %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.broadcast_sos_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sos_alerts_broadcast ON public.sos_alerts;
CREATE TRIGGER sos_alerts_broadcast
  AFTER INSERT OR UPDATE OF status ON public.sos_alerts
  FOR EACH ROW
  EXECUTE FUNCTION public.broadcast_sos_change();
