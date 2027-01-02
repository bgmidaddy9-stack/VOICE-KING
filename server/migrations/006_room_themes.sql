ALTER TABLE rooms ADD COLUMN IF NOT EXISTS room_theme TEXT NOT NULL DEFAULT 'Royal';
ALTER TABLE rooms ADD CONSTRAINT rooms_room_theme_check CHECK (room_theme IN ('Royal','Music','Gaming','Friends','Party','VIP'));
