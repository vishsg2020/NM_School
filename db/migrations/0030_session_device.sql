-- Which device each sign-in is on ("iPhone · Safari"), for Settings → Users (Sign out everywhere) and
-- My account (Sign out my other devices). Taken from the browser's User-Agent at sign-in; nothing else is kept.
ALTER TABLE sessions ADD COLUMN device TEXT;
