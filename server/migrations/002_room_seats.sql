ALTER TABLE public.room_members
  ADD COLUMN IF NOT EXISTS seat_no integer CHECK (seat_no BETWEEN 1 AND 12);

CREATE UNIQUE INDEX IF NOT EXISTS idx_room_members_room_seat_active
  ON public.room_members(room_id, seat_no)
  WHERE left_at IS NULL AND seat_no IS NOT NULL;
