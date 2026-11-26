-- Roles: Admin and Report Viewer join Manager, Sales Team and Teacher. Access per role is set by the Admin
-- (Settings → Roles & access) and stored in app_settings 'role_access'; until then the defaults in src/access.js apply.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'sales', 'teacher', 'viewer'));
-- Nobody is locked out: every existing Manager becomes an Admin (an Admin can change them back to Manager).
UPDATE users SET role = 'admin' WHERE role = 'manager';
