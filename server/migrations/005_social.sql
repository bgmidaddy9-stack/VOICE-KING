CREATE TABLE IF NOT EXISTS public.friendships (
  user_low uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  user_high uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_low,user_high),
  CHECK(user_low < user_high)
);
CREATE TABLE IF NOT EXISTS public.friend_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CHECK(requester_id <> recipient_id),
  UNIQUE(requester_id,recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_friend_requests_recipient_pending
  ON public.friend_requests(recipient_id,created_at DESC) WHERE status='pending';
CREATE TABLE IF NOT EXISTS public.direct_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CHECK(sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_created
  ON public.direct_messages(sender_id,recipient_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_direct_messages_recipient_unread
  ON public.direct_messages(recipient_id,created_at DESC) WHERE read_at IS NULL;
